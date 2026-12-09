import * as THREE from 'three';
import type {
  BuildingFootprint,
  NormalizedTileData,
  PoiKind,
  PoiPoint,
  RawRoadSegment,
  Vec2,
} from '../../core/types/map';
import {
  freezeStaticSubtree,
  refreshObjectMatrix,
  type LabelsDetailMode,
} from '../sceneUtils';

interface IndexedBuilding {
  id: string;
  points: Vec2[];
  holes?: Vec2[][];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  heightMeters: number;
  /** Guaranteed strictly-interior, off-road point on this building's roof */
  anchorX: number;
  anchorY: number;
}

interface AnchoredPoi {
  poi: PoiPoint;
  x: number;
  y: number;
  roofY: number;
  building: IndexedBuilding;
}

interface PoiCluster {
  kind: PoiKind;
  x: number;
  y: number;
  roofY: number;
  count: number;
  maxWeight: number;
  totalWeight: number;
  members: AnchoredPoi[];
}

interface ClusterVisualEntry {
  sprite: THREE.Sprite;
  iconSize: number;
  count: number;
  isMajor: boolean;
  x: number;
  y: number;
  roofY: number;
  pinH: number;
}

interface IndividualPoiEntry {
  poi: PoiPoint;
  x: number;
  y: number;
  roofY: number;
  pinH: number;
  baseOrder: number;
  sprite: THREE.Sprite;
  iconMat: THREE.SpriteMaterial;
  detailMat: THREE.SpriteMaterial | null;
  detailTex: THREE.CanvasTexture | null;
  iconSize: number;
  detailW: number;
  detailH: number;
  isMajor: boolean;
  showingDetail: boolean;
  stemVisible: boolean;
}

export interface PoiSharedResourcePool {
  pinStemGeo: THREE.CylinderGeometry;
  clusterStemGeo: THREE.CylinderGeometry;
  instancedStemMat: THREE.MeshBasicMaterial;
  getIconSpriteMaterial: (kind: PoiKind, count: number) => THREE.SpriteMaterial;
  dispose: () => void;
}

export function createPoiSharedResourcePool(): PoiSharedResourcePool {
  const pinStemGeo = new THREE.CylinderGeometry(0.22, 0.22, 1, 5);
  const clusterStemGeo = new THREE.CylinderGeometry(0.3, 0.3, 1, 6);
  const instancedStemMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });

  const texCache = new Map<string, THREE.CanvasTexture>();
  const matCache = new Map<string, THREE.SpriteMaterial>();

  const getIconSpriteMaterial = (kind: PoiKind, count: number): THREE.SpriteMaterial => {
    const label = count <= 1 ? '1' : count > 99 ? '99+' : String(count);
    const key = `${kind}_${label}`;
    let mat = matCache.get(key);
    if (!mat) {
      let tex = texCache.get(key);
      if (!tex) {
        tex = createCategoryIconTexture(kind, count, 1);
        texCache.set(key, tex);
      }
      mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      matCache.set(key, mat);
    }
    return mat;
  };

  return {
    pinStemGeo,
    clusterStemGeo,
    instancedStemMat,
    getIconSpriteMaterial,
    dispose: () => {
      pinStemGeo.dispose();
      clusterStemGeo.dispose();
      instancedStemMat.dispose();
      for (const m of matCache.values()) m.dispose();
      matCache.clear();
      for (const t of texCache.values()) t.dispose();
      texCache.clear();
    },
  };
}

export interface PoiLodFrameBudget {
  remainingCreates: number;
  deadlineMs: number;
}

const POI_STYLE: Record<
  PoiKind,
  { bg: string; border: string; stemHex: number; singular: string; plural: string }
> = {
  station: { bg: '#0c4a6e', border: '#38bdf8', stemHex: 0x38bdf8, singular: 'Транспорт / Вокзал', plural: 'Транспорт' },
  shop: { bg: '#7c2d12', border: '#fb923c', stemHex: 0xfb923c, singular: 'Магазин', plural: 'Магазины' },
  food: { bg: '#881337', border: '#fb7185', stemHex: 0xfb7185, singular: 'Кафе / Еда', plural: 'Кафе и еда' },
  school: { bg: '#312e81', border: '#a78bfa', stemHex: 0xa78bfa, singular: 'Учебное заведение', plural: 'Учёба' },
  hospital: { bg: '#7f1d1d', border: '#f87171', stemHex: 0xf87171, singular: 'Медицина', plural: 'Медицина' },
  office: { bg: '#064e3b', border: '#34d399', stemHex: 0x34d399, singular: 'Офис / Учреждение', plural: 'Офисы' },
  culture: { bg: '#713f12', border: '#facc15', stemHex: 0xfacc15, singular: 'Культура', plural: 'Культура' },
  hotel: { bg: '#164e63', border: '#22d3ee', stemHex: 0x22d3ee, singular: 'Отель', plural: 'Отели' },
  park: { bg: '#14532d', border: '#4ade80', stemHex: 0x4ade80, singular: 'Парк / Отдых', plural: 'Парки' },
  generic: { bg: '#1e293b', border: '#94a3b8', stemHex: 0x94a3b8, singular: 'Объект', plural: 'Объекты' },
};

// ---------------------------------------------------------------------------
// Exact 2D Building & Road Geometry Helpers
// ---------------------------------------------------------------------------

function pointInRing(px: number, py: number, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInBuilding(px: number, py: number, b: IndexedBuilding): boolean {
  if (px < b.minX || px > b.maxX || py < b.minY || py > b.maxY) return false;
  if (!pointInRing(px, py, b.points)) return false;
  if (b.holes) {
    for (const hole of b.holes) {
      if (pointInRing(px, py, hole)) return false;
    }
  }
  return true;
}

function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { distSq: number; projX: number; projY: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) {
    const ox = px - ax;
    const oy = py - ay;
    return { distSq: ox * ox + oy * oy, projX: ax, projY: ay };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + dx * t;
  const projY = ay + dy * t;
  const ox = px - projX;
  const oy = py - projY;
  return { distSq: ox * ox + oy * oy, projX, projY };
}

function closestPointOnRing(px: number, py: number, ring: Vec2[]): { distSq: number; x: number; y: number } {
  let bestDistSq = Infinity;
  let bestX = ring[0]?.x ?? px;
  let bestY = ring[0]?.y ?? py;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const res = distSqPointToSegment(px, py, a.x, a.y, b.x, b.y);
    if (res.distSq < bestDistSq) {
      bestDistSq = res.distSq;
      bestX = res.projX;
      bestY = res.projY;
    }
  }
  return { distSq: bestDistSq, x: bestX, y: bestY };
}

function minDistToBuildingEdges(px: number, py: number, b: IndexedBuilding): number {
  let minSq = closestPointOnRing(px, py, b.points).distSq;
  if (b.holes) {
    for (const hole of b.holes) {
      const hSq = closestPointOnRing(px, py, hole).distSq;
      if (hSq < minSq) minSq = hSq;
    }
  }
  return Math.sqrt(minSq);
}

interface RoadSegmentBox {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  clearanceSq: number;
}

/**
 * Spatial grid over EVERY road segment in the tile so we can test in O(1)
 * whether any candidate POI coordinate lies over a road or road margin.
 */
function buildRoadClearanceTester(roads: RawRoadSegment[]): (x: number, y: number) => boolean {
  const CELL = 24;
  const grid = new Map<string, RoadSegmentBox[]>();

  for (const r of roads) {
    // Skip underground tunnels — surface buildings above tunnels are valid roof anchors
    if (r.layer < 0) continue;
    // Include all surface drivable roads, bridges, tram tracks, service roads, and pedestrian alleys
    const extraMargin =
      r.roadClass === 'pedestrian' || r.roadClass === 'service' ? 0.65 : 1.15;
    const clearance = r.widthMeters * 0.5 + extraMargin;
    const clearanceSq = clearance * clearance;

    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i];
      const b = r.points[i + 1];
      const seg: RoadSegmentBox = { ax: a.x, ay: a.y, bx: b.x, by: b.y, clearanceSq };

      const minCx = Math.floor((Math.min(a.x, b.x) - clearance) / CELL);
      const maxCx = Math.floor((Math.max(a.x, b.x) + clearance) / CELL);
      const minCy = Math.floor((Math.min(a.y, b.y) - clearance) / CELL);
      const maxCy = Math.floor((Math.max(a.y, b.y) + clearance) / CELL);

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cy = minCy; cy <= maxCy; cy++) {
          const key = `${cx}_${cy}`;
          let list = grid.get(key);
          if (!list) {
            list = [];
            grid.set(key, list);
          }
          list.push(seg);
        }
      }
    }
  }

  return (x: number, y: number): boolean => {
    const key = `${Math.floor(x / CELL)}_${Math.floor(y / CELL)}`;
    const list = grid.get(key);
    if (!list) return false;
    for (const s of list) {
      if (distSqPointToSegment(x, y, s.ax, s.ay, s.bx, s.by).distSq <= s.clearanceSq) {
        return true;
      }
    }
    return false;
  };
}

/**
 * Finds a guaranteed strictly-interior, off-road anchor point on a building roof
 * (works even for concave, L-shaped, U-shaped, and courtyard-hole OSM buildings).
 */
function computeBuildingRoofAnchor(
  b: Omit<IndexedBuilding, 'anchorX' | 'anchorY'>,
  isOnRoad: (x: number, y: number) => boolean
): { x: number; y: number } | null {
  const probe: IndexedBuilding = { ...b, anchorX: 0, anchorY: 0 };

  // 1. Try vertex centroid first (fast path for convex buildings)
  let sx = 0;
  let sy = 0;
  for (const p of b.points) {
    sx += p.x;
    sy += p.y;
  }
  const cx = sx / b.points.length;
  const cy = sy / b.points.length;
  if (pointInBuilding(cx, cy, probe) && !isOnRoad(cx, cy)) {
    const edgeClear = minDistToBuildingEdges(cx, cy, probe);
    if (edgeClear >= 1.4 || (!b.holes && b.maxX - b.minX < 14 && b.maxY - b.minY < 14)) {
      return { x: cx, y: cy };
    }
  }

  // 2. Sample an interior grid across the AABB and pick the off-road roof point
  //    with maximum clearance from outer walls and courtyard holes (fast pole of inaccessibility)
  const steps = b.holes && b.holes.length > 0 ? 7 : 5;
  let bestX = 0;
  let bestY = 0;
  let bestScore = -1;

  for (let ix = 1; ix <= steps; ix++) {
    const tx = ix / (steps + 1);
    const x = b.minX + (b.maxX - b.minX) * tx;
    for (let iy = 1; iy <= steps; iy++) {
      const ty = iy / (steps + 1);
      const y = b.minY + (b.maxY - b.minY) * ty;
      if (!pointInBuilding(x, y, probe)) continue;
      if (isOnRoad(x, y)) continue;
      const edgeDist = minDistToBuildingEdges(x, y, probe);
      if (edgeDist > bestScore) {
        bestScore = edgeDist;
        bestX = x;
        bestY = y;
      }
    }
  }

  if (bestScore >= 0) {
    return { x: bestX, y: bestY };
  }

  // 3. Fallback: try slightly inset midpoints of vertices toward centroid
  for (let i = 0; i < b.points.length; i++) {
    const p = b.points[i];
    const q = b.points[(i + 1) % b.points.length];
    const mx = (p.x + q.x) * 0.5;
    const my = (p.y + q.y) * 0.5;
    const ix = mx + (cx - mx) * 0.25;
    const iy = my + (cy - my) * 0.25;
    if (pointInBuilding(ix, iy, probe) && !isOnRoad(ix, iy)) {
      return { x: ix, y: iy };
    }
  }

  return null;
}

/**
 * Given a raw POI coordinate (which might sit on a facade, sidewalk, or road) and its
 * matched building, pulls the coordinate smoothly inside that building's roof so it sits
 * as close as possible to the shop's true facade side while remaining strictly inside the
 * roof polygon and strictly off every road.
 */
function snapPointInsideBuilding(
  b: IndexedBuilding,
  px: number,
  py: number,
  isOnRoad: (x: number, y: number) => boolean
): { x: number; y: number } {
  // If already cleanly inside roof and off road with a tiny margin from road edge, keep it!
  if (pointInBuilding(px, py, b) && !isOnRoad(px, py)) {
    return { x: px, y: py };
  }

  // Find closest edge point on the building to the POI, then step inward toward anchor
  const edgePt = closestPointOnRing(px, py, b.points);
  const dx = b.anchorX - edgePt.x;
  const dy = b.anchorY - edgePt.y;
  const dist = Math.hypot(dx, dy);

  if (dist > 0.5) {
    const ux = dx / dist;
    const uy = dy / dist;
    // Try stepping 1.8m, 3.2m, 5.0m inward from facade edge toward building anchor
    for (const inset of [1.8, 3.2, 5.0, dist * 0.55]) {
      if (inset > dist) continue;
      const cx = edgePt.x + ux * inset;
      const cy = edgePt.y + uy * inset;
      if (pointInBuilding(cx, cy, b) && !isOnRoad(cx, cy)) {
        return { x: cx, y: cy };
      }
    }
  }

  // Guaranteed safe fallback: building's precomputed interior off-road roof anchor
  return { x: b.anchorX, y: b.anchorY };
}

function buildBuildingSpatialIndex(
  buildings: BuildingFootprint[],
  isOnRoad: (x: number, y: number) => boolean
): {
  list: IndexedBuilding[];
  findBuildingForPoi: (
    px: number,
    py: number,
    maxSnapDist: number
  ) => { building: IndexedBuilding; x: number; y: number } | null;
} {
  const CELL = 32;
  const grid = new Map<string, IndexedBuilding[]>();
  const list: IndexedBuilding[] = [];

  for (const b of buildings) {
    if (b.points.length < 3) continue;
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

    const base = {
      id: b.id,
      points: b.points,
      holes: b.holes,
      minX,
      maxX,
      minY,
      maxY,
      heightMeters: b.heightMeters,
    };

    const anchor = computeBuildingRoofAnchor(base, isOnRoad);
    if (!anchor) continue;

    const indexed: IndexedBuilding = {
      ...base,
      anchorX: anchor.x,
      anchorY: anchor.y,
    };
    list.push(indexed);

    const minCx = Math.floor(minX / CELL);
    const maxCx = Math.floor(maxX / CELL);
    const minCy = Math.floor(minY / CELL);
    const maxCy = Math.floor(maxY / CELL);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = `${cx}_${cy}`;
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(indexed);
      }
    }
  }

  const findBuildingForPoi = (
    px: number,
    py: number,
    maxSnapDist: number
  ): { building: IndexedBuilding; x: number; y: number } | null => {
    const cellRadius = Math.ceil(maxSnapDist / CELL) + 1;
    const baseCx = Math.floor(px / CELL);
    const baseCy = Math.floor(py / CELL);
    const seen = new Set<string>();
    const candidates: IndexedBuilding[] = [];

    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      for (let dy = -cellRadius; dy <= cellRadius; dy++) {
        const bucket = grid.get(`${baseCx + dx}_${baseCy + dy}`);
        if (!bucket) continue;
        for (const b of bucket) {
          if (seen.has(b.id)) continue;
          seen.add(b.id);
          // Quick AABB distance reject
          const ax = Math.max(b.minX - px, 0, px - b.maxX);
          const ay = Math.max(b.minY - py, 0, py - b.maxY);
          if (ax * ax + ay * ay <= maxSnapDist * maxSnapDist) {
            candidates.push(b);
          }
        }
      }
    }

    if (candidates.length === 0) return null;

    // 1. Exact containment hit (strictly inside building footprint & outside holes)
    for (const b of candidates) {
      if (pointInBuilding(px, py, b)) {
        const snapped = snapPointInsideBuilding(b, px, py, isOnRoad);
        return { building: b, x: snapped.x, y: snapped.y };
      }
    }

    // 2. Nearest building polygon edge within maxSnapDist (for facade / sidewalk entrance nodes)
    let bestB: IndexedBuilding | null = null;
    let bestEdgeDistSq = maxSnapDist * maxSnapDist;
    for (const b of candidates) {
      const edge = closestPointOnRing(px, py, b.points);
      if (edge.distSq < bestEdgeDistSq) {
        bestEdgeDistSq = edge.distSq;
        bestB = b;
      }
    }

    if (!bestB) return null;
    const snapped = snapPointInsideBuilding(bestB, px, py, isOnRoad);
    return { building: bestB, x: snapped.x, y: snapped.y };
  };

  return { list, findBuildingForPoi };
}

// ---------------------------------------------------------------------------
// Canvas Texture Generators (Category Icons, Clusters, Individual Name Cards)
// ---------------------------------------------------------------------------

function drawCategoryGlyph(ctx: CanvasRenderingContext2D, kind: PoiKind, cx: number, cy: number): void {
  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#F8FAFC';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (kind) {
    case 'hospital': {
      ctx.fillRect(cx - 4.5, cy - 12.5, 9, 25);
      ctx.fillRect(cx - 12.5, cy - 4.5, 25, 9);
      break;
    }
    case 'station': {
      ctx.beginPath();
      ctx.roundRect(cx - 10, cy - 12, 20, 20, 4);
      ctx.stroke();
      ctx.fillRect(cx - 6, cy - 8, 12, 7);
      ctx.beginPath();
      ctx.arc(cx - 5, cy + 4, 2.2, 0, Math.PI * 2);
      ctx.arc(cx + 5, cy + 4, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - 8, cy + 12);
      ctx.lineTo(cx - 4, cy + 8);
      ctx.moveTo(cx + 8, cy + 12);
      ctx.lineTo(cx + 4, cy + 8);
      ctx.stroke();
      break;
    }
    case 'shop': {
      ctx.beginPath();
      ctx.roundRect(cx - 11, cy - 5, 22, 17, 3);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy - 5, 6, Math.PI, 0);
      ctx.stroke();
      ctx.fillRect(cx - 5, cy + 1, 10, 3);
      break;
    }
    case 'food': {
      ctx.beginPath();
      ctx.roundRect(cx - 10, cy - 3, 17, 13, 3.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + 7.5, cy + 2.5, 4, -Math.PI / 2, Math.PI / 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 12, cy + 12);
      ctx.lineTo(cx + 10, cy + 12);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 5, cy - 11);
      ctx.lineTo(cx - 5, cy - 7);
      ctx.moveTo(cx + 1, cy - 12);
      ctx.lineTo(cx + 1, cy - 7);
      ctx.stroke();
      break;
    }
    case 'school': {
      ctx.beginPath();
      ctx.moveTo(cx, cy - 12);
      ctx.lineTo(cx + 15, cy - 4);
      ctx.lineTo(cx, cy + 4);
      ctx.lineTo(cx - 15, cy - 4);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - 8, cy + 2);
      ctx.lineTo(cx - 8, cy + 9);
      ctx.quadraticCurveTo(cx, cy + 13, cx + 8, cy + 9);
      ctx.lineTo(cx + 8, cy + 2);
      ctx.stroke();
      break;
    }
    case 'office': {
      ctx.beginPath();
      ctx.roundRect(cx - 11, cy - 5, 22, 16, 3);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 5, cy - 5);
      ctx.lineTo(cx - 5, cy - 10.5);
      ctx.lineTo(cx + 5, cy - 10.5);
      ctx.lineTo(cx + 5, cy - 5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 11, cy + 2);
      ctx.lineTo(cx + 11, cy + 2);
      ctx.stroke();
      break;
    }
    case 'culture': {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        const rad = i % 2 === 0 ? 12.5 : 5.4;
        const x = cx + Math.cos(a) * rad;
        const y = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'hotel': {
      ctx.beginPath();
      ctx.moveTo(cx - 12, cy - 8);
      ctx.lineTo(cx - 12, cy + 10);
      ctx.moveTo(cx - 12, cy + 4);
      ctx.lineTo(cx + 12, cy + 4);
      ctx.lineTo(cx + 12, cy + 10);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx - 6.5, cy - 1.5, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(cx - 1, cy - 3.5, 12, 5.5);
      break;
    }
    case 'park': {
      // Rounded deciduous leafy tree silhouette (unmistakably a tree, never an upward arrow)
      ctx.beginPath();
      ctx.arc(cx, cy - 6.5, 7.2, 0, Math.PI * 2);
      ctx.arc(cx - 6.8, cy - 1.5, 6.2, 0, Math.PI * 2);
      ctx.arc(cx + 6.8, cy - 1.5, 6.2, 0, Math.PI * 2);
      ctx.fill();
      // Short sturdy trunk
      ctx.fillRect(cx - 2.3, cy + 3.5, 4.6, 9.5);
      break;
    }
    default: {
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawBadgeCircle(
  ctx: CanvasRenderingContext2D,
  kind: PoiKind,
  count: number,
  cx: number,
  cy: number,
  r: number
): void {
  const style = POI_STYLE[kind] ?? POI_STYLE.generic;

  // Fast faux drop-shadow ring (avoids expensive Canvas2D Gaussian shadowBlur on main thread)
  ctx.beginPath();
  ctx.arc(cx, cy + 2, r + 3.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = style.bg;
  ctx.fill();

  ctx.lineWidth = 4.5;
  ctx.strokeStyle = style.border;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  drawCategoryGlyph(ctx, kind, cx, cy);

  if (count > 1) {
    const countTxt = count > 99 ? '99+' : `×${count}`;
    ctx.font = '800 18px "JetBrains Mono", monospace';
    const w = Math.max(36, ctx.measureText(countTxt).width + 14);
    const h = 24;
    const bx = cx + r - w * 0.42;
    const by = cy - r - 4;

    ctx.fillStyle = '#0F172A';
    ctx.strokeStyle = style.border;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, 10);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(countTxt, bx + w * 0.5, by + h * 0.5 + 0.5);
  }
}

function createCategoryIconTexture(
  kind: PoiKind,
  count: number,
  _maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  drawBadgeCircle(ctx, kind, count, count > 1 ? 54 : 64, 66, 28);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 1;
  return tex;
}

/**
 * Renders a crisp individual building-top POI card with its exact original OSM name
 * and Russian category label.
 */
function createIndividualDetailTexture(
  poi: PoiPoint
): THREE.CanvasTexture {
  const style = POI_STYLE[poi.kind] ?? POI_STYLE.generic;
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 136;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 384, 136);

  const cx = 192;
  drawBadgeCircle(ctx, poi.kind, 1, cx, 36, 24);

  const rawName = (poi.name ?? '').trim();
  const typeLabel = style.singular;
  const titleText = rawName
    ? rawName.length > 24
      ? `${rawName.slice(0, 23)}…`
      : rawName
    : typeLabel;
  const showSubtitle = Boolean(rawName);

  ctx.font = '700 20px "Inter", system-ui, sans-serif';
  const titleW = ctx.measureText(titleText).width;
  ctx.font = '600 14.5px "Inter", system-ui, sans-serif';
  const subW = showSubtitle ? ctx.measureText(typeLabel).width : 0;

  const boxW = Math.min(368, Math.max(titleW, subW) + 28);
  const boxH = showSubtitle ? 52 : 34;
  const bx = (384 - boxW) * 0.5;
  const by = 68;

  ctx.fillStyle = 'rgba(11, 18, 33, 0.94)';
  ctx.strokeStyle = style.border;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 9);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 20px "Inter", system-ui, sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(titleText, cx, showSubtitle ? by + 18 : by + 17.5);

  if (showSubtitle) {
    ctx.font = '600 14px "Inter", system-ui, sans-serif';
    ctx.fillStyle = style.border;
    ctx.fillText(typeLabel, cx, by + 38.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 1;
  return tex;
}

// ---------------------------------------------------------------------------
// Building-Anchored POI Preparation & Multi-Tier Lossless Category Clustering
// ---------------------------------------------------------------------------

/**
 * Anchors EVERY named POI strictly onto a real building roof polygon (never over a road!).
 * - Discards nameless POIs so orphan unlabeled icons never appear.
 * - Discards street-only points that have no building within snapping range.
 * - Deduplicates identical POIs from MVT + Overpass.
 * - Fans co-located POIs strictly INSIDE their shared building's roof polygon.
 */
function prepareAnchoredBuildingPois(
  pois: PoiPoint[],
  buildings: BuildingFootprint[],
  isOnRoad: (x: number, y: number) => boolean
): AnchoredPoi[] {
  const buildingIndex = buildBuildingSpatialIndex(buildings, isOnRoad);

  // Only keep POIs with a real display name, sorted by urban importance
  const namedSorted = pois
    .filter((p) => Boolean(p.name && p.name.trim().length > 0))
    .sort((a, b) => b.weight - a.weight);

  const anchored: AnchoredPoi[] = [];

  for (const p of namedSorted) {
    const normName = (p.name ?? '').trim().toLowerCase();

    // Deduplicate same POI coming from both MVT and Overpass (up to 24m apart)
    const isDup = anchored.some((k) => {
      if (k.poi.kind !== p.kind) return false;
      const d = Math.hypot(k.poi.x - p.x, k.poi.y - p.y);
      if (d < 24 && (k.poi.name ?? '').trim().toLowerCase() === normName) return true;
      return false;
    });
    if (isDup) continue;

    // Guarantee placement strictly inside an actual building polygon & off every road
    const maxSnapDist = p.kind === 'station' ? 24 : 18;
    const match = buildingIndex.findBuildingForPoi(p.x, p.y, maxSnapDist);
    if (!match) continue;

    const { building } = match;
    let placeX = match.x;
    let placeY = match.y;

    // Count existing POIs crowded within 4.5m on the same building
    let overlapCount = 0;
    for (const k of anchored) {
      if (Math.hypot(k.x - placeX, k.y - placeY) < 4.5) {
        overlapCount += 1;
      }
    }

    // Constrained fanning: ONLY move to a candidate point if it stays strictly inside
    // THIS building's roof polygon (outside holes) AND strictly off every road!
    if (overlapCount > 0) {
      let placed = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        const angle = (overlapCount + attempt) * 2.39996;
        const rad = 3.4 + Math.floor(attempt / 4) * 2.4;
        const candX = placeX + Math.cos(angle) * rad;
        const candY = placeY + Math.sin(angle) * rad;
        if (!pointInBuilding(candX, candY, building)) continue;
        if (isOnRoad(candX, candY)) continue;
        if (anchored.every((k) => Math.hypot(k.x - candX, k.y - candY) >= 3.2)) {
          placeX = candX;
          placeY = candY;
          placed = true;
          break;
        }
      }
      // If the roof is too tiny to spread further, try the building's center anchor
      if (
        !placed &&
        Math.hypot(building.anchorX - placeX, building.anchorY - placeY) > 1.5 &&
        anchored.every((k) => Math.hypot(k.x - building.anchorX, k.y - building.anchorY) >= 2.8)
      ) {
        placeX = building.anchorX;
        placeY = building.anchorY;
      }
    }

    anchored.push({
      poi: p,
      x: placeX,
      y: placeY,
      roofY: building.heightMeters,
      building,
    });
  }

  return anchored;
}

/**
 * Lossless per-category spatial clustering for mid-zoom and far-zoom overviews:
 * - Clusters EVERY category independently (`shop`, `food`, `office`, `culture`, `hotel`,
 *   `school`, `hospital`, `station`, `park`, `generic`) — NO category is ever discarded!
 * - Every cluster pin is anchored strictly on a real building roof from its member POIs
 *   (NEVER averaged into the middle of a street!).
 * - When two clusters of different categories sit very close, gently selects an alternate
 *   member building roof within the cluster so both categories stay legible side-by-side.
 */
function buildCategoryClusters(
  anchoredPois: AnchoredPoi[],
  clusterRadiusM: number,
  crossCategorySpacingM: number,
  isOnRoad: (x: number, y: number) => boolean
): PoiCluster[] {
  const byKind = new Map<PoiKind, AnchoredPoi[]>();
  for (const item of anchoredPois) {
    let arr = byKind.get(item.poi.kind);
    if (!arr) {
      arr = [];
      byKind.set(item.poi.kind, arr);
    }
    arr.push(item);
  }

  const allClusters: PoiCluster[] = [];

  for (const [kind, items] of byKind.entries()) {
    // Seed clusters from highest-importance POIs first
    const sorted = [...items].sort((a, b) => b.poi.weight - a.poi.weight);
    const kindClusters: Array<{
      sumX: number;
      sumY: number;
      members: AnchoredPoi[];
      maxWeight: number;
      totalWeight: number;
    }> = [];

    for (const item of sorted) {
      let bestCluster: (typeof kindClusters)[number] | null = null;
      let bestDist = clusterRadiusM;

      for (const c of kindClusters) {
        const cx = c.sumX / c.members.length;
        const cy = c.sumY / c.members.length;
        const d = Math.hypot(cx - item.x, cy - item.y);
        if (d < bestDist) {
          bestDist = d;
          bestCluster = c;
        }
      }

      if (bestCluster) {
        bestCluster.members.push(item);
        bestCluster.sumX += item.x;
        bestCluster.sumY += item.y;
        bestCluster.totalWeight += item.poi.weight;
        if (item.poi.weight > bestCluster.maxWeight) {
          bestCluster.maxWeight = item.poi.weight;
        }
      } else {
        kindClusters.push({
          sumX: item.x,
          sumY: item.y,
          members: [item],
          maxWeight: item.poi.weight,
          totalWeight: item.poi.weight,
        });
      }
    }

    // Snap each cluster to its member building closest to the centroid (strictly on a roof!)
    for (const c of kindClusters) {
      const avgX = c.sumX / c.members.length;
      const avgY = c.sumY / c.members.length;
      let bestMember = c.members[0];
      let bestD = Infinity;
      for (const m of c.members) {
        const d = Math.hypot(m.x - avgX, m.y - avgY);
        if (d < bestD) {
          bestD = d;
          bestMember = m;
        }
      }

      allClusters.push({
        kind,
        x: bestMember.x,
        y: bestMember.y,
        roofY: bestMember.roofY,
        count: c.members.length,
        maxWeight: c.maxWeight,
        totalWeight: c.totalWeight,
        members: c.members,
      });
    }
  }

  // Sort by importance so major landmarks claim their primary roof first,
  // while other categories deconflict cleanly onto alternate member buildings — ZERO drops!
  allClusters.sort(
    (a, b) =>
      b.maxWeight + Math.min(3, b.count * 0.35) - (a.maxWeight + Math.min(3, a.count * 0.35))
  );

  const placedCoords: Array<{ x: number; y: number }> = [];

  for (const cluster of allClusters) {
    const conflicts = (px: number, py: number) =>
      placedCoords.some((o) => Math.hypot(o.x - px, o.y - py) < crossCategorySpacingM);

    if (conflicts(cluster.x, cluster.y)) {
      if (cluster.members.length > 1) {
        // Pick the member building roof that maximizes clearance from already-placed clusters
        let bestMember = cluster.members[0];
        let bestClearance = -1;
        for (const m of cluster.members) {
          let minClear = Infinity;
          for (const o of placedCoords) {
            const d = Math.hypot(o.x - m.x, o.y - m.y);
            if (d < minClear) minClear = d;
          }
          if (minClear > bestClearance) {
            bestClearance = minClear;
            bestMember = m;
          }
        }
        cluster.x = bestMember.x;
        cluster.y = bestMember.y;
        cluster.roofY = bestMember.roofY;
      } else {
        // Single-member cluster sharing a large building with another category:
        // try nudging to another strictly-interior off-road point on the SAME building roof
        const b = cluster.members[0].building;
        let bestX = cluster.x;
        let bestY = cluster.y;
        let bestClear = -1;
        for (let attempt = 0; attempt < 10; attempt++) {
          const angle = attempt * 2.39996;
          const rad = 4.5 + Math.floor(attempt / 5) * 4.0;
          const cx = cluster.x + Math.cos(angle) * rad;
          const cy = cluster.y + Math.sin(angle) * rad;
          if (!pointInBuilding(cx, cy, b) || isOnRoad(cx, cy)) continue;
          let minClear = Infinity;
          for (const o of placedCoords) {
            const d = Math.hypot(o.x - cx, o.y - cy);
            if (d < minClear) minClear = d;
          }
          if (minClear > bestClear) {
            bestClear = minClear;
            bestX = cx;
            bestY = cy;
          }
        }
        cluster.x = bestX;
        cluster.y = bestY;
      }
    }

    placedCoords.push({ x: cluster.x, y: cluster.y });
  }

  return allClusters;
}

// ---------------------------------------------------------------------------
// 3-Tier 3D POI Builder
// ---------------------------------------------------------------------------

/**
 * 3-tier building-anchored 3D POI system:
 *  - Tier 0 (`dist <= 265m`): Individual named POIs strictly on their actual building roofs
 *    (full OSM name cards near focus, clean category badges in periphery).
 *  - Tier 1 (`265m < dist <= 560m`): Block-level per-category clusters (`radius = 52m`)
 *    across ALL categories — every cluster stands on a real member building roof.
 *  - Tier 2 (`dist > 560m`): District-level per-category clusters (`radius = 128m`)
 *    merging nearby blocks into larger `×N` badges so NO category ever vanishes on zoom-out!
 */
export function buildTilePoiIconsGroup(
  tile: NormalizedTileData,
  _maxAnisotropy: number,
  isMobile = false,
  sharedPool?: PoiSharedResourcePool
): {
  group: THREE.Group;
  updateForCameraDistance: (
    dist: number,
    focusX?: number,
    focusZ?: number,
    budget?: PoiLodFrameBudget,
    detailMode?: LabelsDetailMode
  ) => void;
  dispose: () => void;
} {
  const ownsPool = !sharedPool;
  const pool = sharedPool ?? createPoiSharedResourcePool();

  const group = new THREE.Group();
  group.name = `pois_${tile.tileKey}`;

  const individualGroup = new THREE.Group();
  individualGroup.name = `poi_individuals_${tile.tileKey}`;
  const midClusterGroup = new THREE.Group();
  midClusterGroup.name = `poi_mid_clusters_${tile.tileKey}`;
  const farClusterGroup = new THREE.Group();
  farClusterGroup.name = `poi_far_clusters_${tile.tileKey}`;
  group.add(individualGroup, midClusterGroup, farClusterGroup);

  // Build shared road-clearance spatial index and anchor ALL valid named POIs strictly onto building roofs
  const isOnRoad = buildRoadClearanceTester(tile.roads);
  const anchoredPois = prepareAnchoredBuildingPois(tile.pois, tile.buildings, isOnRoad);

  const tmpMatrix = new THREE.Matrix4();
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const zeroScale = new THREE.Vector3(0, 0, 0);
  const tmpColor = new THREE.Color();

  // Helper to instantiate a cluster tier group with ONE InstancedMesh for all cluster stems
  const populateClusterGroup = (
    targetGroup: THREE.Group,
    clusters: PoiCluster[],
    pinH: number,
    baseSingleSize: number,
    baseGroupSize: number
  ): { entries: ClusterVisualEntry[]; stemMesh: THREE.InstancedMesh | null } => {
    const entries: ClusterVisualEntry[] = [];
    const stemMesh =
      clusters.length > 0
        ? new THREE.InstancedMesh(pool.clusterStemGeo, pool.instancedStemMat, clusters.length)
        : null;
    if (stemMesh) {
      stemMesh.frustumCulled = false;
      targetGroup.add(stemMesh);
    }

    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const spMat = pool.getIconSpriteMaterial(c.kind, c.count);

      const isMajor =
        c.kind === 'station' ||
        c.kind === 'hospital' ||
        c.kind === 'school' ||
        c.count >= 4 ||
        c.maxWeight >= 2.3;
      const iconSize = c.count > 1 || isMajor ? baseGroupSize : baseSingleSize;

      const sprite = new THREE.Sprite(spMat);
      sprite.position.set(c.x, c.roofY + pinH + 3.0, c.y);
      sprite.scale.set(iconSize, iconSize, 1);
      sprite.renderOrder = c.count > 1 ? 21 : isMajor ? 20 : 19;
      targetGroup.add(sprite);

      if (stemMesh) {
        tmpPos.set(c.x, c.roofY + pinH * 0.5, c.y);
        tmpScale.set(1, pinH, 1);
        tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
        stemMesh.setMatrixAt(i, tmpMatrix);
        tmpColor.setHex((POI_STYLE[c.kind] ?? POI_STYLE.generic).stemHex);
        stemMesh.setColorAt(i, tmpColor);
      }

      entries.push({
        sprite,
        iconSize,
        count: c.count,
        isMajor,
        x: c.x,
        y: c.y,
        roofY: c.roofY,
        pinH,
      });
    }

    if (stemMesh) {
      stemMesh.instanceMatrix.needsUpdate = true;
      if (stemMesh.instanceColor) stemMesh.instanceColor.needsUpdate = true;
    }

    return { entries, stemMesh };
  };

  // Tier 1: Mid-zoom block clusters (radius 52m, all categories preserved!)
  const midClusters = buildCategoryClusters(anchoredPois, 52, 16, isOnRoad);
  const { entries: midClusterEntries, stemMesh: midStemMesh } = populateClusterGroup(
    midClusterGroup,
    midClusters,
    10.5,
    10.5,
    13.5
  );

  // Tier 2: Far-zoom district clusters (radius 128m, all categories preserved!)
  const farClusters = buildCategoryClusters(anchoredPois, 128, 26, isOnRoad);
  const { entries: farClusterEntries, stemMesh: farStemMesh } = populateClusterGroup(
    farClusterGroup,
    farClusters,
    14.0,
    12.5,
    16.5
  );

  // Tier 0: Individual per-building POIs (shared SpriteMaterials + single InstancedMesh for all stems)
  const individualEntries: IndividualPoiEntry[] = [];
  const individualStemMesh =
    anchoredPois.length > 0
      ? new THREE.InstancedMesh(pool.pinStemGeo, pool.instancedStemMat, anchoredPois.length)
      : null;
  if (individualStemMesh) {
    individualStemMesh.frustumCulled = false;
    individualGroup.add(individualStemMesh);
  }

  for (let i = 0; i < anchoredPois.length; i++) {
    const item = anchoredPois[i];
    const { poi, x, y, roofY } = item;
    const iconMat = pool.getIconSpriteMaterial(poi.kind, 1);

    const isMajor =
      poi.kind === 'station' ||
      poi.kind === 'school' ||
      poi.kind === 'hospital' ||
      poi.weight >= 2.3;

    const iconSize = isMajor ? 10.2 : 8.0;
    const detailH = isMajor ? 15.2 : 13.0;
    const detailW = detailH * (384 / 136);
    const pinH = isMajor ? 8.2 : 5.8;
    const baseOrder = isMajor ? 21 : 19;

    const sprite = new THREE.Sprite(iconMat);
    sprite.position.set(x, roofY + pinH + 2.5, y);
    sprite.scale.set(iconSize, iconSize, 1);
    sprite.renderOrder = baseOrder;
    individualGroup.add(sprite);

    if (individualStemMesh) {
      tmpPos.set(x, roofY + pinH * 0.5, y);
      tmpScale.set(1, pinH, 1);
      tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
      individualStemMesh.setMatrixAt(i, tmpMatrix);
      tmpColor.setHex((POI_STYLE[poi.kind] ?? POI_STYLE.generic).stemHex);
      individualStemMesh.setColorAt(i, tmpColor);
    }

    individualEntries.push({
      poi,
      x,
      y,
      roofY,
      pinH,
      baseOrder,
      sprite,
      iconMat,
      detailMat: null,
      detailTex: null,
      iconSize,
      detailW,
      detailH,
      isMajor,
      showingDetail: false,
      stemVisible: true,
    });
  }

  if (individualStemMesh) {
    individualStemMesh.instanceMatrix.needsUpdate = true;
    if (individualStemMesh.instanceColor) {
      individualStemMesh.instanceColor.needsUpdate = true;
    }
  }

  // Freeze entire POI subtree so Three.js never traverses hundreds of static sprites each frame
  freezeStaticSubtree(group);

  const tileCenterX = (tile.boundsMeters.minX + tile.boundsMeters.maxX) * 0.5;
  const tileCenterY = (tile.boundsMeters.minY + tile.boundsMeters.maxY) * 0.5;

  const MAX_ACTIVE_DETAIL_PER_TILE = isMobile ? 24 : 56;
  let activeDetailCount = 0;
  let currentTier: 0 | 1 | 2 = 2;
  let lastDist = -1;
  let lastFocusX = Number.NaN;
  let lastFocusZ = Number.NaN;
  let lastDetailMode: LabelsDetailMode | null = null;
  let lastClusterStemMajorMode: boolean | null = null;
  let hasPendingDetails = false;

  const syncClusterStemsForDetail = (
    entries: ClusterVisualEntry[],
    stemMesh: THREE.InstancedMesh | null,
    majorOnly: boolean
  ) => {
    if (!stemMesh) return;
    for (let i = 0; i < entries.length; i++) {
      const c = entries[i];
      if (!majorOnly || c.isMajor) {
        tmpPos.set(c.x, c.roofY + c.pinH * 0.5, c.y);
        tmpScale.set(1, c.pinH, 1);
        tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
      } else {
        tmpPos.set(c.x, c.roofY, c.y);
        tmpMatrix.compose(tmpPos, tmpQuat, zeroScale);
      }
      stemMesh.setMatrixAt(i, tmpMatrix);
    }
    stemMesh.instanceMatrix.needsUpdate = true;
  };

  const evictDetailTexture = (e: IndividualPoiEntry) => {
    if (!e.detailTex) return;
    if (e.showingDetail) {
      e.showingDetail = false;
      e.sprite.material = e.iconMat;
      e.sprite.renderOrder = e.baseOrder;
    }
    if (e.detailMat) {
      e.detailMat.dispose();
      e.detailMat = null;
    }
    e.detailTex.dispose();
    e.detailTex = null;
    activeDetailCount = Math.max(0, activeDetailCount - 1);
  };

  const evictAllDetailTextures = () => {
    if (activeDetailCount === 0) return;
    for (const e of individualEntries) {
      if (e.detailTex) evictDetailTexture(e);
    }
  };

  const updateForCameraDistance = (
    dist: number,
    focusX = 0,
    focusZ = 0,
    budget?: PoiLodFrameBudget,
    detailMode: LabelsDetailMode = 'all'
  ) => {
    if (detailMode === 'hidden') {
      if (lastDetailMode !== 'hidden') {
        lastDetailMode = 'hidden';
        group.visible = false;
        hasPendingDetails = false;
        evictAllDetailTextures();
      }
      return;
    }

    const majorOnly = detailMode === 'major';
    const detailChanged = detailMode !== lastDetailMode;
    if (lastClusterStemMajorMode !== majorOnly) {
      lastClusterStemMajorMode = majorOnly;
      syncClusterStemsForDetail(midClusterEntries, midStemMesh, majorOnly);
      syncClusterStemsForDetail(farClusterEntries, farStemMesh, majorOnly);
    }

    // Hysteresis around tier thresholds prevents thrashing & texture rebuilds on small wheel notches
    let tier: 0 | 1 | 2 = currentTier;
    if (currentTier === 0) {
      if (dist > 585) tier = 2;
      else if (dist > 282) tier = 1;
    } else if (currentTier === 1) {
      if (dist <= 265) tier = 0;
      else if (dist > 585) tier = 2;
    } else {
      if (dist <= 265) tier = 0;
      else if (dist <= 560) tier = 1;
    }

    const tierChanged = tier !== currentTier;
    const cameraBarelyMoved =
      !detailChanged &&
      !tierChanged &&
      Math.abs(dist - lastDist) < 1.0 &&
      Math.abs(focusX - lastFocusX) < 1.5 &&
      Math.abs(focusZ - lastFocusZ) < 1.5;

    if (cameraBarelyMoved && !(tier === 0 && hasPendingDetails)) {
      return;
    }

    group.visible = true;
    lastDetailMode = detailMode;
    currentTier = tier;
    lastDist = dist;
    lastFocusX = focusX;
    lastFocusZ = focusZ;

    individualGroup.visible = tier === 0;
    midClusterGroup.visible = tier === 1;
    farClusterGroup.visible = tier === 2;

    if (tier === 2) {
      hasPendingDetails = false;
      evictAllDetailTextures();
      const iconScale = THREE.MathUtils.clamp(dist / 420, 1.05, 2.55);
      if (farStemMesh) farStemMesh.visible = dist < 960;
      for (const c of farClusterEntries) {
        const vis = !majorOnly || c.isMajor;
        c.sprite.visible = vis;
        if (!vis) continue;
        const sizeBoost = c.count >= 8 ? 1.12 : 1.0;
        const s = c.iconSize * iconScale * sizeBoost;
        c.sprite.scale.set(s, s, 1);
        refreshObjectMatrix(c.sprite);
      }
      return;
    }

    if (tier === 1) {
      hasPendingDetails = false;
      if (dist > 380) {
        evictAllDetailTextures();
      }
      const iconScale = THREE.MathUtils.clamp(dist / 310, 0.88, 1.58);
      if (midStemMesh) midStemMesh.visible = true;
      for (const c of midClusterEntries) {
        const vis = !majorOnly || c.isMajor;
        c.sprite.visible = vis;
        if (!vis) continue;
        const s = c.iconSize * iconScale;
        c.sprite.scale.set(s, s, 1);
        refreshObjectMatrix(c.sprite);
      }
      return;
    }

    // Tier 0: Close-zoom individual building POIs
    const tileDx = tileCenterX - focusX;
    const tileDy = tileCenterY - focusZ;
    const maxTileDist = dist * 3.0 + 560;
    if (tileDx * tileDx + tileDy * tileDy > maxTileDist * maxTileDist) {
      individualGroup.visible = false;
      hasPendingDetails = false;
      evictAllDetailTextures();
      return;
    }

    const iconScale = THREE.MathUtils.clamp(dist / 245, 0.72, 1.28);
    const detailScale = THREE.MathUtils.clamp(dist / 235, 0.62, 1.12);

    const maxIconRadius = Math.max(380, dist * 2.0);
    const maxIconRadiusSq = maxIconRadius * maxIconRadius;
    const detailRadius = Math.max(240, dist * 1.45);
    const detailRadiusSq = detailRadius * detailRadius;
    const evictRadius = detailRadius * 1.22;
    const evictRadiusSq = evictRadius * evictRadius;

    const inDetailRange: Array<{ e: IndividualPoiEntry; dfSq: number }> = [];
    const activeEntries: Array<{ e: IndividualPoiEntry; dfSq: number }> = [];
    let stemMatrixDirty = false;

    for (let i = 0; i < individualEntries.length; i++) {
      const e = individualEntries[i];
      const dx = e.x - focusX;
      const dy = e.y - focusZ;
      const dfSq = dx * dx + dy * dy;
      const visible = (!majorOnly || e.isMajor) && dfSq <= maxIconRadiusSq;
      e.sprite.visible = visible;

      if (e.stemVisible !== visible) {
        e.stemVisible = visible;
        if (individualStemMesh) {
          if (visible) {
            tmpPos.set(e.x, e.roofY + e.pinH * 0.5, e.y);
            tmpScale.set(1, e.pinH, 1);
            tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
          } else {
            tmpPos.set(e.x, e.roofY, e.y);
            tmpMatrix.compose(tmpPos, tmpQuat, zeroScale);
          }
          individualStemMesh.setMatrixAt(i, tmpMatrix);
          stemMatrixDirty = true;
        }
      }

      if (!visible || dfSq > evictRadiusSq) {
        if (e.detailTex) evictDetailTexture(e);
        if (!visible) continue;
      }

      if (dfSq <= detailRadiusSq) {
        inDetailRange.push({ e, dfSq });
      }
      if (e.detailTex) {
        activeEntries.push({ e, dfSq });
      }
    }

    if (stemMatrixDirty && individualStemMesh) {
      individualStemMesh.instanceMatrix.needsUpdate = true;
    }

    inDetailRange.sort((a, b) => a.dfSq - b.dfSq);
    const desiredCount = Math.min(MAX_ACTIVE_DETAIL_PER_TILE, inDetailRange.length);
    const desiredSet = new Set<IndividualPoiEntry>();
    const missingDesired: Array<{ e: IndividualPoiEntry; dfSq: number }> = [];

    for (let i = 0; i < desiredCount; i++) {
      const item = inDetailRange[i];
      desiredSet.add(item.e);
      if (!item.e.detailTex) {
        missingDesired.push(item);
      }
    }

    if (missingDesired.length > 0 && activeDetailCount + missingDesired.length > MAX_ACTIVE_DETAIL_PER_TILE) {
      const evictCandidates = activeEntries
        .filter((item) => !desiredSet.has(item.e))
        .sort((a, b) => b.dfSq - a.dfSq);

      let evictIdx = 0;
      for (const wanted of missingDesired) {
        if (activeDetailCount < MAX_ACTIVE_DETAIL_PER_TILE) break;
        if (evictIdx >= evictCandidates.length) break;
        const farthest = evictCandidates[evictIdx];
        if (
          farthest.dfSq > detailRadiusSq ||
          Math.sqrt(farthest.dfSq) > Math.sqrt(wanted.dfSq) + 10
        ) {
          evictDetailTexture(farthest.e);
          farthest.e.sprite.scale.set(farthest.e.iconSize * iconScale, farthest.e.iconSize * iconScale, 1);
          refreshObjectMatrix(farthest.e.sprite);
          evictIdx += 1;
        } else {
          break;
        }
      }
    }

    let remainingMissing = missingDesired.length;
    if (remainingMissing > 0 && activeDetailCount < MAX_ACTIVE_DETAIL_PER_TILE) {
      const frameBudget: PoiLodFrameBudget = budget ?? {
        remainingCreates: isMobile ? 2 : 3,
        deadlineMs: performance.now() + (isMobile ? 1.5 : 2.5),
      };

      for (const item of missingDesired) {
        if (
          activeDetailCount >= MAX_ACTIVE_DETAIL_PER_TILE ||
          frameBudget.remainingCreates <= 0 ||
          performance.now() >= frameBudget.deadlineMs
        ) {
          break;
        }
        const e = item.e;
        const tex = createIndividualDetailTexture(e.poi);
        e.detailTex = tex;
        e.detailMat = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        });
        activeDetailCount += 1;
        frameBudget.remainingCreates -= 1;
        remainingMissing -= 1;
      }
    }

    hasPendingDetails = remainingMissing > 0 && activeDetailCount < MAX_ACTIVE_DETAIL_PER_TILE;

    for (const e of individualEntries) {
      if (!e.sprite.visible) continue;
      const useDetail = e.detailTex !== null && e.detailMat !== null && desiredSet.has(e);
      if (e.showingDetail !== useDetail) {
        e.showingDetail = useDetail;
        e.sprite.material = useDetail ? e.detailMat! : e.iconMat;
        e.sprite.renderOrder = useDetail ? e.baseOrder + 2 : e.baseOrder;
      }

      if (useDetail) {
        e.sprite.scale.set(e.detailW * detailScale, e.detailH * detailScale, 1);
      } else {
        e.sprite.scale.set(e.iconSize * iconScale, e.iconSize * iconScale, 1);
      }
      refreshObjectMatrix(e.sprite);
    }
  };

  return {
    group,
    updateForCameraDistance,
    dispose: () => {
      evictAllDetailTextures();
      individualStemMesh?.dispose();
      midStemMesh?.dispose();
      farStemMesh?.dispose();
      if (ownsPool) {
        pool.dispose();
      }
    },
  };
}
