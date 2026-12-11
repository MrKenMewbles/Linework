import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { NormalizedTileData, Vec2 } from '../../core/types/map';
import { freezeStaticSubtree } from '../sceneUtils';

function appendRibbonStrip(
  pts: Vec2[],
  width: number,
  offset: number,
  elevY: number,
  outPositions: number[],
  outNormals: number[],
  outIndices: number[]
): void {
  if (pts.length < 2) return;
  const halfW = width * 0.5;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.2) continue;
    const rx = -dy / len;
    const ry = dx / len;
    const ox = rx * offset;
    const oy = ry * offset;

    const base = outPositions.length / 3;
    outPositions.push(
      a.x + ox - rx * halfW, elevY, a.y + oy - ry * halfW,
      a.x + ox + rx * halfW, elevY, a.y + oy + ry * halfW,
      b.x + ox + rx * halfW, elevY, b.y + oy + ry * halfW,
      b.x + ox - rx * halfW, elevY, b.y + oy - ry * halfW
    );
    outNormals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    outIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function appendParapetWall(
  pts: Vec2[],
  offset: number,
  baseY: number,
  wallHeight: number,
  thickness: number,
  outGeos: THREE.BufferGeometry[]
): void {
  if (pts.length < 2) return;
  const halfT = thickness * 0.5;
  const pos: number[] = [];
  const norm: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.35) continue;
    const rx = -dy / len;
    const ry = dx / len;
    const ox = rx * offset;
    const oy = ry * offset;
    const topY = baseY + wallHeight;

    // Top cap
    let base = pos.length / 3;
    pos.push(
      a.x + ox - rx * halfT, topY, a.y + oy - ry * halfT,
      a.x + ox + rx * halfT, topY, a.y + oy + ry * halfT,
      b.x + ox + rx * halfT, topY, b.y + oy + ry * halfT,
      b.x + ox - rx * halfT, topY, b.y + oy - ry * halfT
    );
    norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);

    // Outer face
    base = pos.length / 3;
    pos.push(
      a.x + ox + rx * halfT, baseY, a.y + oy + ry * halfT,
      b.x + ox + rx * halfT, baseY, b.y + oy + ry * halfT,
      b.x + ox + rx * halfT, topY, b.y + oy + ry * halfT,
      a.x + ox + rx * halfT, topY, a.y + oy + ry * halfT
    );
    norm.push(rx, 0, ry, rx, 0, ry, rx, 0, ry, rx, 0, ry);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);

    // Inner face
    base = pos.length / 3;
    pos.push(
      b.x + ox - rx * halfT, baseY, b.y + oy - ry * halfT,
      a.x + ox - rx * halfT, baseY, a.y + oy - ry * halfT,
      a.x + ox - rx * halfT, topY, a.y + oy - ry * halfT,
      b.x + ox - rx * halfT, topY, b.y + oy - ry * halfT
    );
    norm.push(-rx, 0, -ry, -rx, 0, -ry, -rx, 0, -ry, -rx, 0, -ry);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  if (pos.length > 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    g.setIndex(idx);
    const nonIdx = g.toNonIndexed();
    g.dispose();
    outGeos.push(nonIdx);
  }
}

/**
 * Builds static low-cost heavy railway tracks (ballast + steel rails) from OSM `class=rail`
 * and architectural side parapets along road bridges (`layer > 0`).
 * At most 3 static draw calls per tile, completely frozen.
 */
export function buildTileRailwaysAndBridgesGroup(tile: NormalizedTileData): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.name = `railways_bridges_${tile.tileKey}`;

  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Heavy railway corridors (ballast bed + dual steel rails)
  const railways = tile.railways ?? [];
  if (railways.length > 0) {
    const ballastPos: number[] = [];
    const ballastNorm: number[] = [];
    const ballastIdx: number[] = [];

    const railPos: number[] = [];
    const railNorm: number[] = [];
    const railIdx: number[] = [];

    for (const rw of railways) {
      const elevY = rw.layer > 0 ? 0.22 + rw.layer * 0.4 : 0.14;
      appendRibbonStrip(rw.points, 3.6, 0, elevY, ballastPos, ballastNorm, ballastIdx);
      appendRibbonStrip(rw.points, 0.22, -0.74, elevY + 0.05, railPos, railNorm, railIdx);
      appendRibbonStrip(rw.points, 0.22, 0.74, elevY + 0.05, railPos, railNorm, railIdx);
    }

    if (ballastPos.length > 0) {
      const bGeo = new THREE.BufferGeometry();
      bGeo.setAttribute('position', new THREE.Float32BufferAttribute(ballastPos, 3));
      bGeo.setAttribute('normal', new THREE.Float32BufferAttribute(ballastNorm, 3));
      bGeo.setIndex(ballastIdx);
      const bMat = new THREE.MeshLambertMaterial({ color: 0x262e3d });
      const bMesh = new THREE.Mesh(bGeo, bMat);
      bMesh.receiveShadow = true;
      bMesh.renderOrder = 1;
      group.add(bMesh);
      disposables.push(bGeo, bMat);
    }

    if (railPos.length > 0) {
      const rGeo = new THREE.BufferGeometry();
      rGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
      rGeo.setAttribute('normal', new THREE.Float32BufferAttribute(railNorm, 3));
      rGeo.setIndex(railIdx);
      const rMat = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
      const rMesh = new THREE.Mesh(rGeo, rMat);
      rMesh.renderOrder = 2;
      group.add(rMesh);
      disposables.push(rGeo, rMat);
    }
  }

  // 2. Bridge side parapets for elevated roads (`layer > 0`)
  const parapetGeos: THREE.BufferGeometry[] = [];
  for (const road of tile.roads) {
    if (road.layer <= 0 || road.points.length < 2) continue;
    const deckY = 0.24 + road.layer * 0.4;
    const halfW = road.widthMeters * 0.5 + 0.35;
    appendParapetWall(road.points, halfW, deckY - 0.15, 1.05, 0.42, parapetGeos);
    appendParapetWall(road.points, -halfW, deckY - 0.15, 1.05, 0.42, parapetGeos);
  }

  if (parapetGeos.length > 0) {
    const merged = mergeGeometries(parapetGeos, false);
    for (const g of parapetGeos) g.dispose();
    if (merged) {
      merged.computeBoundingSphere();
      const pMat = new THREE.MeshLambertMaterial({ color: 0x64748b });
      const pMesh = new THREE.Mesh(merged, pMat);
      pMesh.castShadow = false;
      pMesh.receiveShadow = true;
      pMesh.renderOrder = 3;
      group.add(pMesh);
      disposables.push(merged, pMat);
    }
  }

  freezeStaticSubtree(group);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
