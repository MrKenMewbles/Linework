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
import { freezeStaticSubtree, refreshObjectMatrix } from './sceneUtils';

interface NeighborRenderEntry {
  tileKey: TileKey;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  dispose: () => void;
}

interface AnimatedDesireArc {
  curve: THREE.QuadraticBezierCurve3;
  tubeGeo: THREE.TubeGeometry;
  totalIndexCount: number;
  flowTexture: THREE.CanvasTexture;
  flowSpeed: number;
  delaySec: number;
  disc: THREE.Mesh;
  discBaseOpacity: number;
  riders: Array<{
    sprite: THREE.Sprite;
    mat: THREE.SpriteMaterial;
    phaseOffset: number;
    speed: number;
    baseSize: number;
  }>;
}

function drawPassengerSilhouette(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  color = '#F8FAFC'
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;

  // Head
  ctx.beginPath();
  ctx.arc(0, -7.5, 4.2, 0, Math.PI * 2);
  ctx.fill();

  // Torso / shoulders
  ctx.beginPath();
  ctx.moveTo(-7.2, 9.5);
  ctx.quadraticCurveTo(-7.2, -1.2, 0, -1.2);
  ctx.quadraticCurveTo(7.2, -1.2, 7.2, 9.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function createArcFlowTexture(accentRgb: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 32);

  // Soft translucent base body so the full arc silhouette is always legible
  ctx.fillStyle = `rgba(${accentRgb}, 0.28)`;
  ctx.fillRect(0, 0, 256, 32);

  // Two travelling glowing pulses per repeat with soft trailing tails
  for (const startX of [16, 144]) {
    const grad = ctx.createLinearGradient(startX, 0, startX + 96, 0);
    grad.addColorStop(0.0, `rgba(${accentRgb}, 0.0)`);
    grad.addColorStop(0.55, `rgba(${accentRgb}, 0.72)`);
    grad.addColorStop(0.84, 'rgba(255, 255, 255, 0.98)');
    grad.addColorStop(1.0, `rgba(${accentRgb}, 0.0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(startX, 0, 96, 32);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createPassengerBadgeTexture(
  borderHex: string,
  bgHex: string,
  pair: boolean
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 96, 96);

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.arc(48, 48, 34, 0, Math.PI * 2);
  ctx.fillStyle = bgHex;
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = 5;
  ctx.strokeStyle = borderHex;
  ctx.beginPath();
  ctx.arc(48, 48, 34, 0, Math.PI * 2);
  ctx.stroke();

  if (pair) {
    drawPassengerSilhouette(ctx, 39, 49, 1.35, 'rgba(248, 250, 252, 0.85)');
    drawPassengerSilhouette(ctx, 56, 51, 1.5, '#FFFFFF');
  } else {
    drawPassengerSilhouette(ctx, 48, 50, 1.65, '#FFFFFF');
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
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

  private desireCatchmentGroup = new THREE.Group();
  private desireArcsGroup = new THREE.Group();
  private desireArcsVisible = false;
  private animatedDesireArcs: AnimatedDesireArc[] = [];
  private desireAnimElapsedSec = 0;
  private passengerBadgeTexCache = new Map<string, THREE.CanvasTexture>();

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
  private readonly tmpPt = new THREE.Vector3();

  constructor() {
    this.heatmapRoot.visible = false;
    this.candidatesRoot.visible = false;
    this.desireLinesRoot.add(this.desireCatchmentGroup, this.desireArcsGroup);
    this.desireArcsGroup.visible = this.desireArcsVisible;
    freezeStaticSubtree(this.heatmapRoot);
    freezeStaticSubtree(this.neighborsRoot);
    freezeStaticSubtree(this.eventsRoot);
    freezeStaticSubtree(this.candidatesRoot);
    freezeStaticSubtree(this.desireLinesRoot);
  }

  forceRebuildOverlay(): void {
    this.lastOverlaySignature = '';
  }

  setHeatmapVisible(visible: boolean): void {
    this.heatmapRoot.visible = visible;
  }

  setCandidatesVisible(visible: boolean): void {
    this.candidatesRoot.visible = visible;
  }

  setDesireArcsVisible(visible: boolean): void {
    this.desireArcsVisible = visible;
    this.desireArcsGroup.visible = visible;
  }

  private getPassengerBadgeTexture(
    key: string,
    borderHex: string,
    bgHex: string,
    pair: boolean
  ): THREE.CanvasTexture {
    let tex = this.passengerBadgeTexCache.get(key);
    if (!tex) {
      tex = createPassengerBadgeTexture(borderHex, bgHex, pair);
      this.passengerBadgeTexCache.set(key, tex);
    }
    return tex;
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
    freezeStaticSubtree(this.candidatesRoot);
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
    freezeStaticSubtree(this.heatmapRoot);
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
    this.animatedDesireArcs = [];
    this.desireAnimElapsedSec = 0;
    this.desireCatchmentGroup.clear();
    this.desireArcsGroup.clear();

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
    this.desireCatchmentGroup.add(catchRing);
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
    this.desireCatchmentGroup.add(catchFill);
    this.desireDisposables.push(() => {
      catchFillGeo.dispose();
      catchFillMat.dispose();
    });

    targets.forEach((t, idx) => {
      const dist = Math.hypot(t.x - origin.x, t.y - origin.y);
      const midX = (origin.x + t.x) * 0.5;
      const midZ = (origin.y + t.y) * 0.5;
      const apexY = Math.min(120, 24 + dist * 0.15);

      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(origin.x, 4.5, origin.y),
        new THREE.Vector3(midX, apexY, midZ),
        new THREE.Vector3(t.x, 3.5, t.y)
      );

      const radius = 0.7 + t.intensity * 1.35;
      const tubeGeo = new THREE.TubeGeometry(curve, 28, radius, 8, false);
      const totalIndexCount = tubeGeo.index ? tubeGeo.index.count : tubeGeo.attributes.position.count;
      tubeGeo.setDrawRange(0, 0);

      const isHigh = !t.served && t.intensity > 0.65;
      const colorHex = t.served ? 0x34d399 : isHigh ? 0xf43f5e : 0xf59e0b;
      const accentRgb = t.served ? '52, 211, 153' : isHigh ? '244, 63, 94' : '245, 158, 11';
      const borderCss = t.served ? '#34d399' : isHigh ? '#fb7185' : '#fbbf24';
      const bgCss = t.served ? '#064e3b' : isHigh ? '#881337' : '#78350f';
      const badgeKey = `${t.served ? 'served' : isHigh ? 'high' : 'med'}_${t.intensity >= 0.58 ? '2' : '1'}`;

      const flowTexture = createArcFlowTexture(accentRgb);
      flowTexture.repeat.set(Math.max(1.5, Math.min(4.2, dist / 145)), 1);

      const tubeMat = new THREE.MeshBasicMaterial({
        map: flowTexture,
        transparent: true,
        opacity: t.served ? 0.65 : 0.94,
        depthWrite: false,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      tubeMesh.renderOrder = 23;
      this.desireArcsGroup.add(tubeMesh);

      const discGeo = new THREE.RingGeometry(4.5, 7.5 + t.intensity * 5.5, 24);
      discGeo.rotateX(-Math.PI / 2);
      const discBaseOpacity = t.served ? 0.52 : 0.88;
      const discMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: discBaseOpacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.set(t.x, 1.4, t.y);
      disc.renderOrder = 23;
      this.desireArcsGroup.add(disc);

      // Animated passenger icon badges riding along the 3D arc from origin stop -> destination
      const badgeTex = this.getPassengerBadgeTexture(
        badgeKey,
        borderCss,
        bgCss,
        t.intensity >= 0.58
      );
      const riderCount = t.intensity >= 0.55 && dist > 160 ? 2 : 1;
      const baseSize = t.served ? 9.5 : 10.5 + t.intensity * 3.0;
      const travelSpeed = THREE.MathUtils.clamp(0.42 - dist * 0.00022, 0.22, 0.44);
      const riders: AnimatedDesireArc['riders'] = [];

      for (let r = 0; r < riderCount; r++) {
        const riderMat = new THREE.SpriteMaterial({
          map: badgeTex,
          transparent: true,
          alphaTest: 0.1,
          opacity: 0,
          depthTest: false,
          depthWrite: false,
        });
        const riderSprite = new THREE.Sprite(riderMat);
        riderSprite.position.copy(curve.getPointAt(0.05));
        riderSprite.scale.set(baseSize, baseSize, 1);
        riderSprite.renderOrder = 26;
        this.desireArcsGroup.add(riderSprite);
        riders.push({
          sprite: riderSprite,
          mat: riderMat,
          phaseOffset: (r / riderCount + idx * 0.19) % 1,
          speed: travelSpeed,
          baseSize,
        });
        this.desireDisposables.push(() => {
          riderMat.dispose();
        });
      }

      this.animatedDesireArcs.push({
        curve,
        tubeGeo,
        totalIndexCount,
        flowTexture,
        flowSpeed: 0.72 + t.intensity * 0.48,
        delaySec: Math.min(0.24, idx * 0.032),
        disc,
        discBaseOpacity,
        riders,
      });

      this.desireDisposables.push(() => {
        tubeGeo.dispose();
        tubeMat.dispose();
        flowTexture.dispose();
        discGeo.dispose();
        discMat.dispose();
      });

      if (t.label && !t.served && t.intensity >= 0.45) {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 52;
        const ctx = canvas.getContext('2d')!;
        const txt = t.label.length > 19 ? `${t.label.slice(0, 18)}…` : t.label;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
        ctx.strokeStyle = isHigh ? '#f43f5e' : '#f59e0b';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(4, 4, 312, 44, 12);
        ctx.fill();
        ctx.stroke();

        // Small passenger glyph on the left of the label so meaning is immediately clear
        drawPassengerSilhouette(ctx, 26, 27, 1.05, borderCss);

        ctx.font = '700 20px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(`→ ${txt}`, 44, 27);

        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        const spMat = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          alphaTest: 0.1,
          depthTest: false,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(spMat);
        sp.position.set(t.x, 22, t.y);
        sp.scale.set(37, 6.0, 1);
        sp.renderOrder = 25;
        this.desireArcsGroup.add(sp);
        this.desireDisposables.push(() => {
          tex.dispose();
          spMat.dispose();
        });
      }
    });

    freezeStaticSubtree(this.desireLinesRoot);
    this.desireArcsGroup.visible = this.desireArcsVisible;
  }

  update(dt: number, elapsedSec: number, cameraDistance: number): void {
    if (!this.desireArcsVisible || this.animatedDesireArcs.length === 0) return;

    this.desireAnimElapsedSec += dt;
    const camScale = THREE.MathUtils.clamp(cameraDistance / 340, 0.72, 1.85);
    const pt = this.tmpPt;

    for (let i = 0; i < this.animatedDesireArcs.length; i++) {
      const arc = this.animatedDesireArcs[i];
      const localAge = Math.max(0, this.desireAnimElapsedSec - arc.delaySec);
      const rawGrow = Math.min(1, localAge / 0.34);
      const grow = 1 - Math.pow(1 - rawGrow, 3);

      const drawCount = Math.floor((arc.totalIndexCount * grow) / 3) * 3;
      arc.tubeGeo.setDrawRange(0, drawCount);

      // Scroll luminous flow dashes along the tube from stop -> destination
      arc.flowTexture.offset.x = (arc.flowTexture.offset.x - dt * arc.flowSpeed) % 1;

      // Subtle breathing pulse on destination ring
      const pulse = 1 + 0.12 * Math.sin(elapsedSec * 3.8 + i * 0.9);
      arc.disc.scale.setScalar(pulse * Math.max(0.2, grow));
      refreshObjectMatrix(arc.disc);
      (arc.disc.material as THREE.MeshBasicMaterial).opacity = arc.discBaseOpacity * grow;

      // Move passenger badges smoothly along the 3D Bezier curve
      for (const r of arc.riders) {
        const u = (this.desireAnimElapsedSec * r.speed + r.phaseOffset) % 1;
        if (u > grow) {
          r.mat.opacity = 0;
          continue;
        }
        arc.curve.getPointAt(u, pt);
        r.sprite.position.set(pt.x, pt.y + 2.4 * camScale, pt.z);
        const fadeIn = Math.min(1, u / 0.14);
        const fadeOut = Math.min(1, (1 - u) / 0.16);
        const alpha = fadeIn * fadeOut * grow;
        r.mat.opacity = alpha;
        const s = r.baseSize * camScale * (0.85 + 0.15 * Math.sin(u * Math.PI));
        r.sprite.scale.set(s, s, 1);
        refreshObjectMatrix(r.sprite);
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

      const tmpBoxGeo = new THREE.BoxGeometry(w - 12, 0.4, h - 12);
      const edgesGeo = new THREE.EdgesGeometry(tmpBoxGeo);
      tmpBoxGeo.dispose();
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
        alphaTest: 0.1,
        depthTest: false,
        depthWrite: false,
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
    freezeStaticSubtree(this.neighborsRoot);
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
    freezeStaticSubtree(this.eventsRoot);
  }

  dispose(): void {
    for (const n of this.neighborEntries.values()) n.dispose();
    this.neighborEntries.clear();
    for (const d of this.desireDisposables) d();
    this.desireDisposables = [];
    this.animatedDesireArcs = [];
    for (const tex of this.passengerBadgeTexCache.values()) tex.dispose();
    this.passengerBadgeTexCache.clear();
    for (const d of this.eventsDisposables) d();
    this.eventsDisposables = [];
    for (const d of this.candidateDisposables) d();
    this.candidateDisposables = [];
    this.heatmapHandle?.dispose();
    this.heatmapHandle = null;
  }
}
