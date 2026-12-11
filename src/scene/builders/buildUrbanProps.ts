import * as THREE from 'three';
import type { NormalizedTileData, Vec2 } from '../../core/types/map';
import { freezeStaticSubtree } from '../sceneUtils';

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function pointInRing(x: number, y: number, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isNearAnyRoad(x: number, y: number, roadBoxes: Array<{ minX: number; maxX: number; minY: number; maxY: number; pts: Vec2[]; halfW: number }>): boolean {
  for (const rb of roadBoxes) {
    if (x < rb.minX || x > rb.maxX || y < rb.minY || y > rb.maxY) continue;
    const threshSq = (rb.halfW + 3.2) * (rb.halfW + 3.2);
    for (let i = 0; i < rb.pts.length - 1; i++) {
      const a = rb.pts[i];
      const b = rb.pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lenSq)) : 0;
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      if ((x - px) * (x - px) + (y - py) * (y - py) <= threshSq) return true;
    }
  }
  return false;
}

/**
 * Builds instanced low-poly urban micro-props driven by existing OSM tile data:
 * - Stylized trees inside `park` / `forest` polygons (1 InstancedMesh per tile, LOD <= 760m)
 * - Street lamps along `primary` / `secondary` roads (2 InstancedMeshes per tile, LOD <= 420m)
 */
export function buildTileUrbanPropsGroup(
  tile: NormalizedTileData,
  isMobile = false
): {
  group: THREE.Group;
  updateForCameraDistance: (cameraDistance: number) => void;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.name = `urban_props_${tile.tileKey}`;

  const disposables: Array<{ dispose: () => void }> = [];
  const treesGroup = new THREE.Group();
  const lampsGroup = new THREE.Group();
  group.add(treesGroup);
  group.add(lampsGroup);

  const maxTrees = isMobile ? 75 : 170;
  const maxLamps = isMobile ? 42 : 90;

  // Precompute road bounding boxes to keep park trees off roadways
  const roadBoxes = tile.roads
    .filter((r) => r.layer === 0 && r.points.length >= 2)
    .map((r) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of r.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const pad = r.widthMeters * 0.5 + 4;
      return {
        minX: minX - pad,
        maxX: maxX + pad,
        minY: minY - pad,
        maxY: maxY + pad,
        pts: r.points,
        halfW: r.widthMeters * 0.5,
      };
    });

  // Precompute ground building AABBs to avoid placing trees inside park pavilions
  const bldgBoxes = tile.buildings
    .filter((b) => !b.minHeightMeters || b.minHeightMeters <= 0.5)
    .map((b) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of b.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { minX: minX - 2, maxX: maxX + 2, minY: minY - 2, maxY: maxY + 2 };
    });

  // 1. Stylized low-poly trees scattered deterministically inside park & forest polygons
  const treeSpots: Array<{ x: number; y: number; scale: number; tint: number }> = [];
  const greenPolys = tile.landcover.filter((p) => p.kind === 'park' || p.kind === 'forest');

  for (const poly of greenPolys) {
    if (treeSpots.length >= maxTrees) break;
    if (poly.points.length < 3) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of poly.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const step = poly.kind === 'forest' ? 18 : 26;
    for (let gx = Math.floor(minX / step) * step; gx <= maxX; gx += step) {
      for (let gy = Math.floor(minY / step) * step; gy <= maxY; gy += step) {
        if (treeSpots.length >= maxTrees) break;
        const jx = gx + (hash2D(gx, gy) - 0.5) * step * 0.75;
        const jy = gy + (hash2D(gy + 19.3, gx - 7.1) - 0.5) * step * 0.75;
        if (!pointInRing(jx, jy, poly.points)) continue;
        if (poly.holes?.some((h) => pointInRing(jx, jy, h))) continue;
        if (isNearAnyRoad(jx, jy, roadBoxes)) continue;
        let insideBldg = false;
        for (const bb of bldgBoxes) {
          if (jx >= bb.minX && jx <= bb.maxX && jy >= bb.minY && jy <= bb.maxY) {
            insideBldg = true;
            break;
          }
        }
        if (insideBldg) continue;

        const scale = 0.75 + hash2D(jx * 0.3, jy * 0.3) * 0.55;
        const tint = poly.kind === 'forest' ? 0x1d4d3e : 0x26634b;
        treeSpots.push({ x: jx, y: jy, scale, tint });
      }
    }
  }

  if (treeSpots.length > 0) {
    // Low-poly 6-sided cone canopy (12 tris) + trunk cylinder (12 tris)
    const canopyGeo = new THREE.ConeGeometry(2.1, 5.4, 6);
    canopyGeo.translate(0, 4.4, 0);
    const canopyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const canopyMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, treeSpots.length);

    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 2.2, 5);
    trunkGeo.translate(0, 1.1, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x4b3b30 });
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (let i = 0; i < treeSpots.length; i++) {
      const t = treeSpots[i];
      dummy.position.set(t.x, 0.05, t.y);
      dummy.rotation.set(0, hash2D(t.x, t.y) * Math.PI * 2, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      canopyMesh.setMatrixAt(i, dummy.matrix);
      trunkMesh.setMatrixAt(i, dummy.matrix);
      color.setHex(t.tint);
      canopyMesh.setColorAt(i, color);
    }
    canopyMesh.instanceMatrix.needsUpdate = true;
    if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
    trunkMesh.instanceMatrix.needsUpdate = true;

    canopyMesh.castShadow = false;
    canopyMesh.receiveShadow = true;
    treesGroup.add(trunkMesh, canopyMesh);
    disposables.push(canopyGeo, canopyMat, trunkGeo, trunkMat);
  }

  // 2. Street lamps along major avenues (primary / secondary)
  const lampSpots: Array<{ x: number; y: number }> = [];
  const lampSpacing = 44;
  for (const road of tile.roads) {
    if (lampSpots.length >= maxLamps) break;
    if (road.layer !== 0) continue;
    if (road.roadClass !== 'primary' && road.roadClass !== 'secondary') continue;
    let acc = 14;
    for (let i = 0; i < road.points.length - 1; i++) {
      if (lampSpots.length >= maxLamps) break;
      const a = road.points[i];
      const b = road.points[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1) continue;
      const rx = -dy / segLen;
      const ry = dx / segLen;
      const sideOffset = road.widthMeters * 0.5 + 1.15;

      while (acc <= segLen && lampSpots.length < maxLamps) {
        const t = acc / segLen;
        const side = lampSpots.length % 2 === 0 ? 1 : -1;
        const lx = a.x + dx * t + rx * sideOffset * side;
        const ly = a.y + dy * t + ry * sideOffset * side;
        if (!lampSpots.some((s) => (s.x - lx) * (s.x - lx) + (s.y - ly) * (s.y - ly) < 400)) {
          lampSpots.push({ x: lx, y: ly });
        }
        acc += lampSpacing;
      }
      acc -= segLen;
    }
  }

  if (lampSpots.length > 0) {
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 6.2, 5);
    poleGeo.translate(0, 3.1, 0);
    const poleMat = new THREE.MeshLambertMaterial({ color: 0x64748b });
    const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, lampSpots.length);

    const bulbGeo = new THREE.SphereGeometry(0.38, 6, 5);
    bulbGeo.translate(0, 6.35, 0);
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    const bulbMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, lampSpots.length);

    const dummy = new THREE.Object3D();
    for (let i = 0; i < lampSpots.length; i++) {
      const l = lampSpots[i];
      dummy.position.set(l.x, 0.08, l.y);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      poleMesh.setMatrixAt(i, dummy.matrix);
      bulbMesh.setMatrixAt(i, dummy.matrix);
    }
    poleMesh.instanceMatrix.needsUpdate = true;
    bulbMesh.instanceMatrix.needsUpdate = true;

    lampsGroup.add(poleMesh, bulbMesh);
    disposables.push(poleGeo, poleMat, bulbGeo, bulbMat);
  }

  freezeStaticSubtree(group);

  let lastTreesVis = true;
  let lastLampsVis = true;

  return {
    group,
    updateForCameraDistance: (cameraDistance: number) => {
      const showTrees = cameraDistance <= 760;
      const showLamps = cameraDistance <= 420;
      if (showTrees !== lastTreesVis) {
        treesGroup.visible = showTrees;
        lastTreesVis = showTrees;
      }
      if (showLamps !== lastLampsVis) {
        lampsGroup.visible = showLamps;
        lastLampsVis = showLamps;
      }
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
