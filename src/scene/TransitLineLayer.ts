import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RoadGraph, TransitLineState, Vec2 } from '../core';
import type { SceneMaterialLibrary } from './materials';
import {
  buildDirectionalChevronGeometry,
  buildDoubleTramRailsGeometry,
  buildFlatTransitRibbonGeometry,
  buildOverheadCatenaryGeometry,
  distancePointToPolylineSq,
  resolveLegEdgeDirections,
} from './builders/buildRoads';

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

    for (const line of list) {
      const allLegs = line.isLoop ? line.legs : [...line.legs, ...line.returnLegs];

      let lineMinX = Infinity;
      let lineMaxX = -Infinity;
      let lineMinY = Infinity;
      let lineMaxY = -Infinity;
      const pickPolylines: LinePickEntry['polylines'] = [];

      for (const leg of allLegs) {
        const steps = resolveLegEdgeDirections(leg, roadGraph);
        for (const step of steps) {
          registerDirectedEdge(step.edgeId, step.forward, line);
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

    const pushLineGeo = (
      lid: string,
      pts: Vec2[],
      ribbonW: number,
      y: number,
      offset: number
    ) => {
      const geo = buildFlatTransitRibbonGeometry(pts, ribbonW, y, offset);
      if (geo) {
        const arr = lineGeos.get(lid) ?? [];
        arr.push(geo);
        lineGeos.set(lid, arr);
      }
      const chevHalfW = Math.max(0.62, ribbonW * 0.35);
      const chevLen = Math.max(1.9, ribbonW * 0.9);
      const chev = buildDirectionalChevronGeometry(
        pts,
        y + 0.032,
        offset,
        chevronSpacing,
        chevHalfW,
        chevLen
      );
      if (chev) {
        const arr = lineChevronGeos.get(lid) ?? [];
        arr.push(chev);
        lineChevronGeos.set(lid, arr);
      }
    };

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
        const backing = buildFlatTransitRibbonGeometry(
          edge.points,
          backingW,
          baseY - 0.03,
          backingCenter
        );
        if (backing) separatorGeos.push(backing);

        for (let s = 0; s < fwdCount; s++) {
          const offset = medianGap * 0.5 + ribbonW * 0.5 + s * pitch;
          pushLineGeo(bucket.forward[s], edge.points, ribbonW, baseY + s * 0.012, offset);
        }

        const revPoints = [...edge.points].reverse();
        for (let s = 0; s < revCount; s++) {
          const offset = medianGap * 0.5 + ribbonW * 0.5 + s * pitch;
          pushLineGeo(
            bucket.reverse[s],
            revPoints,
            ribbonW,
            baseY + 0.018 + s * 0.012,
            offset
          );
        }
      } else {
        const activeIds = fwdCount > 0 ? bucket.forward : bucket.reverse;
        const orientedPts = fwdCount > 0 ? edge.points : [...edge.points].reverse();
        const count = activeIds.length;

        if (count > 1) {
          const totalBundleW = (count - 1) * pitch + ribbonW + 1.0;
          const backing = buildFlatTransitRibbonGeometry(
            orientedPts,
            totalBundleW,
            baseY - 0.03,
            0
          );
          if (backing) separatorGeos.push(backing);
        }

        for (let slot = 0; slot < count; slot++) {
          const offset = count === 1 ? 0 : (slot - (count - 1) * 0.5) * pitch;
          pushLineGeo(activeIds[slot], orientedPts, ribbonW, baseY + slot * 0.012, offset);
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
