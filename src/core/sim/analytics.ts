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
  type ModeSplitDetailedAnalytics,
  type ModeSplitFactor,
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

  // Network reach breakdown: Direct walking catchment (280m) vs Transfer reach via other lines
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

  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  const directAccessPct = Math.min(
    100,
    Math.round(computeNetworkReachFactor(directWeight, virtualMetroAttraction) * 100)
  );
  const totalAccessPct = Math.min(
    100,
    Math.round(computeNetworkReachFactor(directWeight + transferWeight, virtualMetroAttraction) * 100)
  );
  const transferAccessPct = Math.max(0, totalAccessPct - directAccessPct);
  const networkReachMultiplier =
    directWeight > 0
      ? Math.round(((directWeight + transferWeight) / directWeight) * 10) / 10
      : 1;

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
  const transferCatchment = { residents: 0, jobs: 0 };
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
        if (inside) {
          lineCatchment.residents += bldg.residents;
          lineCatchment.jobs += bldg.jobs;
        } else if (transferStops.length > 0) {
          for (let s = 0; s < transferStops.length; s++) {
            const st = transferStops[s];
            const dx = bldg.cx - st.x;
            const dy = bldg.cy - st.y;
            if (dx * dx + dy * dy <= r2) {
              transferCatchment.residents += bldg.residents;
              transferCatchment.jobs += bldg.jobs;
              break;
            }
          }
        }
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
    networkReachMultiplier,
    transferLineCodes: Array.from(transferLineCodesSet),
    topNearbyPois,
    totalCatchmentResidents: Math.round(lineCatchment.residents),
    totalCatchmentJobs: Math.round(lineCatchment.jobs),
    totalCatchmentPois,
    transferCatchmentResidents: Math.round(transferCatchment.residents),
    transferCatchmentJobs: Math.round(transferCatchment.jobs),
    hourlyHistory: (perf?.hourlyHistory ?? []).map((pt) => ({ ...pt })),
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

function normalizeModeSplitShares(
  chosenRaw: number,
  carRaw: number,
  walkRaw: number,
  lostRaw: number
): { chosenPct: number; carPct: number; walkPct: number; otherOrLostPct: number } {
  const safeChosen = Math.max(0, chosenRaw);
  const safeCar = Math.max(0, carRaw);
  const safeWalk = Math.max(0, walkRaw);
  const safeLost = Math.max(0, lostRaw);
  const total = Math.max(1e-6, safeChosen + safeCar + safeWalk + safeLost);

  const exact = [
    (safeChosen / total) * 100,
    (safeCar / total) * 100,
    (safeWalk / total) * 100,
    (safeLost / total) * 100,
  ];
  const ints = exact.map((v) => Math.floor(v));
  const rem = 100 - (ints[0] + ints[1] + ints[2] + ints[3]);
  const order = [0, 1, 2, 3].sort((a, b) => (exact[b] - ints[b]) - (exact[a] - ints[a]));
  for (let i = 0; i < rem; i++) {
    ints[order[i % 4]] += 1;
  }
  return {
    chosenPct: ints[0],
    carPct: ints[1],
    walkPct: ints[2],
    otherOrLostPct: ints[3],
  };
}

function evaluateWeightedLineModeSplit(
  avgLegLenM: number,
  totalLengthMeters: number,
  waitSec: number,
  avgCruiseMps: number,
  modeBonus: number,
  fareCents: number,
  avgTrafficDelaySec: number,
  fareSensitivityMult: number
): { transitPct: number; carPct: number; walkPct: number } {
  const safeAvgLeg = Math.max(250, avgLegLenM);
  const shortDistM = Math.max(280, Math.min(520, safeAvgLeg * 0.82));
  const medDistM = Math.max(720, Math.min(1350, totalLengthMeters * 0.36));
  const longDistM = Math.max(1250, Math.min(2600, totalLengthMeters * 0.62));

  const shortWeight = safeAvgLeg <= 420 ? 0.32 : safeAvgLeg <= 650 ? 0.25 : 0.16;
  const medWeight = 0.48;
  const longWeight = 1 - shortWeight - medWeight;

  const buckets: Array<{ distM: number; weight: number }> = [
    { distM: shortDistM, weight: shortWeight },
    { distM: medDistM, weight: medWeight },
    { distM: longDistM, weight: longWeight },
  ];

  let transitPct = 0;
  let carPct = 0;
  let walkPct = 0;
  const effCruiseMps = Math.max(2, avgCruiseMps * modeBonus);

  for (const b of buckets) {
    const rideSec = b.distM / effCruiseMps + 20;
    const delayScale = Math.max(0.45, Math.min(1.5, b.distM / 950));
    const split = computeModeSplitBreakdown(
      b.distM,
      waitSec + rideSec,
      0,
      fareCents,
      avgTrafficDelaySec * delayScale,
      fareSensitivityMult
    );
    transitPct += split.transitPct * b.weight;
    carPct += split.carPct * b.weight;
    walkPct += split.walkPct * b.weight;
  }

  return { transitPct, carPct, walkPct };
}

function computeStopsDemandCoveragePct(state: WorldState, stopIds: Iterable<string>): number {
  const stopsList = [];
  for (const sid of stopIds) {
    const s = state.stops[sid];
    if (s) stopsList.push(s);
  }
  if (state.demandCells.length === 0 || stopsList.length === 0) return 0;

  const r2 = STOP_CATCHMENT_RADIUS_M * STOP_CATCHMENT_RADIUS_M;
  let coveredWeight = 0;
  for (const cell of state.demandCells) {
    const w = cell.totalWeight;
    for (let i = 0; i < stopsList.length; i++) {
      const dx = cell.x - stopsList[i].x;
      const dy = cell.y - stopsList[i].y;
      if (dx * dx + dy * dy <= r2) {
        coveredWeight += w;
        break;
      }
    }
  }
  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  return Math.min(
    100,
    Math.round(computeNetworkReachFactor(coveredWeight, virtualMetroAttraction) * 100)
  );
}

function countLineTransferPeers(state: WorldState, lineId: string, companyId: string): number {
  const line = state.lines[lineId];
  if (!line) return 0;
  const lineStopSet = new Set(line.stopIds);
  const peers = new Set<string>();
  const transferR2 = TRANSFER_WALK_RADIUS_M * TRANSFER_WALK_RADIUS_M;

  for (const other of Object.values(state.lines)) {
    if (other.id === line.id || other.companyId !== companyId || other.isBroken) continue;
    let connected = false;
    for (const osid of other.stopIds) {
      if (lineStopSet.has(osid)) {
        connected = true;
        break;
      }
      const oStop = state.stops[osid];
      if (!oStop) continue;
      for (const lsid of line.stopIds) {
        const lStop = state.stops[lsid];
        if (!lStop) continue;
        if (lStop.pairedStopId === oStop.id) {
          connected = true;
          break;
        }
        const dx = oStop.curbX - lStop.curbX;
        const dy = oStop.curbY - lStop.curbY;
        if (dx * dx + dy * dy <= transferR2) {
          connected = true;
          break;
        }
      }
      if (connected) break;
    }
    if (connected) peers.add(other.id);
  }
  return peers.size;
}

function countUnpairedLineStops(
  state: WorldState,
  stopIds: string[],
  isLoop: boolean
): number {
  if (isLoop) return 0;
  const lineSet = new Set(stopIds);
  let count = 0;
  for (let i = 0; i < stopIds.length; i++) {
    const s = state.stops[stopIds[i]];
    if (!s) continue;
    // Middle stops or any paired stop whose opposite platform isn't included on the route
    if (s.pairedStopId) {
      if (!lineSet.has(s.pairedStopId)) count += 1;
    } else if (i > 0 && i < stopIds.length - 1) {
      count += 1;
    }
  }
  return count;
}

/**
 * Read-only Logit Mode-Split breakdown for a single transit line (TF3-style decision diagnostic).
 */
export function computeLineModeSplitAnalytics(
  state: WorldState,
  _router: TransitRouter,
  lineId: string
): ModeSplitDetailedAnalytics | null {
  const line = state.lines[lineId];
  if (!line) return null;

  const company = state.companies[line.companyId];
  const perf = company?.linePerformance[line.id];
  const lineBuses = Object.values(state.buses).filter((b) => b.lineId === line.id);
  const busCount = lineBuses.length;
  const preset = getDifficultyPreset(state.city.difficulty);

  let avgCruiseMps = line.mode === 'tram' ? 9.6 : 9.1;
  if (busCount > 0) {
    let speedSum = 0;
    for (const b of lineBuses) {
      const spec = BUS_MODELS[b.modelId];
      if (spec) speedSum += (spec.maxSpeedKmh / 3.6) * 0.72;
    }
    avgCruiseMps = Math.max(5, speedSum / busCount);
  }

  const allLegs =
    line.isLoop || line.returnLegs.length === 0
      ? line.legs
      : [...line.legs, ...line.returnLegs];
  const totalCycleMeters = allLegs.reduce((sum, l) => sum + l.lengthMeters, 0);
  const cycleSimSec = totalCycleMeters / Math.max(2, avgCruiseMps) + allLegs.length * 10;
  const roundTripMin = Math.max(1, cycleSimSec / 60);

  let totalDelaySec = 0;
  let busLaneMeters = 0;
  let totalEdgeMeters = 0;
  for (const leg of allLegs) {
    totalDelaySec += computeLegTrafficDelaySec(
      state.roadGraph,
      leg,
      line.mode,
      avgCruiseMps,
      state.simTimeSec
    );
    for (const eid of leg.edgeIds) {
      const edge = state.roadGraph.edges[eid];
      if (!edge) continue;
      totalEdgeMeters += edge.lengthMeters;
      if (edge.busLane) busLaneMeters += edge.lengthMeters;
    }
  }
  const avgTrafficDelaySec = allLegs.length > 0 ? totalDelaySec / allLegs.length : 0;
  const avgTrafficDelayMin = Math.round((avgTrafficDelaySec / 60) * 10) / 10;
  const busLaneCoveragePct =
    line.mode === 'tram'
      ? 100
      : totalEdgeMeters > 0
      ? Math.round((busLaneMeters / totalEdgeMeters) * 100)
      : 0;

  if (line.isBroken) {
    return {
      scope: 'line',
      targetLineId: line.id,
      targetLineCode: line.code,
      targetLineName: line.name,
      targetLineColor: line.color,
      targetMode: line.mode,
      hasActiveService: false,
      isBroken: true,
      busCount,
      chosenPct: 0,
      carPct: 45,
      walkPct: 15,
      otherOrLostPct: 40,
      avgWaitMin: 0,
      avgTrafficDelayMin,
      fareCents: line.fareCents,
      baseFareCents: DEFAULT_FARE_CENTS,
      primaryDiagnosis:
        line.issues[0]?.message ??
        'Движение по линии остановлено из-за разрыва или конфликта остановок.',
      positiveFactors: [],
      lossFactors: [
        {
          id: 'broken_line',
          label: 'Линия неисправна',
          impactPct: 40,
          detail: line.issues[0]?.message ?? 'Маршрут не может обслуживать пассажиров.',
          actionHint: 'Откройте редактор маршрута и устраните ошибку трассы.',
          kind: 'loss',
        },
        {
          id: 'car_fallback',
          label: 'Отток на личные авто',
          impactPct: 45,
          detail: 'Пассажиры вынуждены ехать на машине, пока линия остановлена.',
          kind: 'loss',
        },
      ],
    };
  }

  if (busCount === 0) {
    return {
      scope: 'line',
      targetLineId: line.id,
      targetLineCode: line.code,
      targetLineName: line.name,
      targetLineColor: line.color,
      targetMode: line.mode,
      hasActiveService: false,
      isBroken: false,
      busCount: 0,
      chosenPct: 0,
      carPct: 52,
      walkPct: 18,
      otherOrLostPct: 30,
      avgWaitMin: 0,
      avgTrafficDelayMin,
      fareCents: line.fareCents,
      baseFareCents: DEFAULT_FARE_CENTS,
      primaryDiagnosis: 'На линии нет ни одной машины — пассажиры не могут уехать.',
      positiveFactors: [],
      lossFactors: [
        {
          id: 'no_fleet',
          label: 'Отсутствует выпуск на линию',
          impactPct: 30,
          detail: 'Остановки собраны, но транспорт не назначен.',
          actionHint: 'Купите или переведите хотя бы 1 единицу транспорта на линию.',
          kind: 'loss',
        },
        {
          id: 'car_dominance',
          label: 'Поездки уходят на авто',
          impactPct: 52,
          detail: 'Без регулярного движения жители выбирают личный автомобиль.',
          kind: 'loss',
        },
      ],
    };
  }

  const effHeadwayMin =
    perf && perf.headwayMin > 0
      ? perf.headwayMin
      : Math.max(2, roundTripMin / Math.max(1, busCount));
  const avgWaitMin = Math.round(effHeadwayMin * 0.45 * 10) / 10;
  const waitSec = Math.min(1800, avgWaitMin * 60);
  const modeBonus = line.mode === 'tram' ? 1.12 : line.mode === 'trolleybus' ? 1.04 : 1.0;
  const avgLegLenM =
    line.legs.length > 0
      ? line.totalLengthMeters / line.legs.length
      : Math.max(320, line.totalLengthMeters * 0.5);

  const baseSplit = evaluateWeightedLineModeSplit(
    avgLegLenM,
    line.totalLengthMeters,
    waitSec,
    avgCruiseMps,
    modeBonus,
    line.fareCents,
    avgTrafficDelaySec,
    preset.fareSensitivityMult
  );

  // Real counterfactual Logit attribution against a neutral baseline bus (10 min headway, base fare, 0 traffic, modeBonus=1.0)
  const refWaitSec = 10 * 0.45 * 60; // 4.5 min average wait
  const refStep0 = evaluateWeightedLineModeSplit(
    avgLegLenM,
    line.totalLengthMeters,
    refWaitSec,
    avgCruiseMps,
    1.0,
    DEFAULT_FARE_CENTS,
    0,
    preset.fareSensitivityMult
  );
  const stepWait = evaluateWeightedLineModeSplit(
    avgLegLenM,
    line.totalLengthMeters,
    waitSec,
    avgCruiseMps,
    1.0,
    DEFAULT_FARE_CENTS,
    0,
    preset.fareSensitivityMult
  );
  const stepFare = evaluateWeightedLineModeSplit(
    avgLegLenM,
    line.totalLengthMeters,
    waitSec,
    avgCruiseMps,
    1.0,
    line.fareCents,
    0,
    preset.fareSensitivityMult
  );
  const stepTraffic = evaluateWeightedLineModeSplit(
    avgLegLenM,
    line.totalLengthMeters,
    waitSec,
    avgCruiseMps,
    1.0,
    line.fareCents,
    avgTrafficDelaySec,
    preset.fareSensitivityMult
  );

  const baselinePct = Math.round(refStep0.transitPct);
  const waitDelta = Math.round(stepWait.transitPct - refStep0.transitPct);
  const fareDelta = Math.round(stepFare.transitPct - stepWait.transitPct);
  const trafficDelta = Math.round(stepTraffic.transitPct - stepFare.transitPct);
  const modeDelta = Math.round(baseSplit.transitPct - stepTraffic.transitPct);

  const boarded = perf?.todayBoardings ?? 0;
  const abandoned = perf?.todayAbandoned ?? 0;
  const avgOcc = Math.round(perf?.avgOccupancyPct ?? 0);
  const abandonedShare =
    boarded + abandoned > 0 ? Math.round((abandoned / (boarded + abandoned)) * 100) : 0;
  const crowdLoss = avgOcc >= 88 ? Math.round((avgOcc - 82) * 0.5) : 0;
  const lostRaw = Math.min(25, Math.max(0, abandonedShare + crowdLoss));
  const chosenAdjusted = Math.max(0, baseSplit.transitPct - lostRaw * 0.6);
  const shares = normalizeModeSplitShares(
    chosenAdjusted,
    baseSplit.carPct,
    baseSplit.walkPct,
    lostRaw
  );
  const crowdDelta = shares.chosenPct - Math.round(baseSplit.transitPct);

  const attribution = {
    baselinePct,
    baselineDetail: `длина ${(line.totalLengthMeters / 1000).toFixed(1)} км · обычный автобус (10 мин)`,
    finalPct: shares.chosenPct,
    steps: [
      {
        id: 'wait',
        label: 'Интервал / ожидание',
        valueLabel: `${effHeadwayMin.toFixed(1)} мин (ожид. ${avgWaitMin.toFixed(1)} м)`,
        deltaPct: waitDelta,
      },
      {
        id: 'fare',
        label: 'Тариф',
        valueLabel: `€${(line.fareCents / 100).toFixed(2)}/км (база €${(DEFAULT_FARE_CENTS / 100).toFixed(2)})`,
        deltaPct: fareDelta,
      },
      {
        id: 'traffic',
        label: line.mode === 'tram' ? 'Пробки (трамвай)' : 'Потери в пробках',
        valueLabel:
          line.mode === 'tram'
            ? 'Иммунитет'
            : avgTrafficDelayMin > 0
              ? `+${avgTrafficDelayMin.toFixed(1)} мин/перегон`
              : 'Свободно',
        deltaPct: trafficDelta,
      },
      ...(line.mode !== 'bus'
        ? [
            {
              id: 'mode',
              label: line.mode === 'tram' ? 'Комфорт трамвая' : 'Комфорт троллейбуса',
              valueLabel: line.mode === 'tram' ? 'Надёжность +12%' : 'Надёжность +4%',
              deltaPct: modeDelta,
            },
          ]
        : []),
      ...(crowdDelta < 0 || shares.otherOrLostPct > 0
        ? [
            {
              id: 'crowding',
              label: 'Перегрузка / отказы',
              valueLabel: avgOcc >= 85 ? `Салон ${avgOcc}%` : `Отказы ${shares.otherOrLostPct}%`,
              deltaPct: crowdDelta,
            },
          ]
        : []),
    ],
  };

  const positiveFactors: ModeSplitFactor[] = [];
  const lossFactors: ModeSplitFactor[] = [];

  if (line.mode === 'tram') {
    positiveFactors.push({
      id: 'tram_priority',
      label: 'Независимость от пробок',
      impactPct: Math.max(4, modeDelta + 6),
      detail: 'Трамвайная линия не теряет время в автомобильных заторах.',
    });
  } else if (busLaneCoveragePct >= 50) {
    positiveFactors.push({
      id: 'bus_lanes',
      label: `Выделенные полосы (${busLaneCoveragePct}%)`,
      impactPct: Math.max(4, Math.round(busLaneCoveragePct * 0.1)),
      detail: 'Выделенная полоса срезает задержки на загруженных улицах на 80%.',
    });
  }

  if (waitDelta >= 2) {
    positiveFactors.push({
      id: 'frequent_headway',
      label: `Частое движение (${effHeadwayMin.toFixed(1)} мин)`,
      impactPct: waitDelta,
      detail: `Короткое ожидание (${avgWaitMin.toFixed(1)} мин) переманивает пассажиров с авто.`,
    });
  }

  if (fareDelta >= 2) {
    positiveFactors.push({
      id: 'fair_tariff',
      label: `Выгодный тариф (€${(line.fareCents / 100).toFixed(2)}/км)`,
      impactPct: fareDelta,
      detail: 'Низкая цена билета заметно повышает привлекательность поездки.',
    });
  }

  if (positiveFactors.length === 0) {
    positiveFactors.push({
      id: 'direct_corridor',
      label: 'Прямая связь районов',
      impactPct: Math.max(5, Math.round(shares.chosenPct * 0.25)),
      detail: `Маршрут соединяет ${line.stopIds.length} ост. без необходимости пересадки.`,
    });
  }

  if (trafficDelta <= -2 && line.mode !== 'tram') {
    lossFactors.push({
      id: 'traffic_delay',
      label: `Потери в пробках (+${avgTrafficDelayMin.toFixed(1)} мин)`,
      impactPct: Math.abs(trafficDelta),
      detail: 'Стояние в общем потоке делает личный автомобиль быстрее.',
      actionHint:
        busLaneCoveragePct < 80
          ? 'Постройте выделенную полосу в аналитике линии.'
          : 'Рассмотрите перевод коридора на трамвай.',
      kind: 'loss',
    });
  }

  if (waitDelta <= -2) {
    lossFactors.push({
      id: 'long_wait',
      label: `Редкий интервал (${effHeadwayMin.toFixed(1)} мин)`,
      impactPct: Math.abs(waitDelta),
      detail: `Ожидание ~${avgWaitMin.toFixed(1)} мин заставляет пассажиров уходить на авто.`,
      actionHint: 'Добавьте ещё транспорт на линию или включите удержание интервала.',
      kind: 'loss',
    });
  }

  if (fareDelta <= -2) {
    const overPct = Math.round(((line.fareCents - DEFAULT_FARE_CENTS) / DEFAULT_FARE_CENTS) * 100);
    lossFactors.push({
      id: 'high_fare',
      label: `Высокий тариф (+${overPct}%)`,
      impactPct: Math.abs(fareDelta),
      detail: `€${(line.fareCents / 100).toFixed(2)}/км при базе €${(DEFAULT_FARE_CENTS / 100).toFixed(2)}/км снижает долю транспорта.`,
      actionHint: 'Снизьте тариф в финансовом центре или параметрах линии.',
      kind: 'loss',
    });
  }

  if (crowdDelta <= -2 || shares.otherOrLostPct >= 5 || avgOcc >= 85) {
    lossFactors.push({
      id: 'overcrowding',
      label: avgOcc >= 85 ? `Перегрузка салона (${avgOcc}%)` : 'Отказы на остановках',
      impactPct: Math.max(Math.abs(crowdDelta), shares.otherOrLostPct),
      detail: 'Пассажиры не помещаются в салон или устают ждать на перегруженных остановках.',
      actionHint: 'Выпустите более вместительные модели или увеличьте частоту.',
      kind: 'loss',
    });
  }

  const lineReachPct = computeStopsDemandCoveragePct(state, line.stopIds);
  const transferPeersCount = countLineTransferPeers(state, line.id, line.companyId);
  const unpairedStopsCount = countUnpairedLineStops(state, line.stopIds, line.isLoop);

  if (lossFactors.length < 3 && transferPeersCount === 0) {
    lossFactors.push({
      id: 'transfer_synergy',
      label: 'Нет пересадок на другие линии',
      impactPct: 12,
      detail: 'Изолированный маршрут охватывает меньше целей поездок, чем связанная сеть.',
      actionHint: 'Проведите смежную линию с пересадкой ≤150 м — поток вырастет на обеих линиях.',
      kind: 'opportunity',
    });
  }

  if (lossFactors.length < 3 && unpairedStopsCount > 0) {
    lossFactors.push({
      id: 'unpaired_stops',
      label: `Односторонние участки (${unpairedStopsCount} ост.)`,
      impactPct: Math.min(18, 4 + unpairedStopsCount * 3),
      detail: 'Пропуск остановок на встречной полосе теряет обратный поток и удлиняет рейсы.',
      actionHint: 'Ставьте парные остановки на противоположной стороне улицы.',
      kind: 'opportunity',
    });
  }

  if (lossFactors.length < 3 && lineReachPct < 75) {
    lossFactors.push({
      id: 'coverage_expansion',
      label: `Сетевой охват линии — ${lineReachPct}%`,
      impactPct: Math.max(6, Math.round((100 - lineReachPct) * 0.25)),
      detail: 'Продление маршрута к крупным точкам притяжения увеличит потенциал линии.',
      actionHint: 'Добавьте остановки в плотных кварталах или у крупных POI.',
      kind: 'opportunity',
    });
  }

  const finalLossFactors = lossFactors.slice(0, 3);
  const firstHardLoss = finalLossFactors.find((f) => f.kind !== 'opportunity');

  let primaryDiagnosis = '';
  if (shares.chosenPct >= 55) {
    primaryDiagnosis = `Сильный маршрут: ${shares.chosenPct}% поездок в коридоре выбирают линию ${line.code}.`;
  } else if (firstHardLoss) {
    primaryDiagnosis = `${firstHardLoss.label} (−${firstHardLoss.impactPct}%) — главный фактор потерь на линии ${line.code}.`;
  } else {
    primaryDiagnosis = `Линия ${line.code} удерживает ${shares.chosenPct}% поездок; главный резерв — частота движения и пересадки.`;
  }

  return {
    scope: 'line',
    targetLineId: line.id,
    targetLineCode: line.code,
    targetLineName: line.name,
    targetLineColor: line.color,
    targetMode: line.mode,
    targetCompanyId: line.companyId,
    targetCompanyName: state.companies[line.companyId]?.name,
    hasActiveService: true,
    isBroken: false,
    busCount,
    chosenPct: shares.chosenPct,
    carPct: shares.carPct,
    walkPct: shares.walkPct,
    otherOrLostPct: shares.otherOrLostPct,
    avgWaitMin,
    avgTrafficDelayMin,
    fareCents: line.fareCents,
    baseFareCents: DEFAULT_FARE_CENTS,
    primaryDiagnosis,
    attribution,
    positiveFactors,
    lossFactors: finalLossFactors,
  };
}

/**
 * Read-only Logit Mode-Split summary aggregated across all routes owned by a company,
 * or across the entire room when `companyId === null`.
 */
export function computeNetworkModeSplitAnalytics(
  state: WorldState,
  router: TransitRouter,
  companyId: string | null
): ModeSplitDetailedAnalytics {
  const isRoomScope = companyId === null;
  const scope: 'network' | 'room' = isRoomScope ? 'room' : 'network';
  const companyLines = isRoomScope
    ? Object.values(state.lines)
    : Object.values(state.lines).filter((l) => l.companyId === companyId);
  const company = companyId ? state.companies[companyId] : undefined;
  const targetCompanyName = isRoomScope ? 'Вся комната' : company?.name;

  if (companyLines.length === 0) {
    return {
      scope,
      targetCompanyId: companyId ?? undefined,
      targetCompanyName,
      hasActiveService: false,
      isBroken: false,
      busCount: 0,
      chosenPct: 0,
      carPct: 72,
      walkPct: 28,
      otherOrLostPct: 0,
      avgWaitMin: 0,
      avgTrafficDelayMin: 0,
      fareCents: DEFAULT_FARE_CENTS,
      baseFareCents: DEFAULT_FARE_CENTS,
      primaryDiagnosis: isRoomScope
        ? 'В комнате пока нет маршрутов — жители передвигаются на авто и пешком.'
        : 'У компании пока нет маршрутов — жители передвигаются на авто и пешком.',
      positiveFactors: [],
      lossFactors: [
        {
          id: 'no_network',
          label: 'Маршрутная сеть не создана',
          impactPct: 72,
          detail: 'Постройте первую линию между жилыми кварталами и точками притяжения.',
          actionHint: 'Откройте «Линии» и спланируйте первый маршрут.',
          kind: 'loss',
        },
        {
          id: 'add_stops_hint',
          label: 'Заложите будущие пересадки',
          impactPct: 28,
          detail: 'Пара маршрутов с общей точкой пересадки сразу охватывает в разы больше направлений.',
          actionHint: 'Ставьте парные остановки на обеих сторонах ключевых улиц.',
          kind: 'opportunity',
        },
      ],
    };
  }

  let totalBuses = 0;
  let brokenCount = 0;
  let noBusCount = 0;
  let activeLineCount = 0;
  let activeWeightSum = 0;
  let chosenWeighted = 0;
  let carWeighted = 0;
  let walkWeighted = 0;
  let lostWeighted = 0;
  let waitWeighted = 0;
  let delayWeighted = 0;
  let fareWeighted = 0;
  let baselineWeighted = 0;
  let attrWaitWeighted = 0;
  let attrFareWeighted = 0;
  let attrTrafficWeighted = 0;
  let attrModeWeighted = 0;
  let attrCrowdWeighted = 0;
  let bestLine: ModeSplitDetailedAnalytics | null = null;
  let worstActiveLine: ModeSplitDetailedAnalytics | null = null;

  for (const line of companyLines) {
    const split = computeLineModeSplitAnalytics(state, router, line.id);
    if (!split) continue;
    totalBuses += split.busCount;
    if (split.isBroken) brokenCount += 1;
    else if (split.busCount === 0) noBusCount += 1;
    else {
      activeLineCount += 1;
      const lineComp = state.companies[line.companyId];
      const perf = lineComp?.linePerformance[line.id];
      const w = Math.max(10, (perf?.todayBoardings ?? 0) + split.busCount * 25);
      activeWeightSum += w;
      chosenWeighted += split.chosenPct * w;
      carWeighted += split.carPct * w;
      walkWeighted += split.walkPct * w;
      lostWeighted += split.otherOrLostPct * w;
      waitWeighted += split.avgWaitMin * w;
      delayWeighted += split.avgTrafficDelayMin * w;
      fareWeighted += split.fareCents * w;
      if (split.attribution) {
        baselineWeighted += split.attribution.baselinePct * w;
        for (const st of split.attribution.steps) {
          if (st.id === 'wait') attrWaitWeighted += st.deltaPct * w;
          else if (st.id === 'fare') attrFareWeighted += st.deltaPct * w;
          else if (st.id === 'traffic') attrTrafficWeighted += st.deltaPct * w;
          else if (st.id === 'mode') attrModeWeighted += st.deltaPct * w;
          else if (st.id === 'crowding') attrCrowdWeighted += st.deltaPct * w;
        }
      }
      if (!bestLine || split.chosenPct > bestLine.chosenPct) bestLine = split;
      if (!worstActiveLine || split.chosenPct < worstActiveLine.chosenPct) worstActiveLine = split;
    }
  }

  if (activeWeightSum === 0) {
    return {
      scope,
      targetCompanyId: companyId ?? undefined,
      targetCompanyName,
      hasActiveService: false,
      isBroken: brokenCount === companyLines.length,
      busCount: totalBuses,
      chosenPct: 0,
      carPct: 50,
      walkPct: 18,
      otherOrLostPct: 32,
      avgWaitMin: 0,
      avgTrafficDelayMin: 0,
      fareCents: DEFAULT_FARE_CENTS,
      baseFareCents: DEFAULT_FARE_CENTS,
      primaryDiagnosis:
        brokenCount > 0
          ? 'Все маршруты сети остановлены из-за ошибок трассы или отсутствия транспорта.'
          : 'Ни на одном маршруте пока нет выпущенных машин.',
      positiveFactors: [],
      lossFactors: [
        {
          id: 'inactive_network',
          label: brokenCount > 0 ? 'Маршруты требуют ремонта' : 'Парк не выпущен на линии',
          impactPct: 32,
          detail: 'Без действующих рейсов пассажиры выбирают авто.',
          actionHint:
            brokenCount > 0
              ? 'Исправьте проблемную линию в разделе «Линии».'
              : 'Выпустите транспорт на созданные маршруты.',
          kind: 'loss',
        },
        {
          id: 'car_dominance_net',
          label: 'Высокий отток на личные авто',
          impactPct: 50,
          detail: 'Жители не ждут запуска линии и едут на собственных машинах.',
          actionHint: 'Проверьте связность остановок и купите хотя бы 1 машину в автосалоне.',
          kind: 'loss',
        },
      ],
    };
  }

  // Account lightly for broken or empty lines dragging down network perception
  const inactivePenalty = Math.min(
    18,
    Math.round(((brokenCount * 1.4 + noBusCount * 0.8) / companyLines.length) * 20)
  );
  const rawChosen = Math.max(0, chosenWeighted / activeWeightSum - inactivePenalty * 0.5);
  const shares = normalizeModeSplitShares(
    rawChosen,
    carWeighted / activeWeightSum,
    walkWeighted / activeWeightSum,
    lostWeighted / activeWeightSum + inactivePenalty
  );
  const avgWaitMin = Math.round((waitWeighted / activeWeightSum) * 10) / 10;
  const avgTrafficDelayMin = Math.round((delayWeighted / activeWeightSum) * 10) / 10;
  const avgFareCents = Math.round(fareWeighted / activeWeightSum);

  // Build weighted network/room attribution so player always sees WHY the total % occurred
  const netWaitDelta = Math.round(attrWaitWeighted / activeWeightSum);
  const netFareDelta = Math.round(attrFareWeighted / activeWeightSum);
  const netTrafficDelta = Math.round(attrTrafficWeighted / activeWeightSum);
  const netModeDelta = Math.round(attrModeWeighted / activeWeightSum);
  const netCrowdDelta = Math.round(attrCrowdWeighted / activeWeightSum);
  const netInactiveDelta = inactivePenalty > 0 ? -Math.round(inactivePenalty * 0.5) : 0;

  const netSteps = [
    {
      id: 'wait',
      label: 'Интервал / ожидание',
      valueLabel: `ср. ожидание ${avgWaitMin.toFixed(1)} мин`,
      deltaPct: netWaitDelta,
    },
    {
      id: 'fare',
      label: 'Средний тариф',
      valueLabel: `€${(avgFareCents / 100).toFixed(2)}/км (база €${(DEFAULT_FARE_CENTS / 100).toFixed(2)})`,
      deltaPct: netFareDelta,
    },
    {
      id: 'traffic',
      label: 'Потери в пробках',
      valueLabel:
        avgTrafficDelayMin > 0 ? `+${avgTrafficDelayMin.toFixed(1)} мин/перегон` : 'Свободно',
      deltaPct: netTrafficDelta,
    },
    ...(netModeDelta !== 0
      ? [
          {
            id: 'mode',
            label: 'Комфорт транспорта',
            valueLabel: 'Трамваи / троллейбусы / электробусы',
            deltaPct: netModeDelta,
          },
        ]
      : []),
    ...(netCrowdDelta !== 0 || shares.otherOrLostPct > 0
      ? [
          {
            id: 'crowding',
            label: 'Перегрузка / отказы',
            valueLabel: `отказы ${shares.otherOrLostPct}%`,
            deltaPct: netCrowdDelta,
          },
        ]
      : []),
    ...(netInactiveDelta < 0
      ? [
          {
            id: 'inactive',
            label: 'Неактивные / сломанные линии',
            valueLabel: `${brokenCount + noBusCount} из ${companyLines.length} маршр.`,
            deltaPct: netInactiveDelta,
          },
        ]
      : []),
  ];

  // Absorb tiny rounding drift (<= 1-2%) into baselinePct so the sum always matches finalPct cleanly
  const sumSteps = netSteps.reduce((acc, s) => acc + s.deltaPct, 0);
  const adjustedBaselinePct = Math.max(0, Math.min(100, shares.chosenPct - sumSteps));

  const networkAttribution = {
    baselinePct: adjustedBaselinePct,
    baselineDetail: `ср. по ${activeLineCount} активн. маршр. (обычный автобус, 10 мин)`,
    finalPct: shares.chosenPct,
    steps: netSteps,
  };

  const positiveFactors: ModeSplitFactor[] = [];
  const lossFactors: ModeSplitFactor[] = [];

  if (shares.chosenPct >= 40) {
    positiveFactors.push({
      id: 'network_appeal',
      label: `Доля общественного транспорта ${shares.chosenPct}%`,
      impactPct: shares.chosenPct,
      detail: 'Жители охотно пересаживаются на ваши маршруты вместо поездок на авто.',
    });
  }
  if (avgWaitMin <= 5) {
    positiveFactors.push({
      id: 'network_freq',
      label: `Быстрая подача (${avgWaitMin.toFixed(1)} мин)`,
      impactPct: 14,
      detail: 'Регулярный выпуск держит среднее время ожидания низким.',
    });
  }
  if (avgFareCents <= DEFAULT_FARE_CENTS) {
    positiveFactors.push({
      id: 'network_fare',
      label: `Доступный средний тариф (€${(avgFareCents / 100).toFixed(2)}/км)`,
      impactPct: 10,
      detail: 'Тариф не ограничивает спрос по сети.',
    });
  }
  if (bestLine) {
    positiveFactors.push({
      id: 'top_line',
      label: `Лидер сети — ${bestLine.targetLineCode} (${bestLine.chosenPct}%)`,
      impactPct: Math.max(8, Math.round(bestLine.chosenPct * 0.25)),
      detail: 'Самая привлекательная линия по скорости и интервалу.',
    });
  }

  if (brokenCount > 0) {
    lossFactors.push({
      id: 'broken_lines',
      label: `Проблемных линий: ${brokenCount}`,
      impactPct: Math.min(25, brokenCount * 10),
      detail: 'Неисправные линии срывают пересадки и снижают доверие к сети.',
      actionHint: 'Исправьте отмеченные линии в списке маршрутов.',
      kind: 'loss',
    });
  }
  if (noBusCount > 0) {
    lossFactors.push({
      id: 'empty_lines',
      label: `Линий без машин: ${noBusCount}`,
      impactPct: Math.min(20, noBusCount * 7),
      detail: 'Открытые маршруты без транспорта не возят пассажиров.',
      actionHint: 'Назначьте транспорт на пустые линии.',
      kind: 'loss',
    });
  }
  if (avgTrafficDelayMin >= 0.7) {
    lossFactors.push({
      id: 'net_traffic',
      label: `Задержки в пробках (+${avgTrafficDelayMin.toFixed(1)} мин/перегон)`,
      impactPct: Math.min(30, Math.round(avgTrafficDelayMin * 12)),
      detail: 'Загруженные магистрали замедляют автобусы относительно личных авто.',
      actionHint: 'Стройте выделенные полосы на проблемных коридорах.',
      kind: 'loss',
    });
  }
  if (avgWaitMin > 5) {
    lossFactors.push({
      id: 'net_wait',
      label: `Среднее ожидание ${avgWaitMin.toFixed(1)} мин`,
      impactPct: Math.min(30, Math.round((avgWaitMin - 3.5) * 4)),
      detail: 'Часть пассажиров выбирает машину из-за интервалов.',
      actionHint: 'Увеличьте выпуск на самых загруженных маршрутах.',
      kind: 'loss',
    });
  }
  if (avgFareCents > DEFAULT_FARE_CENTS * 1.18) {
    lossFactors.push({
      id: 'net_fare',
      label: `Высокий тариф (€${(avgFareCents / 100).toFixed(2)}/км)`,
      impactPct: 18,
      detail: 'Стоимость проезда выше базовой подталкивает пассажиров к авто.',
      actionHint: 'Снизьте единый тариф в финансовом центре.',
      kind: 'loss',
    });
  }

  // Always add actionable network-wide growth recommendations up to 2..4 items
  const companyStopIds = (
    isRoomScope
      ? Object.values(state.stops)
      : Object.values(state.stops).filter((s) => s.companyId === companyId)
  ).map((s) => s.id);
  const netCoveragePct = computeStopsDemandCoveragePct(state, companyStopIds);

  let netUnpairedStops = 0;
  for (const l of companyLines) {
    netUnpairedStops += countUnpairedLineStops(state, l.stopIds, l.isLoop);
  }

  let hasAnyTransferLink = false;
  for (const l of companyLines) {
    if (countLineTransferPeers(state, l.id, companyId ?? l.companyId) > 0) {
      hasAnyTransferLink = true;
      break;
    }
  }

  if (lossFactors.length < 4 && netCoveragePct < 85) {
    lossFactors.push({
      id: 'net_coverage_expansion',
      label: `Охват города сетью — ${netCoveragePct}%`,
      impactPct: Math.max(8, Math.min(35, Math.round((100 - netCoveragePct) * 0.35))),
      detail: `${100 - netCoveragePct}% спроса города всё ещё не имеет остановок в пешей доступности (280 м).`,
      actionHint: 'Добавьте новые остановки в неохваченных жилых массивах и деловых узлах.',
      kind: 'opportunity',
    });
  }

  if (lossFactors.length < 4 && (activeLineCount < 2 || !hasAnyTransferLink)) {
    lossFactors.push({
      id: 'net_transfer_synergy',
      label: activeLineCount < 2 ? 'Работает только 1 активная линия' : 'Слабые пересадочные узлы',
      impactPct: 18,
      detail: 'Дополнительные пересекающиеся маршруты кратно повышают число доступных направлений через пересадки.',
      actionHint: 'Запустите новую линию с общей пересадочной остановкой — пассажиропоток вырастет на всей сети.',
      kind: 'opportunity',
    });
  }

  if (lossFactors.length < 4 && netUnpairedStops > 0) {
    lossFactors.push({
      id: 'net_unpaired_stops',
      label: `Пропуск встречных остановок (${netUnpairedStops} шт.)`,
      impactPct: Math.min(20, 6 + netUnpairedStops * 3),
      detail: 'Непарные остановки на двусторонних улицах вынуждают транспорт делать пустые петли разворота.',
      actionHint: 'Разместите парные площадки на противоположной стороне улицы для обратных рейсов.',
      kind: 'opportunity',
    });
  }

  if (lossFactors.length < 2 && shares.carPct >= 15) {
    lossFactors.push({
      id: 'net_car_reserve',
      label: `Конкуренция с авто (${shares.carPct}%)`,
      impactPct: Math.max(6, Math.round(shares.carPct * 0.35)),
      detail: 'Часть поездок всё ещё выполняется на личном транспорте.',
      actionHint: 'Выделенные полосы и сокращение интервалов помогут забрать этот поток в сеть.',
      kind: 'opportunity',
    });
  }

  if (lossFactors.length < 2) {
    lossFactors.push({
      id: 'net_growth_reserve',
      label: 'Потенциал магистральной сети',
      impactPct: 12,
      detail: 'Дополнительные ветки и более высокая провозная способность откроют новые районы города.',
      actionHint: 'Продлевайте линии к окраинам или открывайте соседние кварталы.',
      kind: 'opportunity',
    });
  }

  const finalLossFactors = lossFactors.slice(0, 4);

  const scopeLabel = isRoomScope ? 'Вся комната' : targetCompanyName ?? 'Сеть';
  const primaryDiagnosis =
    shares.chosenPct >= 52
      ? `${scopeLabel} привлекает ${shares.chosenPct}% поездок в охваченных районах.`
      : worstActiveLine
        ? `Слабое звено — линия ${worstActiveLine.targetLineCode} (${worstActiveLine.chosenPct}% выбора): ${worstActiveLine.primaryDiagnosis}`
        : `${scopeLabel} удерживает ${shares.chosenPct}% поездок; главный конкурент — личный автомобиль (${shares.carPct}%).`;

  return {
    scope,
    targetCompanyId: companyId ?? undefined,
    targetCompanyName,
    hasActiveService: true,
    isBroken: brokenCount > 0,
    busCount: totalBuses,
    chosenPct: shares.chosenPct,
    carPct: shares.carPct,
    walkPct: shares.walkPct,
    otherOrLostPct: shares.otherOrLostPct,
    avgWaitMin,
    avgTrafficDelayMin,
    fareCents: avgFareCents,
    baseFareCents: DEFAULT_FARE_CENTS,
    primaryDiagnosis,
    attribution: networkAttribution,
    positiveFactors,
    lossFactors: finalLossFactors,
  };
}
