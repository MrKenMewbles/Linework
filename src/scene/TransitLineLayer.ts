import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RoadGraph, TransitLineState, Vec2 } from '../core';
import {
  BUS_LANE_OFFSET_M,
  TRAM_DOUBLE_TRACK_LANE_OFFSET_M,
  isDoubleTramTrack,
} from '../core/config/transitGeometry';
import {
  OVERHEAD_MESSENGER_WIRE_DY,
  OVERHEAD_WIRE_Y_ABOVE_BASE,
  TRAM_GAUGE_METERS,
  TROLLEY_WIRE_HALF_SPAN,
} from './vehicles/parametricParts';
import type { SceneMaterialLibrary } from './materials';
import {
  buildDirectionalChevronsAlongSpine,
  buildDoubleTramRailsGeometry,
  buildOverheadCatenaryGeometry,
  buildSmoothRibbonMeshFromSpine,
  buildSmoothTransitRibbonGeometry,
  computeSmoothRibbonSpine,
  distancePointToPolylineSq,
  resolveLegEdgeDirections,
  type DirectedEdgeStep,
  type SmoothRibbonSample,
} from './builders/buildRoads';
import { freezeStaticSubtree } from './sceneUtils';

interface RibbonSlot {
  width: number;
  offset: number;
  elevY: number;
}

function slotsDiffer(a: RibbonSlot, b: RibbonSlot): boolean {
  return (
    Math.abs(a.offset - b.offset) > 0.04 ||
    Math.abs(a.width - b.width) > 0.04 ||
    Math.abs(a.elevY - b.elevY) > 0.012
  );
}

function lerpSlot(a: RibbonSlot, b: RibbonSlot, t: number): RibbonSlot {
  return {
    width: a.width + (b.width - a.width) * t,
    offset: a.offset + (b.offset - a.offset) * t,
    elevY: a.elevY + (b.elevY - a.elevY) * t,
  };
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function stepsConnectSmoothly(
  prev: DirectedEdgeStep,
  next: DirectedEdgeStep,
  roadGraph: RoadGraph
): boolean {
  // Don't merge a 180° reversal on the exact same road edge into one ribbon
  if (prev.edgeId === next.edgeId && prev.forward !== next.forward) return false;
  const eA = roadGraph.edges[prev.edgeId];
  const eB = roadGraph.edges[next.edgeId];
  if (!eA || !eB || eA.points.length < 2 || eB.points.length < 2) return false;

  const endNode = prev.forward ? eA.to : eA.from;
  const startNode = next.forward ? eB.from : eB.to;
  if (endNode && startNode && endNode === startNode) return true;

  const endPt = prev.forward ? eA.points[eA.points.length - 1] : eA.points[0];
  const startPt = next.forward ? eB.points[0] : eB.points[eB.points.length - 1];
  return Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y) < 1.5;
}

function computeJunctionTurnAngle(prevPts: Vec2[], nextPts: Vec2[]): number {
  if (prevPts.length < 2 || nextPts.length < 2) return 0;
  const p0 = prevPts[prevPts.length - 2];
  const p1 = prevPts[prevPts.length - 1];
  const n0 = nextPts[0];
  const n1 = nextPts[1];
  const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const l2 = Math.hypot(n1.x - n0.x, n1.y - n0.y);
  if (l1 < 1e-4 || l2 < 1e-4) return 0;
  const dot = ((p1.x - p0.x) / l1) * ((n1.x - n0.x) / l2) + ((p1.y - p0.y) / l1) * ((n1.y - n0.y) / l2);
  return Math.acos(Math.max(-1, Math.min(1, dot)));
}

/**
 * Trims `trimStart` meters from the start and `trimEnd` meters from the end of a sampled polyline,
 * interpolating width/offset/elevY at the new endpoints. Returns [] if the polyline is fully consumed.
 */
function trimRibbonSamples(
  samples: SmoothRibbonSample[],
  trimStart: number,
  trimEnd: number
): SmoothRibbonSample[] {
  if (samples.length < 2 || (trimStart <= 0 && trimEnd <= 0)) return samples;

  const cumDist: number[] = [0];
  for (let i = 1; i < samples.length; i++) {
    cumDist.push(
      cumDist[i - 1] + Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y)
    );
  }
  const totalLen = cumDist[cumDist.length - 1];
  const startD = Math.max(0, trimStart);
  const endD = totalLen - Math.max(0, trimEnd);
  if (endD - startD < 0.45) return [];

  const sampleAt = (d: number): SmoothRibbonSample => {
    let seg = 0;
    while (seg < samples.length - 2 && cumDist[seg + 1] < d) seg++;
    const a = samples[seg];
    const b = samples[seg + 1];
    const segLen = Math.max(1e-6, cumDist[seg + 1] - cumDist[seg]);
    const t = Math.max(0, Math.min(1, (d - cumDist[seg]) / segLen));
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      width: a.width + (b.width - a.width) * t,
      elevY: a.elevY + (b.elevY - a.elevY) * t,
      offset: a.offset + (b.offset - a.offset) * t,
    };
  };

  const out: SmoothRibbonSample[] = [sampleAt(startD)];
  for (let i = 1; i < samples.length - 1; i++) {
    if (cumDist[i] > startD + 0.15 && cumDist[i] < endD - 0.15) {
      out.push(samples[i]);
    }
  }
  out.push(sampleAt(endD));
  return out;
}

/**
 * Samples a single directed edge polyline with localized smoothstep tapers near its
 * start/end when its lateral offset, width, or elevation differs from the neighboring edge.
 * Delays taper transitions past sharp corner fillet clearance (~5.5–6 m) when edge length allows,
 * preventing S-kinks and pinched corner radii at T-junctions and roundabout entries.
 */
function sampleDirectedEdgeWithTapers(
  pts: Vec2[],
  slot: RibbonSlot,
  startBoundarySlot: RibbonSlot | null,
  endBoundarySlot: RibbonSlot | null,
  startTurnAngle = 0,
  endTurnAngle = 0
): SmoothRibbonSample[] {
  const hasStartTaper = Boolean(startBoundarySlot && slotsDiffer(startBoundarySlot, slot));
  const hasEndTaper = Boolean(endBoundarySlot && slotsDiffer(endBoundarySlot, slot));

  if (!hasStartTaper && !hasEndTaper) {
    return pts.map((p) => ({
      x: p.x,
      y: p.y,
      width: slot.width,
      elevY: slot.elevY,
      offset: slot.offset,
    }));
  }

  const cumDist: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cumDist.push(
      cumDist[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    );
  }
  const totalLen = cumDist[cumDist.length - 1];
  if (totalLen < 0.25) {
    return pts.map((p) => ({
      x: p.x,
      y: p.y,
      width: slot.width,
      elevY: slot.elevY,
      offset: slot.offset,
    }));
  }

  const startIsCorner = startTurnAngle >= 0.22;
  const endIsCorner = endTurnAngle >= 0.22;
  const desiredClearance = 5.8;

  let startDelay = hasStartTaper && startIsCorner ? Math.min(desiredClearance, totalLen * 0.3) : 0;
  let endDelay = hasEndTaper && endIsCorner ? Math.min(desiredClearance, totalLen * 0.3) : 0;

  let startTaperLen = hasStartTaper ? Math.min(4.8, totalLen * 0.35) : 0;
  let endTaperLen = hasEndTaper ? Math.min(4.8, totalLen * 0.35) : 0;

  // Ensure start and end transition zones never overlap on short edges
  const totalZone = startDelay + startTaperLen + endDelay + endTaperLen;
  if (totalZone > totalLen * 0.92 && totalZone > 1e-4) {
    const scale = (totalLen * 0.92) / totalZone;
    startDelay *= scale;
    startTaperLen *= scale;
    endDelay *= scale;
    endTaperLen *= scale;
  }

  const startTaperEnd = startDelay + startTaperLen;
  const endTaperStart = totalLen - endDelay - endTaperLen;
  const minCornerCut = 5.5;

  const extraDists: number[] = [];
  if (startTaperLen > 0.6) {
    if (startDelay > 0.6 && (!startIsCorner || startDelay >= minCornerCut)) {
      extraDists.push(startDelay);
    }
    const midStart = startDelay + startTaperLen * 0.5;
    if (!startIsCorner || midStart >= minCornerCut) {
      extraDists.push(midStart);
    }
    if (!startIsCorner || startTaperEnd >= minCornerCut) {
      extraDists.push(startTaperEnd);
    }
  }
  if (endTaperLen > 0.6) {
    if (!endIsCorner || totalLen - endTaperStart >= minCornerCut) {
      extraDists.push(endTaperStart);
    }
    const midEnd = totalLen - endDelay - endTaperLen * 0.5;
    if (!endIsCorner || totalLen - midEnd >= minCornerCut) {
      extraDists.push(midEnd);
    }
    if (endDelay > 0.6 && (!endIsCorner || endDelay >= minCornerCut)) {
      extraDists.push(totalLen - endDelay);
    }
  }

  // Merge original vertex distances with taper cut distances
  const allDists = [...cumDist, ...extraDists].sort((a, b) => a - b);
  const uniqueDists: number[] = [allDists[0]];
  for (let i = 1; i < allDists.length; i++) {
    if (allDists[i] - uniqueDists[uniqueDists.length - 1] > 0.15) {
      uniqueDists.push(allDists[i]);
    }
  }
  if (totalLen - uniqueDists[uniqueDists.length - 1] > 0.05) {
    uniqueDists.push(totalLen);
  }

  const out: SmoothRibbonSample[] = [];
  let segIdx = 0;

  for (const d of uniqueDists) {
    while (segIdx < pts.length - 2 && cumDist[segIdx + 1] < d) {
      segIdx++;
    }
    const segStart = cumDist[segIdx];
    const segEnd = cumDist[segIdx + 1];
    const segLen = Math.max(1e-6, segEnd - segStart);
    const localT = Math.max(0, Math.min(1, (d - segStart) / segLen));
    const x = pts[segIdx].x + (pts[segIdx + 1].x - pts[segIdx].x) * localT;
    const y = pts[segIdx].y + (pts[segIdx + 1].y - pts[segIdx].y) * localT;

    let s = slot;
    if (hasStartTaper && startBoundarySlot && d < startTaperEnd) {
      if (d <= startDelay) {
        s = startBoundarySlot;
      } else {
        s = lerpSlot(
          startBoundarySlot,
          slot,
          smoothstep01((d - startDelay) / Math.max(1e-4, startTaperLen))
        );
      }
    } else if (hasEndTaper && endBoundarySlot && d > endTaperStart) {
      if (d >= totalLen - endDelay) {
        s = endBoundarySlot;
      } else {
        const u = (d - endTaperStart) / Math.max(1e-4, endTaperLen);
        s = lerpSlot(slot, endBoundarySlot, smoothstep01(u));
      }
    }

    out.push({ x, y, width: s.width, elevY: s.elevY, offset: s.offset });
  }

  return out;
}

function assembleChainSamples(
  steps: DirectedEdgeStep[],
  getSlot: (step: DirectedEdgeStep) => RibbonSlot | undefined,
  roadGraph: RoadGraph,
  closed: boolean
): SmoothRibbonSample[] {
  const n = steps.length;
  const slots: RibbonSlot[] = [];
  const orientedPtsList: Vec2[][] = [];

  for (const step of steps) {
    const edge = roadGraph.edges[step.edgeId];
    const slot = getSlot(step);
    if (!edge || edge.points.length < 2 || !slot) return [];
    slots.push(slot);
    orientedPtsList.push(step.forward ? edge.points : [...edge.points].reverse());
  }

  const samples: SmoothRibbonSample[] = [];
  for (let i = 0; i < n; i++) {
    const currSlot = slots[i];
    const prevIdx = i > 0 ? i - 1 : closed ? n - 1 : -1;
    const nextIdx = i < n - 1 ? i + 1 : closed ? 0 : -1;
    const prevSlot = prevIdx >= 0 ? slots[prevIdx] : null;
    const nextSlot = nextIdx >= 0 ? slots[nextIdx] : null;

    const startMid =
      prevSlot && slotsDiffer(prevSlot, currSlot) ? lerpSlot(prevSlot, currSlot, 0.5) : null;
    const endMid =
      nextSlot && slotsDiffer(currSlot, nextSlot) ? lerpSlot(currSlot, nextSlot, 0.5) : null;

    const startTurnAngle =
      prevIdx >= 0 ? computeJunctionTurnAngle(orientedPtsList[prevIdx], orientedPtsList[i]) : 0;
    const endTurnAngle =
      nextIdx >= 0 ? computeJunctionTurnAngle(orientedPtsList[i], orientedPtsList[nextIdx]) : 0;

    const edgeSamples = sampleDirectedEdgeWithTapers(
      orientedPtsList[i],
      currSlot,
      startMid,
      endMid,
      startTurnAngle,
      endTurnAngle
    );
    const startIdx = i === 0 ? 0 : 1;
    for (let k = startIdx; k < edgeSamples.length; k++) {
      samples.push(edgeSamples[k]);
    }
  }

  return samples;
}

export interface LinePickEntry {
  lineId: string;
  code: string;
  name: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  polylines: Array<{
    pts: Vec2[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }>;
}

interface LineMeshEntry {
  ribbonMat: THREE.MeshBasicMaterial;
  chevronMat: THREE.MeshBasicMaterial | null;
  ribbonMesh: THREE.Mesh;
  chevronMesh: THREE.Mesh | null;
  baseOrder: number;
}

/**
 * Renders directional, zoom-scaled transit ribbons with V-chevrons, steel tram rails,
 * overhead tram/trolleybus catenary, and per-line 2D hit-testing bounds.
 */
export class TransitLineLayer {
  readonly root = new THREE.Group();
  private materials: SceneMaterialLibrary;
  private lineDisposables: Array<() => void> = [];
  private lineMeshEntries = new Map<string, LineMeshEntry>();
  private linePickEntries: LinePickEntry[] = [];
  private lastLineSignature = '';
  private selectedLineId: string | null = null;
  private hoveredLineId: string | null = null;
  private hiddenLineIds = new Set<string>();

  constructor(materials: SceneMaterialLibrary) {
    this.materials = materials;
    freezeStaticSubtree(this.root);
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  setHiddenLineIds(ids: ReadonlySet<string>): void {
    this.hiddenLineIds = new Set(ids);
    for (const [lid, entry] of this.lineMeshEntries.entries()) {
      const vis = !this.hiddenLineIds.has(lid);
      entry.ribbonMesh.visible = vis;
      if (entry.chevronMesh) {
        entry.chevronMesh.visible = vis;
      }
    }
    if (this.hoveredLineId && this.hiddenLineIds.has(this.hoveredLineId)) {
      this.hoveredLineId = null;
      this.updateHighlightMaterials();
    }
  }

  setSelectedLineId(lineId: string | null): void {
    if (this.selectedLineId === lineId) return;
    this.selectedLineId = lineId;
    this.updateHighlightMaterials();
  }

  setHoveredLineId(lineId: string | null): void {
    if (this.hoveredLineId === lineId) return;
    this.hoveredLineId = lineId;
    this.updateHighlightMaterials();
  }

  getHoveredLineId(): string | null {
    return this.hoveredLineId;
  }

  getPickEntry(lineId: string): LinePickEntry | undefined {
    return this.linePickEntries.find((l) => l.lineId === lineId);
  }

  pickLineAt(
    gx: number,
    gz: number,
    cameraDistance: number,
    hitRadiusMultiplier = 1
  ): string | null {
    if (this.linePickEntries.length === 0) return null;
    const hitRadius = THREE.MathUtils.clamp(cameraDistance * 0.022, 6.5, 24) * hitRadiusMultiplier;
    const maxDistSq = hitRadius * hitRadius;
    let bestLineId: string | null = null;
    let bestDistSq = maxDistSq;

    for (const entry of this.linePickEntries) {
      if (this.hiddenLineIds.has(entry.lineId)) continue;
      if (
        gx < entry.minX - hitRadius ||
        gx > entry.maxX + hitRadius ||
        gz < entry.minY - hitRadius ||
        gz > entry.maxY + hitRadius
      ) {
        continue;
      }
      for (const pl of entry.polylines) {
        if (
          gx < pl.minX - hitRadius ||
          gx > pl.maxX + hitRadius ||
          gz < pl.minY - hitRadius ||
          gz > pl.maxY + hitRadius
        ) {
          continue;
        }
        const dSq = distancePointToPolylineSq(gx, gz, pl.pts);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestLineId = entry.lineId;
        }
      }
    }
    return bestLineId;
  }

  updateHighlightMaterials(): void {
    const focusId = this.hoveredLineId ?? this.selectedLineId;
    for (const [lid, entry] of this.lineMeshEntries.entries()) {
      const isHovered = this.hoveredLineId === lid;
      const isSelected = this.selectedLineId === lid;
      const isFocused = isHovered || isSelected;

      entry.ribbonMat.opacity = isHovered
        ? 0.84
        : isSelected
          ? 0.74
          : focusId
            ? 0.5
            : 0.62;
      entry.ribbonMesh.renderOrder = isFocused ? 11 : entry.baseOrder;

      if (entry.chevronMat && entry.chevronMesh) {
        entry.chevronMat.opacity = isHovered
          ? 1.0
          : isSelected
            ? 0.94
            : focusId
              ? 0.68
              : 0.84;
        entry.chevronMesh.renderOrder = isFocused ? 14 : 12;
      }
    }
  }

  sync(
    roadGraph: RoadGraph | null,
    lines: Record<string, TransitLineState>,
    zoomBand: number,
    forceRebuild = false
  ): void {
    const list = Object.values(lines);
    const edgeCount = roadGraph ? Object.keys(roadGraph.edges).length : 0;
    const sig =
      `${zoomBand}|${edgeCount}|` +
      list
        .map(
          (l) =>
            `${l.id}:${l.mode}:${l.color}:${l.isLoop}:${l.isBroken ? 1 : 0}:${l.stopIds.join(',')}:${l.legs.length}:${l.returnLegs.length}:${Math.round(l.totalLengthMeters)}`
        )
        .join('|');
    if (!forceRebuild && sig === this.lastLineSignature) return;
    this.lastLineSignature = sig;

    for (const d of this.lineDisposables) d();
    this.lineDisposables = [];
    this.lineMeshEntries.clear();
    this.linePickEntries = [];
    this.root.clear();

    if (!roadGraph || list.length === 0) return;

    const edgeDirSlots = new Map<string, { forward: string[]; reverse: string[] }>();
    const tramEdgeIds = new Set<string>();
    const trolleyEdgeIds = new Set<string>();
    const lineStepSequences = new Map<
      string,
      { outbound: DirectedEdgeStep[]; ret: DirectedEdgeStep[] }
    >();

    const registerDirectedEdge = (edgeId: string, forward: boolean, line: TransitLineState) => {
      let bucket = edgeDirSlots.get(edgeId);
      if (!bucket) {
        bucket = { forward: [], reverse: [] };
        edgeDirSlots.set(edgeId, bucket);
      }
      const arr = forward ? bucket.forward : bucket.reverse;
      if (!arr.includes(line.id)) {
        arr.push(line.id);
      }
      if (line.mode === 'tram') tramEdgeIds.add(edgeId);
      if (line.mode === 'trolleybus') trolleyEdgeIds.add(edgeId);
    };

    const dedupeConsecutiveSteps = (steps: DirectedEdgeStep[]): DirectedEdgeStep[] => {
      const out: DirectedEdgeStep[] = [];
      for (const s of steps) {
        const prev = out[out.length - 1];
        if (prev && prev.edgeId === s.edgeId && prev.forward === s.forward) continue;
        out.push(s);
      }
      return out;
    };

    for (const line of list) {
      const outboundRaw: DirectedEdgeStep[] = [];
      const returnRaw: DirectedEdgeStep[] = [];

      let lineMinX = Infinity;
      let lineMaxX = -Infinity;
      let lineMinY = Infinity;
      let lineMaxY = -Infinity;
      const pickPolylines: LinePickEntry['polylines'] = [];

      const collectLegs = (legs: TransitLineState['legs'], target: DirectedEdgeStep[]) => {
        for (const leg of legs) {
          const steps = resolveLegEdgeDirections(leg, roadGraph);
          for (const step of steps) {
            registerDirectedEdge(step.edgeId, step.forward, line);
            target.push(step);
          }

          if (leg.polyline.length >= 2) {
            let pMinX = Infinity;
            let pMaxX = -Infinity;
            let pMinY = Infinity;
            let pMaxY = -Infinity;
            for (const pt of leg.polyline) {
              if (pt.x < pMinX) pMinX = pt.x;
              if (pt.x > pMaxX) pMaxX = pt.x;
              if (pt.y < pMinY) pMinY = pt.y;
              if (pt.y > pMaxY) pMaxY = pt.y;
            }
            if (pMinX < lineMinX) lineMinX = pMinX;
            if (pMaxX > lineMaxX) lineMaxX = pMaxX;
            if (pMinY < lineMinY) lineMinY = pMinY;
            if (pMaxY > lineMaxY) lineMaxY = pMaxY;
            pickPolylines.push({
              pts: leg.polyline,
              minX: pMinX,
              maxX: pMaxX,
              minY: pMinY,
              maxY: pMaxY,
            });
          }
        }
      };

      collectLegs(line.legs, outboundRaw);
      if (!line.isLoop) {
        collectLegs(line.returnLegs, returnRaw);
      }

      lineStepSequences.set(line.id, {
        outbound: dedupeConsecutiveSteps(outboundRaw),
        ret: dedupeConsecutiveSteps(returnRaw),
      });

      if (pickPolylines.length > 0) {
        this.linePickEntries.push({
          lineId: line.id,
          code: line.code,
          name: line.name,
          minX: lineMinX,
          maxX: lineMaxX,
          minY: lineMinY,
          maxY: lineMaxY,
          polylines: pickPolylines,
        });
      }
    }

    const widthByBand = [2.35, 2.95, 3.95, 5.3][zoomBand] ?? 2.95;
    const gapByBand = [0.65, 0.9, 1.35, 1.95][zoomBand] ?? 0.9;
    const chevronSpacing = [18, 24, 34, 48][zoomBand] ?? 24;

    const lineGeos = new Map<string, THREE.BufferGeometry[]>();
    const lineChevronGeos = new Map<string, THREE.BufferGeometry[]>();
    const separatorGeos: THREE.BufferGeometry[] = [];
    const builtTramRailGeos: THREE.BufferGeometry[] = [];
    const builtTramSleeperGeos: THREE.BufferGeometry[] = [];
    const trolleyWireGeos: THREE.BufferGeometry[] = [];
    const tramWireGeos: THREE.BufferGeometry[] = [];
    const catenaryPoleGeos: THREE.BufferGeometry[] = [];
    const catenaryArmGeos: THREE.BufferGeometry[] = [];

    const edgeSlotLookup = new Map<string, RibbonSlot>();
    const backingEdgeMap = new Map<string, RibbonSlot>();
    const trolleyWireEdgeMeta = new Map<string, { baseY: number; isBidir: boolean }>();
    const tramWireEdgeMeta = new Map<
      string,
      { baseY: number; isDoubleTrack: boolean; isOsmTrack: boolean }
    >();

    for (const [edgeId, bucket] of edgeDirSlots.entries()) {
      const edge = roadGraph.edges[edgeId];
      if (!edge || edge.points.length < 2) continue;

      const fwdCount = bucket.forward.length;
      const revCount = bucket.reverse.length;
      const totalSlots = fwdCount + revCount;
      if (totalSlots === 0) continue;

      const isBidir = fwdCount > 0 && revCount > 0;
      const ribbonW =
        totalSlots === 1
          ? widthByBand
          : totalSlots === 2
            ? widthByBand * 0.84
            : totalSlots <= 4
              ? widthByBand * 0.72
              : widthByBand * 0.62;
      const pitch = ribbonW + gapByBand;
      const baseY = edge.layer > 0 ? 0.25 + edge.layer * 0.4 : 0.28;

      if (isBidir) {
        const medianGap = Math.max(1.05, gapByBand * 1.2);
        const fwdMax = medianGap * 0.5 + fwdCount * ribbonW + Math.max(0, fwdCount - 1) * gapByBand;
        const revMax = medianGap * 0.5 + revCount * ribbonW + Math.max(0, revCount - 1) * gapByBand;
        const backingW = fwdMax + revMax + 0.6;
        const backingCenter = (fwdMax - revMax) * 0.5;
        backingEdgeMap.set(edgeId, {
          width: backingW,
          offset: backingCenter,
          elevY: baseY - 0.03,
        });

        for (let s = 0; s < fwdCount; s++) {
          const offset = medianGap * 0.5 + ribbonW * 0.5 + s * pitch;
          edgeSlotLookup.set(`${edgeId}:1:${bucket.forward[s]}`, {
            width: ribbonW,
            offset,
            elevY: baseY + s * 0.012,
          });
        }

        for (let s = 0; s < revCount; s++) {
          const offset = medianGap * 0.5 + ribbonW * 0.5 + s * pitch;
          edgeSlotLookup.set(`${edgeId}:0:${bucket.reverse[s]}`, {
            width: ribbonW,
            offset,
            elevY: baseY + 0.018 + s * 0.012,
          });
        }
      } else {
        const isFwd = fwdCount > 0;
        const activeIds = isFwd ? bucket.forward : bucket.reverse;
        const count = activeIds.length;

        if (count > 1) {
          const totalBundleW = (count - 1) * pitch + ribbonW + 0.6;
          backingEdgeMap.set(edgeId, {
            width: totalBundleW,
            offset: 0,
            elevY: baseY - 0.03,
          });
        }

        for (let slot = 0; slot < count; slot++) {
          const offset = count === 1 ? 0 : (slot - (count - 1) * 0.5) * pitch;
          edgeSlotLookup.set(`${edgeId}:${isFwd ? 1 : 0}:${activeIds[slot]}`, {
            width: ribbonW,
            offset,
            elevY: baseY + slot * 0.012,
          });
        }
      }

      if (tramEdgeIds.has(edgeId)) {
        const isOsmTrack = edge.roadClass === 'tram';
        const isDoubleTrack = isDoubleTramTrack(edge);

        // Add sleepers per track for player-built rails (rails themselves are smoothly chained below;
        // existing OSM `class=tram` tracks are already rendered by buildRoads.ts without Z-fighting).
        if (!isOsmTrack) {
          const sleeperOffsets = isDoubleTrack
            ? [-TRAM_DOUBLE_TRACK_LANE_OFFSET_M, TRAM_DOUBLE_TRACK_LANE_OFFSET_M]
            : [0];
          for (const trackOff of sleeperOffsets) {
            const { railsGeo, sleepersGeo } = buildDoubleTramRailsGeometry(
              edge.points,
              baseY + 0.09,
              TRAM_GAUGE_METERS,
              trackOff
            );
            railsGeo?.dispose();
            if (sleepersGeo) builtTramSleeperGeos.push(sleepersGeo);
          }
        }

        const tramCat = buildOverheadCatenaryGeometry(edge.points, baseY, 'tram', {
          roadWidth: edge.widthMeters,
          bidirectional: isDoubleTrack,
          poleSpacing: 40,
          includeWires: false,
        });
        if (tramCat.polesGeo) catenaryPoleGeos.push(tramCat.polesGeo);
        if (tramCat.armsGeo) catenaryArmGeos.push(tramCat.armsGeo);
        tramWireEdgeMeta.set(edgeId, { baseY, isDoubleTrack, isOsmTrack });
      }

      if (trolleyEdgeIds.has(edgeId)) {
        const isTrolleyBidir = isBidir && edge.oneWay === 'both';
        const trolleyCat = buildOverheadCatenaryGeometry(edge.points, baseY, 'trolleybus', {
          roadWidth: edge.widthMeters,
          bidirectional: isTrolleyBidir,
          poleSpacing: 36,
          includeWires: false,
        });
        if (trolleyCat.polesGeo) catenaryPoleGeos.push(trolleyCat.polesGeo);
        if (trolleyCat.armsGeo) catenaryArmGeos.push(trolleyCat.armsGeo);
        trolleyWireEdgeMeta.set(edgeId, { baseY, isBidir: isTrolleyBidir });
      }
    }

    // Build continuous chained overhead catenary wires & tram rails so they curve smoothly around corners
    const wireWidthByBand = [0.22, 0.3, 0.42, 0.56][zoomBand] ?? 0.3;
    const emitChainedWires = (
      edgeIds: Iterable<string>,
      getGroupKey: (edgeId: string) => string,
      emitChainWires: (chain: DirectedEdgeStep[], closed: boolean, groupKey: string) => void
    ) => {
      const ids = Array.from(edgeIds);
      if (ids.length === 0) return;
      const nodeToEdges = new Map<string, string[]>();
      const addRef = (nid: string, eid: string) => {
        if (!nid) return;
        const arr = nodeToEdges.get(nid) ?? [];
        arr.push(eid);
        nodeToEdges.set(nid, arr);
      };
      for (const eid of ids) {
        const e = roadGraph.edges[eid];
        if (!e || e.points.length < 2) continue;
        addRef(e.from, eid);
        addRef(e.to, eid);
      }

      const visited = new Set<string>();
      const findNext = (anchorNode: string, groupKey: string): DirectedEdgeStep | null => {
        const cands = nodeToEdges.get(anchorNode);
        if (!cands) return null;
        for (const cid of cands) {
          if (visited.has(cid)) continue;
          if (getGroupKey(cid) !== groupKey) continue;
          const e = roadGraph.edges[cid];
          if (!e) continue;
          return { edgeId: cid, forward: e.from === anchorNode };
        }
        return null;
      };

      for (const seedId of ids) {
        if (visited.has(seedId)) continue;
        const seedEdge = roadGraph.edges[seedId];
        if (!seedEdge || seedEdge.points.length < 2) continue;
        const gKey = getGroupKey(seedId);
        visited.add(seedId);
        const chain: DirectedEdgeStep[] = [{ edgeId: seedId, forward: true }];

        while (true) {
          const tail = chain[chain.length - 1];
          const tailEdge = roadGraph.edges[tail.edgeId];
          if (!tailEdge) break;
          const tailNode = tail.forward ? tailEdge.to : tailEdge.from;
          const next = findNext(tailNode, gKey);
          if (!next) break;
          visited.add(next.edgeId);
          chain.push(next);
        }

        while (true) {
          const head = chain[0];
          const headEdge = roadGraph.edges[head.edgeId];
          if (!headEdge) break;
          const headNode = head.forward ? headEdge.from : headEdge.to;
          const prev = findNext(headNode, gKey);
          if (!prev) break;
          visited.add(prev.edgeId);
          chain.unshift({ edgeId: prev.edgeId, forward: !prev.forward });
        }

        const closed =
          chain.length >= 2 &&
          stepsConnectSmoothly(chain[chain.length - 1], chain[0], roadGraph);
        emitChainWires(chain, closed, gKey);
      }
    };

    if (trolleyWireEdgeMeta.size > 0) {
      emitChainedWires(
        trolleyWireEdgeMeta.keys(),
        (eid) => (trolleyWireEdgeMeta.get(eid)?.isBidir ? 'bidir' : 'unidir'),
        (chain, closed, gKey) => {
          const offsets =
            gKey === 'bidir'
              ? [
                  -BUS_LANE_OFFSET_M - TROLLEY_WIRE_HALF_SPAN,
                  -BUS_LANE_OFFSET_M + TROLLEY_WIRE_HALF_SPAN,
                  BUS_LANE_OFFSET_M - TROLLEY_WIRE_HALF_SPAN,
                  BUS_LANE_OFFSET_M + TROLLEY_WIRE_HALF_SPAN,
                ]
              : [-TROLLEY_WIRE_HALF_SPAN, TROLLEY_WIRE_HALF_SPAN];
          for (const latOff of offsets) {
            const samples = assembleChainSamples(
              chain,
              (step) => {
                const meta = trolleyWireEdgeMeta.get(step.edgeId);
                if (!meta) return undefined;
                return {
                  width: wireWidthByBand,
                  offset: step.forward ? latOff : -latOff,
                  elevY: meta.baseY + OVERHEAD_WIRE_Y_ABOVE_BASE,
                };
              },
              roadGraph,
              closed
            );
            if (samples.length >= 2) {
              const wireGeo = buildSmoothTransitRibbonGeometry(samples, {
                closed,
                startCap: false,
                endCap: false,
                filletCorners: true,
              });
              if (wireGeo) trolleyWireGeos.push(wireGeo);
            }
          }
        }
      );
    }

    if (tramWireEdgeMeta.size > 0) {
      // Smoothly chained player-built tram steel rails (double-track on two-way streets, single on one-way)
      const builtRailEdgeIds = Array.from(tramWireEdgeMeta.entries())
        .filter(([, meta]) => !meta.isOsmTrack)
        .map(([eid]) => eid);

      if (builtRailEdgeIds.length > 0) {
        emitChainedWires(
          builtRailEdgeIds,
          (eid) => (tramWireEdgeMeta.get(eid)?.isDoubleTrack ? 'double' : 'single'),
          (chain, closed, gKey) => {
            const halfGauge = TRAM_GAUGE_METERS * 0.5;
            const trackCenters =
              gKey === 'double' ? [-TRAM_DOUBLE_TRACK_LANE_OFFSET_M, TRAM_DOUBLE_TRACK_LANE_OFFSET_M] : [0];
            for (const tc of trackCenters) {
              for (const side of [-halfGauge, halfGauge]) {
                const latOff = tc + side;
                const samples = assembleChainSamples(
                  chain,
                  (step) => {
                    const meta = tramWireEdgeMeta.get(step.edgeId);
                    if (!meta) return undefined;
                    return {
                      width: 0.2,
                      offset: step.forward ? latOff : -latOff,
                      elevY: meta.baseY + 0.115,
                    };
                  },
                  roadGraph,
                  closed
                );
                if (samples.length >= 2) {
                  const railGeo = buildSmoothTransitRibbonGeometry(samples, {
                    closed,
                    startCap: false,
                    endCap: false,
                    filletCorners: true,
                  });
                  if (railGeo) builtTramRailGeos.push(railGeo);
                }
              }
            }
          }
        );
      }

      // Smoothly chained tram overhead contact + messenger wires at 1:1 height (yBase + OVERHEAD_WIRE_Y_ABOVE_BASE)
      emitChainedWires(
        tramWireEdgeMeta.keys(),
        (eid) => (tramWireEdgeMeta.get(eid)?.isDoubleTrack ? 'double' : 'single'),
        (chain, closed, gKey) => {
          const trackCenters =
            gKey === 'double' ? [-TRAM_DOUBLE_TRACK_LANE_OFFSET_M, TRAM_DOUBLE_TRACK_LANE_OFFSET_M] : [0];
          const layers = [
            { dy: OVERHEAD_WIRE_Y_ABOVE_BASE, w: wireWidthByBand },
            { dy: OVERHEAD_WIRE_Y_ABOVE_BASE + OVERHEAD_MESSENGER_WIRE_DY, w: wireWidthByBand * 0.65 },
          ];
          for (const tc of trackCenters) {
            for (const layer of layers) {
              const samples = assembleChainSamples(
                chain,
                (step) => {
                  const meta = tramWireEdgeMeta.get(step.edgeId);
                  if (!meta) return undefined;
                  return {
                    width: layer.w,
                    offset: step.forward ? tc : -tc,
                    elevY: meta.baseY + layer.dy,
                  };
                },
                roadGraph,
                closed
              );
              if (samples.length >= 2) {
                const wireGeo = buildSmoothTransitRibbonGeometry(samples, {
                  closed,
                  startCap: false,
                  endCap: false,
                  filletCorners: true,
                });
                if (wireGeo) tramWireGeos.push(wireGeo);
              }
            }
          }
        }
      );
    }

    // Build continuous, corner-filleted, round-joined ribbons per transit line
    for (const line of list) {
      const seq = lineStepSequences.get(line.id);
      if (!seq) continue;

      const rawSequences: DirectedEdgeStep[][] = [];
      if (seq.outbound.length > 0 && seq.ret.length > 0) {
        const outLast = seq.outbound[seq.outbound.length - 1];
        const retFirst = seq.ret[0];
        if (stepsConnectSmoothly(outLast, retFirst, roadGraph)) {
          rawSequences.push(dedupeConsecutiveSteps([...seq.outbound, ...seq.ret]));
        } else {
          rawSequences.push(seq.outbound, seq.ret);
        }
      } else if (seq.outbound.length > 0) {
        rawSequences.push(seq.outbound);
      } else if (seq.ret.length > 0) {
        rawSequences.push(seq.ret);
      }

      const emittedDirected = new Set<string>();
      const allEmittedSteps: DirectedEdgeStep[] = [];
      const lineRuns: DirectedEdgeStep[][] = [];

      for (const steps of rawSequences) {
        let currentRun: DirectedEdgeStep[] = [];
        for (const step of steps) {
          const key = `${step.edgeId}:${step.forward ? 1 : 0}`;
          if (emittedDirected.has(key)) {
            if (currentRun.length > 0) {
              lineRuns.push(currentRun);
              currentRun = [];
            }
            continue;
          }

          if (
            currentRun.length > 0 &&
            !stepsConnectSmoothly(currentRun[currentRun.length - 1], step, roadGraph)
          ) {
            lineRuns.push(currentRun);
            currentRun = [];
          }

          emittedDirected.add(key);
          allEmittedSteps.push(step);
          currentRun.push(step);
        }
        if (currentRun.length > 0) {
          lineRuns.push(currentRun);
        }
      }

      const emitRun = (run: DirectedEdgeStep[]) => {
        if (run.length === 0) return;
        const closed =
          run.length >= 2 &&
          stepsConnectSmoothly(run[run.length - 1], run[0], roadGraph);

        const samples = assembleChainSamples(
          run,
          (step) => edgeSlotLookup.get(`${step.edgeId}:${step.forward ? 1 : 0}:${line.id}`),
          roadGraph,
          closed
        );
        if (samples.length < 2) return;

        const { spine, closed: effClosed } = computeSmoothRibbonSpine(samples, {
          closed,
          filletCorners: true,
        });

        let startCap = !effClosed;
        let endCap = !effClosed;
        if (!effClosed) {
          const firstStep = run[0];
          const lastStep = run[run.length - 1];
          // Suppress round caps where a broken run abuts an already-emitted edge of the same line
          const startAttached = allEmittedSteps.some(
            (other) =>
              !(other.edgeId === firstStep.edgeId && other.forward === firstStep.forward) &&
              stepsConnectSmoothly(other, firstStep, roadGraph)
          );
          const endAttached = allEmittedSteps.some(
            (other) =>
              !(other.edgeId === lastStep.edgeId && other.forward === lastStep.forward) &&
              stepsConnectSmoothly(lastStep, other, roadGraph)
          );
          if (startAttached) startCap = false;
          if (endAttached) endCap = false;
        }

        const ribGeo = buildSmoothRibbonMeshFromSpine(spine, effClosed, startCap, endCap);
        if (ribGeo) {
          const arr = lineGeos.get(line.id) ?? [];
          arr.push(ribGeo);
          lineGeos.set(line.id, arr);
        }

        const chevGeo = buildDirectionalChevronsAlongSpine(
          spine,
          effClosed,
          0.032,
          chevronSpacing
        );
        if (chevGeo) {
          const arr = lineChevronGeos.get(line.id) ?? [];
          arr.push(chevGeo);
          lineChevronGeos.set(line.id, arr);
        }
      };

      for (const run of lineRuns) {
        emitRun(run);
      }
    }

    // Chain dark separator backing ribbons so shared/bidirectional corners curve smoothly too
    if (backingEdgeMap.size > 0) {
      const nodeToBackingEdges = new Map<string, string[]>();
      const addNodeRef = (nodeId: string, edgeId: string) => {
        if (!nodeId) return;
        const arr = nodeToBackingEdges.get(nodeId) ?? [];
        arr.push(edgeId);
        nodeToBackingEdges.set(nodeId, arr);
      };

      for (const edgeId of backingEdgeMap.keys()) {
        const edge = roadGraph.edges[edgeId];
        if (!edge) continue;
        addNodeRef(edge.from, edgeId);
        addNodeRef(edge.to, edgeId);
      }

      const visitedBacking = new Set<string>();
      const getBackingSlot = (step: DirectedEdgeStep): RibbonSlot | undefined => {
        const base = backingEdgeMap.get(step.edgeId);
        if (!base) return undefined;
        return step.forward
          ? base
          : { width: base.width, offset: -base.offset, elevY: base.elevY };
      };

      const findNextBackingStep = (
        anchorNode: string,
        refWidth: number
      ): DirectedEdgeStep | null => {
        const candidates = nodeToBackingEdges.get(anchorNode);
        if (!candidates) return null;
        let bestStep: DirectedEdgeStep | null = null;
        let bestDiff = Infinity;
        for (const candId of candidates) {
          if (visitedBacking.has(candId)) continue;
          const e = roadGraph.edges[candId];
          const slot = backingEdgeMap.get(candId);
          if (!e || !slot) continue;
          const diff = Math.abs(slot.width - refWidth);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestStep = { edgeId: candId, forward: e.from === anchorNode };
          }
        }
        return bestStep;
      };

      for (const seedEdgeId of backingEdgeMap.keys()) {
        if (visitedBacking.has(seedEdgeId)) continue;
        const seedEdge = roadGraph.edges[seedEdgeId];
        const seedSlot = backingEdgeMap.get(seedEdgeId);
        if (!seedEdge || !seedSlot) continue;

        visitedBacking.add(seedEdgeId);
        const chain: DirectedEdgeStep[] = [{ edgeId: seedEdgeId, forward: true }];

        // Extend forward from tail
        while (true) {
          const tail = chain[chain.length - 1];
          const tailEdge = roadGraph.edges[tail.edgeId];
          const tailSlot = backingEdgeMap.get(tail.edgeId);
          if (!tailEdge || !tailSlot) break;
          const tailNode = tail.forward ? tailEdge.to : tailEdge.from;
          const next = findNextBackingStep(tailNode, tailSlot.width);
          if (!next) break;
          visitedBacking.add(next.edgeId);
          chain.push(next);
        }

        // Extend backward from head
        while (true) {
          const head = chain[0];
          const headEdge = roadGraph.edges[head.edgeId];
          const headSlot = backingEdgeMap.get(head.edgeId);
          if (!headEdge || !headSlot) break;
          const headNode = head.forward ? headEdge.from : headEdge.to;
          const prev = findNextBackingStep(headNode, headSlot.width);
          if (!prev) break;
          visitedBacking.add(prev.edgeId);
          // Reverse `prev` so its end connects into `headNode`
          chain.unshift({ edgeId: prev.edgeId, forward: !prev.forward });
        }

        const closed =
          chain.length >= 2 &&
          stepsConnectSmoothly(chain[chain.length - 1], chain[0], roadGraph);
        let samples = assembleChainSamples(chain, getBackingSlot, roadGraph, closed);
        let startCap = !closed;
        let endCap = !closed;

        if (!closed && samples.length >= 2) {
          let trimStart = 0;
          let trimEnd = 0;

          const head = chain[0];
          const headEdge = roadGraph.edges[head.edgeId];
          if (headEdge) {
            const headNode = head.forward ? headEdge.from : headEdge.to;
            const incident = nodeToBackingEdges.get(headNode);
            if (incident) {
              let maxOtherW = 0;
              for (const cid of incident) {
                if (cid === head.edgeId) continue;
                const otherSlot = backingEdgeMap.get(cid);
                if (otherSlot && otherSlot.width > maxOtherW) maxOtherW = otherSlot.width;
              }
              if (maxOtherW > 0) {
                startCap = false;
                trimStart = maxOtherW * 0.5;
              }
            }
          }

          const tail = chain[chain.length - 1];
          const tailEdge = roadGraph.edges[tail.edgeId];
          if (tailEdge) {
            const tailNode = tail.forward ? tailEdge.to : tailEdge.from;
            const incident = nodeToBackingEdges.get(tailNode);
            if (incident) {
              let maxOtherW = 0;
              for (const cid of incident) {
                if (cid === tail.edgeId) continue;
                const otherSlot = backingEdgeMap.get(cid);
                if (otherSlot && otherSlot.width > maxOtherW) maxOtherW = otherSlot.width;
              }
              if (maxOtherW > 0) {
                endCap = false;
                trimEnd = maxOtherW * 0.5;
              }
            }
          }

          if (trimStart > 0 || trimEnd > 0) {
            samples = trimRibbonSamples(samples, trimStart, trimEnd);
          }
        }

        if (samples.length >= 2) {
          const backingGeo = buildSmoothTransitRibbonGeometry(samples, {
            closed,
            startCap,
            endCap,
            filletCorners: true,
          });
          if (backingGeo) separatorGeos.push(backingGeo);
        }
      }
    }

    if (separatorGeos.length > 0) {
      const merged = mergeGeometries(separatorGeos, false);
      for (const g of separatorGeos) g.dispose();
      if (merged) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x090f1d,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
          polygonOffset: false,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.renderOrder = 6;
        this.root.add(mesh);
        this.lineDisposables.push(() => {
          merged.dispose();
          mat.dispose();
        });
      }
    }

    list.forEach((line, idx) => {
      const parts = lineGeos.get(line.id);
      if (!parts || parts.length === 0) return;
      const merged = mergeGeometries(parts, false);
      for (const g of parts) g.dispose();
      if (!merged) return;

      const baseOrder = 8 + (idx % 3);
      const ribbonMat = new THREE.MeshBasicMaterial({
        color: line.isBroken ? new THREE.Color('#f43f5e') : new THREE.Color(line.color),
        transparent: true,
        opacity: line.isBroken ? 0.36 : 0.62,
        depthWrite: false,
        polygonOffset: false,
      });
      const ribbonMesh = new THREE.Mesh(merged, ribbonMat);
      ribbonMesh.renderOrder = baseOrder;
      this.root.add(ribbonMesh);
      this.lineDisposables.push(() => {
        merged.dispose();
        ribbonMat.dispose();
      });

      let chevronMat: THREE.MeshBasicMaterial | null = null;
      let chevronMesh: THREE.Mesh | null = null;
      const chevParts = lineChevronGeos.get(line.id);
      if (chevParts && chevParts.length > 0) {
        const mergedChev = mergeGeometries(chevParts, false);
        for (const g of chevParts) g.dispose();
        if (mergedChev) {
          chevronMat = new THREE.MeshBasicMaterial({
            color: line.isBroken ? 0xfca5a5 : 0xf8fafc,
            transparent: true,
            opacity: line.isBroken ? 0.45 : 0.84,
            depthWrite: false,
            polygonOffset: false,
          });
          chevronMesh = new THREE.Mesh(mergedChev, chevronMat);
          chevronMesh.renderOrder = 12;
          this.root.add(chevronMesh);
          this.lineDisposables.push(() => {
            mergedChev.dispose();
            chevronMat?.dispose();
          });
        }
      }

      const isVisible = !this.hiddenLineIds.has(line.id);
      ribbonMesh.visible = isVisible;
      if (chevronMesh) {
        chevronMesh.visible = isVisible;
      }

      this.lineMeshEntries.set(line.id, {
        ribbonMat,
        chevronMat,
        ribbonMesh,
        chevronMesh,
        baseOrder,
      });
    });

    this.updateHighlightMaterials();

    const addMergedShared = (
      geos: THREE.BufferGeometry[],
      mat: THREE.Material,
      renderOrder: number,
      castShadow = false
    ) => {
      if (geos.length === 0) return;
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) return;
      const mesh = new THREE.Mesh(merged, mat);
      if (castShadow) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      mesh.renderOrder = renderOrder;
      this.root.add(mesh);
      this.lineDisposables.push(() => merged.dispose());
    };

    addMergedShared(builtTramSleeperGeos, this.materials.roadTramSleeper, 12);
    addMergedShared(builtTramRailGeos, this.materials.roadTramRail, 13);
    addMergedShared(catenaryPoleGeos, this.materials.catenaryPole, 14, true);
    addMergedShared(catenaryArmGeos, this.materials.catenaryArm, 14);
    addMergedShared(trolleyWireGeos, this.materials.trolleyWire, 16);
    addMergedShared(tramWireGeos, this.materials.tramWire, 16);
    freezeStaticSubtree(this.root);
  }

  dispose(): void {
    for (const d of this.lineDisposables) d();
    this.lineDisposables = [];
    this.lineMeshEntries.clear();
    this.linePickEntries = [];
    this.root.clear();
  }
}
