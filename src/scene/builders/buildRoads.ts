import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { NormalizedTileData, RoadClass, RoadGraph, Vec2 } from '../../core/types/map';
import type { LineLeg } from '../../core/state';
import {
  BUS_LANE_OFFSET_M,
  TRAM_DOUBLE_TRACK_LANE_OFFSET_M,
} from '../../core/config/transitGeometry';
import {
  OVERHEAD_MESSENGER_WIRE_DY,
  OVERHEAD_WIRE_Y_ABOVE_BASE,
  TROLLEY_WIRE_HALF_SPAN,
} from '../vehicles/parametricParts';
import type { SceneMaterialLibrary } from '../materials';
import { freezeStaticSubtree, simplifyPolyline2D } from '../sceneUtils';

const ROAD_SURFACE_COLORS: Record<RoadClass, THREE.Color> = {
  motorway: new THREE.Color(0x7c98be),
  primary: new THREE.Color(0x6c86ab),
  secondary: new THREE.Color(0x586f90),
  tertiary: new THREE.Color(0x475c7a),
  minor: new THREE.Color(0x3a4c66),
  service: new THREE.Color(0x273245),
  pedestrian: new THREE.Color(0x4f4b42),
  tram: new THREE.Color(0x374359),
};

const ROAD_CLASS_Y: Record<RoadClass, number> = {
  pedestrian: 0.042,
  service: 0.068,
  minor: 0.082,
  tertiary: 0.092,
  secondary: 0.102,
  primary: 0.112,
  tram: 0.118,
  motorway: 0.124,
};

/**
 * Builds a flat miter-clamped ribbon geometry (`<= 2.2 * halfWidth`, bevel fallback on acute bends)
 * at a given Y elevation with optional lateral offset, vertex color, and UV distance along the path.
 */
function buildMiterRibbonGeometry(
  points: Vec2[],
  width: number,
  y: number,
  color?: THREE.Color,
  lateralOffset = 0
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;

  const deduped: Vec2[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(points[i].x - prev.x, points[i].y - prev.y) > 0.25) {
      deduped.push(points[i]);
    }
  }
  if (deduped.length < 2) return null;
  // Gentle micro-segment cleanup preserving exact start/end endpoints (junctions & tile edges)
  const pts = deduped.length > 3 ? simplifyPolyline2D(deduped, 0.55, false) : deduped;
  if (pts.length < 2) return null;

  const halfW = width * 0.5;
  const maxMiter = halfW * 2.15;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  let accumDist = 0;

  for (let i = 0; i < pts.length; i++) {
    const prev = i > 0 ? pts[i - 1] : null;
    const curr = pts[i];
    const next = i < pts.length - 1 ? pts[i + 1] : null;

    if (prev) {
      accumDist += Math.hypot(curr.x - prev.x, curr.y - prev.y);
    }

    let nx = 0;
    let ny = 0;
    let miterLen = halfW;

    if (!prev && next) {
      const dx = next.x - curr.x;
      const dy = next.y - curr.y;
      const len = Math.hypot(dx, dy) || 1;
      nx = -dy / len;
      ny = dx / len;
    } else if (prev && !next) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      nx = -dy / len;
      ny = dx / len;
    } else if (prev && next) {
      const d1x = curr.x - prev.x;
      const d1y = curr.y - prev.y;
      const l1 = Math.hypot(d1x, d1y) || 1;
      const n1x = -d1y / l1;
      const n1y = d1x / l1;

      const d2x = next.x - curr.x;
      const d2y = next.y - curr.y;
      const l2 = Math.hypot(d2x, d2y) || 1;
      const n2x = -d2y / l2;
      const n2y = d2x / l2;

      const bx = n1x + n2x;
      const by = n1y + n2y;
      const bLen = Math.hypot(bx, by);

      if (bLen < 0.25) {
        nx = n1x;
        ny = n1y;
        miterLen = halfW;
      } else {
        nx = bx / bLen;
        ny = by / bLen;
        const dot = nx * n1x + ny * n1y;
        miterLen = Math.min(maxMiter, halfW / Math.max(0.35, dot));
      }
    }

    const cx = curr.x + nx * lateralOffset;
    const cy = curr.y + ny * lateralOffset;
    const lx = cx + nx * miterLen;
    const lz = cy + ny * miterLen;
    const rx = cx - nx * miterLen;
    const rz = cy - ny * miterLen;

    positions.push(lx, y, lz, rx, y, rz);
    normals.push(0, 1, 0, 0, 1, 0);
    uvs.push(accumDist / 12, 0, accumDist / 12, 1);

    if (color) {
      colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
    }

    if (i < pts.length - 1) {
      const base = i * 2;
      indices.push(base, base + 2, base + 1);
      indices.push(base + 1, base + 2, base + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (color) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds crisp double steel tram rails (+ sleepers) along any polyline.
 * Used both for real OSM tram tracks and player-built tram corridors!
 */
export function buildDoubleTramRailsGeometry(
  points: Vec2[],
  y: number,
  gauge = 1.48,
  lateralOffset = 0
): { railsGeo: THREE.BufferGeometry | null; sleepersGeo: THREE.BufferGeometry | null } {
  const halfG = gauge * 0.5;
  const railA = buildMiterRibbonGeometry(points, 0.24, y + 0.025, undefined, lateralOffset + halfG);
  const railB = buildMiterRibbonGeometry(points, 0.24, y + 0.025, undefined, lateralOffset - halfG);

  const railParts: THREE.BufferGeometry[] = [];
  if (railA) railParts.push(railA);
  if (railB) railParts.push(railB);

  let railsGeo: THREE.BufferGeometry | null = null;
  if (railParts.length > 0) {
    railsGeo = mergeGeometries(railParts, false);
    for (const g of railParts) g.dispose();
  }

  // Subtle cross-ties every ~4.5m
  const sleeperPos: number[] = [];
  const sleeperNorm: number[] = [];
  const sleeperIdx: number[] = [];
  const tieHalfW = halfG + 0.35;
  const tieHalfL = 0.22;
  const spacing = 4.5;
  let accum = 0;
  let nextTie = 2.0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 0.4) continue;
    const ux = dx / segLen;
    const uy = dy / segLen;
    const nx = -uy;
    const ny = ux;

    while (accum + segLen >= nextTie) {
      const t = (nextTie - accum) / segLen;
      const cx = a.x + dx * t + nx * lateralOffset;
      const cz = a.y + dy * t + ny * lateralOffset;
      const base = sleeperPos.length / 3;

      const x0 = cx - ux * tieHalfL + nx * tieHalfW;
      const z0 = cz - uy * tieHalfL + ny * tieHalfW;
      const x1 = cx + ux * tieHalfL + nx * tieHalfW;
      const z1 = cz + uy * tieHalfL + ny * tieHalfW;
      const x2 = cx + ux * tieHalfL - nx * tieHalfW;
      const z2 = cz + uy * tieHalfL - ny * tieHalfW;
      const x3 = cx - ux * tieHalfL - nx * tieHalfW;
      const z3 = cz - uy * tieHalfL - ny * tieHalfW;

      sleeperPos.push(
        x0, y + 0.01, z0,
        x1, y + 0.01, z1,
        x2, y + 0.01, z2,
        x3, y + 0.01, z3
      );
      sleeperNorm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
      sleeperIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      nextTie += spacing;
    }
    accum += segLen;
  }

  let sleepersGeo: THREE.BufferGeometry | null = null;
  if (sleeperPos.length > 0) {
    sleepersGeo = new THREE.BufferGeometry();
    sleepersGeo.setAttribute('position', new THREE.Float32BufferAttribute(sleeperPos, 3));
    sleepersGeo.setAttribute('normal', new THREE.Float32BufferAttribute(sleeperNorm, 3));
    sleepersGeo.setIndex(sleeperIdx);
  }

  return { railsGeo, sleepersGeo };
}

/**
 * Appends a crisp painted road-surface chevron arrow (shaft + arrowhead) at (cx, y, cz)
 * pointing along unit direction (dirX, dirZ).
 */
function appendOneWayArrow(
  cx: number,
  cz: number,
  dirX: number,
  dirZ: number,
  y: number,
  scale: number,
  positions: number[],
  indices: number[]
): void {
  const px = -dirZ;
  const pz = dirX;

  const headLen = 2.75 * scale;
  const headHalfW = 1.75 * scale;
  const tailLen = 2.5 * scale;
  const tailHalfW = 0.52 * scale;

  const base = positions.length / 3;

  const tipX = cx + dirX * headLen;
  const tipZ = cz + dirZ * headLen;
  const baseHeadX = cx + dirX * (headLen * 0.05);
  const baseHeadZ = cz + dirZ * (headLen * 0.05);

  const lWingX = baseHeadX + px * headHalfW;
  const lWingZ = baseHeadZ + pz * headHalfW;
  const rWingX = baseHeadX - px * headHalfW;
  const rWingZ = baseHeadZ - pz * headHalfW;

  const backX = cx - dirX * tailLen;
  const backZ = cz - dirZ * tailLen;

  const flX = baseHeadX + px * tailHalfW;
  const flZ = baseHeadZ + pz * tailHalfW;
  const frX = baseHeadX - px * tailHalfW;
  const frZ = baseHeadZ - pz * tailHalfW;
  const brX = backX - px * tailHalfW;
  const brZ = backZ - pz * tailHalfW;
  const blX = backX + px * tailHalfW;
  const blZ = backZ + pz * tailHalfW;

  positions.push(
    tipX, y, tipZ,
    lWingX, y, lWingZ,
    rWingX, y, rWingZ,
    flX, y, flZ,
    frX, y, frZ,
    brX, y, brZ,
    blX, y, blZ
  );

  indices.push(
    base + 0, base + 2, base + 1,
    base + 3, base + 4, base + 5,
    base + 3, base + 5, base + 6
  );
}

/**
 * Samples painted directional arrows every ~38m along a one-way road centerline.
 */
function addOneWayArrowsForPolyline(
  points: Vec2[],
  reverse: boolean,
  y: number,
  roadWidth: number,
  positions: number[],
  indices: number[]
): void {
  const ordered = reverse ? [...points].reverse() : points;
  let totalLen = 0;
  for (let i = 0; i < ordered.length - 1; i++) {
    totalLen += Math.hypot(ordered[i + 1].x - ordered[i].x, ordered[i + 1].y - ordered[i].y);
  }
  if (totalLen < 11) return;

  const spacing = 38;
  const count = Math.max(1, Math.floor(totalLen / spacing));
  const step = totalLen / (count + 1);
  const scale = THREE.MathUtils.clamp(roadWidth / 7.0, 0.78, 1.2);

  let targetDist = step;
  let accum = 0;

  for (let i = 0; i < ordered.length - 1 && targetDist < totalLen - 4; i++) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 0.5) continue;

    while (accum + segLen >= targetDist && targetDist < totalLen - 4) {
      const t = (targetDist - accum) / segLen;
      const cx = a.x + (b.x - a.x) * t;
      const cz = a.y + (b.y - a.y) * t;
      appendOneWayArrow(
        cx,
        cz,
        (b.x - a.x) / segLen,
        (b.y - a.y) / segLen,
        y,
        scale,
        positions,
        indices
      );
      targetDist += step;
    }
    accum += segLen;
  }
}

/**
 * Builds a circular cap at intersections (`degree >= 2`) so road crossings never show sharp notches.
 */
function buildJunctionDiscGeometry(
  x: number,
  z: number,
  radius: number,
  y: number,
  color?: THREE.Color
): THREE.BufferGeometry {
  const segs = 10;
  const positions: number[] = [x, y, z];
  const normals: number[] = [0, 1, 0];
  const uvs: number[] = [0.5, 0.5];
  const colors: number[] = color ? [color.r, color.g, color.b] : [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    positions.push(x + Math.cos(a) * radius, y, z + Math.sin(a) * radius);
    normals.push(0, 1, 0);
    uvs.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
    if (color) colors.push(color.r, color.g, color.b);
    if (i > 0) {
      indices.push(0, i + 1, i);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (color) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds all batched road meshes for a single MVT tile including real OSM tram tracks
 * and crisp one-way arrows rendered cleanly above translucent transit ribbons.
 */
export function buildTileRoadsGroup(
  tile: NormalizedTileData,
  materials: SceneMaterialLibrary,
  ignoreOneWay = false
): { group: THREE.Group; setDetailVisible: (visible: boolean) => void; dispose: () => void } {
  const group = new THREE.Group();
  group.name = `roads_${tile.tileKey}`;
  const disposables: THREE.BufferGeometry[] = [];
  let tramSleeperMesh: THREE.Mesh | null = null;
  let oneWayArrowMesh: THREE.Mesh | null = null;
  let detailVisible = true;

  const footpathGeos: THREE.BufferGeometry[] = [];
  const casingGeos: THREE.BufferGeometry[] = [];
  const surfaceGeos: THREE.BufferGeometry[] = [];
  const bridgeGeos: THREE.BufferGeometry[] = [];
  const tunnelGeos: THREE.BufferGeometry[] = [];
  const tramRailGeos: THREE.BufferGeometry[] = [];
  const tramSleeperGeos: THREE.BufferGeometry[] = [];
  const arrowPositions: number[] = [];
  const arrowIndices: number[] = [];

  const junctionMap = new Map<
    string,
    { x: number; y: number; count: number; maxWidth: number; maxClass: RoadClass }
  >();

  const classRank: Record<RoadClass, number> = {
    pedestrian: 0,
    service: 1,
    minor: 2,
    tertiary: 3,
    tram: 4,
    secondary: 5,
    primary: 6,
    motorway: 7,
  };

  for (const road of tile.roads) {
    if (road.points.length < 2) continue;
    const width = road.widthMeters;

    if (road.layer < 0) {
      const tun = buildMiterRibbonGeometry(road.points, width, 0.03);
      if (tun) tunnelGeos.push(tun);
      continue;
    }

    if (road.roadClass === 'pedestrian') {
      const fp = buildMiterRibbonGeometry(road.points, width, ROAD_CLASS_Y.pedestrian);
      if (fp) footpathGeos.push(fp);
      continue;
    }

    // Real OSM tram tracks: render metallic steel double rails + cross-ties!
    if (road.roadClass === 'tram' || road.tramTrack) {
      const trackY = road.layer > 0 ? 0.16 + road.layer * 0.4 : ROAD_CLASS_Y.tram + 0.04;
      const bed = buildMiterRibbonGeometry(road.points, 2.7, trackY - 0.015, ROAD_SURFACE_COLORS.tram);
      if (bed) surfaceGeos.push(bed);
      const { railsGeo, sleepersGeo } = buildDoubleTramRailsGeometry(road.points, trackY);
      if (railsGeo) tramRailGeos.push(railsGeo);
      if (sleepersGeo) tramSleeperGeos.push(sleepersGeo);
      if (road.roadClass === 'tram') continue;
    }

    if (road.layer > 0) {
      const bridgeY = 0.15 + road.layer * 0.4;
      const casing = buildMiterRibbonGeometry(road.points, width + 1.9, bridgeY - 0.04);
      if (casing) casingGeos.push(casing);
      const deck = buildMiterRibbonGeometry(road.points, width, bridgeY);
      if (deck) bridgeGeos.push(deck);
      if (!ignoreOneWay && road.busAccess && road.oneWay !== 'both') {
        addOneWayArrowsForPolyline(
          road.points,
          road.oneWay === 'reverse',
          bridgeY + 0.045,
          width,
          arrowPositions,
          arrowIndices
        );
      }
      continue;
    }

    const col = ROAD_SURFACE_COLORS[road.roadClass];
    const surfY = ROAD_CLASS_Y[road.roadClass];

    const casingExtra = road.roadClass === 'service' ? 0.6 : 1.8;
    const casing = buildMiterRibbonGeometry(road.points, width + casingExtra, 0.055);
    if (casing) casingGeos.push(casing);

    const surf = buildMiterRibbonGeometry(road.points, width, surfY, col);
    if (surf) surfaceGeos.push(surf);

    if (!ignoreOneWay && road.busAccess && road.oneWay !== 'both') {
      addOneWayArrowsForPolyline(
        road.points,
        road.oneWay === 'reverse',
        surfY + 0.045,
        width,
        arrowPositions,
        arrowIndices
      );
    }

    if (road.busAccess) {
      const endpoints = [road.points[0], road.points[road.points.length - 1]];
      for (const pt of endpoints) {
        const k = `${Math.round(pt.x * 2)}_${Math.round(pt.y * 2)}`;
        const prev = junctionMap.get(k);
        if (!prev) {
          junctionMap.set(k, {
            x: pt.x,
            y: pt.y,
            count: 1,
            maxWidth: width,
            maxClass: road.roadClass,
          });
        } else {
          prev.count += 1;
          if (width > prev.maxWidth) prev.maxWidth = width;
          if (classRank[road.roadClass] > classRank[prev.maxClass]) {
            prev.maxClass = road.roadClass;
          }
        }
      }
    }
  }

  for (const j of junctionMap.values()) {
    if (j.count < 2) continue;
    const col = ROAD_SURFACE_COLORS[j.maxClass];
    const surfY = ROAD_CLASS_Y[j.maxClass];
    casingGeos.push(buildJunctionDiscGeometry(j.x, j.y, j.maxWidth * 0.5 + 0.9, 0.055));
    surfaceGeos.push(buildJunctionDiscGeometry(j.x, j.y, j.maxWidth * 0.5 + 0.05, surfY, col));
  }

  if (tunnelGeos.length > 0) {
    const merged = mergeGeometries(tunnelGeos, false);
    for (const g of tunnelGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadTunnelDashed);
      mesh.renderOrder = 1;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (footpathGeos.length > 0) {
    const merged = mergeGeometries(footpathGeos, false);
    for (const g of footpathGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadFootpath);
      mesh.receiveShadow = true;
      mesh.renderOrder = -2;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (casingGeos.length > 0) {
    const merged = mergeGeometries(casingGeos, false);
    for (const g of casingGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadCasing);
      mesh.receiveShadow = true;
      mesh.renderOrder = -2;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (surfaceGeos.length > 0) {
    const merged = mergeGeometries(surfaceGeos, false);
    for (const g of surfaceGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadSurfaceVertexColor);
      mesh.receiveShadow = true;
      mesh.renderOrder = -2;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (bridgeGeos.length > 0) {
    const merged = mergeGeometries(bridgeGeos, false);
    for (const g of bridgeGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadBridgeSurface);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      mesh.renderOrder = -2;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (tramSleeperGeos.length > 0) {
    const merged = mergeGeometries(tramSleeperGeos, false);
    for (const g of tramSleeperGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadTramSleeper);
      mesh.renderOrder = 3;
      tramSleeperMesh = mesh;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (tramRailGeos.length > 0) {
    const merged = mergeGeometries(tramRailGeos, false);
    for (const g of tramRailGeos) g.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, materials.roadTramRail);
      mesh.renderOrder = 4;
      group.add(mesh);
      disposables.push(merged);
    }
  }

  if (arrowPositions.length > 0) {
    const arrowGeo = new THREE.BufferGeometry();
    arrowGeo.setAttribute('position', new THREE.Float32BufferAttribute(arrowPositions, 3));
    arrowGeo.setIndex(arrowIndices);
    const arrowMesh = new THREE.Mesh(arrowGeo, materials.roadOneWayArrow);
    // Render arrows cleanly ON TOP of translucent transit ribbons so one-way direction is always legible!
    arrowMesh.renderOrder = 15;
    oneWayArrowMesh = arrowMesh;
    group.add(arrowMesh);
    disposables.push(arrowGeo);
  }

  freezeStaticSubtree(group);

  return {
    group,
    setDetailVisible: (visible: boolean) => {
      if (detailVisible === visible) return;
      detailVisible = visible;
      if (tramSleeperMesh) tramSleeperMesh.visible = visible;
      if (oneWayArrowMesh) oneWayArrowMesh.visible = visible;
    },
    dispose: () => {
      for (const g of disposables) g.dispose();
    },
  };
}

export interface SmoothRibbonSample {
  x: number;
  y: number;
  width: number;
  elevY: number;
  offset: number;
}

export interface SmoothRibbonOptions {
  closed?: boolean;
  roundCaps?: boolean;
  startCap?: boolean;
  endCap?: boolean;
  filletCorners?: boolean;
}

function dedupeRibbonSamples(
  samples: SmoothRibbonSample[],
  closed: boolean
): SmoothRibbonSample[] {
  if (samples.length < 2) return [];
  const out: SmoothRibbonSample[] = [samples[0]];
  for (let i = 1; i < samples.length; i++) {
    const prev = out[out.length - 1];
    const curr = samples[i];
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) > 0.22) {
      out.push(curr);
    }
  }
  if (closed && out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) <= 0.22) {
      out.pop();
    }
  }
  return out;
}

/**
 * Replaces sharp interior corners (e.g. 90° T-intersections and faceted roundabout bends)
 * with smooth quadratic Bezier fillets while clamping pullback to <= 42% of each adjacent segment.
 */
function filletRibbonCenterline(
  samples: SmoothRibbonSample[],
  closed: boolean
): SmoothRibbonSample[] {
  const n = samples.length;
  if (n < 3) return samples;

  const out: SmoothRibbonSample[] = [];
  const startIdx = closed ? 0 : 1;
  const endIdx = closed ? n - 1 : n - 2;

  if (!closed) {
    out.push(samples[0]);
  }

  for (let i = startIdx; i <= endIdx; i++) {
    const prev = samples[(i - 1 + n) % n];
    const curr = samples[i];
    const next = samples[(i + 1) % n];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const l1 = Math.hypot(v1x, v1y);
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l2 = Math.hypot(v2x, v2y);

    if (l1 < 0.3 || l2 < 0.3) {
      out.push(curr);
      continue;
    }

    const u1x = v1x / l1;
    const u1y = v1y / l1;
    const u2x = v2x / l2;
    const u2y = v2y / l2;
    const cosTurn = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const turnAngle = Math.acos(cosTurn);

    // Leave near-straight segments and extreme >160° hairpins unfilleted (round-join handles hairpins)
    if (turnAngle < 0.22 || turnAngle > 2.8) {
      out.push(curr);
      continue;
    }

    const tanHalf = Math.tan(turnAngle * 0.5);
    const cross = u1x * u2y - u1y * u2x;
    const turningTowardOffset = cross * curr.offset > 0;
    const maxPullback = Math.min(l1 * 0.42, l2 * 0.42);
    let targetRadius = Math.max(curr.width * 1.25, 4.2);

    if (turningTowardOffset) {
      const absOff = Math.abs(curr.offset);
      const minCenterRadius = absOff + curr.width * 0.65;
      targetRadius = Math.max(targetRadius, absOff + curr.width * 0.75);
      const maxReachableRadius = maxPullback / Math.max(1e-4, tanHalf);
      // If offsetting inward would collapse the inner curve radius, keep a single vertex
      // so the round-join handles the turn cleanly without a cluster of micro-segments.
      if (maxReachableRadius < minCenterRadius) {
        out.push(curr);
        continue;
      }
    }

    const pullback = Math.min(targetRadius * tanHalf, maxPullback);
    if (pullback < 0.45) {
      out.push(curr);
      continue;
    }

    const t1 = pullback / l1;
    const t2 = pullback / l2;
    const inX = curr.x - u1x * pullback;
    const inY = curr.y - u1y * pullback;
    const inW = curr.width + (prev.width - curr.width) * t1;
    const inElev = curr.elevY + (prev.elevY - curr.elevY) * t1;
    const inOff = curr.offset + (prev.offset - curr.offset) * t1;

    const outX = curr.x + u2x * pullback;
    const outY = curr.y + u2y * pullback;
    const outW = curr.width + (next.width - curr.width) * t2;
    const outElev = curr.elevY + (next.elevY - curr.elevY) * t2;
    const outOff = curr.offset + (next.offset - curr.offset) * t2;

    const steps = Math.max(2, Math.min(6, Math.ceil(turnAngle / (Math.PI / 10))));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const mt = 1 - t;
      const bx = mt * mt * inX + 2 * mt * t * curr.x + t * t * outX;
      const by = mt * mt * inY + 2 * mt * t * curr.y + t * t * outY;
      out.push({
        x: bx,
        y: by,
        width: inW + (outW - inW) * t,
        elevY: inElev + (outElev - inElev) * t,
        offset: inOff + (outOff - inOff) * t,
      });
    }
  }

  if (!closed) {
    out.push(samples[n - 1]);
  }

  return dedupeRibbonSamples(out, closed);
}

/**
 * Offsets each centerline sample laterally by `sample.offset` along the miter-scaled
 * right-hand normal, collapsing any tiny inverted inner-turn kinks.
 */
export function computeSmoothRibbonSpine(
  rawSamples: SmoothRibbonSample[],
  options?: SmoothRibbonOptions
): { spine: SmoothRibbonSample[]; closed: boolean } {
  let closed = Boolean(options?.closed);
  let samples = dedupeRibbonSamples(rawSamples, closed);
  if (samples.length < 2) return { spine: [], closed: false };
  if (closed && samples.length < 3) closed = false;

  if (options?.filletCorners !== false && samples.length >= 3) {
    samples = filletRibbonCenterline(samples, closed);
    if (closed && samples.length < 3) closed = false;
  }

  const n = samples.length;
  const shifted: SmoothRibbonSample[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const curr = samples[i];
    if (Math.abs(curr.offset) < 1e-4) {
      shifted[i] = { ...curr };
      continue;
    }

    const prev = i > 0 ? samples[i - 1] : closed ? samples[n - 1] : null;
    const next = i < n - 1 ? samples[i + 1] : closed ? samples[0] : null;

    let nx = 0;
    let ny = 0;
    let scale = 1;

    if (!prev && next) {
      const dx = next.x - curr.x;
      const dy = next.y - curr.y;
      const len = Math.hypot(dx, dy) || 1;
      nx = -dy / len;
      ny = dx / len;
    } else if (prev && !next) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      nx = -dy / len;
      ny = dx / len;
    } else if (prev && next) {
      const d1x = curr.x - prev.x;
      const d1y = curr.y - prev.y;
      const l1 = Math.hypot(d1x, d1y) || 1;
      const n1x = -d1y / l1;
      const n1y = d1x / l1;

      const d2x = next.x - curr.x;
      const d2y = next.y - curr.y;
      const l2 = Math.hypot(d2x, d2y) || 1;
      const n2x = -d2y / l2;
      const n2y = d2x / l2;

      const bx = n1x + n2x;
      const by = n1y + n2y;
      const bLen = Math.hypot(bx, by);
      if (bLen < 0.25) {
        nx = n1x;
        ny = n1y;
        scale = 1;
      } else {
        nx = bx / bLen;
        ny = by / bLen;
        const dot = nx * n1x + ny * n1y;
        scale = Math.min(2.1, 1 / Math.max(0.45, dot));
      }
    }

    shifted[i] = {
      x: curr.x + nx * curr.offset * scale,
      y: curr.y + ny * curr.offset * scale,
      width: curr.width,
      elevY: curr.elevY,
      offset: 0,
    };
  }

  // Multi-pass cleanup of inverted or overly short (< 0.35 * width) segments,
  // including the closing segment for closed loops.
  interface SpinePair {
    orig: SmoothRibbonSample;
    shift: SmoothRibbonSample;
  }
  let pairs: SpinePair[] = new Array(n);
  for (let i = 0; i < n; i++) {
    pairs[i] = { orig: samples[i], shift: shifted[i] };
  }

  const mergePair = (a: SpinePair, b: SpinePair): SpinePair => ({
    orig: {
      x: (a.orig.x + b.orig.x) * 0.5,
      y: (a.orig.y + b.orig.y) * 0.5,
      width: (a.orig.width + b.orig.width) * 0.5,
      elevY: (a.orig.elevY + b.orig.elevY) * 0.5,
      offset: (a.orig.offset + b.orig.offset) * 0.5,
    },
    shift: {
      x: (a.shift.x + b.shift.x) * 0.5,
      y: (a.shift.y + b.shift.y) * 0.5,
      width: (a.shift.width + b.shift.width) * 0.5,
      elevY: (a.shift.elevY + b.shift.elevY) * 0.5,
      offset: 0,
    },
  });

  const minAllowedLen = closed ? 3 : 2;
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const curLen = pairs.length;
    if (curLen <= minAllowedLen) break;

    const nextPairs: SpinePair[] = [];
    let i = 0;
    while (i < pairs.length) {
      const a = pairs[i];
      const hasNext = i + 1 < pairs.length;
      if (!hasNext) {
        nextPairs.push(a);
        break;
      }

      const b = pairs[i + 1];
      const cdx = b.orig.x - a.orig.x;
      const cdy = b.orig.y - a.orig.y;
      const sdx = b.shift.x - a.shift.x;
      const sdy = b.shift.y - a.shift.y;
      const sLen = Math.hypot(sdx, sdy);
      const minSegLen = Math.max(0.22, Math.min(a.shift.width, b.shift.width) * 0.35);
      const isInverted = sdx * cdx + sdy * cdy < 0;
      const isTooShort = sLen < minSegLen;

      if ((isInverted || isTooShort) && nextPairs.length + (pairs.length - i - 1) >= minAllowedLen) {
        changed = true;
        if (!closed && i === 0 && pairs.length > 2) {
          // Preserve exact start endpoint of open ribbons by dropping the adjacent interior sample
          nextPairs.push(a);
          i += 2;
          continue;
        }
        if (!closed && i + 1 === pairs.length - 1 && nextPairs.length > 0) {
          // Preserve exact end endpoint of open ribbons by dropping the adjacent interior sample
          nextPairs.push(b);
          i += 2;
          continue;
        }
        nextPairs.push(mergePair(a, b));
        i += 2;
        continue;
      }

      nextPairs.push(a);
      i += 1;
    }

    // Check closing segment (last -> first) for closed loops
    if (closed && nextPairs.length > 3) {
      const a = nextPairs[nextPairs.length - 1];
      const b = nextPairs[0];
      const cdx = b.orig.x - a.orig.x;
      const cdy = b.orig.y - a.orig.y;
      const sdx = b.shift.x - a.shift.x;
      const sdy = b.shift.y - a.shift.y;
      const sLen = Math.hypot(sdx, sdy);
      const minSegLen = Math.max(0.22, Math.min(a.shift.width, b.shift.width) * 0.35);
      if (sdx * cdx + sdy * cdy < 0 || sLen < minSegLen) {
        nextPairs[0] = mergePair(a, b);
        nextPairs.pop();
        changed = true;
      }
    }

    pairs = nextPairs;
    if (!changed) break;
  }

  const cleaned: SmoothRibbonSample[] = pairs.map((p) => p.shift);
  if (closed && cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) <= 0.22) {
      cleaned.pop();
    }
  }
  if (closed && cleaned.length < 3) closed = false;

  return { spine: cleaned, closed };
}

/**
 * Builds a smooth, non-self-overlapping flat transit ribbon with quadratic corner fillets,
 * exact mitered-inner / rounded-outer corner joins (zero alpha double-blending), and optional round caps.
 */
export function buildSmoothTransitRibbonGeometry(
  rawSamples: SmoothRibbonSample[],
  options?: SmoothRibbonOptions
): THREE.BufferGeometry | null {
  const { spine, closed } = computeSmoothRibbonSpine(rawSamples, options);
  const defaultCaps = options?.roundCaps ?? !closed;
  const startCap = !closed && (options?.startCap ?? defaultCaps);
  const endCap = !closed && (options?.endCap ?? defaultCaps);
  return buildSmoothRibbonMeshFromSpine(spine, closed, startCap, endCap);
}

/**
 * Builds the flat round-join / round-cap ribbon mesh directly from an already-computed offset spine.
 */
export function buildSmoothRibbonMeshFromSpine(
  spine: SmoothRibbonSample[],
  closed: boolean,
  startCap: boolean,
  endCap = startCap
): THREE.BufferGeometry | null {
  const m = spine.length;
  if (m < 2) return null;

  const segCount = closed ? m : m - 1;
  const uxArr = new Float64Array(segCount);
  const uyArr = new Float64Array(segCount);
  const nxArr = new Float64Array(segCount);
  const nyArr = new Float64Array(segCount);
  const lenArr = new Float64Array(segCount);

  for (let s = 0; s < segCount; s++) {
    const a = spine[s];
    const b = spine[(s + 1) % m];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    uxArr[s] = ux;
    uyArr[s] = uy;
    nxArr[s] = -uy;
    nyArr[s] = ux;
    lenArr[s] = len;
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pendingTris: number[] = [];

  const addVert = (x: number, y: number, z: number, u: number, v: number): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    normals.push(0, 1, 0);
    uvs.push(u, v);
    return idx;
  };

  const pushUpwardTri = (a: number, b: number, c: number) => {
    const ax = positions[a * 3];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3];
    const bz = positions[b * 3 + 2];
    const cx = positions[c * 3];
    const cz = positions[c * 3 + 2];
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (crossY > 1e-6) {
      indices.push(a, b, c);
    }
  };

  const inR = new Int32Array(m);
  const inL = new Int32Array(m);
  const outR = new Int32Array(m);
  const outL = new Int32Array(m);

  let accumDist = 0;

  for (let i = 0; i < m; i++) {
    const pt = spine[i];
    if (i > 0) accumDist += lenArr[i - 1];
    const uDist = accumDist / 12;
    const hw = pt.width * 0.5;

    if (!closed && i === 0) {
      const n0x = nxArr[0];
      const n0y = nyArr[0];
      outR[0] = addVert(pt.x + n0x * hw, pt.elevY, pt.y + n0y * hw, uDist, 0);
      outL[0] = addVert(pt.x - n0x * hw, pt.elevY, pt.y - n0y * hw, uDist, 1);

      if (startCap) {
        const centerIdx = addVert(pt.x, pt.elevY, pt.y, uDist, 0.5);
        const capSteps = 6;
        const startA = Math.atan2(n0y, n0x);
        const capIdx: number[] = [outR[0]];
        for (let k = 1; k < capSteps; k++) {
          const a = startA + Math.PI * (k / capSteps);
          capIdx.push(addVert(pt.x + Math.cos(a) * hw, pt.elevY, pt.y + Math.sin(a) * hw, uDist, 0.5));
        }
        capIdx.push(outL[0]);
        for (let k = 0; k < capSteps; k++) {
          pendingTris.push(centerIdx, capIdx[k + 1], capIdx[k]);
        }
      }
      continue;
    }

    if (!closed && i === m - 1) {
      const lastSeg = m - 2;
      const nEx = nxArr[lastSeg];
      const nEy = nyArr[lastSeg];
      inR[i] = addVert(pt.x + nEx * hw, pt.elevY, pt.y + nEy * hw, uDist, 0);
      inL[i] = addVert(pt.x - nEx * hw, pt.elevY, pt.y - nEy * hw, uDist, 1);

      if (endCap) {
        const centerIdx = addVert(pt.x, pt.elevY, pt.y, uDist, 0.5);
        const capSteps = 6;
        const startA = Math.atan2(nEy, nEx);
        const capIdx: number[] = [inR[i]];
        for (let k = 1; k < capSteps; k++) {
          const a = startA - Math.PI * (k / capSteps);
          capIdx.push(addVert(pt.x + Math.cos(a) * hw, pt.elevY, pt.y + Math.sin(a) * hw, uDist, 0.5));
        }
        capIdx.push(inL[i]);
        for (let k = 0; k < capSteps; k++) {
          pendingTris.push(centerIdx, capIdx[k], capIdx[k + 1]);
        }
      }
      continue;
    }

    const prevSeg = (i - 1 + segCount) % segCount;
    const nextSeg = i % segCount;
    const u1x = uxArr[prevSeg];
    const u1y = uyArr[prevSeg];
    const u2x = uxArr[nextSeg];
    const u2y = uyArr[nextSeg];
    const n1x = nxArr[prevSeg];
    const n1y = nyArr[prevSeg];
    const n2x = nxArr[nextSeg];
    const n2y = nyArr[nextSeg];
    const l1 = lenArr[prevSeg];
    const l2 = lenArr[nextSeg];

    const cross = u1x * u2y - u1y * u2x;
    const cosA = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const turnAngle = Math.acos(cosA);

    // Use a clean 2-vertex miter for gentle bends (<= ~25.8°, 1/cos(a/2) <= 1.03)
    // so filleted Bezier steps never emit overlapping round-join fans.
    if (turnAngle < 0.45) {
      const bx = n1x + n2x;
      const by = n1y + n2y;
      const bLen = Math.hypot(bx, by) || 1;
      const nx = bx / bLen;
      const ny = by / bLen;
      const dot = Math.max(0.5, nx * n1x + ny * n1y);
      const ml = hw / dot;
      const rIdx = addVert(pt.x + nx * ml, pt.elevY, pt.y + ny * ml, uDist, 0);
      const lIdx = addVert(pt.x - nx * ml, pt.elevY, pt.y - ny * ml, uDist, 1);
      inR[i] = rIdx;
      outR[i] = rIdx;
      inL[i] = lIdx;
      outL[i] = lIdx;
      continue;
    }

    const isRightTurn = cross > 0;
    const bx = n1x + n2x;
    const by = n1y + n2y;
    const bLen = Math.hypot(bx, by);

    let inDirX: number;
    let inDirY: number;
    let innerDist: number;

    if (bLen < 0.12) {
      inDirX = -u1x;
      inDirY = -u1y;
      innerDist = hw * 0.25;
    } else {
      const nx = bx / bLen;
      const ny = by / bLen;
      const dot = Math.max(0.22, nx * n1x + ny * n1y);
      inDirX = isRightTurn ? nx : -nx;
      inDirY = isRightTurn ? ny : -ny;
      const maxSafeMiter = Math.hypot(hw, 0.48 * Math.min(l1, l2));
      innerDist = Math.min(hw / dot, maxSafeMiter);
    }

    const innerIdx = addVert(
      pt.x + inDirX * innerDist,
      pt.elevY,
      pt.y + inDirY * innerDist,
      uDist,
      isRightTurn ? 0 : 1
    );

    const o1x = isRightTurn ? -n1x : n1x;
    const o1y = isRightTurn ? -n1y : n1y;
    const startA = Math.atan2(o1y, o1x);
    const sweepSign = isRightTurn ? 1 : -1;
    const arcSteps = Math.max(2, Math.min(8, Math.ceil(turnAngle / (Math.PI / 8))));
    const arcIdx: number[] = [];

    for (let k = 0; k <= arcSteps; k++) {
      const a = startA + sweepSign * turnAngle * (k / arcSteps);
      arcIdx.push(
        addVert(
          pt.x + Math.cos(a) * hw,
          pt.elevY,
          pt.y + Math.sin(a) * hw,
          uDist,
          isRightTurn ? 1 : 0
        )
      );
    }

    for (let k = 0; k < arcSteps; k++) {
      if (isRightTurn) {
        pendingTris.push(innerIdx, arcIdx[k + 1], arcIdx[k]);
      } else {
        pendingTris.push(innerIdx, arcIdx[k], arcIdx[k + 1]);
      }
    }

    if (isRightTurn) {
      inR[i] = innerIdx;
      outR[i] = innerIdx;
      inL[i] = arcIdx[0];
      outL[i] = arcIdx[arcSteps];
    } else {
      inL[i] = innerIdx;
      outL[i] = innerIdx;
      inR[i] = arcIdx[0];
      outR[i] = arcIdx[arcSteps];
    }
  }

  // Guard against inverted inner edges on short segments by collapsing inverted pairs
  // to their shared midpoint before emitting triangles.
  for (let s = 0; s < segCount; s++) {
    const i0 = s;
    const i1 = (s + 1) % m;
    const ux = uxArr[s];
    const uz = uyArr[s];

    const r0 = outR[i0];
    const r1 = inR[i1];
    const dRx = positions[r1 * 3] - positions[r0 * 3];
    const dRz = positions[r1 * 3 + 2] - positions[r0 * 3 + 2];
    if (dRx * ux + dRz * uz < 0) {
      const mx = (positions[r0 * 3] + positions[r1 * 3]) * 0.5;
      const my = (positions[r0 * 3 + 1] + positions[r1 * 3 + 1]) * 0.5;
      const mz = (positions[r0 * 3 + 2] + positions[r1 * 3 + 2]) * 0.5;
      positions[r0 * 3] = mx;
      positions[r0 * 3 + 1] = my;
      positions[r0 * 3 + 2] = mz;
      positions[r1 * 3] = mx;
      positions[r1 * 3 + 1] = my;
      positions[r1 * 3 + 2] = mz;
    }

    const l0 = outL[i0];
    const l1 = inL[i1];
    const dLx = positions[l1 * 3] - positions[l0 * 3];
    const dLz = positions[l1 * 3 + 2] - positions[l0 * 3 + 2];
    if (dLx * ux + dLz * uz < 0) {
      const mx = (positions[l0 * 3] + positions[l1 * 3]) * 0.5;
      const my = (positions[l0 * 3 + 1] + positions[l1 * 3 + 1]) * 0.5;
      const mz = (positions[l0 * 3 + 2] + positions[l1 * 3 + 2]) * 0.5;
      positions[l0 * 3] = mx;
      positions[l0 * 3 + 1] = my;
      positions[l0 * 3 + 2] = mz;
      positions[l1 * 3] = mx;
      positions[l1 * 3 + 1] = my;
      positions[l1 * 3 + 2] = mz;
    }
  }

  for (let t = 0; t < pendingTris.length; t += 3) {
    pushUpwardTri(pendingTris[t], pendingTris[t + 1], pendingTris[t + 2]);
  }

  for (let s = 0; s < segCount; s++) {
    const i0 = s;
    const i1 = (s + 1) % m;
    pushUpwardTri(outR[i0], inR[i1], outL[i0]);
    pushUpwardTri(outL[i0], inR[i1], inL[i1]);
  }

  if (indices.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds directional V-chevrons (`> > >`) along an already-offset smooth spine,
 * respecting per-sample `elevY` (e.g. bridges) and `width` without bunching on short segments.
 */
export function buildDirectionalChevronsAlongSpine(
  spine: SmoothRibbonSample[],
  closed: boolean,
  yOffset: number,
  spacing = 24
): THREE.BufferGeometry | null {
  const m = spine.length;
  if (m < 2) return null;

  const segCount = closed ? m : m - 1;
  let totalLen = 0;
  for (let i = 0; i < segCount; i++) {
    const a = spine[i];
    const b = spine[(i + 1) % m];
    totalLen += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const avgWidth = spine[Math.floor(m * 0.5)].width;
  const approxChevLen = Math.max(1.9, avgWidth * 0.9);
  if (totalLen < Math.max(2.6, approxChevLen * 1.05)) return null;

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  const effSpacing = Math.max(approxChevLen * 2.1, spacing);
  let nextDist = totalLen < effSpacing ? totalLen * 0.5 : effSpacing * 0.45;
  let accum = 0;

  for (let i = 0; i < segCount; i++) {
    const a = spine[i];
    const b = spine[(i + 1) % m];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 0.25) continue;

    const ux = dx / segLen;
    const uz = dy / segLen;
    const nx = -uz;
    const nz = ux;

    while (accum + segLen >= nextDist) {
      const distInSeg = nextDist - accum;
      const t = distInSeg / segLen;
      const w = a.width + (b.width - a.width) * t;
      const chevronHalfWidth = Math.max(0.62, w * 0.35);
      const chevronLength = Math.max(1.9, w * 0.9);
      const margin = Math.min(chevronLength * 0.35, segLen * 0.18);

      if (distInSeg >= margin && segLen - distInSeg >= margin) {
        const cx = a.x + dx * t;
        const cz = a.y + dy * t;
        const y = a.elevY + (b.elevY - a.elevY) * t + yOffset;

        const ax = cx + ux * (0.5 * chevronLength);
        const az = cz + uz * (0.5 * chevronLength);

        const bx = cx + ux * (0.02 * chevronLength);
        const bz = cz + uz * (0.02 * chevronLength);

        const r1x = cx + nx * chevronHalfWidth;
        const r1z = cz + nz * chevronHalfWidth;

        const r2x = cx - ux * (0.48 * chevronLength) + nx * chevronHalfWidth;
        const r2z = cz - uz * (0.48 * chevronLength) + nz * chevronHalfWidth;

        const l1x = cx - nx * chevronHalfWidth;
        const l1z = cz - nz * chevronHalfWidth;

        const l2x = cx - ux * (0.48 * chevronLength) - nx * chevronHalfWidth;
        const l2z = cz - uz * (0.48 * chevronLength) - nz * chevronHalfWidth;

        const base = positions.length / 3;
        positions.push(
          ax, y, az,
          bx, y, bz,
          r1x, y, r1z,
          r2x, y, r2z,
          l1x, y, l1z,
          l2x, y, l2z
        );
        normals.push(
          0, 1, 0,
          0, 1, 0,
          0, 1, 0,
          0, 1, 0,
          0, 1, 0,
          0, 1, 0
        );
        indices.push(
          base + 0, base + 1, base + 3,
          base + 0, base + 3, base + 2,
          base + 0, base + 4, base + 5,
          base + 0, base + 5, base + 1
        );
      }
      nextDist += effSpacing;
    }

    accum += segLen;
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds a clean, flat, centered/slot-offset smooth ribbon geometry for semi-transparent transit lines.
 * Uses corner filleting and non-overlapping round joins so 90° turns and roundabouts render seamlessly.
 */
export function buildFlatTransitRibbonGeometry(
  points: Vec2[],
  width: number,
  y: number,
  lateralOffset = 0,
  options?: SmoothRibbonOptions
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const samples: SmoothRibbonSample[] = points.map((p) => ({
    x: p.x,
    y: p.y,
    width,
    elevY: y,
    offset: lateralOffset,
  }));
  return buildSmoothTransitRibbonGeometry(samples, {
    closed: options?.closed ?? false,
    roundCaps: options?.roundCaps ?? false,
    startCap: options?.startCap,
    endCap: options?.endCap,
    filletCorners: options?.filletCorners ?? true,
  });
}

/**
 * Builds crisp upward-facing V-chevrons (`> > >`) along a directed polyline at a given
 * right-hand `lateralOffset`, clearly indicating travel direction even on overlapping corridors.
 */
export function buildDirectionalChevronGeometry(
  points: Vec2[],
  y: number,
  lateralOffset = 0,
  spacing = 24,
  chevronHalfWidth = 1.05,
  chevronLength = 2.4
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;

  // Compute total polyline length first so short segments still receive one centered chevron
  let totalLen = 0;
  for (let i = 0; i < points.length - 1; i++) {
    totalLen += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  }
  if (totalLen < Math.max(2.6, chevronLength * 1.05)) return null;

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  const effSpacing = Math.max(chevronLength * 2.1, spacing);
  let nextDist = totalLen < effSpacing ? totalLen * 0.5 : effSpacing * 0.45;
  let accum = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 0.25) continue;

    const ux = dx / segLen;
    const uz = dy / segLen;
    // Right-hand perpendicular in XZ world space (matches buildMiterRibbonGeometry & buses.ts)
    const nx = -uz;
    const nz = ux;

    while (accum + segLen >= nextDist) {
      const distInSeg = nextDist - accum;
      // Avoid clipping chevrons right onto sharp vertices when segment is long enough
      const margin = Math.min(chevronLength * 0.55, segLen * 0.2);
      if (distInSeg >= margin && segLen - distInSeg >= margin) {
        const t = distInSeg / segLen;
        const cx = a.x + dx * t + nx * lateralOffset;
        const cz = a.y + dy * t + nz * lateralOffset;

        // Parallel-edge V-chevron vertices in local (forward=+u, right=+n)
        const ax = cx + ux * (0.5 * chevronLength);
        const az = cz + uz * (0.5 * chevronLength);

        const bx = cx + ux * (0.02 * chevronLength);
        const bz = cz + uz * (0.02 * chevronLength);

        const r1x = cx + nx * chevronHalfWidth;
        const r1z = cz + nz * chevronHalfWidth;

        const r2x = cx - ux * (0.48 * chevronLength) + nx * chevronHalfWidth;
        const r2z = cz - uz * (0.48 * chevronLength) + nz * chevronHalfWidth;

        const l1x = cx - nx * chevronHalfWidth;
        const l1z = cz - nz * chevronHalfWidth;

        const l2x = cx - ux * (0.48 * chevronLength) - nx * chevronHalfWidth;
        const l2z = cz - uz * (0.48 * chevronLength) - nz * chevronHalfWidth;

        const base = positions.length / 3;
        positions.push(
          ax, y, az,   // 0: outer apex
          bx, y, bz,   // 1: inner notch
          r1x, y, r1z, // 2: right front wing
          r2x, y, r2z, // 3: right back wing
          l1x, y, l1z, // 4: left front wing
          l2x, y, l2z  // 5: left back wing
        );
        normals.push(
          0, 1, 0,
          0, 1, 0,
          0, 1, 0,
          0, 1, 0,
          0, 1, 0,
          0, 1, 0
        );
        // Upward (+Y) counter-clockwise winding verified against XZ right-handed basis
        indices.push(
          base + 0, base + 1, base + 3,
          base + 0, base + 3, base + 2,
          base + 0, base + 4, base + 5,
          base + 0, base + 5, base + 1
        );
      }
      nextDist += effSpacing;
    }

    accum += segLen;
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds an elevated 3D extruded ribbon strictly ABOVE roads (used for debug A->B path contrast).
 */
export function buildContinuousTransitRibbonGeometry(
  points: Vec2[],
  width: number,
  yBottom: number,
  yTop: number,
  lateralOffset = 0
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;

  const pts: Vec2[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(points[i].x - prev.x, points[i].y - prev.y) > 0.4) {
      pts.push(points[i]);
    }
  }
  if (pts.length < 2) return null;

  const halfW = width * 0.5;
  const maxMiter = halfW * 2.0;

  const leftPts: Vec2[] = [];
  const rightPts: Vec2[] = [];

  for (let i = 0; i < pts.length; i++) {
    const prev = i > 0 ? pts[i - 1] : null;
    const curr = pts[i];
    const next = i < pts.length - 1 ? pts[i + 1] : null;

    let nx = 0;
    let ny = 0;
    let miter = halfW;

    if (!prev && next) {
      const len = Math.hypot(next.x - curr.x, next.y - curr.y) || 1;
      nx = -(next.y - curr.y) / len;
      ny = (next.x - curr.x) / len;
    } else if (prev && !next) {
      const len = Math.hypot(curr.x - prev.x, curr.y - prev.y) || 1;
      nx = -(curr.y - prev.y) / len;
      ny = (curr.x - prev.x) / len;
    } else if (prev && next) {
      const l1 = Math.hypot(curr.x - prev.x, curr.y - prev.y) || 1;
      const n1x = -(curr.y - prev.y) / l1;
      const n1y = (curr.x - prev.x) / l1;
      const l2 = Math.hypot(next.x - curr.x, next.y - curr.y) || 1;
      const n2x = -(next.y - curr.y) / l2;
      const n2y = (next.x - curr.x) / l2;
      const bx = n1x + n2x;
      const by = n1y + n2y;
      const bl = Math.hypot(bx, by);
      if (bl < 0.25) {
        nx = n1x;
        ny = n1y;
      } else {
        nx = bx / bl;
        ny = by / bl;
        miter = Math.min(maxMiter, halfW / Math.max(0.35, nx * n1x + ny * n1y));
      }
    }

    const cx = curr.x + nx * lateralOffset;
    const cy = curr.y + ny * lateralOffset;
    leftPts.push({ x: cx + nx * miter, y: cy + ny * miter });
    rightPts.push({ x: cx - nx * miter, y: cy - ny * miter });
  }

  const positions: number[] = [];
  const indices: number[] = [];
  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number]
  ) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let i = 0; i < pts.length - 1; i++) {
    const l0 = leftPts[i];
    const r0 = rightPts[i];
    const l1 = leftPts[i + 1];
    const r1 = rightPts[i + 1];

    pushQuad([l0.x, yTop, l0.y], [l1.x, yTop, l1.y], [r1.x, yTop, r1.y], [r0.x, yTop, r0.y]);
    pushQuad([l0.x, yBottom, l0.y], [l1.x, yBottom, l1.y], [l1.x, yTop, l1.y], [l0.x, yTop, l0.y]);
    pushQuad([r1.x, yBottom, r1.y], [r0.x, yBottom, r0.y], [r0.x, yTop, r0.y], [r1.x, yTop, r1.y]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export interface DirectedEdgeStep {
  edgeId: string;
  forward: boolean;
}

/**
 * Resolves exact travel orientation (`forward`: edge.points[0] -> edge.points[last]) for every
 * road edge in a transit leg, using graph node continuity with polyline direction fallback.
 */
export function resolveLegEdgeDirections(
  leg: Pick<LineLeg, 'edgeIds' | 'polyline'>,
  graph: RoadGraph
): DirectedEdgeStep[] {
  const result: DirectedEdgeStep[] = [];
  const validEdges = leg.edgeIds
    .map((id) => ({ id, edge: graph.edges[id] }))
    .filter((entry): entry is { id: string; edge: NonNullable<typeof entry.edge> } =>
      Boolean(entry.edge && entry.edge.points.length >= 2)
    );

  if (validEdges.length === 0) return result;

  const legStart = leg.polyline[0];
  const legEnd = leg.polyline[leg.polyline.length - 1];

  const orientByEndpoints = (pts: Vec2[], refStart?: Vec2, refEnd?: Vec2): boolean => {
    if (!refStart || !refEnd) return true;
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const dForward =
      Math.hypot(p0.x - refStart.x, p0.y - refStart.y) +
      Math.hypot(p1.x - refEnd.x, p1.y - refEnd.y);
    const dReverse =
      Math.hypot(p1.x - refStart.x, p1.y - refStart.y) +
      Math.hypot(p0.x - refEnd.x, p0.y - refEnd.y);
    if (Math.abs(dForward - dReverse) > 0.25) {
      return dForward <= dReverse;
    }
    const dot = (p1.x - p0.x) * (refEnd.x - refStart.x) + (p1.y - p0.y) * (refEnd.y - refStart.y);
    return dot >= 0;
  };

  if (validEdges.length === 1) {
    const { id, edge } = validEdges[0];
    const forward =
      edge.oneWay === 'forward'
        ? true
        : edge.oneWay === 'reverse'
          ? false
          : orientByEndpoints(edge.points, legStart, legEnd);
    result.push({ edgeId: id, forward });
    return result;
  }

  // First edge orientation via shared node with edge[1] (with legStart proximity tie-breaker)
  const e0 = validEdges[0].edge;
  const e1 = validEdges[1].edge;
  const toShared = e0.to === e1.from || e0.to === e1.to;
  const fromShared = e0.from === e1.from || e0.from === e1.to;
  let firstForward: boolean;
  if (toShared && !fromShared) {
    firstForward = true;
  } else if (fromShared && !toShared) {
    firstForward = false;
  } else if (legStart) {
    const p0 = e0.points[0];
    const p1 = e0.points[e0.points.length - 1];
    firstForward =
      Math.hypot(p0.x - legStart.x, p0.y - legStart.y) <=
      Math.hypot(p1.x - legStart.x, p1.y - legStart.y);
  } else {
    firstForward = e0.oneWay !== 'reverse';
  }

  result.push({ edgeId: validEdges[0].id, forward: firstForward });
  let currNode = firstForward ? e0.to : e0.from;

  for (let i = 1; i < validEdges.length; i++) {
    const { id, edge } = validEdges[i];
    let forward: boolean;
    if (edge.from === currNode && edge.to !== currNode) {
      forward = true;
    } else if (edge.to === currNode && edge.from !== currNode) {
      forward = false;
    } else if (i + 1 < validEdges.length) {
      const next = validEdges[i + 1].edge;
      const nextTo = edge.to === next.from || edge.to === next.to;
      const nextFrom = edge.from === next.from || edge.from === next.to;
      if (nextTo && !nextFrom) forward = true;
      else if (nextFrom && !nextTo) forward = false;
      else forward = orientByEndpoints(edge.points, legStart, legEnd);
    } else {
      forward = orientByEndpoints(edge.points, legStart, legEnd);
    }
    result.push({ edgeId: id, forward });
    currNode = forward ? edge.to : edge.from;
  }

  return result;
}

/**
 * Computes exact minimum squared 2D distance from point `(px, py)` to a polyline.
 */
export function distancePointToPolylineSq(px: number, py: number, pts: Vec2[]): number {
  let bestSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i].x;
    const ay = pts[i].y;
    const bx = pts[i + 1].x;
    const by = pts[i + 1].y;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-6) {
      t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    }
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    const dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
    if (dSq < bestSq) bestSq = dSq;
  }
  return bestSq;
}

/**
 * Helper to append an oriented 3D box prism into raw position/index arrays for merged catenary hardware.
 * Basis: `u` = along-road unit vector, `n` = right-hand perpendicular unit vector, `y` = world up.
 */
function pushOrientedBox(
  positions: number[],
  indices: number[],
  cx: number,
  cy: number,
  cz: number,
  ux: number,
  uz: number,
  nx: number,
  nz: number,
  halfU: number,
  halfY: number,
  halfN: number
): void {
  const base = positions.length / 3;
  const corners: Array<[number, number, number]> = [
    [-halfU, -halfY, -halfN],
    [halfU, -halfY, -halfN],
    [halfU, halfY, -halfN],
    [-halfU, halfY, -halfN],
    [-halfU, -halfY, halfN],
    [halfU, -halfY, halfN],
    [halfU, halfY, halfN],
    [-halfU, halfY, halfN],
  ];
  for (const [lu, ly, ln] of corners) {
    positions.push(
      cx + ux * lu + nx * ln,
      cy + ly,
      cz + uz * lu + nz * ln
    );
  }
  // 12 triangles (6 faces)
  indices.push(
    base + 0, base + 2, base + 1, base + 0, base + 3, base + 2, // -n face
    base + 4, base + 5, base + 6, base + 4, base + 6, base + 7, // +n face
    base + 3, base + 7, base + 6, base + 3, base + 6, base + 2, // +y top
    base + 0, base + 1, base + 5, base + 0, base + 5, base + 4, // -y bottom
    base + 1, base + 2, base + 6, base + 1, base + 6, base + 5, // +u front
    base + 4, base + 7, base + 3, base + 4, base + 3, base + 0  // -u back
  );
}

/**
 * Builds an authentic 3D overhead electric catenary network along a road edge:
 *  - Galvanized steel roadside support masts spaced every ~36m along the curb
 *  - Horizontal cantilever bracket arms reaching over the active travel lane(s) + droppers
 *  - For Trolleybus: twin parallel insulated overhead contact wires (+ / -) at yBase + 6.35m
 *  - For Tram: single contact wire at yBase + 6.55m + upper messenger wire at yBase + 7.15m
 */
export function buildOverheadCatenaryGeometry(
  points: Vec2[],
  yBase: number,
  mode: 'trolleybus' | 'tram',
  options?: {
    roadWidth?: number;
    laneOffset?: number;
    bidirectional?: boolean;
    poleSpacing?: number;
    includeWires?: boolean;
  }
): {
  polesGeo: THREE.BufferGeometry | null;
  armsGeo: THREE.BufferGeometry | null;
  wiresGeo: THREE.BufferGeometry | null;
} {
  if (points.length < 2) {
    return { polesGeo: null, armsGeo: null, wiresGeo: null };
  }

  let totalLen = 0;
  for (let i = 0; i < points.length - 1; i++) {
    totalLen += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  }
  if (totalLen < 2.5) {
    return { polesGeo: null, armsGeo: null, wiresGeo: null };
  }

  const roadHalfW = Math.max(3.2, (options?.roadWidth ?? 7.4) * 0.5);
  const poleSideDist = roadHalfW + 1.35;
  const isBidir = Boolean(options?.bidirectional);
  const laneOffset = options?.laneOffset ?? 0;
  const includeWires = options?.includeWires ?? true;
  // Vehicles sit at y = 0.45 on ground while transit baseY = 0.28 (+0.17m wheel elevation),
  // and all trolleybus shoes & tram pantographs reach OVERHEAD_CONTACT_WIRE_Y = 5.65m above wheels.
  const wireY = yBase + OVERHEAD_WIRE_Y_ABOVE_BASE;
  const armY = wireY + 0.68;
  const poleTopY = armY + 0.45;
  const poleH = poleTopY - (yBase - 0.15);
  const poleCenterY = yBase - 0.15 + poleH * 0.5;
  const bidirLaneCenter = mode === 'trolleybus' ? BUS_LANE_OFFSET_M : TRAM_DOUBLE_TRACK_LANE_OFFSET_M;

  // 1. Contact wire ribbons (skipped when caller builds continuous chained overhead wires)
  const wireGeos: THREE.BufferGeometry[] = [];
  if (includeWires) {
    if (mode === 'trolleybus') {
      const laneCenters = isBidir ? [bidirLaneCenter, -bidirLaneCenter] : [laneOffset];
      for (const lc of laneCenters) {
        // Twin parallel positive/negative contact wires spaced 0.76m apart
        const wA = buildMiterRibbonGeometry(points, 0.22, wireY, undefined, lc - TROLLEY_WIRE_HALF_SPAN);
        const wB = buildMiterRibbonGeometry(points, 0.22, wireY, undefined, lc + TROLLEY_WIRE_HALF_SPAN);
        if (wA) wireGeos.push(wA);
        if (wB) wireGeos.push(wB);
      }
    } else {
      const trackCenters = isBidir ? [bidirLaneCenter, -bidirLaneCenter] : [laneOffset];
      for (const tc of trackCenters) {
        // Tram single contact wire + upper messenger catenary wire
        const wMain = buildMiterRibbonGeometry(points, 0.22, wireY, undefined, tc);
        const wMessenger = buildMiterRibbonGeometry(points, 0.15, wireY + OVERHEAD_MESSENGER_WIRE_DY, undefined, tc);
        if (wMain) wireGeos.push(wMain);
        if (wMessenger) wireGeos.push(wMessenger);
      }
    }
  }

  // 2. Roadside support masts & overhead cantilever arms / span wires
  const polePositions: number[] = [];
  const poleIndices: number[] = [];
  const armPositions: number[] = [];
  const armIndices: number[] = [];

  const spacing = options?.poleSpacing ?? 36;
  let nextDist = totalLen < spacing ? totalLen * 0.5 : spacing * 0.45;
  let accum = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 0.3) continue;
    const ux = dx / segLen;
    const uz = dy / segLen;
    const nx = -uz;
    const nz = ux;

    while (accum + segLen >= nextDist) {
      const distInSeg = nextDist - accum;
      const t = Math.max(0.05, Math.min(0.95, distInSeg / segLen));
      const rx = a.x + dx * t;
      const rz = a.y + dy * t;

      if (isBidir) {
        // Two opposite roadside masts + full-span cross-street wire + droppers over both tracks/lanes
        const pxR = rx + nx * poleSideDist;
        const pzR = rz + nz * poleSideDist;
        const pxL = rx - nx * poleSideDist;
        const pzL = rz - nz * poleSideDist;
        pushOrientedBox(polePositions, poleIndices, pxR, poleCenterY, pzR, ux, uz, nx, nz, 0.16, poleH * 0.5, 0.16);
        pushOrientedBox(polePositions, poleIndices, pxL, poleCenterY, pzL, ux, uz, nx, nz, 0.16, poleH * 0.5, 0.16);
        pushOrientedBox(armPositions, armIndices, rx, armY, rz, ux, uz, nx, nz, 0.09, 0.09, poleSideDist);
        const dropperOffsets = mode === 'trolleybus' ? [-TROLLEY_WIRE_HALF_SPAN, TROLLEY_WIRE_HALF_SPAN] : [0];
        for (const lc of [-bidirLaneCenter, bidirLaneCenter]) {
          for (const wireOff of dropperOffsets) {
            const wx = rx + nx * (lc + wireOff);
            const wz = rz + nz * (lc + wireOff);
            pushOrientedBox(armPositions, armIndices, wx, (armY + wireY) * 0.5, wz, ux, uz, nx, nz, 0.08, (armY - wireY) * 0.52, 0.08);
          }
        }
      } else {
        // Single roadside mast on right curb + cantilever bracket reaching over the lane/track
        const sideSign = laneOffset >= 0 ? 1 : -1;
        const px = rx + nx * (sideSign * poleSideDist);
        const pz = rz + nz * (sideSign * poleSideDist);
        pushOrientedBox(polePositions, poleIndices, px, poleCenterY, pz, ux, uz, nx, nz, 0.16, poleH * 0.5, 0.16);

        const armEndOffset = laneOffset - sideSign * 0.75;
        const armMidOffset = (sideSign * poleSideDist + armEndOffset) * 0.5;
        const armHalfSpan = Math.abs(sideSign * poleSideDist - armEndOffset) * 0.5;
        pushOrientedBox(
          armPositions,
          armIndices,
          rx + nx * armMidOffset,
          armY,
          rz + nz * armMidOffset,
          ux,
          uz,
          nx,
          nz,
          0.09,
          0.09,
          armHalfSpan
        );

        const wireOffsets =
          mode === 'trolleybus'
            ? [laneOffset - TROLLEY_WIRE_HALF_SPAN, laneOffset + TROLLEY_WIRE_HALF_SPAN]
            : [laneOffset];
        for (const wo of wireOffsets) {
          pushOrientedBox(
            armPositions,
            armIndices,
            rx + nx * wo,
            (armY + wireY) * 0.5,
            rz + nz * wo,
            ux,
            uz,
            nx,
            nz,
            0.08,
            (armY - wireY) * 0.52,
            0.08
          );
        }
      }

      nextDist += spacing;
    }

    accum += segLen;
  }

  let polesGeo: THREE.BufferGeometry | null = null;
  if (polePositions.length > 0) {
    polesGeo = new THREE.BufferGeometry();
    polesGeo.setAttribute('position', new THREE.Float32BufferAttribute(polePositions, 3));
    polesGeo.setIndex(poleIndices);
    polesGeo.computeVertexNormals();
  }

  let armsGeo: THREE.BufferGeometry | null = null;
  if (armPositions.length > 0) {
    armsGeo = new THREE.BufferGeometry();
    armsGeo.setAttribute('position', new THREE.Float32BufferAttribute(armPositions, 3));
    armsGeo.setIndex(armIndices);
    armsGeo.computeVertexNormals();
  }

  let wiresGeo: THREE.BufferGeometry | null = null;
  if (wireGeos.length > 0) {
    wiresGeo = mergeGeometries(wireGeos, false);
    for (const g of wireGeos) g.dispose();
  }

  return { polesGeo, armsGeo, wiresGeo };
}

