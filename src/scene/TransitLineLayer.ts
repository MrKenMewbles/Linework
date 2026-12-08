import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RoadGraph, TransitLineState, Vec2 } from '../core';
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

/**
 * Samples a single directed edge polyline with localized smoothstep tapers near its
 * start/end when its lateral offset, width, or elevation differs from the neighboring edge.
 */
function sampleDirectedEdgeWithTapers(
  pts: Vec2[],
  slot: RibbonSlot,
  startBoundarySlot: RibbonSlot | null,
  endBoundarySlot: RibbonSlot | null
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

  const startTaperLen = hasStartTaper ? Math.min(4.8, totalLen * 0.38) : 0;
  const endTaperLen = hasEndTaper ? Math.min(4.8, totalLen * 0.38) : 0;

  const extraDists: number[] = [];
  if (startTaperLen > 0.6) {
    extraDists.push(startTaperLen * 0.5, startTaperLen);
  }
  if (endTaperLen > 0.6) {
    extraDists.push(totalLen - endTaperLen, totalLen - endTaperLen * 0.5);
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
    if (hasStartTaper && startBoundarySlot && d < startTaperLen) {
      s = lerpSlot(startBoundarySlot, slot, smoothstep01(d / startTaperLen));
    } else if (hasEndTaper && endBoundarySlot && d > totalLen - endTaperLen) {
      const u = (d - (totalLen - endTaperLen)) / endTaperLen;
      s = lerpSlot(slot, endBoundarySlot, smoothstep01(u));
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
    const prevSlot = i > 0 ? slots[i - 1] : closed ? slots[n - 1] : null;
    const nextSlot = i < n - 1 ? slots[i + 1] : closed ? slots[0] : null;

    const startMid =
      prevSlot && slotsDiffer(prevSlot, currSlot) ? lerpSlot(prevSlot, currSlot, 0.5) : null;
    const endMid =
      nextSlot && slotsDiffer(currSlot, nextSlot) ? lerpSlot(currSlot, nextSlot, 0.5) : null;

    const edgeSamples = sampleDirectedEdgeWithTapers(
      orientedPtsList[i],
      currSlot,
      startMid,
      endMid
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

  constructor(materials: SceneMaterialLibrary) {
    this.materials = materials;
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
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
    const sig =
      `${zoomBand}|` +
      list
        .map(
          (l) =>
            `${l.id}:${l.mode}:${l.color}:${l.isLoop}:${l.isBroken ? 1 : 0}:${l.stopIds.join(',')}:${Math.round(l.totalLengthMeters)}`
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
        const backingW = fwdMax + revMax + 1.0;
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
          const totalBundleW = (count - 1) * pitch + ribbonW + 1.0;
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
        const { railsGeo, sleepersGeo } = buildDoubleTramRailsGeometry(edge.points, baseY + 0.11);
        if (railsGeo) builtTramRailGeos.push(railsGeo);
        if (sleepersGeo) builtTramSleeperGeos.push(sleepersGeo);

        const tramCat = buildOverheadCatenaryGeometry(edge.points, baseY, 'tram', {
          roadWidth: edge.widthMeters,
          bidirectional: false,
          poleSpacing: 40,
        });
        if (tramCat.polesGeo) catenaryPoleGeos.push(tramCat.polesGeo);
        if (tramCat.armsGeo) catenaryArmGeos.push(tramCat.armsGeo);
        if (tramCat.wiresGeo) tramWireGeos.push(tramCat.wiresGeo);
      }

      if (trolleyEdgeIds.has(edgeId)) {
        const trolleyCat = buildOverheadCatenaryGeometry(edge.points, baseY, 'trolleybus', {
          roadWidth: edge.widthMeters,
          bidirectional: isBidir && edge.oneWay === 'both',
          poleSpacing: 36,
        });
        if (trolleyCat.polesGeo) catenaryPoleGeos.push(trolleyCat.polesGeo);
        if (trolleyCat.armsGeo) catenaryArmGeos.push(trolleyCat.armsGeo);
        if (trolleyCat.wiresGeo) trolleyWireGeos.push(trolleyCat.wiresGeo);
      }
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
        const ribGeo = buildSmoothRibbonMeshFromSpine(spine, effClosed, !effClosed);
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

      for (const steps of rawSequences) {
        let currentRun: DirectedEdgeStep[] = [];
        for (const step of steps) {
          const key = `${step.edgeId}:${step.forward ? 1 : 0}`;
          if (emittedDirected.has(key)) {
            if (currentRun.length > 0) {
              emitRun(currentRun);
              currentRun = [];
            }
            continue;
          }

          if (
            currentRun.length > 0 &&
            !stepsConnectSmoothly(currentRun[currentRun.length - 1], step, roadGraph)
          ) {
            emitRun(currentRun);
            currentRun = [];
          }

          emittedDirected.add(key);
          currentRun.push(step);
        }
        if (currentRun.length > 0) {
          emitRun(currentRun);
        }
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
        const samples = assembleChainSamples(chain, getBackingSlot, roadGraph, closed);
        const backingGeo = buildSmoothTransitRibbonGeometry(samples, {
          closed,
          roundCaps: !closed,
          filletCorners: true,
        });
        if (backingGeo) separatorGeos.push(backingGeo);
      }
    }

    if (separatorGeos.length > 0) {
      const merged = mergeGeometries(separatorGeos, false);
      for (const g of separatorGeos) g.dispose();
      if (merged) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x090f1d,
          transparent: true,
          opacity: 0.48,
          depthWrite: false,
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
    addMergedShared(trolleyWireGeos, this.materials.trolleyWire, 15);
    addMergedShared(tramWireGeos, this.materials.tramWire, 15);
  }

  dispose(): void {
    for (const d of this.lineDisposables) d();
    this.lineDisposables = [];
    this.lineMeshEntries.clear();
    this.linePickEntries = [];
    this.root.clear();
  }
}
