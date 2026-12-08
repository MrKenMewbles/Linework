import * as THREE from 'three';
import {
  STOP_CATCHMENT_RADIUS_M,
  getTrafficTimeBucket,
  type ActiveCityEvent,
  type DemandCellAnalytics,
  type OverlayMapMode,
  type RoadGraph,
  type StopDesireTarget,
  type TileKey,
  type UnlockableNeighborTile,
} from '../core';
import {
  buildOrganicOverlayHeatmap,
  buildTrafficOverlayGroup,
  type OverlayMeshHandle,
} from './builders/buildHeatmapOverlay';

interface NeighborRenderEntry {
  tileKey: TileKey;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  dispose: () => void;
}

/**
 * Manages auxiliary world-space overlays: organic heatmap, unlockable neighbor tiles,
 * active city event rings, stop candidate rings, and stop catchment/desire arcs.
 */
export class WorldOverlaysLayer {
  readonly heatmapRoot = new THREE.Group();
  readonly neighborsRoot = new THREE.Group();
  readonly eventsRoot = new THREE.Group();
  readonly candidatesRoot = new THREE.Group();
  readonly desireLinesRoot = new THREE.Group();

  private neighborEntries = new Map<TileKey, NeighborRenderEntry>();
  private heatmapHandle: OverlayMeshHandle | null = null;
  private desireDisposables: Array<() => void> = [];
  private eventsDisposables: Array<() => void> = [];
  private candidateDisposables: Array<() => void> = [];

  private lastEventsSignature = '';
  private lastNeighborsSignature = '';
  private lastDesireSignature = '';
  private lastCandidateCount = -1;
  private lastOverlaySignature = '';

  constructor() {
    this.heatmapRoot.visible = false;
    this.candidatesRoot.visible = false;
  }

  setHeatmapVisible(visible: boolean): void {
    this.heatmapRoot.visible = visible;
  }

  setCandidatesVisible(visible: boolean): void {
    this.candidatesRoot.visible = visible;
  }

  rebuildStopCandidates(roadGraph: RoadGraph): void {
    if (roadGraph.stopCandidateIds.length === this.lastCandidateCount) return;
    this.lastCandidateCount = roadGraph.stopCandidateIds.length;

    for (const d of this.candidateDisposables) d();
    this.candidateDisposables = [];
    this.candidatesRoot.clear();

    const ids = roadGraph.stopCandidateIds;
    if (ids.length === 0) return;

    const ringGeo = new THREE.RingGeometry(3.8, 5.2, 14);
    ringGeo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const inst = new THREE.InstancedMesh(ringGeo, mat, ids.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < ids.length; i++) {
      const n = roadGraph.nodes[ids[i]];
      if (!n) continue;
      dummy.position.set(n.x, 0.35, n.y);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.candidatesRoot.add(inst);
    this.candidateDisposables.push(() => {
      ringGeo.dispose();
      mat.dispose();
    });
  }

  rebuildOverlayMap(
    analytics: DemandCellAnalytics[],
    mode: OverlayMapMode,
    roadGraph: RoadGraph | null,
    maxAnisotropy: number,
    visible: boolean,
    simTimeSec = 27_000,
    isMobile = false
  ): void {
    let sig: string;
    if (mode === 'traffic') {
      let edgeCount = 0;
      let busLaneCount = 0;
      if (roadGraph) {
        const edges = Object.values(roadGraph.edges);
        edgeCount = edges.length;
        for (const e of edges) {
          if (e.busLane) busLaneCount += 1;
        }
      }
      const bucket = getTrafficTimeBucket(simTimeSec);
      sig = `traffic:${bucket}:${edgeCount}:${busLaneCount}`;
    } else {
      let hash = 2166136261 >>> 0;
      for (let i = 0; i < analytics.length; i++) {
        const a = analytics[i];
        const covCode =
          a.coverageStatus === 'served' ? 2 : a.coverageStatus === 'unserved_stop' ? 1 : 0;
        const v1 = Math.round(a.potentialScore * 10);
        const v2 = Math.round(a.accessibilityPct * 2);
        const v3 = Math.round(a.totalWeight * 10);
        hash ^= (v1 & 0xffff) ^ ((covCode & 0x3) << 16) ^ ((v2 & 0x3ff) << 18);
        hash = Math.imul(hash, 16777619) >>> 0;
        hash ^= v3 & 0xffff;
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      sig = `${mode}:${isMobile ? 'm' : 'd'}:${analytics.length}:${hash.toString(16)}`;
    }
    if (sig === this.lastOverlaySignature) return;
    this.lastOverlaySignature = sig;

    if (this.heatmapHandle) {
      this.heatmapRoot.remove(this.heatmapHandle.group);
      this.heatmapHandle.dispose();
      this.heatmapHandle = null;
    }
    if (mode === 'none') return;

    if (mode === 'traffic') {
      if (!roadGraph) return;
      this.heatmapHandle = buildTrafficOverlayGroup(roadGraph, simTimeSec);
    } else {
      if (analytics.length === 0) return;
      this.heatmapHandle = buildOrganicOverlayHeatmap(
        analytics,
        mode,
        roadGraph,
        maxAnisotropy,
        isMobile
      );
    }
    this.heatmapRoot.add(this.heatmapHandle.group);
    this.heatmapRoot.visible = visible;
  }

  setDesirePreview(
    origin: { x: number; y: number } | null,
    targets: StopDesireTarget[]
  ): void {
    const sig = origin
      ? `${Math.round(origin.x)}_${Math.round(origin.y)}:${targets
          .map((t) => `${t.cellId}:${t.served ? 1 : 0}`)
          .join(',')}`
      : 'none';
    if (sig === this.lastDesireSignature) return;
    this.lastDesireSignature = sig;

    for (const d of this.desireDisposables) d();
    this.desireDisposables = [];
    this.desireLinesRoot.clear();

    if (!origin) return;

    const catchRingGeo = new THREE.RingGeometry(
      STOP_CATCHMENT_RADIUS_M - 4.5,
      STOP_CATCHMENT_RADIUS_M,
      56
    );
    catchRingGeo.rotateX(-Math.PI / 2);
    const catchRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const catchRing = new THREE.Mesh(catchRingGeo, catchRingMat);
    catchRing.position.set(origin.x, 0.72, origin.y);
    catchRing.renderOrder = 18;
    this.desireLinesRoot.add(catchRing);
    this.desireDisposables.push(() => {
      catchRingGeo.dispose();
      catchRingMat.dispose();
    });

    const catchFillGeo = new THREE.CircleGeometry(STOP_CATCHMENT_RADIUS_M - 4.5, 48);
    catchFillGeo.rotateX(-Math.PI / 2);
    const catchFillMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });
    const catchFill = new THREE.Mesh(catchFillGeo, catchFillMat);
    catchFill.position.set(origin.x, 0.68, origin.y);
    catchFill.renderOrder = 17;
    this.desireLinesRoot.add(catchFill);
    this.desireDisposables.push(() => {
      catchFillGeo.dispose();
      catchFillMat.dispose();
    });

    for (const t of targets) {
      const dist = Math.hypot(t.x - origin.x, t.y - origin.y);
      const midX = (origin.x + t.x) * 0.5;
      const midZ = (origin.y + t.y) * 0.5;
      const apexY = Math.min(115, 22 + dist * 0.14);

      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(origin.x, 4.5, origin.y),
        new THREE.Vector3(midX, apexY, midZ),
        new THREE.Vector3(t.x, 3.5, t.y)
      );

      const radius = 0.65 + t.intensity * 1.35;
      const tubeGeo = new THREE.TubeGeometry(curve, 22, radius, 6, false);
      const colorHex = t.served ? 0x34d399 : t.intensity > 0.65 ? 0xf43f5e : 0xf59e0b;
      const tubeMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: t.served ? 0.42 : 0.78,
        depthWrite: false,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      tubeMesh.renderOrder = 23;
      this.desireLinesRoot.add(tubeMesh);

      const discGeo = new THREE.RingGeometry(4.5, 7.5 + t.intensity * 5.5, 20);
      discGeo.rotateX(-Math.PI / 2);
      const discMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: t.served ? 0.5 : 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.set(t.x, 1.4, t.y);
      disc.renderOrder = 23;
      this.desireLinesRoot.add(disc);

      this.desireDisposables.push(() => {
        tubeGeo.dispose();
        tubeMat.dispose();
        discGeo.dispose();
        discMat.dispose();
      });

      if (t.label && !t.served && t.intensity >= 0.45) {
        const canvas = document.createElement('canvas');
        canvas.width = 280;
        canvas.height = 48;
        const ctx = canvas.getContext('2d')!;
        const txt = t.label.length > 20 ? `${t.label.slice(0, 19)}…` : t.label;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.strokeStyle = t.intensity > 0.65 ? '#f43f5e' : '#f59e0b';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(4, 4, 272, 40, 10);
        ctx.fill();
        ctx.stroke();
        ctx.font = '700 20px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(`→ ${txt}`, 140, 25);

        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        const spMat = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(spMat);
        sp.position.set(t.x, 22, t.y);
        sp.scale.set(34, 5.8, 1);
        sp.renderOrder = 25;
        this.desireLinesRoot.add(sp);
        this.desireDisposables.push(() => {
          tex.dispose();
          spMat.dispose();
        });
      }
    }
  }

  syncNeighbors(neighbors: UnlockableNeighborTile[]): void {
    const sig = neighbors.map((n) => `${n.tileKey}:${n.costCents}`).join('|');
    if (sig === this.lastNeighborsSignature) return;
    this.lastNeighborsSignature = sig;

    for (const entry of this.neighborEntries.values()) {
      this.neighborsRoot.remove(entry.group);
      entry.dispose();
    }
    this.neighborEntries.clear();

    for (const n of neighbors) {
      const { minX, maxX, minY, maxY } = n.boundsMeters;
      const w = maxX - minX;
      const h = maxY - minY;
      const cx = (minX + maxX) * 0.5;
      const cz = (minY + maxY) * 0.5;

      const group = new THREE.Group();

      const planeGeo = new THREE.PlaneGeometry(w - 14, h - 14);
      planeGeo.rotateX(-Math.PI / 2);
      const planeMat = new THREE.MeshBasicMaterial({
        color: 0x1e293b,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      const hitMesh = new THREE.Mesh(planeGeo, planeMat);
      hitMesh.position.set(cx, 0.08, cz);
      hitMesh.userData = { unlockTileKey: n.tileKey, costCents: n.costCents };
      group.add(hitMesh);

      const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(w - 12, 0.4, h - 12));
      const edgesMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.4,
      });
      const border = new THREE.LineSegments(edgesGeo, edgesMat);
      border.position.set(cx, 0.22, cz);
      group.add(border);

      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 72;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'rgba(11, 18, 33, 0.88)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(4, 4, 248, 64, 10);
      ctx.fill();
      ctx.stroke();
      ctx.font = '700 22px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#38BDF8';
      ctx.fillText(`+ Открыть · €${Math.round(n.costCents / 100)}`, 128, 37);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const spMat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
      });
      const sp = new THREE.Sprite(spMat);
      sp.position.set(cx, 12, cz);
      sp.scale.set(95, 27, 1);
      sp.renderOrder = 10;
      group.add(sp);

      this.neighborsRoot.add(group);
      this.neighborEntries.set(n.tileKey, {
        tileKey: n.tileKey,
        group,
        hitMesh,
        dispose: () => {
          planeGeo.dispose();
          planeMat.dispose();
          edgesGeo.dispose();
          edgesMat.dispose();
          tex.dispose();
          spMat.dispose();
        },
      });
    }
  }

  pickNeighborTile(raycaster: THREE.Raycaster): TileKey | null {
    const meshes: THREE.Object3D[] = [];
    for (const e of this.neighborEntries.values()) meshes.push(e.hitMesh);
    if (meshes.length === 0) return null;
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length > 0 && hits[0].object.userData?.unlockTileKey) {
      return hits[0].object.userData.unlockTileKey as TileKey;
    }
    return null;
  }

  syncActiveEvents(events: ActiveCityEvent[]): void {
    const sig = events.map((e) => e.id).join('|');
    if (sig === this.lastEventsSignature) return;
    this.lastEventsSignature = sig;

    for (const d of this.eventsDisposables) d();
    this.eventsDisposables = [];
    this.eventsRoot.clear();

    for (const ev of events) {
      if (ev.type === 'rain') continue;
      const color = ev.type === 'concert' ? 0xf59e0b : 0xef4444;
      const ringGeo = new THREE.RingGeometry(ev.radiusMeters - 6, ev.radiusMeters, 48);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ringGeo, ringMat);
      mesh.position.set(ev.x, 0.55, ev.y);
      this.eventsRoot.add(mesh);
      this.eventsDisposables.push(() => {
        ringGeo.dispose();
        ringMat.dispose();
      });
    }
  }

  dispose(): void {
    for (const n of this.neighborEntries.values()) n.dispose();
    this.neighborEntries.clear();
    for (const d of this.desireDisposables) d();
    this.desireDisposables = [];
    for (const d of this.eventsDisposables) d();
    this.eventsDisposables = [];
    for (const d of this.candidateDisposables) d();
    this.candidateDisposables = [];
    this.heatmapHandle?.dispose();
    this.heatmapHandle = null;
  }
}
