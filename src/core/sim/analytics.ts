import {
  BUS_MODELS,
  BUS_PHYSICAL_TIME_SCALE,
  DEFAULT_FARE_CENTS,
  DEMAND_CONFIG,
  TIME_CONFIG,
  getDifficultyPreset,
  type LineDetailedAnalytics,
  type LineLeg,
  type LineLegAnalytics,
  type LineStopAnalytics,
  type PoiCategoryCount,
  type StopCatchmentSummary,
  type StopDestinationGroup,
  type StopDetailedAnalytics,
  type StopNearbyPoi,
  type StopServingLineInfo,
  type StopTransferInfo,
  type WorldState,
} from '../state';
import type { Vec2 } from '../types/map';
import {
  AVG_DAILY_TIME_CURVE,
  computeBuildingDemographics,
  computeDailyTripsFromDemographics,
  computeModeSplitBreakdown,
  computePurposeAffinity,
  computeNetworkReachFactor,
  computeTransitModeShare,
  computeUsefulRideFactor,
  computeVirtualMetroAttraction,
  STOP_CATCHMENT_RADIUS_M,
  type StopCatchmentProfile,
} from './demand';
import type { TransitRouter } from './transitGraph';
import {
  computeLegTrafficDelaySec,
  computeLineBusLaneUpgrade,
  evaluateLegTraffic,
} from './traffic';

const START_OF_DAY1_SEC = TIME_CONFIG.startOfDaySec;
const TRANSFER_WALK_RADIUS_M = DEMAND_CONFIG.maxTransferWalkMeters;

function getElapsedSimHoursToday(state: WorldState): number {
  const secToday =
    state.day === 1
      ? Math.max(600, state.simTimeSec - START_OF_DAY1_SEC)
      : Math.max(600, ((state.simTimeSec % 86400) + 86400) % 86400);
  return Math.max(0.25, secToday / 3600);
}

function getLineElapsedSimHoursToday(state: WorldState, activeSinceSimSec: number): number {
  const dayStartSec =
    state.day === 1
      ? START_OF_DAY1_SEC
      : Math.floor(state.simTimeSec / 86400) * 86400;
  const effectiveStartSec = Math.max(dayStartSec, activeSinceSimSec);
  const secActive = Math.max(600, state.simTimeSec - effectiveStartSec);
  return Math.max(0.25, secActive / 3600);
}

function buildingCentroidAndArea(points: Vec2[]): { cx: number; cy: number; area: number } {
  const n = points.length;
  if (n < 3) return { cx: points[0]?.x ?? 0, cy: points[0]?.y ?? 0, area: 0 };
  let sx = 0;
  let sy = 0;
  let twiceArea = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sx += a.x;
    sy += a.y;
    twiceArea += a.x * b.y - b.x * a.y;
  }
  return { cx: sx / n, cy: sy / n, area: Math.abs(twiceArea) * 0.5 };
}

interface IndexedCatchmentBuilding {
  cx: number;
  cy: number;
  residents: number;
  jobs: number;
}

interface IndexedCatchmentPoi {
  x: number;
  y: number;
  kind: string;
  dedupeKey: string;
}

interface TileCatchmentIndex {
  cellSize: number;
  buildings: IndexedCatchmentBuilding[];
  buildingGrid: Map<string, IndexedCatchmentBuilding[]>;
  pois: IndexedCatchmentPoi[];
  poiGrid: Map<string, IndexedCatchmentPoi[]>;
}

const CATCHMENT_GRID_CELL_M = 140;
type WorldTileData = WorldState['tiles'][keyof WorldState['tiles']];
const tileCatchmentIndexCache = new WeakMap<WorldTileData, TileCatchmentIndex>();

function getTileCatchmentIndex(tile: WorldTileData): TileCatchmentIndex {
  const cached = tileCatchmentIndexCache.get(tile);
  if (cached) return cached;

  const buildingGrid = new Map<string, IndexedCatchmentBuilding[]>();
  const buildings: IndexedCatchmentBuilding[] = [];
  for (let i = 0; i < tile.buildings.length; i++) {
    const bldg = tile.buildings[i];
    if (bldg.points.length < 3) continue;
    const { cx, cy, area } = buildingCentroidAndArea(bldg.points);
    const demo = computeBuildingDemographics(bldg.heightMeters, bldg.kind, area);
    const entry: IndexedCatchmentBuilding = {
      cx,
      cy,
      residents: demo.residents,
      jobs: demo.jobs,
    };
    buildings.push(entry);
    const key = `${Math.floor(cx / CATCHMENT_GRID_CELL_M)}_${Math.floor(cy / CATCHMENT_GRID_CELL_M)}`;
    let bucket = buildingGrid.get(key);
    if (!bucket) {
      bucket = [];
      buildingGrid.set(key, bucket);
    }
    bucket.push(entry);
  }

  const poiGrid = new Map<string, IndexedCatchmentPoi[]>();
  const pois: IndexedCatchmentPoi[] = [];
  for (let i = 0; i < tile.pois.length; i++) {
    const poi = tile.pois[i];
    const entry: IndexedCatchmentPoi = {
      x: poi.x,
      y: poi.y,
      kind: poi.kind,
      dedupeKey: `${poi.kind}_${Math.round(poi.x / 10)}_${Math.round(poi.y / 10)}_${(poi.name ?? '').toLowerCase()}`,
    };
    pois.push(entry);
    const key = `${Math.floor(poi.x / CATCHMENT_GRID_CELL_M)}_${Math.floor(poi.y / CATCHMENT_GRID_CELL_M)}`;
    let bucket = poiGrid.get(key);
    if (!bucket) {
      bucket = [];
      poiGrid.set(key, bucket);
    }
    bucket.push(entry);
  }

  const index: TileCatchmentIndex = {
    cellSize: CATCHMENT_GRID_CELL_M,
    buildings,
    buildingGrid,
    pois,
    poiGrid,
  };
  tileCatchmentIndexCache.set(tile, index);
  return index;
}

/**
 * Estimates residents, jobs/workplaces, and POI counts within a stop's 280m walking catchment
 * directly from real OSM building floor areas and POIs using the same single-source-of-truth
 * demographics formula as demand cell generation.
 */
export function computeStopCatchmentStats(
  state: WorldState,
  x: number,
  y: number,
  radiusMeters = STOP_CATCHMENT_RADIUS_M
): StopCatchmentSummary {
  const totals = { residents: 0, jobs: 0 };
  const r2 = radiusMeters * radiusMeters;
  const seenPoiKeys = new Set<string>();
  const kindCounts = new Map<string, number>();
  let poiCount = 0;

  const minCx = Math.floor((x - radiusMeters) / CATCHMENT_GRID_CELL_M);
  const maxCx = Math.floor((x + radiusMeters) / CATCHMENT_GRID_CELL_M);
  const minCy = Math.floor((y - radiusMeters) / CATCHMENT_GRID_CELL_M);
  const maxCy = Math.floor((y + radiusMeters) / CATCHMENT_GRID_CELL_M);

  for (const tile of Object.values(state.tiles)) {
    const b = tile.boundsMeters;
    if (
      x + radiusMeters < b.minX ||
      x - radiusMeters > b.maxX ||
      y + radiusMeters < b.minY ||
      y - radiusMeters > b.maxY
    ) {
      continue;
    }

    const idx = getTileCatchmentIndex(tile);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = `${cx}_${cy}`;
        const bBucket = idx.buildingGrid.get(key);
        if (bBucket) {
          for (let i = 0; i < bBucket.length; i++) {
            const bldg = bBucket[i];
            const dx = bldg.cx - x;
            const dy = bldg.cy - y;
            if (dx * dx + dy * dy > r2) continue;
            totals.residents += bldg.residents;
            totals.jobs += bldg.jobs;
          }
        }
        const pBucket = idx.poiGrid.get(key);
        if (pBucket) {
          for (let i = 0; i < pBucket.length; i++) {
            const poi = pBucket[i];
            const dx = poi.x - x;
            const dy = poi.y - y;
            if (dx * dx + dy * dy > r2) continue;
            if (seenPoiKeys.has(poi.dedupeKey)) continue;
            seenPoiKeys.add(poi.dedupeKey);
            poiCount += 1;
            kindCounts.set(poi.kind, (kindCounts.get(poi.kind) ?? 0) + 1);
          }
        }
      }
    }
  }

  const poiCountsByKind: PoiCategoryCount[] = Array.from(kindCounts.entries())
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count);

  return {
    estimatedResidents: Math.round(totals.residents),
    estimatedJobs: Math.round(totals.jobs),
    poiCount,
    poiCountsByKind,
  };
}

/**
 * Estimates baseline OD passenger demand (pax/h) flowing across every leg of a transit line
 * using the same Purpose-Segmented Gravity + Multinomial Logit Mode Split as stepPassengers,
 * blended with live observed `leg.todayRidersCarried` as the day progresses.
 */
function estimateLineLegModelPaxPerHour(
  state: WorldState,
  lineId: string,
  allLegs: Array<{ leg: LineLeg; direction: 'outbound' | 'return' }>,
  effectiveSpeedMps: number,
  estWaitSec: number
): number[] {
  const line = state.lines[lineId];
  if (!line || allLegs.length === 0) return [];

  const stopIdsUnique = Array.from(new Set(line.stopIds));
  const stopProfiles = new Map<string, StopCatchmentProfile>();

  for (const sid of stopIdsUnique) {
    const st = state.stops[sid];
    if (!st) continue;
    let res = 0;
    let work = 0;
    let fun = 0;
    for (const cell of state.demandCells) {
      const d = Math.hypot(cell.x - st.x, cell.y - st.y);
      if (d <= STOP_CATCHMENT_RADIUS_M) {
        const falloff = 1 - (d / STOP_CATCHMENT_RADIUS_M) * 0.35;
        res += cell.residentialWeight * falloff;
        work += cell.workWeight * falloff;
        fun += cell.funWeight * falloff;
      }
    }
    if (res + work + fun < 4) {
      res = Math.max(res, 1.5);
      work = Math.max(work, 1.5);
      fun = Math.max(fun, 1.0);
    }
    stopProfiles.set(sid, { res, work, fun });
  }

  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  const preset = getDifficultyPreset(state.city.difficulty);
  const fareSensitivityMult = preset.fareSensitivityMult;
  const legPaxPerHour = new Array<number>(allLegs.length).fill(0);

  // For every ordered pair (fromIdx -> toIdx) reachable along the directed leg sequence
  for (let i = 0; i < allLegs.length; i++) {
    const originId = allLegs[i].leg.fromStopId;
    const origSt = state.stops[originId];
    const origProf = stopProfiles.get(originId);
    if (!origSt || !origProf) continue;

    const origHourlyTrips =
      computeDailyTripsFromDemographics(origProf.res, origProf.work, origProf.fun) / 24;
    const normOrig = Math.max(1, origProf.res + origProf.work + origProf.fun);

    // Walk forward along legs to collect reachable destinations along this direction/loop
    const destCandidates: Array<{
      stopId: string;
      legIndices: number[];
      effectiveWeight: number;
      modeShare: number;
    }> = [];
    const seenDest = new Set<string>([originId]);
    if (origSt.pairedStopId) seenDest.add(origSt.pairedStopId);
    let effectiveDestSum = 0;
    let reachableDestAttraction = 0;
    const walked: number[] = [];
    let accDist = 0;

    const startDirection = allLegs[i].direction;
    for (let step = 0; step < allLegs.length; step++) {
      const idx = (i + step) % allLegs.length;
      if (!line.isLoop && (idx < i || allLegs[idx].direction !== startDirection)) break;
      const curLeg = allLegs[idx].leg;
      if (step > 0 && curLeg.fromStopId !== allLegs[(i + step - 1) % allLegs.length].leg.toStopId) {
        break;
      }
      walked.push(idx);
      accDist += curLeg.lengthMeters;
      const targetId = curLeg.toStopId;
      if (seenDest.has(targetId)) continue;
      seenDest.add(targetId);

      const targetSt = state.stops[targetId];
      if (targetSt?.pairedStopId) seenDest.add(targetSt.pairedStopId);
      const targetProf = stopProfiles.get(targetId);
      if (!targetSt || !targetProf) continue;

      const straightDist = Math.hypot(targetSt.x - origSt.x, targetSt.y - origSt.y);
      const rideSec = accDist / Math.max(1.8, effectiveSpeedMps) + step * 10;
      const transitTimeSec = estWaitSec + rideSec;

      const purposePull =
        computePurposeAffinity(origProf, targetProf, AVG_DAILY_TIME_CURVE) / normOrig;
      // Stub-ride cutoff is applied once, inside computeTransitModeShare
      const modeShare = computeTransitModeShare(
        straightDist,
        transitTimeSec,
        0,
        line.fareCents,
        fareSensitivityMult
      );
      const effectiveWeight = purposePull * modeShare;
      if (effectiveWeight <= 0.01) continue;

      destCandidates.push({
        stopId: targetId,
        legIndices: [...walked],
        effectiveWeight,
        modeShare,
      });
      effectiveDestSum += effectiveWeight;
      reachableDestAttraction +=
        (targetProf.res + targetProf.work + targetProf.fun) * computeUsefulRideFactor(straightDist);
    }

    if (effectiveDestSum <= 0) continue;
    const reachFactor = computeNetworkReachFactor(reachableDestAttraction, virtualMetroAttraction);
    const hourlyBase =
      origHourlyTrips *
      preset.demandMult *
      reachFactor *
      Math.max(DEMAND_CONFIG.lineMinUtilization, line.utilization);
    for (const c of destCandidates) {
      const pairHourly = hourlyBase * (c.effectiveWeight / effectiveDestSum) * c.modeShare;
      for (const lIdx of c.legIndices) {
        legPaxPerHour[lIdx] += pairHourly;
      }
    }
  }

  return legPaxPerHour;
}

/**
 * Computes comprehensive real-time analytics for a single transit line:
 *  - Ordered stop-by-stop timeline, leg distances & travel times (min), live + modeled pax/h per leg
 *  - Per-stop ridership & waiting breakdown
 *  - Direct walking city access % vs transfer network access % + nearby named POIs
 */
export function computeLineDetailedAnalytics(
  state: WorldState,
  router: TransitRouter,
  lineId: string
): LineDetailedAnalytics | null {
  const line = state.lines[lineId];
  if (!line) return null;

  const company = state.companies[line.companyId];
  const perf = company?.linePerformance[line.id];
  const lineBuses = Object.values(state.buses).filter((b) => b.lineId === line.id);
  const busCount = lineBuses.length;

  let avgCruiseMps = 9.0; // ~32 km/h fallback
  let totalCap = 0;
  if (busCount > 0) {
    let speedSum = 0;
    for (const b of lineBuses) {
      const spec = BUS_MODELS[b.modelId];
      if (spec) {
        speedSum += (spec.maxSpeedKmh / 3.6) * 0.72;
        totalCap += spec.capacity;
      }
    }
    avgCruiseMps = Math.max(5, speedSum / busCount);
  } else {
    avgCruiseMps = line.mode === 'tram' ? 9.6 : 9.1;
  }

  // Build ordered list of legs (outbound + return if non-loop)
  const combinedLegs: Array<{ leg: LineLeg; direction: 'outbound' | 'return' }> = [];
  for (const leg of line.legs) {
    combinedLegs.push({ leg, direction: 'outbound' });
  }
  if (!line.isLoop) {
    for (const leg of line.returnLegs) {
      combinedLegs.push({ leg, direction: 'return' });
    }
  }

  const totalCycleMeters = combinedLegs.reduce((acc, item) => acc + item.leg.lengthMeters, 0);
  const dwellPerStopSec = 10; // avg dwell in physical sec
  const cycleSimSec =
    totalCycleMeters / Math.max(2, avgCruiseMps) +
    combinedLegs.length * dwellPerStopSec;
  const roundTripMinutes = Math.max(0.5, Math.round((cycleSimSec / 60) * 10) / 10);

  const theoreticalHeadwayMin =
    busCount > 0 ? Math.max(0.5, Math.round((roundTripMinutes / busCount) * 10) / 10) : 0;
  const headwayMin =
    perf && perf.headwayMin > 0
      ? Math.round(perf.headwayMin * 10) / 10
      : theoreticalHeadwayMin;

  const effectiveHeadwayMin =
    perf && perf.headwayMin > 0
      ? perf.headwayMin
      : busCount > 0 && cycleSimSec > 10
        ? cycleSimSec / 60 / busCount
        : 0;
  // effectiveHeadwayMin is on the physical clock, while paxPerHour is measured per simulated game hour.
  // Scale departures by BUS_PHYSICAL_TIME_SCALE so hourlySeatSupply and loadFactorPct share identical units.
  const tripsPerSimHour =
    busCount > 0 && effectiveHeadwayMin > 0
      ? (60 / effectiveHeadwayMin) * BUS_PHYSICAL_TIME_SCALE
      : 0;
  const hourlySeatSupply = Math.round(
    busCount > 0 ? (totalCap / busCount) * tripsPerSimHour : 0
  );

  const elapsedHours = getElapsedSimHoursToday(state);
  const lineElapsedHours = getLineElapsedSimHoursToday(state, line.activeSinceSimSec);
  const modeReliabilityBonus =
    line.mode === 'tram' ? 1.12 : line.mode === 'trolleybus' ? 1.04 : 1.0;
  const effectiveSpeedMps = Math.max(
    1.8,
    avgCruiseMps * modeReliabilityBonus
  );
  const estHeadwaySec =
    headwayMin > 0
      ? Math.max(90, Math.min(2400, headwayMin * 60))
      : Math.max(90, Math.min(2400, cycleSimSec / Math.max(1, busCount)));
  const estWaitSec = estHeadwaySec * 0.45;
  const modelPaxPerHour = estimateLineLegModelPaxPerHour(
    state,
    line.id,
    combinedLegs,
    effectiveSpeedMps,
    estWaitSec
  );

  let peakLegPaxPerHour = 0;
  let bottleneckLegIndex: number | null = null;
  let maxLoadScore = -1;
  let trafficBottleneckLegIndex: number | null = null;
  let maxTrafficDelayMin = 0.25;

  const legs: LineLegAnalytics[] = combinedLegs.map((item, idx) => {
    const { leg, direction } = item;
    const fromStop = state.stops[leg.fromStopId];
    const toStop = state.stops[leg.toStopId];

    const legTraffic = evaluateLegTraffic(state.roadGraph, leg, line.mode, state.simTimeSec);
    const delaySimSec = computeLegTrafficDelaySec(
      state.roadGraph,
      leg,
      line.mode,
      avgCruiseMps,
      state.simTimeSec
    );
    const trafficDelayMin = Math.round((delaySimSec / 60) * 10) / 10;

    const moveSimSec =
      leg.lengthMeters / Math.max(1.2, avgCruiseMps * legTraffic.speedMultiplier);
    const travelTimeMin = Math.max(0.2, Math.round(((moveSimSec + 8) / 60) * 10) / 10);

    const observedPaxPerHour =
      busCount > 0 && (leg.todayRidersCarried ?? 0) > 0
        ? (leg.todayRidersCarried ?? 0) / lineElapsedHours
        : 0;
    const modeled = busCount > 0 ? modelPaxPerHour[idx] ?? 0 : (modelPaxPerHour[idx] ?? 0) * 0.65;

    // Blend live observations cleanly as hours accumulate
    const obsWeight =
      observedPaxPerHour > 0 ? Math.min(0.82, lineElapsedHours / (lineElapsedHours + 1.1)) : 0;
    const paxPerHour = Math.round(
      obsWeight > 0 ? observedPaxPerHour * obsWeight + modeled * (1 - obsWeight) : modeled
    );
    if (paxPerHour > peakLegPaxPerHour) peakLegPaxPerHour = paxPerHour;

    const loadFactorPct =
      hourlySeatSupply > 0
        ? Math.min(100, Math.round((paxPerHour / Math.max(12, hourlySeatSupply)) * 100))
        : Math.min(100, Math.round((paxPerHour / 60) * 100));

    const loadScore = loadFactorPct * 1000 + paxPerHour;
    if (loadScore > maxLoadScore) {
      maxLoadScore = loadScore;
      bottleneckLegIndex = idx;
    }
    if (trafficDelayMin > maxTrafficDelayMin) {
      maxTrafficDelayMin = trafficDelayMin;
      trafficBottleneckLegIndex = idx;
    }

    return {
      legIndex: idx,
      direction,
      fromStopId: leg.fromStopId,
      fromStopName: fromStop?.name ?? leg.fromStopId,
      toStopId: leg.toStopId,
      toStopName: toStop?.name ?? leg.toStopId,
      lengthMeters: Math.round(leg.lengthMeters),
      travelTimeMin,
      trafficDelayMin,
      avgCongestion: Math.round(legTraffic.avgCongestion * 100) / 100,
      hasBusLane: legTraffic.hasBusLane,
      paxPerHour,
      loadFactorPct,
      polyline: leg.polyline,
    };
  });

  const busLaneUpgrade = computeLineBusLaneUpgrade(
    state.roadGraph,
    line,
    undefined,
    state.city.difficulty
  );
  const hasBusLaneCoveragePct =
    line.mode === 'tram'
      ? 100
      : busLaneUpgrade.totalLineEdgeMeters > 0
      ? Math.round(
          (busLaneUpgrade.coveredBusLaneMeters / busLaneUpgrade.totalLineEdgeMeters) * 100
        )
      : 0;

  let bottleneckTip: string | null = null;
  if (busCount === 0) {
    bottleneckTip = 'На линии нет транспорта — выпустите хотя бы 1 машину в разделе «Парк».';
  } else if (trafficBottleneckLegIndex !== null && line.mode !== 'tram') {
    const tLeg = legs[trafficBottleneckLegIndex];
    bottleneckTip =
      busLaneUpgrade.costCents > 0
        ? `Перегон «${tLeg.fromStopName} → ${tLeg.toStopName}» теряет +${tLeg.trafficDelayMin.toFixed(1)} мин в пробке — постройте выделенную полосу или трамвай.`
        : `Выделенка уже снижает задержку на «${tLeg.fromStopName} → ${tLeg.toStopName}». Для полной независимости от пробок нужен трамвай.`;
  } else if (bottleneckLegIndex !== null && legs[bottleneckLegIndex].loadFactorPct >= 78) {
    const bLeg = legs[bottleneckLegIndex];
    bottleneckTip = `Пиковая загрузка ${bLeg.loadFactorPct}% на перегоне «${bLeg.fromStopName} → ${bLeg.toStopName}» — добавьте транспорт или замените на более вместительный.`;
  } else if (headwayMin > 14) {
    bottleneckTip = `Интервал ${headwayMin.toFixed(1)} мин — часть пассажиров уходит на авто. Добавьте ещё машину на линию.`;
  } else {
    bottleneckTip = 'Линия работает ровно: пропускной способности и скорости хватает.';
  }

  // Per-stop stats in exact route order
  const stops: LineStopAnalytics[] = line.stopIds.map((sid, orderIndex) => {
    const st = state.stops[sid];
    const waitingForLine = st
      ? st.waiting.filter((p) => p.nextLineId === line.id).length
      : 0;
    const obsStopRate = st ? (st.todayBoardings + st.todayAlightings) / elapsedHours : 0;
    // Also check incident leg pax/h as fallback when day just started
    const incidentLegMax = Math.max(
      0,
      ...legs
        .filter((l) => l.fromStopId === sid || l.toStopId === sid)
        .map((l) => l.paxPerHour)
    );
    const paxPerHour = Math.round(
      obsStopRate > 1 ? obsStopRate : Math.max(obsStopRate, incidentLegMax * 0.45)
    );
    const catchment = st
      ? computeStopCatchmentStats(state, st.x, st.y)
      : { estimatedResidents: 0, estimatedJobs: 0, poiCount: 0, poiCountsByKind: [] };
    return {
      stopId: sid,
      stopName: st?.name ?? sid,
      orderIndex,
      isPaired: Boolean(st?.pairedStopId),
      waitingCount: st?.waiting.length ?? 0,
      waitingForLine,
      todayBoardings: st?.todayBoardings ?? 0,
      todayAlightings: st?.todayAlightings ?? 0,
      paxPerHour,
      estimatedResidents: catchment.estimatedResidents,
      estimatedJobs: catchment.estimatedJobs,
      poiCount: catchment.poiCount,
    };
  });

  // City accessibility breakdown: Direct walking catchment (280m) vs Transfer reach via other lines
  const totalCityWeight = Math.max(
    1,
    state.demandCells.reduce((acc, c) => acc + c.totalWeight, 0)
  );
  const lineStopSet = new Set(line.stopIds);
  const lineStopObjs = line.stopIds
    .map((id) => state.stops[id])
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  const directCells = new Set<string>();
  let directWeight = 0;
  for (const cell of state.demandCells) {
    if (
      lineStopObjs.some((st) => Math.hypot(cell.x - st.x, cell.y - st.y) <= STOP_CATCHMENT_RADIUS_M)
    ) {
      directCells.add(cell.id);
      directWeight += cell.totalWeight;
    }
  }

  // Find other active, non-broken lines sharing a stop or within 150m walking transfer distance
  const activeLineIds = new Set<string>();
  for (const b of Object.values(state.buses)) {
    const l = state.lines[b.lineId];
    if (l && !l.isBroken && l.legs.length > 0) {
      activeLineIds.add(l.id);
    }
  }
  const restrictCompanyId = state.allowInterCompanyTransfers ? undefined : line.companyId;
  const transferStopIds = new Set<string>();
  const transferLineCodesSet = new Set<string>();
  for (const otherLine of Object.values(state.lines)) {
    if (
      otherLine.id === line.id ||
      otherLine.stopIds.length < 2 ||
      otherLine.isBroken ||
      !activeLineIds.has(otherLine.id)
    ) {
      continue;
    }
    if (restrictCompanyId && otherLine.companyId !== restrictCompanyId) continue;
    let connects = false;
    for (const oSid of otherLine.stopIds) {
      const oSt = state.stops[oSid];
      if (!oSt) continue;
      if (
        lineStopSet.has(oSid) ||
        lineStopObjs.some((st) => Math.hypot(st.x - oSt.x, st.y - oSt.y) <= TRANSFER_WALK_RADIUS_M)
      ) {
        connects = true;
        break;
      }
    }
    if (connects) {
      transferLineCodesSet.add(otherLine.code);
      for (const oSid of otherLine.stopIds) {
        transferStopIds.add(oSid);
      }
    }
  }

  // Also include any stop reachable via TransitRouter from any stop of this line
  for (const sid of line.stopIds) {
    for (const candidate of Object.values(state.stops)) {
      if (lineStopSet.has(candidate.id) || transferStopIds.has(candidate.id)) continue;
      const r = router.findRoute(state, sid, candidate.id, false, restrictCompanyId);
      if (r && r.reachable) {
        transferStopIds.add(candidate.id);
      }
    }
  }

  const transferStops = Array.from(transferStopIds)
    .map((id) => state.stops[id])
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  let transferWeight = 0;
  if (transferStops.length > 0) {
    for (const cell of state.demandCells) {
      if (directCells.has(cell.id)) continue;
      if (
        transferStops.some((st) => Math.hypot(cell.x - st.x, cell.y - st.y) <= STOP_CATCHMENT_RADIUS_M)
      ) {
        transferWeight += cell.totalWeight;
      }
    }
  }

  const directAccessPct = Math.min(100, Math.round((directWeight / totalCityWeight) * 100));
  const totalAccessPct = Math.min(
    100,
    Math.round(((directWeight + transferWeight) / totalCityWeight) * 100)
  );
  const transferAccessPct = Math.max(0, totalAccessPct - directAccessPct);

  // Top named POIs within 260m of this line's stops
  const poiMap = new Map<string, { name: string; kind: string; distMeters: number; weight: number }>();
  for (const tile of Object.values(state.tiles)) {
    for (const poi of tile.pois) {
      if (!poi.name) continue;
      let minD = Infinity;
      for (const st of lineStopObjs) {
        const d = Math.hypot(poi.x - st.x, poi.y - st.y);
        if (d < minD) minD = d;
      }
      if (minD <= 260) {
        const key = poi.name.toLowerCase();
        const prev = poiMap.get(key);
        if (!prev || minD < prev.distMeters) {
          poiMap.set(key, {
            name: poi.name,
            kind: poi.kind,
            distMeters: Math.round(minD),
            weight: poi.weight,
          });
        }
      }
    }
  }
  const topNearbyPois = Array.from(poiMap.values())
    .sort((a, b) => b.weight - a.weight || a.distMeters - b.distMeters)
    .slice(0, 10)
    .map(({ name, kind, distMeters }) => ({ name, kind, distMeters }));

  const todayBoardings = perf?.todayBoardings ?? 0;
  const obsLinePaxPerHour = todayBoardings / lineElapsedHours;
  const totalPaxPerHour = Math.round(
    obsLinePaxPerHour > 2
      ? obsLinePaxPerHour
      : Math.max(obsLinePaxPerHour, peakLegPaxPerHour * 1.15)
  );

  // Deduplicated union of residents, jobs & POIs within 280m of any stop on this line
  const lineCatchment = { residents: 0, jobs: 0 };
  let totalCatchmentPois = 0;
  if (lineStopObjs.length > 0) {
    const r2 = STOP_CATCHMENT_RADIUS_M * STOP_CATCHMENT_RADIUS_M;
    const seenLinePois = new Set<string>();
    for (const tile of Object.values(state.tiles)) {
      const idx = getTileCatchmentIndex(tile);
      for (let i = 0; i < idx.buildings.length; i++) {
        const bldg = idx.buildings[i];
        let inside = false;
        for (let s = 0; s < lineStopObjs.length; s++) {
          const st = lineStopObjs[s];
          const dx = bldg.cx - st.x;
          const dy = bldg.cy - st.y;
          if (dx * dx + dy * dy <= r2) {
            inside = true;
            break;
          }
        }
        if (!inside) continue;
        lineCatchment.residents += bldg.residents;
        lineCatchment.jobs += bldg.jobs;
      }
      for (let i = 0; i < idx.pois.length; i++) {
        const poi = idx.pois[i];
        let inside = false;
        for (let s = 0; s < lineStopObjs.length; s++) {
          const st = lineStopObjs[s];
          const dx = poi.x - st.x;
          const dy = poi.y - st.y;
          if (dx * dx + dy * dy <= r2) {
            inside = true;
            break;
          }
        }
        if (!inside) continue;
        if (!seenLinePois.has(poi.dedupeKey)) {
          seenLinePois.add(poi.dedupeKey);
          totalCatchmentPois += 1;
        }
      }
    }
  }

  return {
    lineId: line.id,
    code: line.code,
    name: line.name,
    mode: line.mode,
    color: line.color,
    isLoop: line.isLoop,
    isBroken: line.isBroken,
    issues: line.issues,
    fareCents: line.fareCents,
    busCount,
    hourlySeatSupply,
    totalLengthMeters: Math.round(line.totalLengthMeters),
    roundTripMinutes,
    headwayMin,
    avgOccupancyPct: Math.round(perf?.avgOccupancyPct ?? 0),
    todayBoardings,
    todayRevenueCents: perf?.todayRevenueCents ?? 0,
    todayCostCents: perf?.todayCostCents ?? 0,
    totalPaxPerHour,
    peakLegPaxPerHour,
    legs,
    stops,
    bottleneckLegIndex,
    trafficBottleneckLegIndex,
    bottleneckTip,
    busLaneCostCents: busLaneUpgrade.costCents,
    busLaneUpgradeMeters: busLaneUpgrade.lengthMeters,
    hasBusLaneCoveragePct,
    directAccessPct,
    transferAccessPct,
    totalAccessPct,
    transferLineCodes: Array.from(transferLineCodesSet),
    topNearbyPois,
    totalCatchmentResidents: Math.round(lineCatchment.residents),
    totalCatchmentJobs: Math.round(lineCatchment.jobs),
    totalCatchmentPois,
  };
}

/**
 * Computes comprehensive real-time analytics for a single stop/station:
 *  - Live waiting queue grouped by destination & line
 *  - Boardings, alightings, abandoned, pax/h
 *  - Serving lines with intervals & next stops
 *  - Nearby transfer stops (<=150m) & paired opposite stop
 *  - Walking catchment city % & nearby named POIs (Billa, Lidl, universities, stations, etc.)
 */
export function computeStopDetailedAnalytics(
  state: WorldState,
  stopId: string
): StopDetailedAnalytics | null {
  const stop = state.stops[stopId];
  if (!stop) return null;

  const elapsedHours = getElapsedSimHoursToday(state);
  const company = state.companies[stop.companyId];

  // Group live waiting passengers by (destStopId, nextLineId)
  const destMap = new Map<string, StopDestinationGroup>();
  for (const pax of stop.waiting) {
    const dest = state.stops[pax.destinationStopId];
    const line = state.lines[pax.nextLineId];
    const key = `${pax.destinationStopId}__${pax.nextLineId}`;
    const existing = destMap.get(key);
    if (existing) {
      existing.waitingCount += 1;
    } else {
      destMap.set(key, {
        destStopId: pax.destinationStopId,
        destStopName: dest?.name ?? 'Назначение',
        lineCode: line?.code ?? '—',
        lineColor: line?.color ?? '#38bdf8',
        waitingCount: 1,
      });
    }
  }
  const waitingByDest = Array.from(destMap.values()).sort(
    (a, b) => b.waitingCount - a.waitingCount
  );

  // Serving lines
  const servingLines: StopServingLineInfo[] = [];
  for (const line of Object.values(state.lines)) {
    const idx = line.stopIds.indexOf(stop.id);
    if (idx === -1) continue;
    const busCount = Object.values(state.buses).filter((b) => b.lineId === line.id).length;
    const lineOwner = state.companies[line.companyId] ?? company;
    const perf = lineOwner?.linePerformance[line.id];
    const nextIdx =
      idx + 1 < line.stopIds.length
        ? idx + 1
        : line.isLoop
        ? 0
        : Math.max(0, idx - 1);
    const nextStop = state.stops[line.stopIds[nextIdx]];
    servingLines.push({
      lineId: line.id,
      code: line.code,
      name: line.name,
      color: line.color,
      mode: line.mode,
      busCount,
      headwayMin: perf ? Math.round(perf.headwayMin * 10) / 10 : 0,
      nextStopName: nextStop?.name ?? '—',
    });
  }

  // Nearby transfers (<= 150m) including opposite-side paired stop
  const nearbyTransfers: StopTransferInfo[] = [];
  for (const other of Object.values(state.stops)) {
    if (other.id === stop.id) continue;
    const d = Math.hypot(other.curbX - stop.curbX, other.curbY - stop.curbY);
    if (d <= TRANSFER_WALK_RADIUS_M || other.id === stop.pairedStopId) {
      const codes = Object.values(state.lines)
        .filter((l) => l.stopIds.includes(other.id))
        .map((l) => l.code);
      nearbyTransfers.push({
        stopId: other.id,
        stopName: other.name,
        distMeters: Math.round(d),
        isPairedOpposite: other.id === stop.pairedStopId,
        lineCodes: codes,
      });
    }
  }
  nearbyTransfers.sort((a, b) =>
    a.isPairedOpposite !== b.isPairedOpposite
      ? a.isPairedOpposite
        ? -1
        : 1
      : a.distMeters - b.distMeters
  );

  // Walking catchment % of total city demand
  let totalCityWeight = 0;
  let localWeight = 0;
  for (const cell of state.demandCells) {
    totalCityWeight += cell.totalWeight;
    if (Math.hypot(cell.x - stop.x, cell.y - stop.y) <= STOP_CATCHMENT_RADIUS_M) {
      localWeight += cell.totalWeight;
    }
  }
  const catchmentCityPct =
    totalCityWeight > 0 ? Math.min(100, Math.round((localWeight / totalCityWeight) * 1000) / 10) : 0;

  // Nearby named POIs within 280m
  const poiMap = new Map<string, StopNearbyPoi & { weight: number }>();
  for (const tile of Object.values(state.tiles)) {
    for (const poi of tile.pois) {
      if (!poi.name) continue;
      const d = Math.hypot(poi.x - stop.x, poi.y - stop.y);
      if (d <= STOP_CATCHMENT_RADIUS_M) {
        const key = poi.name.toLowerCase();
        const prev = poiMap.get(key);
        if (!prev || d < prev.distMeters) {
          poiMap.set(key, {
            name: poi.name,
            kind: poi.kind,
            distMeters: Math.round(d),
            weight: poi.weight,
          });
        }
      }
    }
  }
  const nearbyPois: StopNearbyPoi[] = Array.from(poiMap.values())
    .sort((a, b) => a.distMeters - b.distMeters)
    .slice(0, 12)
    .map(({ name, kind, distMeters }) => ({ name, kind, distMeters }));

  const pairedStop = stop.pairedStopId ? state.stops[stop.pairedStopId] : undefined;
  const paxPerHour = Math.round((stop.todayBoardings + stop.todayAlightings) / elapsedHours);
  const catchmentStats = computeStopCatchmentStats(state, stop.x, stop.y);

  // Explainable Logit X-Ray: compare typical 950m urban trip from this stop on active serving lines vs car & walk
  const fareSensitivityMult = getDifficultyPreset(state.city.difficulty).fareSensitivityMult;
  const activeServing = servingLines.filter((sl) => sl.busCount > 0);
  let modeSplit = computeModeSplitBreakdown(950, 1800, 0, DEFAULT_FARE_CENTS, 0, fareSensitivityMult);
  let modeSplitDiagnosis = 'Нет активного маршрута с транспортом — жители выбирают авто или идут пешком.';

  if (activeServing.length > 0) {
    let bestHeadwayMin = Infinity;
    let avgFare = 0;
    let avgTrafficDelaySec = 0;
    const baseBusSpeedMps = 9.2;
    let bestSpeedMps = baseBusSpeedMps;

    for (const sl of activeServing) {
      const lineObj = state.lines[sl.lineId];
      if (!lineObj) continue;
      avgFare += lineObj.fareCents;
      const effHeadway =
        sl.headwayMin > 0
          ? sl.headwayMin
          : Math.max(4, (lineObj.totalLengthMeters * 2) / (baseBusSpeedMps * 60 * Math.max(1, sl.busCount)));
      if (effHeadway < bestHeadwayMin) bestHeadwayMin = effHeadway;
      const modeMult = lineObj.mode === 'tram' ? 1.12 : lineObj.mode === 'trolleybus' ? 1.04 : 1.0;
      bestSpeedMps = Math.max(bestSpeedMps, 9.2 * modeMult);

      // Measure congestion on legs touching this stop
      let legDelaySum = 0;
      let legDelayCount = 0;
      for (const l of lineObj.legs) {
        if (l.fromStopId === stop.id || l.toStopId === stop.id) {
          legDelaySum += computeLegTrafficDelaySec(
            state.roadGraph,
            l,
            lineObj.mode,
            bestSpeedMps,
            state.simTimeSec
          );
          legDelayCount += 1;
        }
      }
      if (legDelayCount > 0) avgTrafficDelaySec += legDelaySum / legDelayCount;
    }

    avgFare = Math.round(avgFare / activeServing.length);
    avgTrafficDelaySec = avgTrafficDelaySec / activeServing.length;
    const waitSec = Math.min(1800, bestHeadwayMin * 60 * 0.45);
    const rideSec = 950 / bestSpeedMps + 20;
    modeSplit = computeModeSplitBreakdown(
      950,
      waitSec + rideSec,
      0,
      avgFare,
      avgTrafficDelaySec,
      fareSensitivityMult
    );

    if (modeSplit.primaryLossReason === 'none') {
      modeSplitDiagnosis = `Отличный сервис: ${modeSplit.transitPct}% жителей района выбирают ваш транспорт.`;
    } else if (modeSplit.primaryLossReason === 'congestion') {
      modeSplitDiagnosis = `Пробки отнимают до +${(avgTrafficDelaySec / 60).toFixed(1)} мин — выделенная полоса или трамвай переманят водителей авто.`;
    } else if (modeSplit.primaryLossReason === 'high_fare') {
      modeSplitDiagnosis = `Тариф €${(avgFare / 100).toFixed(2)}/км выше комфортного — часть пассажиров предпочитает авто или прогулку.`;
    } else if (modeSplit.primaryLossReason === 'slow_wait') {
      modeSplitDiagnosis = `Долгое ожидание (~${bestHeadwayMin.toFixed(1)} мин) отдаёт ${modeSplit.carPct}% поездок личному авто — добавьте транспорт.`;
    } else {
      modeSplitDiagnosis = `Короткие поездки в центре многие проходят пешком (${modeSplit.walkPct}%).`;
    }
  } else {
    modeSplit = {
      transitPct: 0,
      carPct: 74,
      walkPct: 26,
      primaryLossReason: 'slow_wait',
    };
  }

  return {
    stopId: stop.id,
    name: stop.name,
    stopKind: stop.stopKind,
    pairedStopId: stop.pairedStopId,
    pairedStopName: pairedStop?.name,
    waitingCount: stop.waiting.length,
    capacity: stop.capacity,
    todayBoardings: stop.todayBoardings,
    todayAlightings: stop.todayAlightings,
    totalBoardings: stop.totalBoardings,
    totalAbandoned: stop.totalAbandoned,
    paxPerHour,
    catchmentCityPct,
    estimatedResidents: catchmentStats.estimatedResidents,
    estimatedJobs: catchmentStats.estimatedJobs,
    poiCount: catchmentStats.poiCount,
    poiCountsByKind: catchmentStats.poiCountsByKind,
    waitingByDest,
    servingLines,
    nearbyTransfers,
    nearbyPois,
    modeSplit,
    modeSplitDiagnosis,
  };
}
