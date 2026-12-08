import type { TransitMode } from '../commands';
import { TRAFFIC_CONFIG, scaleCapexCents, type DifficultyId } from '../config/balance';
import type { DemandCell, LineLeg, TransitLineState } from '../state';
import type { RoadClass, RoadEdge, RoadGraph } from '../types/map';

/** Cost to paint & equip a dedicated bus/trolleybus lane on a street (cents per 100m) */
export const BUS_LANE_COST_PER_100M_CENTS = TRAFFIC_CONFIG.busLaneCostPer100mCents;

const TRAFFIC_CELL_RADIUS_M = TRAFFIC_CONFIG.cellRadiusMeters;
const ROAD_CLASS_BASE_LOAD: Record<RoadClass, number> = TRAFFIC_CONFIG.roadClassBaseLoad;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Computes static arterial traffic pressure (`edge.baseTrafficLoad` in 0..1) for every RoadEdge
 * from OSM road class (primary/secondary/tertiary > minor) + nearby urban demand density within 220m.
 */
export function computeRoadGraphTrafficLoads(
  roadGraph: RoadGraph,
  demandCells: DemandCell[]
): void {
  const edges = Object.values(roadGraph.edges);
  if (edges.length === 0) return;

  // Spatial bucket index over demand cells for fast O(E * localCells) aggregation
  const CELL_BUCKET = 240;
  const buckets = new Map<string, DemandCell[]>();
  let maxCellWeight = 1;
  for (const c of demandCells) {
    if (c.totalWeight > maxCellWeight) maxCellWeight = c.totalWeight;
    const bx = Math.floor(c.x / CELL_BUCKET);
    const by = Math.floor(c.y / CELL_BUCKET);
    const key = `${bx}_${by}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(c);
  }

  const rSq = TRAFFIC_CELL_RADIUS_M * TRAFFIC_CELL_RADIUS_M;
  const densityScores = new Map<string, number>();
  let p90Ref = 1;
  const rawDensities: number[] = [];

  for (const edge of edges) {
    if (edge.roadClass === 'tram' || edge.roadClass === 'pedestrian') {
      edge.baseTrafficLoad = 0;
      continue;
    }
    const pts = edge.points;
    const mid = pts[Math.floor(pts.length / 2)] ?? { x: 0, y: 0 };
    const bx = Math.floor(mid.x / CELL_BUCKET);
    const by = Math.floor(mid.y / CELL_BUCKET);
    let localDemand = 0;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(`${bx + dx}_${by + dy}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          const ddx = c.x - mid.x;
          const ddy = c.y - mid.y;
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 <= rSq) {
            const falloff = 1 - Math.sqrt(d2) / TRAFFIC_CELL_RADIUS_M;
            localDemand += c.totalWeight * (0.45 + 0.55 * falloff);
          }
        }
      }
    }

    densityScores.set(edge.id, localDemand);
    rawDensities.push(localDemand);
  }

  if (rawDensities.length > 0) {
    rawDensities.sort((a, b) => a - b);
    p90Ref = Math.max(
      1,
      rawDensities[Math.floor(rawDensities.length * 0.9)] ?? rawDensities[rawDensities.length - 1]
    );
  }

  for (const edge of edges) {
    if (edge.roadClass === 'tram' || edge.roadClass === 'pedestrian') {
      edge.baseTrafficLoad = 0;
      continue;
    }
    const classLoad = ROAD_CLASS_BASE_LOAD[edge.roadClass] ?? 0.22;
    const densityNorm = clamp01((densityScores.get(edge.id) ?? 0) / p90Ref);
    const widthBoost = edge.widthMeters >= 9 ? 0.08 : edge.widthMeters >= 7 ? 0.04 : 0;
    edge.baseTrafficLoad = clamp01(classLoad * 0.68 + densityNorm * 0.44 + widthBoost);
  }
}

/**
 * Smooth 24-hour urban road traffic intensity curve (0..1):
 *  - Morning rush peak (07:30–09:30): up to ~0.95
 *  - Evening rush peak (17:00–19:30): up to ~1.00
 *  - Midday: moderate ~0.42
 *  - Night (23:00–05:30): near-free flow ~0.06
 */
export function rushHourTrafficCurve(simTimeSec: number): number {
  const hourFloat = (((simTimeSec % 86400) + 86400) % 86400) / 3600;
  const morningPeak = Math.exp(-Math.pow((hourFloat - 8.5) / 1.15, 2)) * 0.92;
  const eveningPeak = Math.exp(-Math.pow((hourFloat - 18.1) / 1.35, 2)) * 0.96;
  const middayBase = Math.exp(-Math.pow((hourFloat - 13.2) / 3.4, 2)) * 0.4;
  const nightFloor = 0.05;
  return clamp01(nightFloor + Math.max(morningPeak, eveningPeak, middayBase));
}

/**
 * Quantizes traffic intensity into coarse buckets (step ~0.10) so TransitRouter
 * stays responsive to rush hours without thrashing its shortest-path cache every tick.
 */
export function getTrafficTimeBucket(simTimeSec: number): number {
  return Math.round(rushHourTrafficCurve(simTimeSec) * 10);
}

/**
 * Live congestion level (0..1) on a specific RoadEdge at `simTimeSec`.
 */
export function getEdgeCongestion(edge: RoadEdge | undefined, simTimeSec: number): number {
  if (!edge || edge.roadClass === 'tram') return 0;
  const base = edge.baseTrafficLoad ?? (ROAD_CLASS_BASE_LOAD[edge.roadClass] ?? 0.25);
  return clamp01(base * rushHourTrafficCurve(simTimeSec));
}

/**
 * Effective vehicle speed multiplier (0.38..1.0) on a road edge given transit mode & rush hour:
 *  - Trams: 1.0 (immune to car traffic, runs on segregated rails / right-of-way)
 *  - Buses & trolleybuses on dedicated `busLane`: 80% congestion reduction (`1 - c * 0.12`)
 *  - Buses & trolleybuses in mixed traffic: full congestion drag (`1 - c * 0.62`)
 */
export function getVehicleTrafficSpeedMultiplier(
  mode: TransitMode,
  edge: RoadEdge | undefined,
  simTimeSec: number
): number {
  if (mode === 'tram' || !edge) return 1.0;
  const congestion = getEdgeCongestion(edge, simTimeSec);
  if (congestion <= 0.01) return 1.0;
  if (edge.busLane) {
    return Math.max(
      TRAFFIC_CONFIG.busLaneMinSpeedMult,
      1 - congestion * TRAFFIC_CONFIG.busLaneDrag
    );
  }
  return Math.max(
    TRAFFIC_CONFIG.mixedTrafficMinSpeedMult,
    1 - congestion * TRAFFIC_CONFIG.mixedTrafficDrag
  );
}

/**
 * Resolves the RoadEdge currently under a vehicle at `distanceOnLeg` meters along a LineLeg.
 */
export function findRoadEdgeAtLegDistance(
  roadGraph: RoadGraph,
  leg: LineLeg,
  distanceOnLeg: number
): RoadEdge | undefined {
  if (leg.edgeIds.length === 0) return undefined;
  let accum = 0;
  for (let i = 0; i < leg.edgeIds.length; i++) {
    const edge = roadGraph.edges[leg.edgeIds[i]];
    if (!edge) continue;
    accum += edge.lengthMeters;
    if (distanceOnLeg <= accum) {
      return edge;
    }
  }
  return roadGraph.edges[leg.edgeIds[leg.edgeIds.length - 1]];
}

/**
 * Length-weighted average traffic speed multiplier & average congestion along a LineLeg.
 */
export function evaluateLegTraffic(
  roadGraph: RoadGraph,
  leg: LineLeg,
  mode: TransitMode,
  simTimeSec: number
): { speedMultiplier: number; avgCongestion: number; hasBusLane: boolean; busLaneRatio: number } {
  if (leg.edgeIds.length === 0) {
    return { speedMultiplier: 1.0, avgCongestion: 0, hasBusLane: false, busLaneRatio: 0 };
  }

  let totalLen = 0;
  let weightedTimeFactor = 0;
  let weightedCongestion = 0;
  let busLaneLen = 0;

  for (let i = 0; i < leg.edgeIds.length; i++) {
    const edge = roadGraph.edges[leg.edgeIds[i]];
    if (!edge) continue;
    const len = Math.max(1, edge.lengthMeters);
    totalLen += len;
    const mult = getVehicleTrafficSpeedMultiplier(mode, edge, simTimeSec);
    weightedTimeFactor += len / mult;
    weightedCongestion += len * getEdgeCongestion(edge, simTimeSec);
    if (edge.busLane) busLaneLen += len;
  }

  if (totalLen <= 0) {
    return { speedMultiplier: 1.0, avgCongestion: 0, hasBusLane: false, busLaneRatio: 0 };
  }

  const speedMultiplier = Math.max(
    TRAFFIC_CONFIG.mixedTrafficMinSpeedMult,
    Math.min(1.0, totalLen / weightedTimeFactor)
  );
  const avgCongestion = clamp01(weightedCongestion / totalLen);
  const busLaneRatio = clamp01(busLaneLen / totalLen);
  return {
    speedMultiplier,
    avgCongestion,
    hasBusLane: busLaneRatio >= 0.5,
    busLaneRatio,
  };
}

/**
 * Computes extra travel time delay (in sim-seconds) caused by traffic congestion on a leg.
 */
export function computeLegTrafficDelaySec(
  roadGraph: RoadGraph,
  leg: LineLeg,
  mode: TransitMode,
  baseEffectiveSpeedMps: number,
  simTimeSec: number
): number {
  if (mode === 'tram') return 0;
  const { speedMultiplier } = evaluateLegTraffic(roadGraph, leg, mode, simTimeSec);
  if (speedMultiplier >= 0.995) return 0;
  const freeFlowSec = leg.lengthMeters / Math.max(1.8, baseEffectiveSpeedMps);
  const actualSec = freeFlowSec / speedMultiplier;
  return Math.max(0, actualSec - freeFlowSec);
}

/**
 * Collects all eligible road edges along a bus/trolleybus line that do not yet have a dedicated bus lane
 * and computes total meters & CAPEX cost to upgrade the entire corridor.
 */
export function computeLineBusLaneUpgrade(
  roadGraph: RoadGraph,
  line: TransitLineState,
  restrictEdgeIds?: string[],
  difficulty?: DifficultyId
): {
  edgeIds: string[];
  lengthMeters: number;
  costCents: number;
  totalLineEdgeMeters: number;
  coveredBusLaneMeters: number;
} {
  if (line.mode === 'tram') {
    return {
      edgeIds: [],
      lengthMeters: 0,
      costCents: 0,
      totalLineEdgeMeters: 0,
      coveredBusLaneMeters: 0,
    };
  }

  const restrictSet = restrictEdgeIds && restrictEdgeIds.length > 0 ? new Set(restrictEdgeIds) : null;
  const seen = new Set<string>();
  const upgradeEdgeIds: string[] = [];
  let upgradeMeters = 0;
  let totalLineEdgeMeters = 0;
  let coveredBusLaneMeters = 0;

  const allLegs = line.isLoop ? line.legs : [...line.legs, ...line.returnLegs];
  for (const leg of allLegs) {
    for (const eid of leg.edgeIds) {
      if (seen.has(eid)) continue;
      seen.add(eid);
      const edge = roadGraph.edges[eid];
      if (!edge || edge.roadClass === 'tram') continue;
      totalLineEdgeMeters += edge.lengthMeters;
      if (edge.busLane) {
        coveredBusLaneMeters += edge.lengthMeters;
        continue;
      }
      if (restrictSet && !restrictSet.has(eid)) continue;
      upgradeEdgeIds.push(eid);
      upgradeMeters += edge.lengthMeters;
    }
  }

  const baseCostCents =
    upgradeMeters > 0
      ? Math.max(
          TRAFFIC_CONFIG.busLaneMinCostCents,
          Math.round((upgradeMeters / 100) * BUS_LANE_COST_PER_100M_CENTS)
        )
      : 0;
  const costCents = scaleCapexCents(baseCostCents, difficulty);

  return {
    edgeIds: upgradeEdgeIds,
    lengthMeters: Math.round(upgradeMeters),
    costCents,
    totalLineEdgeMeters: Math.round(totalLineEdgeMeters),
    coveredBusLaneMeters: Math.round(coveredBusLaneMeters),
  };
}
