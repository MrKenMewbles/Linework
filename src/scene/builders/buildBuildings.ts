import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingFootprint, BuildingKind, Vec2 } from '../../core/types/map';
import type { SceneMaterialLibrary } from '../materials';
import { freezeStaticSubtree, simplifyPolyline2D } from '../sceneUtils';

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

/**
 * Generates vertical extruded wall quads for a closed ring.
 * Outer rings use CCW winding (normals facing outward); inner courtyard hole rings use CW winding (normals facing into courtyard).
 */
function appendWallQuads(
  ring: Vec2[],
  height: number,
  positions: number[],
  normals: number[],
  uvs: number[],
  indices: number[]
): void {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 0.15) continue;

    // Right-hand outward normal in XZ plane for CCW-in-(x, -z) / CW-in-(x, z) ring
    const nx = -dz / edgeLen;
    const nz = dx / edgeLen;

    const base = positions.length / 3;
    positions.push(
      a.x, 0.0, a.y,
      b.x, 0.0, b.y,
      b.x, height, b.y,
      a.x, height, a.y
    );
    normals.push(
      nx, 0, nz,
      nx, 0, nz,
      nx, 0, nz,
      nx, 0, nz
    );
    uvs.push(0, 0, edgeLen / 10, 0, edgeLen / 10, height / 10, 0, height / 10);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/**
 * Builds clean, windowless 3D architectural walls & roofs for a building footprint,
 * including full OSM multipolygon inner courtyard `holes` (`shape.holes` + inward-facing courtyard walls).
 */
function buildBuildingParts(
  footprint: BuildingFootprint
): { walls: THREE.BufferGeometry; roof: THREE.BufferGeometry } | null {
  const outer = cleanRing(footprint.points);
  if (outer.length < 3) return null;

  // Ensure outer ring has positive area in (x, -y) shape space => negative signedArea2D in (x, y)
  const outerRing = signedArea2D(outer) > 0 ? [...outer].reverse() : outer;
  if (Math.abs(signedArea2D(outerRing)) < 3.5) return null;

  const height = Math.max(4.5, Math.min(95, footprint.heightMeters || 12));

  // Roof shape in (x, -z) space so rotateX(-PI/2) maps (x, -z, 0) -> (x, 0, z) with upward +Y normal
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

  // Outer perimeter walls
  appendWallQuads(outerRing, height, wallPos, wallNorm, wallUv, wallIdx);

  // Inner courtyard holes (e.g., Humboldt-Universität zu Berlin, European block courtyards)
  if (footprint.holes && footprint.holes.length > 0) {
    for (const rawHole of footprint.holes) {
      const cleanedHole = cleanRing(rawHole);
      if (cleanedHole.length < 3) continue;
      if (Math.abs(signedArea2D(cleanedHole)) < 2.5) continue;

      // Holes must have opposite winding from outerRing (positive area in (x, y) => CW in shape space)
      const holeRing = signedArea2D(cleanedHole) < 0 ? [...cleanedHole].reverse() : cleanedHole;

      const holePath = new THREE.Path();
      holePath.moveTo(holeRing[0].x, -holeRing[0].y);
      for (let i = 1; i < holeRing.length; i++) {
        holePath.lineTo(holeRing[i].x, -holeRing[i].y);
      }
      holePath.closePath();
      shape.holes.push(holePath);

      appendWallQuads(holeRing, height, wallPos, wallNorm, wallUv, wallIdx);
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

  return { walls: wallsGeo, roof: roofGeo };
}

/**
 * Batches all 3D buildings of a single MVT tile by architectural category into separate
 * single-material wall and roof merged BufferGeometries (strictly <= 8 draw calls per tile!).
 */
export function buildTileBuildingsGroup(
  buildings: BuildingFootprint[],
  materials: SceneMaterialLibrary
): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'tile_buildings';

  const wallBuckets: Record<BuildingKind, THREE.BufferGeometry[]> = {
    commercial: [],
    residential: [],
    civic: [],
    generic: [],
  };
  const roofBuckets: Record<BuildingKind, THREE.BufferGeometry[]> = {
    commercial: [],
    residential: [],
    civic: [],
    generic: [],
  };

  for (const b of buildings) {
    const parts = buildBuildingParts(b);
    if (!parts) continue;
    wallBuckets[b.kind].push(parts.walls);
    roofBuckets[b.kind].push(parts.roof);
  }

  const mergedGeos: THREE.BufferGeometry[] = [];
  const kinds: BuildingKind[] = ['commercial', 'residential', 'civic', 'generic'];

  for (const kind of kinds) {
    const walls = wallBuckets[kind];
    if (walls.length > 0) {
      const merged = mergeGeometries(walls, false);
      for (const g of walls) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, materials.buildingFacades[kind]);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        mergedGeos.push(merged);
      }
    }

    const roofs = roofBuckets[kind];
    if (roofs.length > 0) {
      const merged = mergeGeometries(roofs, false);
      for (const g of roofs) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, materials.buildingRoofs[kind]);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        mergedGeos.push(merged);
      }
    }
  }

  freezeStaticSubtree(group);

  return {
    group,
    dispose: () => {
      for (const g of mergedGeos) g.dispose();
    },
  };
}
