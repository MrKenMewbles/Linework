import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingFootprint, BuildingKind, Vec2 } from '../../core/types/map';
import type { SceneMaterialLibrary } from '../materials';
import { freezeStaticSubtree, simplifyPolyline2D } from '../sceneUtils';

const FACADE_HEX: Record<BuildingKind, number> = {
  commercial: 0x3b4d68,
  residential: 0x4b566a,
  civic: 0x615d55,
  generic: 0x425169,
};

const ROOF_HEX: Record<BuildingKind, number> = {
  commercial: 0x4f6688,
  residential: 0x626f86,
  civic: 0x7b776d,
  generic: 0x566985,
};

const _tmpColor = new THREE.Color();

function paintGeometryVertexColor(geo: THREE.BufferGeometry, hex: number): void {
  _tmpColor.setHex(hex);
  const count = geo.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    colors[o] = _tmpColor.r;
    colors[o + 1] = _tmpColor.g;
    colors[o + 2] = _tmpColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function cleanRing(points: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.3) {
      out.push(p);
    }
  }
  if (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 0.35) {
      out.pop();
    }
  }
  if (out.length > 5) {
    return simplifyPolyline2D(out, 0.45, true);
  }
  return out;
}

function signedArea2D(ring: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function appendWallQuads(
  ring: Vec2[],
  baseY: number,
  height: number,
  positions: number[],
  normals: number[],
  uvs: number[],
  indices: number[]
): void {
  const n = ring.length;
  const spanH = Math.max(0.5, height - baseY);
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 0.15) continue;

    const nx = -dz / edgeLen;
    const nz = dx / edgeLen;

    const base = positions.length / 3;
    positions.push(
      a.x, baseY, a.y,
      b.x, baseY, b.y,
      b.x, height, b.y,
      a.x, height, a.y
    );
    normals.push(
      nx, 0, nz,
      nx, 0, nz,
      nx, 0, nz,
      nx, 0, nz
    );
    uvs.push(0, 0, edgeLen / 10, 0, edgeLen / 10, spanH / 10, 0, spanH / 10);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function buildBuildingParts(
  footprint: BuildingFootprint
): { walls: THREE.BufferGeometry; roof: THREE.BufferGeometry } | null {
  const outer = cleanRing(footprint.points);
  if (outer.length < 3) return null;

  const outerRing = signedArea2D(outer) > 0 ? [...outer].reverse() : outer;
  if (Math.abs(signedArea2D(outerRing)) < 3.5) return null;

  const baseY =
    footprint.minHeightMeters !== undefined && Number.isFinite(footprint.minHeightMeters)
      ? Math.max(0, Math.min(85, footprint.minHeightMeters))
      : 0;
  const height = Math.max(baseY + 2.0, Math.min(110, footprint.heightMeters || 12));

  const shape = new THREE.Shape();
  shape.moveTo(outerRing[0].x, -outerRing[0].y);
  for (let i = 1; i < outerRing.length; i++) {
    shape.lineTo(outerRing[i].x, -outerRing[i].y);
  }
  shape.closePath();

  const wallPos: number[] = [];
  const wallNorm: number[] = [];
  const wallUv: number[] = [];
  const wallIdx: number[] = [];

  appendWallQuads(outerRing, baseY, height, wallPos, wallNorm, wallUv, wallIdx);

  if (footprint.holes && footprint.holes.length > 0) {
    for (const rawHole of footprint.holes) {
      const cleanedHole = cleanRing(rawHole);
      if (cleanedHole.length < 3) continue;
      if (Math.abs(signedArea2D(cleanedHole)) < 2.5) continue;

      const holeRing = signedArea2D(cleanedHole) < 0 ? [...cleanedHole].reverse() : cleanedHole;

      const holePath = new THREE.Path();
      holePath.moveTo(holeRing[0].x, -holeRing[0].y);
      for (let i = 1; i < holeRing.length; i++) {
        holePath.lineTo(holeRing[i].x, -holeRing[i].y);
      }
      holePath.closePath();
      shape.holes.push(holePath);

      appendWallQuads(holeRing, baseY, height, wallPos, wallNorm, wallUv, wallIdx);
    }
  }

  let roofGeo: THREE.BufferGeometry;
  try {
    const rawRoof = new THREE.ShapeGeometry(shape);
    rawRoof.rotateX(-Math.PI / 2);
    rawRoof.translate(0, height, 0);
    roofGeo = rawRoof.index ? rawRoof.toNonIndexed() : rawRoof;
    if (roofGeo !== rawRoof) rawRoof.dispose();
    roofGeo.computeVertexNormals();
  } catch {
    return null;
  }

  const rawWalls = new THREE.BufferGeometry();
  rawWalls.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
  rawWalls.setAttribute('normal', new THREE.Float32BufferAttribute(wallNorm, 3));
  rawWalls.setAttribute('uv', new THREE.Float32BufferAttribute(wallUv, 2));
  rawWalls.setIndex(wallIdx);
  const wallsGeo = rawWalls.toNonIndexed();
  rawWalls.dispose();

  paintGeometryVertexColor(wallsGeo, FACADE_HEX[footprint.kind] ?? FACADE_HEX.generic);
  paintGeometryVertexColor(roofGeo, ROOF_HEX[footprint.kind] ?? ROOF_HEX.generic);

  return { walls: wallsGeo, roof: roofGeo };
}

/**
 * Batches ALL 3D buildings (walls + roofs across all 4 categories) of a single MVT tile
 * into ONE vertex-colored BufferGeometry mesh (1 draw call + 1 shadow pass = 2 draw calls total!).
 */
export function buildTileBuildingsGroup(
  buildings: BuildingFootprint[],
  materials: SceneMaterialLibrary
): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'tile_buildings';

  const partsToMerge: THREE.BufferGeometry[] = [];

  for (const b of buildings) {
    const parts = buildBuildingParts(b);
    if (!parts) continue;
    partsToMerge.push(parts.walls, parts.roof);
  }

  let mergedGeo: THREE.BufferGeometry | null = null;
  if (partsToMerge.length > 0) {
    mergedGeo = mergeGeometries(partsToMerge, false);
    for (const g of partsToMerge) g.dispose();
    if (mergedGeo) {
      mergedGeo.computeBoundingSphere();
      const mesh = new THREE.Mesh(mergedGeo, materials.buildingVertexColor);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.renderOrder = -3;
      group.add(mesh);
    }
  }

  freezeStaticSubtree(group);

  return {
    group,
    dispose: () => {
      mergedGeo?.dispose();
    },
  };
}
