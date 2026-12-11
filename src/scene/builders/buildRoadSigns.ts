import * as THREE from 'three';
import type { NormalizedTileData, RoadClass } from '../../core/types/map';
import { freezeStaticSubtree } from '../sceneUtils';

type SignKind = 'stop' | 'yield' | 'oneway';

interface SignPlacement {
  kind: SignKind;
  x: number;
  y: number;
  rotY: number;
}

const ROAD_RANK: Record<RoadClass, number> = {
  motorway: 5,
  primary: 4,
  secondary: 3,
  tertiary: 2,
  minor: 1,
  service: 0,
  pedestrian: 0,
  tram: 0,
};

function createSignTexture(kind: SignKind): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;

  if (kind === 'stop') {
    // Classic red octagon with white rim & crisp STOP lettering
    const r = 56;
    const drawOctagon = (radius: number) => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 8) + (i * Math.PI) / 4;
        const px = cx + Math.cos(a) * radius;
        const py = cy + Math.sin(a) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };
    drawOctagon(r);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    drawOctagon(r - 5);
    ctx.fillStyle = '#DC2626';
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 30px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('STOP', cx, cy + 2);
  } else if (kind === 'yield') {
    // Inverted European Give Way / Yield triangle
    const drawTri = (pad: number) => {
      ctx.beginPath();
      ctx.moveTo(pad, pad + 6);
      ctx.lineTo(size - pad, pad + 6);
      ctx.lineTo(cx, size - pad - 4);
      ctx.closePath();
    };
    ctx.lineJoin = 'round';
    drawTri(8);
    ctx.fillStyle = '#DC2626';
    ctx.fill();
    drawTri(22);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
  } else {
    // Blue European One-Way sign with crisp white forward arrow
    const r = 12;
    ctx.beginPath();
    ctx.roundRect(10, 10, size - 20, size - 20, r);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(15, 15, size - 30, size - 30, r - 3);
    ctx.fillStyle = '#2563EB';
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.moveTo(cx, 28);
    ctx.lineTo(cx + 26, 62);
    ctx.lineTo(cx + 10, 62);
    ctx.lineTo(cx + 10, 98);
    ctx.lineTo(cx - 10, 98);
    ctx.lineTo(cx - 10, 62);
    ctx.lineTo(cx - 26, 62);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedurally places decorative European road signs (STOP, Yield, One-Way) from OSM road hierarchy:
 * - STOP where a minor street meets a primary/secondary arterial
 * - Yield where a tertiary street meets a primary/secondary arterial
 * - One-Way at the entry of one-way streets
 * Rendered with InstancedMeshes and strict close-zoom LOD (cameraDistance <= 340m).
 */
export function buildTileRoadSignsGroup(
  tile: NormalizedTileData,
  isMobile = false
): {
  group: THREE.Group;
  updateForCameraDistance: (cameraDistance: number) => void;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.name = `road_signs_${tile.tileKey}`;

  const disposables: Array<{ dispose: () => void }> = [];
  const maxSigns = isMobile ? 36 : 75;

  // 1. Track highest road class rank at every ground-level road junction bucket (~4m grid)
  const junctionMaxRank = new Map<string, number>();
  const bucketKey = (x: number, y: number) => `${Math.round(x / 4)}_${Math.round(y / 4)}`;

  for (const r of tile.roads) {
    if (r.layer !== 0 || r.points.length < 2) continue;
    const rank = ROAD_RANK[r.roadClass] ?? 0;
    if (rank <= 0) continue;
    for (const pt of [r.points[0], r.points[r.points.length - 1]]) {
      const k = bucketKey(pt.x, pt.y);
      const prev = junctionMaxRank.get(k) ?? 0;
      if (rank > prev) junctionMaxRank.set(k, rank);
    }
  }

  const placements: SignPlacement[] = [];
  const tooClose = (x: number, y: number) =>
    placements.some((p) => (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y) < 196); // min 14m spacing

  const tryAddSignAtApproach = (
    kind: SignKind,
    pPrev: { x: number; y: number },
    pEnd: { x: number; y: number },
    roadWidth: number,
    setbackMeters: number
  ) => {
    if (placements.length >= maxSigns) return;
    const dx = pEnd.x - pPrev.x;
    const dy = pEnd.y - pPrev.y;
    const len = Math.hypot(dx, dy);
    if (len < setbackMeters + 2) return;
    const ux = dx / len;
    const uy = dy / len;
    // Right-hand curb normal
    const rx = -uy;
    const ry = ux;
    const sx = pEnd.x - ux * setbackMeters + rx * (roadWidth * 0.5 + 1.05);
    const sy = pEnd.y - uy * setbackMeters + ry * (roadWidth * 0.5 + 1.05);
    if (tooClose(sx, sy)) return;
    // Face oncoming traffic (-ux, -uy)
    const rotY = Math.atan2(-ux, -uy);
    placements.push({ kind, x: sx, y: sy, rotY });
  };

  // 2. Place STOP & Yield signs where minor/tertiary streets feed into primary/secondary arterials
  for (const r of tile.roads) {
    if (placements.length >= maxSigns) break;
    if (r.layer !== 0 || r.points.length < 2) continue;
    const rank = ROAD_RANK[r.roadClass] ?? 0;
    if (rank !== 1 && rank !== 2) continue; // Only minor (1) and tertiary (2) yield to arterials

    const n = r.points.length;
    // End of polyline (if traffic can travel forward)
    if (r.oneWay === 'both' || r.oneWay === 'forward') {
      const endRank = junctionMaxRank.get(bucketKey(r.points[n - 1].x, r.points[n - 1].y)) ?? 0;
      if (endRank >= 3 && endRank > rank) {
        const kind: SignKind = rank === 1 ? 'stop' : 'yield';
        tryAddSignAtApproach(kind, r.points[n - 2], r.points[n - 1], r.widthMeters, 5.5);
      }
    }
    // Start of polyline (if traffic can travel reverse)
    if (r.oneWay === 'both' || r.oneWay === 'reverse') {
      const startRank = junctionMaxRank.get(bucketKey(r.points[0].x, r.points[0].y)) ?? 0;
      if (startRank >= 3 && startRank > rank) {
        const kind: SignKind = rank === 1 ? 'stop' : 'yield';
        tryAddSignAtApproach(kind, r.points[1], r.points[0], r.widthMeters, 5.5);
      }
    }
  }

  // 3. Place One-Way signs near the entrance of one-way streets
  for (const r of tile.roads) {
    if (placements.length >= maxSigns) break;
    if (r.layer !== 0 || r.points.length < 2) continue;
    if (r.oneWay === 'both') continue;
    if (r.roadClass === 'motorway' || r.roadClass === 'service' || r.roadClass === 'tram') continue;

    const p0 = r.oneWay === 'forward' ? r.points[0] : r.points[r.points.length - 1];
    const p1 = r.oneWay === 'forward' ? r.points[1] : r.points[r.points.length - 2];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < 14) continue;
    const ux = dx / len;
    const uy = dy / len;
    const rx = -uy;
    const ry = ux;
    const sx = p0.x + ux * 6.5 + rx * (r.widthMeters * 0.5 + 1.0);
    const sy = p0.y + uy * 6.5 + ry * (r.widthMeters * 0.5 + 1.0);
    if (tooClose(sx, sy)) continue;
    placements.push({ kind: 'oneway', x: sx, y: sy, rotY: Math.atan2(-ux, -uy) });
  }

  if (placements.length > 0) {
    const dummy = new THREE.Object3D();

    // Shared steel signposts (1 InstancedMesh for all signs)
    const poleGeo = new THREE.CylinderGeometry(0.055, 0.065, 2.75, 5);
    poleGeo.translate(0, 1.375, 0);
    const poleMat = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
    const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, placements.length);
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      dummy.position.set(p.x, 0.05, p.y);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      poleMesh.setMatrixAt(i, dummy.matrix);
    }
    poleMesh.instanceMatrix.needsUpdate = true;
    group.add(poleMesh);
    disposables.push(poleGeo, poleMat);

    // Shared grey metallic backplates (1 InstancedMesh)
    const plateGeo = new THREE.PlaneGeometry(1.05, 1.05);
    plateGeo.translate(0, 2.85, 0.06);
    const backGeo = new THREE.PlaneGeometry(0.92, 0.92);
    backGeo.translate(0, 2.85, 0.04);
    const backMat = new THREE.MeshLambertMaterial({ color: 0x64748b, side: THREE.BackSide });
    const backMesh = new THREE.InstancedMesh(backGeo, backMat, placements.length);
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      dummy.position.set(p.x, 0.05, p.y);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      backMesh.setMatrixAt(i, dummy.matrix);
    }
    backMesh.instanceMatrix.needsUpdate = true;
    group.add(backMesh);
    disposables.push(plateGeo, backGeo, backMat);

    // Front sign faces grouped by SignKind (up to 3 InstancedMeshes)
    for (const kind of ['stop', 'yield', 'oneway'] as const) {
      const list = placements.filter((p) => p.kind === kind);
      if (list.length === 0) continue;
      const tex = createSignTexture(kind);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.2,
        side: THREE.FrontSide,
      });
      const mesh = new THREE.InstancedMesh(plateGeo, mat, list.length);
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        dummy.position.set(p.x, 0.05, p.y);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      group.add(mesh);
      disposables.push(tex, mat);
    }
  }

  freezeStaticSubtree(group);

  let lastVisible = false;
  group.visible = false;

  return {
    group,
    updateForCameraDistance: (cameraDistance: number) => {
      const show = placements.length > 0 && cameraDistance <= 340;
      if (show !== lastVisible) {
        group.visible = show;
        lastVisible = show;
      }
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
