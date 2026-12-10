import type { BuildingFootprint, NormalizedTileData, PoiPoint, TileKey } from '../types/map';
import type { PlannedStopDraft, TransitMode } from '../commands';
import {
  BUS_MODELS,
  BUS_PHYSICAL_TIME_SCALE,
  DEFAULT_FARE_CENTS,
  DEMAND_CONFIG,
  ECONOMY_CONFIG,
  STOP_BUILD_COST_CENTS,
  TRAM_STOP_BUILD_COST_CENTS,
  TRAM_TRACK_COST_PER_100M_CENTS,
  getDifficultyPreset,
  scaleCapexCents,
  type BlueprintDemandCell,
  type BlueprintLegForecast,
  type BlueprintLineForecast,
  type DemandCell,
  type DemandCellAnalytics,
  type DemandLevel,
  type LineEditDemandCell,
  type LineEditDemandOverlay,
  type ModeSplitBreakdown,
  type StopDesireTarget,
  type WorldState,
} from '../state';
import {
  findShortestRoadPath,
  getShortestUndirectedRoadDistanceMeters,
} from '../map/roadGraph';
import { makeTileKey } from '../map/projection';
import type { TransitRouter } from './transitGraph';

export const DEMAND_CELL_SIZE_M: number = DEMAND_CONFIG.cellSizeMeters;
export const STOP_CATCHMENT_RADIUS_M: number = DEMAND_CONFIG.stopCatchmentRadiusMeters;

/**
 * Realistic urban walking-vs-transit mode split by trip distance:
 *  - <=100m: ~4% (almost everyone walks)
 *  - 300m:   ~27% (most walk, but elderly / hurried / tourists still hop on for 1-2 stops)
 *  - 420m:   50%
 *  - 650m:   ~85%
 *  - 900m+:  ~97-100%, with gentle gravity decay beyond 2.4 km
 */
export function computeTransitDistanceFactor(distMeters: number): number {
  if (distMeters < 100) return 0.04;
  const walkDeterrence = 1 / (1 + Math.exp(-(distMeters - 420) / 120));
  const { longDecayStartMeters, longDecaySpanMeters, longDecayExponent } = DEMAND_CONFIG.logit;
  const longDecay =
    distMeters <= longDecayStartMeters
      ? 1.0
      : 1 / (1 + Math.pow((distMeters - longDecayStartMeters) / longDecaySpanMeters, longDecayExponent));
  return Math.max(0.04, walkDeterrence * longDecay);
}

export interface StopCatchmentProfile {
  res: number;
  work: number;
  fun: number;
}

/**
 * Purpose-segmented gravity affinity between an origin stop and destination stop,
 * dynamically shifted by the 24-hour urban rhythm:
 *  - Morning rush: strong Home -> Work commuter pull
 *  - Midday: balanced Shop/Leisure & Business inter-office travel
 *  - Evening rush: strong Work -> Home return + Home/Work -> Dining/Culture
 */
export function computePurposeAffinity(
  orig: StopCatchmentProfile,
  dest: StopCatchmentProfile,
  timeCurve: { morningCommuteBias: number; eveningReturnBias: number }
): number {
  const m = timeCurve.morningCommuteBias;
  const e = timeCurve.eveningReturnBias;

  const homeToWork = orig.res * dest.work * (0.45 + 1.45 * m);
  const workToHome = orig.work * dest.res * (0.4 + 1.5 * e);
  const toLeisure =
    (orig.res * 0.55 + orig.work * 0.45 + orig.fun * 0.3) * dest.fun * (0.65 + 0.45 * e);
  const leisureReturn = orig.fun * dest.res * (0.45 + 0.65 * e);
  const business = orig.work * dest.work * 0.25;

  return Math.max(0.01, homeToWork + workToHome + toLeisure + leisureReturn + business);
}

export const AVG_DAILY_TIME_CURVE = {
  morningCommuteBias: 0.25,
  eveningReturnBias: 0.28,
} as const;

/**
 * Multinomial Logit mode-split model comparing Public Transit vs Walking vs Private Car.
 * All mode speeds and travel times are calibrated to the shared BUS_PHYSICAL_TIME_SCALE,
 * evaluating pure transitTimeSec (wait + ride + walk transfer) once alongside access/egress,
 * transfer friction, and single-source fare elasticity.
 *
 * This is the ONLY place where short trips are penalised beyond the physical walk cost:
 * rides shorter than `minUsefulRideMeters` (measured on the stop-to-stop ride when `rideMeters`
 * is given, otherwise on the trip distance) are stubs with zero transit share.
 */
export function computeTransitModeShare(
  distMeters: number,
  transitTimeSec: number,
  transfers: number,
  fareCents: number,
  fareSensitivityMult = 1.0,
  rideMeters?: number
): number {
  const L = DEMAND_CONFIG.logit;
  const usefulRide = computeUsefulRideFactor(Math.min(distMeters, rideMeters ?? distMeters));
  if (usefulRide <= 0) return 0;

  // 1. Walking generalized cost in real physical seconds + steep fatigue past 600m
  const walkFatigueSec =
    distMeters > L.walkFatigueStartMeters
      ? Math.pow((distMeters - L.walkFatigueStartMeters) / L.walkFatigueDivisorMeters, L.walkFatigueExponent) *
        L.walkFatigueWeightSec
      : 0;
  const costWalk = distMeters / L.walkSpeedMps + walkFatigueSec;

  // 2. Private car generalized cost in real physical seconds (~26 km/h urban traffic + parking/congestion)
  const costCar = distMeters / L.carSpeedMps + L.carBaseCostSec;

  // 3. Public transit generalized cost (pure wait+ride+walk + access/egress + transfer friction + fare)
  const transferFrictionSec = transfers * L.transferFrictionSec;
  const fareRatio = Math.max(ECONOMY_CONFIG.minFareCents, fareCents) / DEFAULT_FARE_CENTS;
  const overBase = Math.max(0, fareRatio - 1);
  const fareTimeEquivSec =
    (fareRatio * L.fareBaseEquivSec + overBase * overBase * L.fareOverBasePenaltySec) *
    fareSensitivityMult;
  const costTransit = Math.max(
    L.minTransitCostSec,
    transitTimeSec + L.accessEgressSec + transferFrictionSec + fareTimeEquivSec
  );

  // Softmax / Logit choice probability (shift by minCost for numerical stability)
  const minCost = Math.min(costWalk, costCar, costTransit);
  const uTransit = Math.exp(-L.beta * (costTransit - minCost));
  const uWalk = Math.exp(-L.beta * (costWalk - minCost));
  const uCar = Math.exp(-L.beta * (costCar - minCost));
  const logitShare = uTransit / (uTransit + uWalk + uCar);

  // Gentle long-distance gravity decay (short trips are already handled by the walk cost + stub cutoff)
  const longDecay =
    distMeters <= L.longDecayStartMeters
      ? 1.0
      : 1 / (1 + Math.pow((distMeters - L.longDecayStartMeters) / L.longDecaySpanMeters, L.longDecayExponent));

  return Math.max(L.minModeShare, Math.min(L.maxModeShare, logitShare * longDecay)) * usefulRide;
}

/**
 * 0 for ultra-short stub rides (< minUsefulRideMeters), ramping linearly to 1 over
 * `usefulRideRampMeters`. Used by computeTransitModeShare and by the network-reach accounting
 * (so a 120 m stub never inflates the reachable attraction of a cell).
 */
export function computeUsefulRideFactor(rideMeters: number): number {
  const minRide = DEMAND_CONFIG.minUsefulRideMeters;
  const ramp = Math.max(1, DEMAND_CONFIG.usefulRideRampMeters);
  if (!(rideMeters > minRide)) return 0;
  return Math.min(1, (rideMeters - minRide) / ramp);
}

/**
 * Single Michaelis–Menten network reach factor shared by the live passenger sim, the blueprint
 * forecast and line analytics: the share of a cell's trip potential that the open transit network
 * can capture, given the attraction it reaches relative to the virtual metropolis.
 */
export function computeNetworkReachFactor(
  reachableAttraction: number,
  virtualMetroAttraction: number,
  synergy = 1
): number {
  const f = Math.max(0, reachableAttraction / Math.max(1, virtualMetroAttraction));
  if (!Number.isFinite(f)) return 0;
  const baseReach = f / (f + DEMAND_CONFIG.reachHalfSaturationShare);
  return Math.min(1.0, baseReach * Math.max(0, synergy));
}

/**
 * Explainable Multinomial Logit breakdown returning integer percentages (transit + car + walk === 100)
 * and the primary reason riders are lost to private cars or walking.
 */
export function computeModeSplitBreakdown(
  distMeters: number,
  transitTimeSec: number,
  transfers: number,
  fareCents: number,
  congestionDelaySec = 0,
  fareSensitivityMult = 1.0
): ModeSplitBreakdown {
  const L = DEMAND_CONFIG.logit;
  const safeDist = Math.max(50, distMeters);
  const walkFatigueSec =
    safeDist > L.walkFatigueStartMeters
      ? Math.pow((safeDist - L.walkFatigueStartMeters) / L.walkFatigueDivisorMeters, L.walkFatigueExponent) *
        L.walkFatigueWeightSec
      : 0;
  const costWalk = safeDist / L.walkSpeedMps + walkFatigueSec;

  const costCar = safeDist / L.carSpeedMps + L.carBaseCostSec;

  const transferFrictionSec = Math.max(0, transfers) * L.transferFrictionSec;
  const fareRatio = Math.max(ECONOMY_CONFIG.minFareCents, fareCents) / DEFAULT_FARE_CENTS;
  const overBase = Math.max(0, fareRatio - 1);
  const fareTimeEquivSec =
    (fareRatio * L.fareBaseEquivSec + overBase * overBase * L.fareOverBasePenaltySec) *
    fareSensitivityMult;
  const safeTransitTime = Math.max(60, transitTimeSec) + Math.max(0, congestionDelaySec);
  const costTransit = Math.max(
    L.minTransitCostSec,
    safeTransitTime + L.accessEgressSec + transferFrictionSec + fareTimeEquivSec
  );

  const minCost = Math.min(costWalk, costCar, costTransit);
  const uTransit = Math.exp(-L.beta * (costTransit - minCost));
  const uWalk = Math.exp(-L.beta * (costWalk - minCost));
  const uCar = Math.exp(-L.beta * (costCar - minCost));
  const totalU = Math.max(1e-9, uTransit + uWalk + uCar);

  const rawTransit = (uTransit / totalU) * 100;
  const rawCar = (uCar / totalU) * 100;
  const rawWalk = (uWalk / totalU) * 100;

  // Largest-remainder rounding guarantees transitPct + carPct + walkPct === 100
  let transitPct = Math.floor(rawTransit);
  let carPct = Math.floor(rawCar);
  let walkPct = Math.floor(rawWalk);
  let remainder = 100 - (transitPct + carPct + walkPct);
  const fracs: Array<{ key: 't' | 'c' | 'w'; frac: number }> = [
    { key: 't', frac: rawTransit - transitPct },
    { key: 'c', frac: rawCar - carPct },
    { key: 'w', frac: rawWalk - walkPct },
  ];
  fracs.sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < remainder; i++) {
    const k = fracs[i % 3].key;
    if (k === 't') transitPct += 1;
    else if (k === 'c') carPct += 1;
    else walkPct += 1;
  }

  let primaryLossReason: ModeSplitBreakdown['primaryLossReason'] = 'none';
  if (transitPct < 60) {
    if (walkPct >= carPct && safeDist < 550) {
      primaryLossReason = 'short_walk';
    } else if (congestionDelaySec >= 90) {
      primaryLossReason = 'congestion';
    } else if (fareCents > DEFAULT_FARE_CENTS * 1.35) {
      primaryLossReason = 'high_fare';
    } else if (transfers >= 1 && transferFrictionSec >= 210) {
      primaryLossReason = 'transfers';
    } else {
      primaryLossReason = 'slow_wait';
    }
  }

  return { transitPct, carPct, walkPct, primaryLossReason };
}

function polygonAreaMeters2(pts: Array<{ x: number; y: number }>): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function buildingCentroid(b: BuildingFootprint): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  for (const p of b.points) {
    sx += p.x;
    sy += p.y;
  }
  const n = Math.max(1, b.points.length);
  return { x: sx / n, y: sy / n };
}

/**
 * Single source of truth for converting an OSM building footprint into calibrated
 * residents and jobs using DEMAND_CONFIG.demographics (shared by demand sim & UI analytics).
 */
export function computeBuildingDemographics(
  heightMeters: number,
  kind: BuildingFootprint['kind'],
  footprintAreaSqm: number
): { residents: number; jobs: number } {
  const D = DEMAND_CONFIG.demographics;
  const clampedArea = Math.min(D.maxBuildingFootprintSqm, Math.max(0, footprintAreaSqm));
  const floors = Math.max(
    1,
    Math.min(D.maxBuildingFloors, Math.round(heightMeters / D.floorHeightMeters))
  );
  const netUsableSqm = clampedArea * floors * D.netUsableFloorRatio;

  if (kind === 'residential') {
    return {
      residents: (netUsableSqm * 0.9) / D.sqmPerResident,
      jobs: (netUsableSqm * 0.1) / D.sqmPerJob,
    };
  }
  if (kind === 'commercial') {
    return {
      residents: (netUsableSqm * 0.1) / D.sqmPerResident,
      jobs: (netUsableSqm * 0.9) / D.sqmPerJob,
    };
  }
  if (kind === 'civic') {
    return {
      residents: 0,
      jobs: (netUsableSqm * 0.72) / D.sqmPerJob,
    };
  }
  // Generic European/Asian mixed-use urban block (housing upper floors + ground-floor shops)
  return {
    residents: (netUsableSqm * 0.55) / D.sqmPerResident,
    jobs: (netUsableSqm * 0.35) / D.sqmPerJob,
  };
}

/**
 * Computes calibrated resident/job/visitor contribution for a single POI inside a demand cell,
 * applying gentle within-cell diminishing returns by descending weight rank so a cluster of
 * 50 small boutiques cannot outweigh a major railway station.
 */
export function computePoiDemographics(
  kind: PoiPoint['kind'],
  weight: number,
  rankInCell: number
): { residents: number; jobs: number; visitors: number } {
  const D = DEMAND_CONFIG.demographics;
  const diminishing = 1 / (1 + Math.max(0, rankInCell) * D.poiCellDiminishingStep);
  const basePeople = Math.max(0.2, weight) * D.poiVisitorsPerWeight * diminishing;

  if (kind === 'station') {
    return { residents: basePeople * 0.35, jobs: basePeople * 0.55, visitors: basePeople * 1.1 };
  }
  if (kind === 'hospital' || kind === 'school' || kind === 'office') {
    return { residents: 0, jobs: basePeople * 0.65, visitors: basePeople * 0.55 };
  }
  if (kind === 'shop') {
    return { residents: 0, jobs: basePeople * 0.3, visitors: basePeople * 0.85 };
  }
  if (kind === 'food' || kind === 'culture' || kind === 'park') {
    return { residents: 0, jobs: basePeople * 0.15, visitors: basePeople * 1.0 };
  }
  if (kind === 'hotel') {
    return { residents: basePeople * 0.55, jobs: basePeople * 0.2, visitors: basePeople * 0.65 };
  }
  return { residents: 0, jobs: basePeople * 0.3, visitors: basePeople * 0.6 };
}

/**
 * Transparent daily urban trips generated by a cell or catchment (all modes, all destinations).
 */
export function computeDailyTripsFromDemographics(
  residents: number,
  jobs: number,
  visitors: number
): number {
  const T = DEMAND_CONFIG.trips;
  return (
    Math.max(0, residents) * T.tripsPerResidentPerDay +
    Math.max(0, jobs) * T.tripsPerJobPerDay +
    Math.max(0, visitors) * T.tripsPerVisitorPerDay
  );
}

/**
 * Computes relative virtual metropolis attraction denominator:
 * `max(totalUnlockedAttraction, initialTileAttraction * virtualMetroTileMultiplier)`.
 * Guarantees tile-2 unlock invariance and density-invariant single-line reach across cities.
 */
export function computeVirtualMetroAttraction(state: WorldState): {
  totalUnlockedAttraction: number;
  initialTileAttraction: number;
  virtualMetroAttraction: number;
} {
  const centerTileKey: TileKey = makeTileKey(state.city.centerTile);
  const hasCenterCells = state.demandCells.some((c) => c.tileKey === centerTileKey);
  const fallbackTileKey = state.demandCells[0]?.tileKey;
  const initialTileKey = hasCenterCells ? centerTileKey : fallbackTileKey;

  let totalUnlockedAttraction = 0;
  let initialTileAttraction = 0;

  for (const cell of state.demandCells) {
    totalUnlockedAttraction += cell.totalWeight;
    if (cell.tileKey === initialTileKey) {
      initialTileAttraction += cell.totalWeight;
    }
  }

  const virtualMetroAttraction = Math.max(
    1,
    totalUnlockedAttraction,
    initialTileAttraction * DEMAND_CONFIG.virtualMetroTileMultiplier
  );

  return { totalUnlockedAttraction, initialTileAttraction, virtualMetroAttraction };
}

/**
 * Generates a 120m×120m urban demand grid across all unlocked tiles with calibrated
 * real-world residents, jobs, and visitors derived directly from OSM building floor areas & POIs.
 */
export function buildDemandCells(tiles: NormalizedTileData[]): DemandCell[] {
  const cellMap = new Map<string, DemandCell>();
  const poisByCell = new Map<string, PoiPoint[]>();

  const ensureCell = (x: number, y: number, tileKey: NormalizedTileData['tileKey']): DemandCell => {
    const gx = Math.floor(x / DEMAND_CELL_SIZE_M);
    const gy = Math.floor(y / DEMAND_CELL_SIZE_M);
    const id = `${gx}_${gy}`;
    let cell = cellMap.get(id);
    if (!cell) {
      cell = {
        id,
        gx,
        gy,
        x: (gx + 0.5) * DEMAND_CELL_SIZE_M,
        y: (gy + 0.5) * DEMAND_CELL_SIZE_M,
        tileKey,
        residents: 0,
        jobs: 0,
        visitors: 0,
        residentialWeight: 0,
        workWeight: 0,
        funWeight: 0,
        totalWeight: 0,
        level: 'low',
      };
      cellMap.set(id, cell);
    }
    return cell;
  };

  for (const tile of tiles) {
    for (const b of tile.buildings) {
      if (b.points.length < 3) continue;
      const c = buildingCentroid(b);
      const area = polygonAreaMeters2(b.points);
      const { residents, jobs } = computeBuildingDemographics(b.heightMeters, b.kind, area);
      const cell = ensureCell(c.x, c.y, tile.tileKey);
      cell.residents += residents;
      cell.jobs += jobs;
    }

    for (const poi of tile.pois) {
      const cell = ensureCell(poi.x, poi.y, tile.tileKey);
      let list = poisByCell.get(cell.id);
      if (!list) {
        list = [];
        poisByCell.set(cell.id, list);
      }
      list.push(poi);
    }
  }

  // Apply diminishing returns across POIs within each cell (strongest POIs first)
  for (const [cellId, cellPois] of poisByCell.entries()) {
    const cell = cellMap.get(cellId);
    if (!cell) continue;
    cellPois.sort((a, b) => b.weight - a.weight);

    let strongestNamed: PoiPoint | null = null;
    for (let rank = 0; rank < cellPois.length; rank++) {
      const poi = cellPois[rank];
      const contrib = computePoiDemographics(poi.kind, poi.weight, rank);
      cell.residents += contrib.residents;
      cell.jobs += contrib.jobs;
      cell.visitors += contrib.visitors;
      if (poi.name && (!strongestNamed || poi.weight > strongestNamed.weight)) {
        strongestNamed = poi;
      }
    }
    if (strongestNamed?.name) {
      cell.poiLabel = strongestNamed.name;
    }
  }

  const cells = Array.from(cellMap.values());
  let maxWeight = 1;
  for (const cell of cells) {
    cell.residentialWeight = cell.residents;
    cell.workWeight = cell.jobs;
    cell.funWeight = cell.visitors;
    cell.totalWeight = cell.residents + cell.jobs + cell.visitors;
    if (cell.totalWeight > maxWeight) maxWeight = cell.totalWeight;
  }

  // Classify each cell into low / medium / high
  const sorted = [...cells].sort((a, b) => a.totalWeight - b.totalWeight);
  const p55 = sorted[Math.floor(sorted.length * 0.55)]?.totalWeight ?? maxWeight * 0.35;
  const p82 = sorted[Math.floor(sorted.length * 0.82)]?.totalWeight ?? maxWeight * 0.7;

  for (const cell of cells) {
    let level: DemandLevel = 'low';
    if (cell.totalWeight >= p82) level = 'high';
    else if (cell.totalWeight >= p55) level = 'medium';
    cell.level = level;
  }

  return cells;
}

/**
 * Recomputes nearestStopId for every demand cell within walking catchment radius.
 */
export function assignDemandCellsToStops(state: WorldState): void {
  const stops = Object.values(state.stops);
  for (const cell of state.demandCells) {
    let bestStopId: string | undefined;
    let bestDist = STOP_CATCHMENT_RADIUS_M;
    for (const st of stops) {
      const d = Math.hypot(st.x - cell.x, st.y - cell.y);
      if (d < bestDist) {
        bestDist = d;
        bestStopId = st.id;
      }
    }
    cell.nearestStopId = bestStopId;
  }
}

/**
 * Computes all 3 analytical map overlays across demand cells:
 *  - potentialScore (0..1): high where dense passengers want destinations NOT covered by lines / capacity / frequency
 *  - coverageStatus: 'served' | 'unserved_stop' | 'uncovered'
 *  - accessibilityPct (0..100): % of citywide demand reachable via the transit network (including transfers)
 */
export function computeOverlayAnalytics(
  state: WorldState,
  router: TransitRouter
): DemandCellAnalytics[] {
  const cells = state.demandCells;
  if (cells.length === 0) return [];

  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  const stops = Object.values(state.stops);

  // 1. Compute effective hourly seat capacity per line & per stop (accounts for vehicle capacity + frequency)
  const lineBusSpecs = new Map<string, { count: number; totalCap: number; avgSpeedMps: number }>();
  for (const bus of Object.values(state.buses)) {
    const spec = BUS_MODELS[bus.modelId];
    if (!spec) continue;
    const entry = lineBusSpecs.get(bus.lineId) ?? { count: 0, totalCap: 0, avgSpeedMps: 0 };
    entry.count += 1;
    entry.totalCap += spec.capacity;
    entry.avgSpeedMps += (spec.maxSpeedKmh / 3.6) * 0.72;
    lineBusSpecs.set(bus.lineId, entry);
  }

  const activeStopIds = new Set<string>();
  const stopSeatCapPerHour = new Map<string, number>();

  for (const line of Object.values(state.lines)) {
    if (line.isBroken) continue;
    const info = lineBusSpecs.get(line.id);
    if (!info || info.count === 0 || line.stopIds.length < 2) continue;

    const avgSpeed = info.avgSpeedMps / info.count;
    const cycleLen = Math.max(
      250,
      line.isLoop ? line.totalLengthMeters : line.totalLengthMeters * 2
    );
    const cycleSec =
      cycleLen / Math.max(1.8, avgSpeed * BUS_PHYSICAL_TIME_SCALE) + line.stopIds.length * 10;
    const tripsPerHourPerVehicle = 3600 / Math.max(90, cycleSec);
    const lineCapPerHour = info.totalCap * tripsPerHourPerVehicle;

    for (const sid of line.stopIds) {
      activeStopIds.add(sid);
      stopSeatCapPerHour.set(sid, (stopSeatCapPerHour.get(sid) ?? 0) + lineCapPerHour);
    }
  }

  // 2. Build stop-to-stop reachability cache among active stops for fast analytics
  const activeStopList = Array.from(activeStopIds);
  const reachableFromStop = new Map<string, Set<string>>();
  for (const a of activeStopList) {
    const set = new Set<string>([a]);
    for (const b of activeStopList) {
      if (a === b) continue;
      const route = router.findRoute(state, a, b);
      if (route && route.reachable) {
        set.add(b);
      }
    }
    reachableFromStop.set(a, set);
  }

  // 3. Pick top 48 city destination cells to evaluate unmet desire & network reach cleanly in <2ms
  const topDests = [...cells]
    .sort((a, b) => b.totalWeight - a.totalWeight)
    .slice(0, 48);
  const topDestWeightSum = Math.max(
    1,
    topDests.reduce((acc, c) => acc + c.totalWeight, 0)
  );

  // Precompute which active stops are within catchment of each cell,
  // and attribute each cell's demand weight to its nearest ACTIVE stop within catchment
  const cellCatchmentActiveStops = new Map<string, string[]>();
  const cellHasAnyStop = new Map<string, boolean>();
  const demandByStop = new Map<string, number>();
  for (const cell of cells) {
    const activeNear: string[] = [];
    let hasAny = false;
    let nearestActiveId: string | null = null;
    let nearestActiveDist = Infinity;
    for (const st of stops) {
      const d = Math.hypot(st.x - cell.x, st.y - cell.y);
      if (d <= STOP_CATCHMENT_RADIUS_M) {
        hasAny = true;
        if (activeStopIds.has(st.id)) {
          activeNear.push(st.id);
          if (d < nearestActiveDist) {
            nearestActiveDist = d;
            nearestActiveId = st.id;
          }
        }
      }
    }
    cellCatchmentActiveStops.set(cell.id, activeNear);
    cellHasAnyStop.set(cell.id, hasAny);
    if (nearestActiveId) {
      demandByStop.set(
        nearestActiveId,
        (demandByStop.get(nearestActiveId) ?? 0) + cell.totalWeight
      );
    }
  }

  const rawPotentials: number[] = [];
  const results: DemandCellAnalytics[] = [];

  for (const cell of cells) {
    const activeNear = cellCatchmentActiveStops.get(cell.id) ?? [];
    const hasAny = cellHasAnyStop.get(cell.id) ?? false;

    const coverageStatus: DemandCellAnalytics['coverageStatus'] =
      activeNear.length > 0 ? 'served' : hasAny ? 'unserved_stop' : 'uncovered';

    // Compute union of reachable active stops from this cell's catchment
    const reachableStops = new Set<string>();
    let totalSeatsHere = 0;
    for (const sid of activeNear) {
      totalSeatsHere += stopSeatCapPerHour.get(sid) ?? 0;
      const reach = reachableFromStop.get(sid);
      if (reach) {
        for (const targetSid of reach) reachableStops.add(targetSid);
      }
    }

    // Network reach potential (0..100): tile-invariant Michaelis-Menten curve matching the live passenger simulation
    let reachableDemandWeight = 0;
    if (reachableStops.size > 0) {
      for (const targetSid of reachableStops) {
        reachableDemandWeight += demandByStop.get(targetSid) ?? 0;
      }
    }
    const accessibilityPct = Math.min(
      100,
      Math.round(computeNetworkReachFactor(reachableDemandWeight, virtualMetroAttraction) * 100)
    );

    // Uncovered destination ratio weighted by gravity toward top city attractors
    let desiredSum = 0;
    let uncoveredSum = 0;
    for (const dest of topDests) {
      if (dest.id === cell.id) continue;
      const dist = Math.hypot(dest.x - cell.x, dest.y - cell.y);
      const distFactor = computeTransitDistanceFactor(dist);
      if (distFactor < 0.05) continue;
      const affinity =
        cell.residentialWeight * (dest.workWeight * 1.2 + dest.funWeight * 0.9) +
        (cell.workWeight + cell.funWeight) * (dest.residentialWeight * 0.8 + dest.funWeight * 0.6) +
        dest.totalWeight * 0.3;
      const gravity = affinity * distFactor * (dest.totalWeight / topDestWeightSum);
      desiredSum += gravity;

      // Is destination reachable from here?
      const destActiveStops = cellCatchmentActiveStops.get(dest.id) ?? [];
      const isReachable = destActiveStops.some((ds) => reachableStops.has(ds));
      if (!isReachable) {
        uncoveredSum += gravity;
      }
    }

    const uncoveredDestRatio = desiredSum > 0 ? uncoveredSum / desiredSum : 1;

    // Capacity / frequency adequacy factor: compare hourly seat supply against peak-hour departures from this cell
    const cellHourlyTrips =
      computeDailyTripsFromDemographics(cell.residents, cell.jobs, cell.visitors) / 24;
    const requiredSeatsPerHour = Math.max(90, cellHourlyTrips * 1.5);
    const capacityAdequacy = Math.min(1, totalSeatsHere / requiredSeatsPerHour);
    const capacityGap = 1 - capacityAdequacy;

    // Combine unmet destinations (72%) + capacity/frequency deficit (28%), weighted by cell passenger density
    const unmetFactor =
      coverageStatus === 'served'
        ? uncoveredDestRatio * 0.72 + capacityGap * 0.28
        : 0.92 + uncoveredDestRatio * 0.08;

    const rawPotential = cell.totalWeight * unmetFactor;
    rawPotentials.push(rawPotential);

    results.push({
      cellId: cell.id,
      x: cell.x,
      y: cell.y,
      totalWeight: cell.totalWeight,
      potentialScore: rawPotential,
      coverageStatus,
      accessibilityPct,
    });
  }

  // Normalize potential scores using 95th percentile so hotspots pop vividly without one outlier flattening the map
  const sortedPot = [...rawPotentials].sort((a, b) => a - b);
  const p95 = Math.max(
    1,
    sortedPot[Math.floor(sortedPot.length * 0.95)] ?? sortedPot[sortedPot.length - 1] ?? 1
  );

  for (const r of results) {
    r.potentialScore = Math.min(1, Math.max(0, r.potentialScore / p95));
  }

  return results;
}

/**
 * Computes where passengers within a stop's 280m catchment want to travel across the city.
 * Used when hovering/placing a new stop, selecting a stop, or extending a transit line.
 */
export function computeStopDesireTargets(
  state: WorldState,
  router: TransitRouter,
  originX: number,
  originY: number,
  originStopId?: string
): StopDesireTarget[] {
  const cells = state.demandCells;
  if (cells.length === 0) return [];

  let localRes = 0;
  let localWork = 0;
  let localFun = 0;
  for (const c of cells) {
    const d = Math.hypot(c.x - originX, c.y - originY);
    if (d <= STOP_CATCHMENT_RADIUS_M) {
      const falloff = 1 - (d / STOP_CATCHMENT_RADIUS_M) * 0.45;
      localRes += c.residentialWeight * falloff;
      localWork += c.workWeight * falloff;
      localFun += c.funWeight * falloff;
    }
  }

  // Ensure even a sparse edge location shows meaningful citywide attractors
  const localTotal = localRes + localWork + localFun;
  const effRes = localTotal > 0.5 ? localRes : 4;
  const effWork = localTotal > 0.5 ? localWork : 3;
  const effFun = localTotal > 0.5 ? localFun : 2;

  const scored: Array<{
    cell: DemandCell;
    score: number;
    served: boolean;
  }> = [];

  for (const dest of cells) {
    const dist = Math.hypot(dest.x - originX, dest.y - originY);
    if (dist < 170) continue;

    // Gravity trip desire: commuters go residential <-> work, leisure goes everywhere -> fun/stations
    const directionalAffinity =
      effRes * (dest.workWeight * 1.45 + dest.funWeight * 1.1) +
      effWork * (dest.residentialWeight * 1.25 + dest.workWeight * 0.45 + dest.funWeight * 0.7) +
      effFun * (dest.residentialWeight * 0.9 + dest.funWeight * 0.8 + dest.workWeight * 0.4);

    if (directionalAffinity <= 0.1) continue;

    const distDecay = 1 / (1 + Math.pow(dist / 780, 1.3));
    const score = directionalAffinity * distDecay;

    let served = false;
    if (originStopId && dest.nearestStopId) {
      if (dest.nearestStopId === originStopId) {
        served = true;
      } else {
        const route = router.findRoute(state, originStopId, dest.nearestStopId);
        served = Boolean(route && route.reachable);
      }
    }

    scored.push({ cell: dest, score, served });
  }

  scored.sort((a, b) => b.score - a.score);

  // Spatially thin targets (min 150m apart) so desire arcs fan out clearly across distinct neighborhoods
  const picked: typeof scored = [];
  for (const item of scored) {
    if (picked.length >= 12) break;
    if (
      picked.some(
        (p) => Math.hypot(p.cell.x - item.cell.x, p.cell.y - item.cell.y) < 150
      )
    ) {
      continue;
    }
    picked.push(item);
  }

  const maxScore = Math.max(0.01, picked[0]?.score ?? 1);
  return picked.map((item) => ({
    cellId: item.cell.id,
    x: item.cell.x,
    y: item.cell.y,
    weight: item.score,
    intensity: Math.min(1, Math.max(0.22, item.score / maxScore)),
    served: item.served,
    label: item.cell.poiLabel,
  }));
}

function rawTimeOfDayDemandTotal(hourFloat: number): number {
  const morningPeak = Math.exp(-Math.pow((hourFloat - 8.4) / 1.45, 2));
  const middayPlateau = Math.exp(-Math.pow((hourFloat - 13.0) / 3.0, 2));
  const eveningPeak = Math.exp(-Math.pow((hourFloat - 17.8) / 1.65, 2));
  const {
    nightFloor,
    morningPeakAmplitude,
    middayPlateauAmplitude,
    eveningPeakAmplitude,
  } = DEMAND_CONFIG.timeOfDayCurve;
  return Math.max(
    0.05,
    nightFloor +
      morningPeak * morningPeakAmplitude +
      middayPlateau * middayPlateauAmplitude +
      eveningPeak * eveningPeakAmplitude
  );
}

/** Exact 24-hour mean of the raw curve so normalized `total` has strictly 1.0000 daily average */
const TIME_CURVE_SAMPLES = 288;
const TIME_CURVE_STEP_SEC = 86400 / TIME_CURVE_SAMPLES;
const TIME_CURVE_24H_MEAN = (() => {
  let sum = 0;
  for (let i = 0; i < TIME_CURVE_SAMPLES; i++) {
    sum += rawTimeOfDayDemandTotal(((i + 0.5) / TIME_CURVE_SAMPLES) * 24);
  }
  return sum / TIME_CURVE_SAMPLES;
})();

/** Cumulative normalized demand (demand-weighted seconds) at each 5-minute boundary; last = 86400 */
const TIME_CURVE_CUMULATIVE_SEC = (() => {
  const cum = new Float64Array(TIME_CURVE_SAMPLES + 1);
  for (let i = 0; i < TIME_CURVE_SAMPLES; i++) {
    const mid = rawTimeOfDayDemandTotal(((i + 0.5) / TIME_CURVE_SAMPLES) * 24);
    cum[i + 1] = cum[i] + (mid / TIME_CURVE_24H_MEAN) * TIME_CURVE_STEP_SEC;
  }
  return cum;
})();

function cumulativeDemandWeightedSec(simTimeSec: number): number {
  const dayIndex = Math.floor(simTimeSec / 86400);
  const daySec = simTimeSec - dayIndex * 86400;
  const bin = Math.min(TIME_CURVE_SAMPLES - 1, Math.floor(daySec / TIME_CURVE_STEP_SEC));
  const frac = (daySec - bin * TIME_CURVE_STEP_SEC) / TIME_CURVE_STEP_SEC;
  const inDay =
    TIME_CURVE_CUMULATIVE_SEC[bin] +
    (TIME_CURVE_CUMULATIVE_SEC[bin + 1] - TIME_CURVE_CUMULATIVE_SEC[bin]) * frac;
  return dayIndex * 86400 + inDay;
}

/**
 * Integral of the normalized 24h demand curve over [fromSimSec, toSimSec] in "demand-weighted
 * seconds". A full day integrates to exactly 86400, so `revenue / integral * 86400` projects an
 * honest daily total from any partial window (e.g. the morning rush of Day 1).
 */
export function integrateDemandCurveSec(fromSimSec: number, toSimSec: number): number {
  if (!(toSimSec > fromSimSec)) return 0;
  return cumulativeDemandWeightedSec(toSimSec) - cumulativeDemandWeightedSec(fromSimSec);
}

/**
 * Smooth 24-hour urban transit demand curve (morning peak 07:30-09:30, evening peak 17:00-19:30, quiet night),
 * strictly normalized so the 24-hour average of `total` equals 1.0.
 */
export function getTimeOfDayDemandMultiplier(simTimeSec: number): {
  total: number;
  morningCommuteBias: number;
  eveningReturnBias: number;
  hourFloat: number;
} {
  const hourFloat = (((simTimeSec % 86400) + 86400) % 86400) / 3600;
  const morningPeak = Math.exp(-Math.pow((hourFloat - 8.4) / 1.45, 2));
  const eveningPeak = Math.exp(-Math.pow((hourFloat - 17.8) / 1.65, 2));
  const total = rawTimeOfDayDemandTotal(hourFloat) / TIME_CURVE_24H_MEAN;

  return {
    total,
    morningCommuteBias: morningPeak,
    eveningReturnBias: eveningPeak,
    hourFloat,
  };
}

/**
 * Updates per-line passenger demand ramp-up utilization (0.55 -> 1.0 over ~10 sim minutes of active vehicle service).
 */
export function updateLineDemandRampUp(state: WorldState, dtSimSec: number): void {
  const activeBusCounts = new Map<string, number>();
  for (const bus of Object.values(state.buses)) {
    activeBusCounts.set(bus.lineId, (activeBusCounts.get(bus.lineId) ?? 0) + 1);
  }

  for (const line of Object.values(state.lines)) {
    const hasService = line.stopIds.length >= 2 && (activeBusCounts.get(line.id) ?? 0) > 0;
    const step = dtSimSec / Math.max(1, DEMAND_CONFIG.lineRampUpSimSec);
    if (hasService) {
      line.utilization = Math.min(1.0, line.utilization + step);
    } else {
      line.utilization = Math.max(DEMAND_CONFIG.lineMinUtilization, line.utilization - step);
    }
  }
}

/**
 * Computes live blueprint route planning analytics without spending money or mutating world state:
 * 1. Assigns every demand cell within 280m to ONLY its nearest planned stop (zero double counting!).
 * 2. Produces a continuous destination-demand heatmap from the cumulative planned stops so the player
 *    can immediately see which neighborhoods/streets passengers from these stops want to travel to.
 * 3. Routes each consecutive planned stop pair on the real road graph and forecasts daily riders per segment.
 */
export function computeBlueprintForecast(
  state: WorldState,
  plannedStops: PlannedStopDraft[],
  mode: TransitMode,
  isLoop: boolean
): BlueprintLineForecast {
  const demandCells = state.demandCells;
  if (plannedStops.length === 0 || demandCells.length === 0) {
    return {
      cells: [],
      legs: [],
      totalLengthMeters: 0,
      totalEstimatedDailyRiders: 0,
      estimatedDailyRevenueCents: 0,
      newStopCount: 0,
      totalBuildCostCents: 0,
    };
  }

  // 1. Deduplicated catchment: each cell belongs ONLY to its single nearest planned stop (within 280m)
  const stopCatchment = plannedStops.map(() => ({ res: 0, work: 0, fun: 0, total: 0 }));
  const cellAssignedStopIdx = new Map<string, number>();

  for (const cell of demandCells) {
    let bestIdx = -1;
    let bestDist = STOP_CATCHMENT_RADIUS_M;
    for (let i = 0; i < plannedStops.length; i++) {
      const s = plannedStops[i];
      const d = Math.hypot(cell.x - s.snapX, cell.y - s.snapY);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      cellAssignedStopIdx.set(cell.id, bestIdx);
      const falloff = 1 - (bestDist / STOP_CATCHMENT_RADIUS_M) * 0.35;
      const bucket = stopCatchment[bestIdx];
      bucket.res += cell.residentialWeight * falloff;
      bucket.work += cell.workWeight * falloff;
      bucket.fun += cell.funWeight * falloff;
      bucket.total += cell.totalWeight * falloff;
    }
  }

  // Aggregate unique passengers across all planned stops for the destination heatmap
  let sumRes = 0;
  let sumWork = 0;
  let sumFun = 0;
  for (const b of stopCatchment) {
    sumRes += Math.max(2, b.res);
    sumWork += Math.max(2, b.work);
    sumFun += Math.max(1.5, b.fun);
  }

  // 2. Destination-desire field across all demand cells
  const rawDesires: number[] = [];
  const prelimCells: Array<{ cell: DemandCell; raw: number; coveredByPlan: boolean }> = [];

  for (const cell of demandCells) {
    const coveredByPlan = cellAssignedStopIdx.has(cell.id);
    // Compute min distance to any planned stop (people don't take transit 100m away)
    let minD = Infinity;
    for (const s of plannedStops) {
      const d = Math.hypot(cell.x - s.snapX, cell.y - s.snapY);
      if (d < minD) minD = d;
    }

    if (coveredByPlan) {
      prelimCells.push({ cell, raw: 0, coveredByPlan: true });
      continue;
    }

    const affinity =
      sumRes * (cell.workWeight * 1.4 + cell.funWeight * 1.05) +
      sumWork * (cell.residentialWeight * 1.25 + cell.workWeight * 0.45 + cell.funWeight * 0.7) +
      sumFun * (cell.residentialWeight * 0.85 + cell.funWeight * 0.8 + cell.workWeight * 0.4);

    // Distance preference: people walk <350m and prefer transit for 550m-2200m trips
    const distFactor = computeTransitDistanceFactor(minD);
    const raw = affinity * distFactor;
    rawDesires.push(raw);
    prelimCells.push({ cell, raw, coveredByPlan: false });
  }

  const sortedRaw = [...rawDesires].sort((a, b) => a - b);
  const p94 = Math.max(
    0.01,
    sortedRaw[Math.floor(sortedRaw.length * 0.94)] ?? sortedRaw[sortedRaw.length - 1] ?? 1
  );

  const cells: BlueprintDemandCell[] = prelimCells.map((p) => ({
    cellId: p.cell.id,
    x: p.cell.x,
    y: p.cell.y,
    desireScore: p.coveredByPlan ? 0 : Math.min(1, Math.max(0, p.raw / p94)),
    coveredByPlan: p.coveredByPlan,
  }));

  // 3. Resolve nearest road node for each planned stop so we can preview real road paths
  const g = state.roadGraph;
  const resolveNodeId = (s: PlannedStopDraft): string | null => {
    if (s.existingStopId && state.stops[s.existingStopId]) {
      return state.stops[s.existingStopId].roadNodeId;
    }
    if (s.roadNodeId && g.nodes[s.roadNodeId]) return s.roadNodeId;
    if (s.edgeId && g.edges[s.edgeId]) {
      const e = g.edges[s.edgeId];
      const a = g.nodes[e.from];
      const b = g.nodes[e.to];
      if (a && b) {
        return Math.hypot(a.x - s.snapX, a.y - s.snapY) <= Math.hypot(b.x - s.snapX, b.y - s.snapY)
          ? a.id
          : b.id;
      }
    }
    let best: string | null = null;
    let bestD = 90;
    for (const n of Object.values(g.nodes)) {
      const d = Math.hypot(n.x - s.snapX, n.y - s.snapY);
      if (d < bestD) {
        bestD = d;
        best = n.id;
      }
    }
    return best;
  };

  const nodeIds = plannedStops.map(resolveNodeId);
  const legPairs: Array<[number, number]> = [];
  for (let i = 0; i < plannedStops.length - 1; i++) {
    legPairs.push([i, i + 1]);
  }
  if (isLoop && plannedStops.length >= 3) {
    legPairs.push([plannedStops.length - 1, 0]);
  }

  // 4. Route each planned leg using departure/arrival headings (matching recomputeLineGeometry)
  const getEndHeading = (pts: Array<{ x: number; y: number }>): number | undefined => {
    if (pts.length < 2) return undefined;
    const last = pts[pts.length - 1];
    for (let i = pts.length - 2; i >= 0; i--) {
      const dx = last.x - pts[i].x;
      const dy = last.y - pts[i].y;
      if (Math.hypot(dx, dy) > 0.5) return Math.atan2(dy, dx);
    }
    return undefined;
  };

  const countedTramEdges = new Set<string>();
  const routedLegs: Array<{
    iA: number;
    iB: number;
    polyline: Array<{ x: number; y: number }>;
    lengthMeters: number;
    legNewTramMeters: number;
  }> = [];
  let totalLengthMeters = 0;
  let totalTramNewMeters = 0;
  let prevArriveHeading: number | undefined = plannedStops[0]?.headingRad;

  for (let idx = 0; idx < legPairs.length; idx++) {
    const [iA, iB] = legPairs[idx];
    const sA = plannedStops[iA];
    const sB = plannedStops[iB];
    const nA = nodeIds[iA];
    const nB = nodeIds[iB];

    let polyline = [
      { x: sA.snapX, y: sA.snapY },
      { x: sB.snapX, y: sB.snapY },
    ];
    let lengthMeters = Math.hypot(sB.snapX - sA.snapX, sB.snapY - sA.snapY);
    let legNewTramMeters = 0;

    if (nA && nB && nA !== nB) {
      const path = findShortestRoadPath(g, nA, nB, {
        startHeadingRad: prevArriveHeading,
        endHeadingRad: sB.headingRad,
        preferTramTracks: mode === 'tram',
      });
      if (path.found && path.polyline.length >= 2) {
        polyline = [
          { x: sA.snapX, y: sA.snapY },
          ...path.polyline.slice(1, -1),
          { x: sB.snapX, y: sB.snapY },
        ];
        lengthMeters = Math.max(20, path.lengthMeters);
        prevArriveHeading = getEndHeading(path.polyline) ?? sB.headingRad;
        if (mode === 'tram') {
          for (const eid of path.edgeIds) {
            if (countedTramEdges.has(eid)) continue;
            countedTramEdges.add(eid);
            const e = g.edges[eid];
            if (e && !e.tramTrack && e.roadClass !== 'tram') {
              legNewTramMeters += e.lengthMeters;
            }
          }
        }
      }
    }

    totalLengthMeters += lengthMeters;
    totalTramNewMeters += legNewTramMeters;
    routedLegs.push({ iA, iB, polyline, lengthMeters, legNewTramMeters });
  }

  // Include return / opposite-direction corridor edges in tram rail cost estimate so forecast matches BUILD_PLANNED_LINE
  if (mode === 'tram' && !isLoop && plannedStops.length >= 2) {
    let returnHeading: number | undefined = prevArriveHeading;
    for (let i = plannedStops.length - 1; i > 0; i--) {
      const nA = nodeIds[i];
      const nB = nodeIds[i - 1];
      const sB = plannedStops[i - 1];
      if (!nA || !nB || nA === nB) continue;
      const targetHeading =
        sB.bidirectional && !sB.isOneWay ? sB.oppositeHeadingRad : undefined;
      const retPath = findShortestRoadPath(g, nA, nB, {
        startHeadingRad: returnHeading,
        endHeadingRad: targetHeading,
        preferTramTracks: true,
      });
      if (retPath.found && retPath.polyline.length >= 2) {
        returnHeading = getEndHeading(retPath.polyline) ?? targetHeading;
        for (const eid of retPath.edgeIds) {
          if (countedTramEdges.has(eid)) continue;
          countedTramEdges.add(eid);
          const e = g.edges[eid];
          if (e && !e.tramTrack && e.roadClass !== 'tram') {
            totalTramNewMeters += e.lengthMeters;
          }
        }
      }
    }
  }

  // 5. Pairwise daily ridership matrix synchronized with stepPassengers:
  //    transparent daily trips × relative virtual-metro network reach × Multinomial Logit mode share
  const stopProfiles: StopCatchmentProfile[] = stopCatchment.map((b) => {
    const sum = b.res + b.work + b.fun;
    if (sum < 4) {
      return {
        res: Math.max(b.res, 1.5),
        work: Math.max(b.work, 1.5),
        fun: Math.max(b.fun, 1.0),
      };
    }
    return { res: b.res, work: b.work, fun: b.fun };
  });

  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  const preset = getDifficultyPreset(state.city.difficulty);
  const fareSensitivityMult = preset.fareSensitivityMult;
  const routingCfg = DEMAND_CONFIG.routing;
  const modeReliabilityBonus =
    mode === 'tram'
      ? routingCfg.tramReliabilityBonus
      : mode === 'trolleybus'
        ? routingCfg.trolleybusReliabilityBonus
        : 1.0;
  const baseCruiseMps = mode === 'tram' ? 9.6 : 9.2;
  const effectiveSpeedMps = Math.max(
    1.8,
    baseCruiseMps * modeReliabilityBonus
  );
  const cycleLength = Math.max(250, isLoop ? totalLengthMeters : totalLengthMeters * 2);
  const cycleSimSec = cycleLength / effectiveSpeedMps + plannedStops.length * routingCfg.stopDwellEstimateSec;
  const estVehicles = Math.max(1, Math.min(4, Math.round(cycleSimSec / 650)));
  const estHeadwaySec = Math.max(
    routingCfg.minHeadwaySec,
    Math.min(routingCfg.maxHeadwaySec, cycleSimSec / estVehicles)
  );
  const estWaitSec = estHeadwaySec * routingCfg.waitHeadwayFraction;

  let totalDailyFromMatrix = 0;
  const legFlowAccum = new Array<number>(legPairs.length).fill(0);

  if (plannedStops.length >= 2 && routedLegs.length > 0) {
    for (let a = 0; a < plannedStops.length; a++) {
      const profA = stopProfiles[a];
      const origDailyTrips = computeDailyTripsFromDemographics(profA.res, profA.work, profA.fun);
      const normOrig = Math.max(1, profA.res + profA.work + profA.fun);
      const sA = plannedStops[a];

      const weightedDests: Array<{
        b: number;
        effectiveWeight: number;
        modeShare: number;
        segIndices: number[];
      }> = [];
      let effectiveDestSum = 0;
      let reachableDestAttraction = 0;

      const seenDest = new Set<string>();
      const registerSeenStop = (draft: PlannedStopDraft) => {
        if (!draft.existingStopId) return;
        seenDest.add(draft.existingStopId);
        const pairedId = state.stops[draft.existingStopId]?.pairedStopId;
        if (pairedId) seenDest.add(pairedId);
      };
      registerSeenStop(sA);

      // Walk ordered candidate destinations so loop/bidirectional blueprints never double-count paired curbs
      const destOrder: number[] = [];
      if (isLoop && plannedStops.length >= 3) {
        for (let step = 1; step < plannedStops.length; step++) {
          destOrder.push((a + step) % plannedStops.length);
        }
      } else {
        for (let b = a + 1; b < plannedStops.length; b++) destOrder.push(b);
        for (let b = a - 1; b >= 0; b--) destOrder.push(b);
      }

      for (const b of destOrder) {
        const sB = plannedStops[b];
        if (sB.existingStopId && seenDest.has(sB.existingStopId)) continue;
        registerSeenStop(sB);

        const profB = stopProfiles[b];
        const straightDist = Math.hypot(sB.snapX - sA.snapX, sB.snapY - sA.snapY);

        // Collect segment indices and real road distance along planned route from a -> b
        const segIndices: number[] = [];
        let rideDist = 0;
        if (isLoop && plannedStops.length >= 3) {
          const fwdSteps = (b - a + plannedStops.length) % plannedStops.length;
          for (let s = 0; s < fwdSteps; s++) {
            const segIdx = (a + s) % routedLegs.length;
            segIndices.push(segIdx);
            rideDist += routedLegs[segIdx].lengthMeters;
          }
        } else {
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          for (let segIdx = lo; segIdx < hi; segIdx++) {
            if (segIdx >= 0 && segIdx < routedLegs.length) {
              segIndices.push(segIdx);
              rideDist += routedLegs[segIdx].lengthMeters;
            }
          }
        }

        const rideSec = rideDist / effectiveSpeedMps + Math.max(0, segIndices.length - 1) * 10;
        const transitTimeSec = estWaitSec + rideSec;
        const purposePull = computePurposeAffinity(profA, profB, AVG_DAILY_TIME_CURVE) / normOrig;
        // Stub cutoff lives inside computeTransitModeShare (no second short-ride multiplier here)
        const modeShare = computeTransitModeShare(
          straightDist,
          transitTimeSec,
          0,
          DEFAULT_FARE_CENTS,
          fareSensitivityMult
        );
        const effectiveWeight = purposePull * modeShare;
        if (effectiveWeight <= 0.01) continue;

        weightedDests.push({ b, effectiveWeight, modeShare, segIndices });
        effectiveDestSum += effectiveWeight;
        reachableDestAttraction +=
          (profB.res + profB.work + profB.fun) * computeUsefulRideFactor(straightDist);
      }

      if (effectiveDestSum <= 0) continue;
      const reachFactor = computeNetworkReachFactor(reachableDestAttraction, virtualMetroAttraction);

      for (const dest of weightedDests) {
        const share = dest.effectiveWeight / effectiveDestSum;
        const dailyAB = origDailyTrips * preset.demandMult * reachFactor * share * dest.modeShare;
        totalDailyFromMatrix += dailyAB;

        for (const segIdx of dest.segIndices) {
          legFlowAccum[segIdx] += dailyAB;
        }
      }
    }
  }

  const tripsPerDay = Math.max(12, Math.round((86400 / Math.max(90, cycleSimSec)) * estVehicles));
  const legs: BlueprintLegForecast[] = routedLegs.map((rl, idx) => {
    const sA = plannedStops[rl.iA];
    const sB = plannedStops[rl.iB];
    const estDaily = Math.round(legFlowAccum[idx] ?? 0);
    const estPerTrip = Math.max(1, Math.round(estDaily / tripsPerDay));

    return {
      fromTempId: sA.tempId,
      toTempId: sB.tempId,
      fromX: sA.snapX,
      fromY: sA.snapY,
      toX: sB.snapX,
      toY: sB.snapY,
      polyline: rl.polyline,
      lengthMeters: Math.round(rl.lengthMeters),
      estimatedDailyRiders: estDaily,
      estimatedRidersPerTrip: estPerTrip,
      newTramRailMeters: Math.round(rl.legNewTramMeters),
    };
  });

  let newStopCount = 0;
  for (const s of plannedStops) {
    if (!s.existingStopId) {
      newStopCount += s.bidirectional && !s.isOneWay ? 2 : 1;
    } else if (s.bidirectional && !s.isOneWay) {
      const ex = state.stops[s.existingStopId];
      if (ex && !ex.pairedStopId) {
        newStopCount += 1;
      }
    }
  }
  const perStopCost = scaleCapexCents(
    mode === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS,
    state.city.difficulty
  );
  const tramRailCost =
    mode === 'tram'
      ? scaleCapexCents(
          Math.round((totalTramNewMeters / 100) * TRAM_TRACK_COST_PER_100M_CENTS),
          state.city.difficulty
        )
      : 0;
  const totalBuildCostCents = newStopCount * perStopCost + tramRailCost;
  const totalEstimatedDailyRiders = Math.round(totalDailyFromMatrix);
  const estimatedDailyRevenueCents = Math.round(
    legs.reduce((sum, leg, idx) => {
      const rl = routedLegs[idx];
      const nA = rl ? nodeIds[rl.iA] : null;
      const nB = rl ? nodeIds[rl.iB] : null;
      const shortestRoadMeters =
        nA && nB ? getShortestUndirectedRoadDistanceMeters(g, nA, nB) : null;
      const legKm = (shortestRoadMeters ?? leg.lengthMeters) / 1000;
      return (
        sum +
        leg.estimatedDailyRiders *
          legKm *
          (DEFAULT_FARE_CENTS + ECONOMY_CONFIG.subsidyPerKmCents)
      );
    }, 0)
  );

  return {
    cells,
    legs,
    totalLengthMeters: Math.round(totalLengthMeters),
    totalEstimatedDailyRiders,
    estimatedDailyRevenueCents,
    newStopCount,
    totalBuildCostCents,
  };
}

/**
 * Computes a live transfer-aware destination demand overlay for editing an existing transit line.
 * Shows where passengers from the line's covered stops want to travel, distinguishing:
 *  - 'covered_direct': already within 280m of this line's stops
 *  - 'covered_transfer': reachable via 1+ transfers on the existing transit network
 *  - 'unserved': high-desire destinations NOT yet reachable from this line (bright amber/crimson)
 */
export function computeLineEditDemandOverlay(
  state: WorldState,
  router: TransitRouter,
  lineId: string
): LineEditDemandOverlay | null {
  const line = state.lines[lineId];
  if (!line) return null;

  const lineStops = Array.from(new Set(line.stopIds))
    .map((sid) => state.stops[sid])
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  const allCells = state.demandCells;
  if (allCells.length === 0) {
    return { lineId, cells: [], coveredDirectPct: 0, coveredTransferPct: 0 };
  }

  // 1. Identify cells directly covered by this line's current stops (280m walking radius)
  const directCellIds = new Set<string>();
  let origRes = 0;
  let origWork = 0;
  let origFun = 0;
  let totalCityWeight = 0;
  let directWeight = 0;

  for (const c of allCells) {
    totalCityWeight += c.totalWeight;
    let minD = Infinity;
    for (const st of lineStops) {
      const d = Math.hypot(c.x - st.x, c.y - st.y);
      if (d < minD) minD = d;
    }
    if (minD <= STOP_CATCHMENT_RADIUS_M) {
      directCellIds.add(c.id);
      directWeight += c.totalWeight;
      const falloff = 1 - (minD / STOP_CATCHMENT_RADIUS_M) * 0.35;
      origRes += c.residentialWeight * falloff;
      origWork += c.workWeight * falloff;
      origFun += c.funWeight * falloff;
    }
  }

  // Fallback origin weights if the line currently has 0 stops
  if (origRes + origWork + origFun < 1) {
    origRes = 12;
    origWork = 10;
    origFun = 8;
  }

  // 2. Find all stops reachable via transfers on other ACTIVE working lines (busCount > 0 & transfer rules)
  const lineStopSet = new Set(lineStops.map((s) => s.id));
  const transferStopIds = new Set<string>();
  const restrictCompanyId = state.allowInterCompanyTransfers ? undefined : line.companyId;
  const activeBusLineIds = new Set<string>();
  for (const b of Object.values(state.buses)) {
    activeBusLineIds.add(b.lineId);
  }

  // Check active non-broken lines with vehicles connected by shared stop or 150m walking transfer
  const activeOtherLines = Object.values(state.lines).filter(
    (l) =>
      l.id !== line.id &&
      !l.isBroken &&
      l.stopIds.length >= 2 &&
      activeBusLineIds.has(l.id) &&
      (!restrictCompanyId || l.companyId === restrictCompanyId)
  );
  for (const other of activeOtherLines) {
    let touches = false;
    for (const oSid of other.stopIds) {
      const oSt = state.stops[oSid];
      if (!oSt) continue;
      if (
        lineStopSet.has(oSid) ||
        lineStops.some((ls) => Math.hypot(ls.x - oSt.x, ls.y - oSt.y) <= 150)
      ) {
        touches = true;
        break;
      }
    }
    if (touches) {
      for (const oSid of other.stopIds) {
        if (!lineStopSet.has(oSid)) transferStopIds.add(oSid);
      }
    }
  }

  // Also include multi-hop TransitRouter reachable stops
  for (const st of lineStops) {
    for (const cand of Object.values(state.stops)) {
      if (lineStopSet.has(cand.id) || transferStopIds.has(cand.id)) continue;
      const r = router.findRoute(state, st.id, cand.id, false, restrictCompanyId);
      if (r && r.reachable) {
        transferStopIds.add(cand.id);
      }
    }
  }

  const transferStops = Array.from(transferStopIds)
    .map((id) => state.stops[id])
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  // 3. Score every demand cell across the city for desire from this line's stops
  const rawDesires: number[] = [];
  const tempCells: Array<{
    cell: DemandCell;
    rawDesire: number;
    status: LineEditDemandCell['status'];
  }> = [];

  let transferWeight = 0;

  for (const c of allCells) {
    if (directCellIds.has(c.id)) {
      tempCells.push({ cell: c, rawDesire: 0, status: 'covered_direct' });
      continue;
    }

    const coveredByTransfer = transferStops.some(
      (ts) => Math.hypot(c.x - ts.x, c.y - ts.y) <= STOP_CATCHMENT_RADIUS_M
    );
    if (coveredByTransfer) {
      transferWeight += c.totalWeight;
    }

    let minDistToLine = 520;
    if (lineStops.length > 0) {
      minDistToLine = Infinity;
      for (const st of lineStops) {
        const d = Math.hypot(c.x - st.x, c.y - st.y);
        if (d < minDistToLine) minDistToLine = d;
      }
    }

    const distFactor = computeTransitDistanceFactor(minDistToLine);
    const affinity =
      origRes * (c.workWeight * 1.45 + c.funWeight * 1.1) +
      origWork * (c.residentialWeight * 1.25 + c.funWeight * 0.75 + c.workWeight * 0.35) +
      origFun * (c.residentialWeight * 0.9 + c.funWeight * 0.8 + c.workWeight * 0.45);

    // Transfer-covered destinations still have some direct-line desire (riders avoid transfer penalty),
    // while completely unserved destinations keep full 1.0 gravity desire!
    const transferDiscount = coveredByTransfer ? 0.32 : 1.0;
    const raw = affinity * distFactor * transferDiscount;
    if (!coveredByTransfer && raw > 0) {
      rawDesires.push(raw);
    }

    tempCells.push({
      cell: c,
      rawDesire: raw,
      status: coveredByTransfer ? 'covered_transfer' : 'unserved',
    });
  }

  rawDesires.sort((a, b) => a - b);
  const p95 = Math.max(
    0.01,
    rawDesires[Math.floor(rawDesires.length * 0.95)] ?? rawDesires[rawDesires.length - 1] ?? 1
  );

  const cells: LineEditDemandCell[] = tempCells.map(({ cell, rawDesire, status }) => ({
    cellId: cell.id,
    x: cell.x,
    y: cell.y,
    desireScore: status === 'covered_direct' ? 0 : Math.min(1, Math.max(0, rawDesire / p95)),
    status,
  }));

  const safeTotal = Math.max(1, totalCityWeight);
  const coveredDirectPct = Math.min(100, Math.round((directWeight / safeTotal) * 100));
  const coveredTransferPct = Math.min(
    100 - coveredDirectPct,
    Math.round((transferWeight / safeTotal) * 100)
  );

  return {
    lineId,
    cells,
    coveredDirectPct,
    coveredTransferPct,
  };
}

