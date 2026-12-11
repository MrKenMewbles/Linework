import type { BuildingFootprint, NormalizedTileData, RoadGraph, Vec2 } from '../types/map';
import { projectPointToRoadGraph } from '../map/roadGraph';

export const DEPOT_BUILDING_RULES = {
  maxHeightMeters: 18,
  minAreaM2: 160,
  maxAreaM2: 6500,
  maxRoadDistMeters: 55,
  pickMarginMeters: 12,
} as const;

const PROTECTED_POI_KINDS = new Set([
  'station',
  'hospital',
  'university',
  'museum',
  'landmark',
  'school',
  'stadium',
]);

export interface DepotCandidateEval {
  ok: boolean;
  reason?: string;
  buildingId?: string;
  footprint?: Vec2[];
  centroidX?: number;
  centroidY?: number;
  areaM2?: number;
  heightMeters?: number;
  edgeId?: string;
  roadAccessX?: number;
  roadAccessY?: number;
}

function polygonAreaAndCentroid(pts: Vec2[]): { area: number; cx: number; cy: number } {
  if (pts.length < 3) return { area: 0, cx: 0, cy: 0 };
  let sum = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = a.x * b.y - b.x * a.y;
    sum += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  const area = Math.abs(sum) * 0.5;
  if (Math.abs(sum) < 1e-6) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { area: 0, cx: sx / pts.length, cy: sy / pts.length };
  }
  return { area, cx: cx / (3 * sum), cy: cy / (3 * sum) };
}

function pointInPolygon(x: number, y: number, pts: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToPolygonDistSq(x: number, y: number, pts: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lenSq)) : 0;
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const dSq = (x - px) * (x - px) + (y - py) * (y - py);
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * Evaluates whether the building at (worldX, worldY) can be converted into a Bus Depot.
 * Shared between SceneManager (60fps hover preview) and CoreEngine (authoritative validation).
 */
export function evaluateBuildingForDepot(
  tiles: Iterable<NormalizedTileData>,
  roadGraph: RoadGraph | null,
  occupiedBuildingIds: ReadonlySet<string>,
  worldX: number,
  worldY: number
): DepotCandidateEval {
  const maxPickSq = DEPOT_BUILDING_RULES.pickMarginMeters * DEPOT_BUILDING_RULES.pickMarginMeters;
  let picked: { building: BuildingFootprint; tile: NormalizedTileData; distSq: number } | null = null;

  for (const tile of tiles) {
    const b = tile.boundsMeters;
    if (
      worldX < b.minX - 20 ||
      worldX > b.maxX + 20 ||
      worldY < b.minY - 20 ||
      worldY > b.maxY + 20
    ) {
      continue;
    }
    for (const bldg of tile.buildings) {
      if (bldg.points.length < 3) continue;
      if (bldg.minHeightMeters && bldg.minHeightMeters > 0.5) continue;
      if (pointInPolygon(worldX, worldY, bldg.points)) {
        picked = { building: bldg, tile, distSq: 0 };
        break;
      }
      const dSq = pointToPolygonDistSq(worldX, worldY, bldg.points);
      if (dSq <= maxPickSq && (!picked || dSq < picked.distSq)) {
        picked = { building: bldg, tile, distSq: dSq };
      }
    }
    if (picked && picked.distSq === 0) break;
  }

  if (!picked) {
    return { ok: false, reason: 'Наведите на подходящее невысокое здание рядом с дорогой' };
  }

  const { building, tile } = picked;
  const { area, cx, cy } = polygonAreaAndCentroid(building.points);
  const roundedArea = Math.round(area);
  const roundedHeight = Math.round(building.heightMeters);

  const baseInfo = {
    buildingId: building.id,
    footprint: building.points.map((p) => ({ x: p.x, y: p.y })),
    centroidX: cx,
    centroidY: cy,
    areaM2: roundedArea,
    heightMeters: roundedHeight,
  };

  if (occupiedBuildingIds.has(building.id)) {
    return { ok: false, ...baseInfo, reason: 'Это здание уже переоборудовано в депо' };
  }

  if (building.heightMeters > DEPOT_BUILDING_RULES.maxHeightMeters) {
    return {
      ok: false,
      ...baseInfo,
      reason: `Слишком высокое здание (${roundedHeight} м, макс. ${DEPOT_BUILDING_RULES.maxHeightMeters} м — башни нельзя)`,
    };
  }

  if (area < DEPOT_BUILDING_RULES.minAreaM2) {
    return {
      ok: false,
      ...baseInfo,
      reason: `Слишком маленькое здание (${roundedArea} м², нужно ≥ ${DEPOT_BUILDING_RULES.minAreaM2} м²)`,
    };
  }

  if (area > DEPOT_BUILDING_RULES.maxAreaM2) {
    return {
      ok: false,
      ...baseInfo,
      reason: `Слишком крупный комплекс (${roundedArea} м², макс. ${DEPOT_BUILDING_RULES.maxAreaM2} м²)`,
    };
  }

  // Protect civic landmarks / hospitals / stations / museums
  for (const poi of tile.pois) {
    if (!PROTECTED_POI_KINDS.has(poi.kind)) continue;
    const d = Math.hypot(poi.x - cx, poi.y - cy);
    if (d <= 18 || pointInPolygon(poi.x, poi.y, building.points)) {
      return {
        ok: false,
        ...baseInfo,
        reason: `Нельзя переоборудовать важный объект${poi.name ? ` (${poi.name})` : ''}`,
      };
    }
  }

  const roadProj = roadGraph
    ? projectPointToRoadGraph(roadGraph, cx, cy, DEPOT_BUILDING_RULES.maxRoadDistMeters, false)
    : null;
  if (!roadProj) {
    return {
      ok: false,
      ...baseInfo,
      reason: `Нет подъезда к дороге в пределах ${DEPOT_BUILDING_RULES.maxRoadDistMeters} м`,
    };
  }

  return {
    ok: true,
    ...baseInfo,
    edgeId: roadProj.edgeId,
    roadAccessX: roadProj.snapX,
    roadAccessY: roadProj.snapY,
  };
}
