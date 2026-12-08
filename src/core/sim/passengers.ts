import {
  BUS_PHYSICAL_TIME_SCALE,
  DEMAND_CONFIG,
  getDifficultyPreset,
  type StopPassenger,
  type StopState,
  type WorldState,
} from '../state';
import type { FinanceManager } from '../economy/finance';
import {
  computeDailyTripsFromDemographics,
  computePurposeAffinity,
  computeTransitModeShare,
  computeVirtualMetroAttraction,
  getTimeOfDayDemandMultiplier,
  STOP_CATCHMENT_RADIUS_M,
  type StopCatchmentProfile,
} from './demand';
import type { TransitRouteDecision, TransitRouter } from './transitGraph';
import type { SeededRng } from './prng';

export const STOP_MAX_QUEUE = DEMAND_CONFIG.stopMaxQueue;
const BASE_PATIENCE_SEC = DEMAND_CONFIG.basePatienceSec;
const MIN_CELL_TO_DEST_METERS = DEMAND_CONFIG.minCellToDestMeters;
const WALK_SPEED_SIM_MPS = DEMAND_CONFIG.logit.walkSpeedMps * BUS_PHYSICAL_TIME_SCALE;
const CHOICE_LOGIT_BETA = DEMAND_CONFIG.logit.beta;
const FLOW_CACHE_TTL_SIM_SEC = DEMAND_CONFIG.flowCacheTtlSimSec;

export interface CachedFlowEntry {
  resKey: string;
  fromStopId: string;
  toStopId: string;
  firstLineId: string;
  firstAlightStopId: string;
  fareCents: number;
  flowPerSec: number;
}

interface StopFlowGroup {
  fromStopId: string;
  resKey: string;
  totalFlowPerSec: number;
  entries: CachedFlowEntry[];
  cumulativeFlows: number[];
}

interface PassengerFlowCache {
  router: TransitRouter;
  routerVersion: number;
  allowInterCompanyTransfers: boolean;
  eventsSignature: string;
  demandCellCount: number;
  computedAtSimSec: number;
  entries: CachedFlowEntry[];
  stopGroups: StopFlowGroup[];
}

/** In-memory per-WorldState flow cache (never serialized into save files). */
const flowCacheByWorld = new WeakMap<WorldState, PassengerFlowCache>();

function buildStopFlowGroups(entries: CachedFlowEntry[]): StopFlowGroup[] {
  const byStop = new Map<string, CachedFlowEntry[]>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.flowPerSec <= 0) continue;
    let list = byStop.get(entry.fromStopId);
    if (!list) {
      list = [];
      byStop.set(entry.fromStopId, list);
    }
    list.push(entry);
  }

  const groups: StopFlowGroup[] = [];
  for (const [fromStopId, list] of byStop.entries()) {
    const cumulativeFlows = new Array<number>(list.length);
    let running = 0;
    for (let i = 0; i < list.length; i++) {
      running += list[i].flowPerSec;
      cumulativeFlows[i] = running;
    }
    if (running <= 0) continue;
    groups.push({
      fromStopId,
      resKey: `stop:${fromStopId}`,
      totalFlowPerSec: running,
      entries: list,
      cumulativeFlows,
    });
  }
  return groups;
}

function pickWeightedFlowEntry(group: StopFlowGroup, rng: SeededRng): CachedFlowEntry {
  if (group.entries.length === 1) return group.entries[0];
  const target = rng.next() * group.totalFlowPerSec;
  const cum = group.cumulativeFlows;
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (target <= cum[mid]) hi = mid;
    else lo = mid + 1;
  }
  return group.entries[lo];
}

function buildEventsSignature(state: WorldState): string {
  if (state.activeEvents.length === 0) return '';
  return state.activeEvents
    .map(
      (ev) =>
        `${ev.id}:${ev.type}:${ev.demandMultiplier}:${ev.affectedStopIds.join(',')}`
    )
    .join('|');
}

function recomputePassengerFlows(
  state: WorldState,
  router: TransitRouter
): CachedFlowEntry[] {
  const stops = Object.values(state.stops);
  if (stops.length < 2 || state.demandCells.length === 0) return [];

  const preset = getDifficultyPreset(state.city.difficulty);
  const timeCurve = getTimeOfDayDemandMultiplier(state.simTimeSec);

  // Weather / global demand multiplier from active events (e.g. rain)
  let globalDemandMult = preset.demandMult;
  for (const ev of state.activeEvents) {
    if (ev.type === 'rain') {
      globalDemandMult *= ev.demandMultiplier;
    }
  }

  // Identify stops currently served by at least one working line with active vehicles
  const activeLineIds = new Set<string>();
  for (const bus of Object.values(state.buses)) {
    activeLineIds.add(bus.lineId);
  }
  const activeStopIds = new Set<string>();
  for (const line of Object.values(state.lines)) {
    if (!line.isBroken && activeLineIds.has(line.id) && line.stopIds.length >= 2) {
      for (const sid of line.stopIds) activeStopIds.add(sid);
    }
  }
  if (activeStopIds.size < 2) return [];

  const activeStops = stops.filter((s) => activeStopIds.has(s.id));

  // Build non-double-counted destination catchment profiles per active stop,
  // and remember active stops within catchment radius of each demand cell for origin stop/route choice.
  const destStopProfiles = new Map<string, StopCatchmentProfile>();
  for (const st of activeStops) {
    destStopProfiles.set(st.id, { res: 0, work: 0, fun: 0 });
  }

  const cellNearStopsList: Array<Array<{ stop: StopState; dist: number; accessWalkSec: number }>> =
    new Array(state.demandCells.length);

  for (let ci = 0; ci < state.demandCells.length; ci++) {
    const cell = state.demandCells[ci];

    let nearWeightSum = 0;
    const near: Array<{ stop: StopState; dist: number; accessWalkSec: number; w: number }> = [];
    for (const st of activeStops) {
      const d = Math.hypot(st.x - cell.x, st.y - cell.y);
      if (d <= STOP_CATCHMENT_RADIUS_M) {
        const w = 1.25 - d / STOP_CATCHMENT_RADIUS_M;
        near.push({ stop: st, dist: d, accessWalkSec: d / WALK_SPEED_SIM_MPS, w });
        nearWeightSum += w;
      }
    }

    if (near.length === 0) {
      cellNearStopsList[ci] = [];
      continue;
    }

    cellNearStopsList[ci] = near.map(({ stop, dist, accessWalkSec }) => ({
      stop,
      dist,
      accessWalkSec,
    }));

    // Distribute destination attraction proportionally across nearby stops so destination spam never duplicates pull
    for (const ns of near) {
      const frac = ns.w / nearWeightSum;
      const prof = destStopProfiles.get(ns.stop.id)!;
      prof.res += cell.residentialWeight * frac;
      prof.work += cell.workWeight * frac;
      prof.fun += cell.funWeight * frac;
    }
  }

  // Ensure every active destination stop has a modest baseline even if placed on an open plaza
  for (const st of activeStops) {
    const prof = destStopProfiles.get(st.id)!;
    if (prof.res + prof.work + prof.fun < 4) {
      prof.res = Math.max(prof.res, 1.5);
      prof.work = Math.max(prof.work, 1.5);
      prof.fun = Math.max(prof.fun, 1.0);
    }
  }

  // Boost stops caught in active surge events (e.g., stadium/concert), including stops built after event start
  const stopEventBonus = new Map<string, number>();
  for (const ev of state.activeEvents) {
    if (ev.type === 'concert') {
      for (const sid of ev.affectedStopIds) {
        stopEventBonus.set(sid, Math.max(stopEventBonus.get(sid) ?? 1.0, ev.demandMultiplier));
      }
      for (const st of activeStops) {
        if (Math.hypot(st.x - ev.x, st.y - ev.y) <= ev.radiusMeters) {
          stopEventBonus.set(st.id, Math.max(stopEventBonus.get(st.id) ?? 1.0, ev.demandMultiplier));
        }
      }
    }
  }

  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  const secondsPerDay = DEMAND_CONFIG.trips.secondsPerDay;

  // Aggregated flat flow map keyed by (fromStopId > toStopId > firstLineId)
  const flowMap = new Map<string, CachedFlowEntry>();

  for (let ci = 0; ci < state.demandCells.length; ci++) {
    const nearStops = cellNearStopsList[ci];
    if (nearStops.length === 0) continue;

    const cell = state.demandCells[ci];
    const cellDailyTrips = computeDailyTripsFromDemographics(
      cell.residents,
      cell.jobs,
      cell.visitors
    );
    if (cellDailyTrips <= 0.1) continue;

    // Transparent cell departures (people/sim-sec across all modes & destinations)
    const cellTripsPerSec =
      (cellDailyTrips / secondsPerDay) * timeCurve.total * globalDemandMult;

    const cellProf: StopCatchmentProfile = {
      res: cell.residentialWeight,
      work: cell.workWeight,
      fun: cell.funWeight,
    };
    const normCell = Math.max(1, cellProf.res + cellProf.work + cellProf.fun);

    interface CellDestChoice {
      toStopId: string;
      destEffectiveWeight: number;
      candidates: Array<{
        fromStopId: string;
        route: TransitRouteDecision;
        prob: number;
        modeShare: number;
      }>;
    }

    const reachableDests: CellDestChoice[] = [];
    let effectiveReachableDestWeight = 0;
    let reachableDestAttraction = 0;
    const reachableLineIds = new Set<string>();
    let hasTransferReach = false;

    for (const toStop of activeStops) {
      const distCellToDest = Math.hypot(toStop.x - cell.x, toStop.y - cell.y);
      // People walk ultra-short (<120m) hops rather than boarding a bus across the street
      if (distCellToDest < MIN_CELL_TO_DEST_METERS) continue;

      // For each distinct firstLineId, pick the optimal boarding stop for this cell
      // (prevents backwards detours on paired opposite-curb stops and avoids IIA distortion
      // when one line has multiple stops within catchment radius of the same cell).
      const bestByLine = new Map<
        string,
        {
          fromStopId: string;
          route: TransitRouteDecision;
          totalCost: number;
          modeShare: number;
        }
      >();

      for (const ns of nearStops) {
        if (ns.stop.id === toStop.id) continue;
        // Primary boarding starts directly on a nearby stop (allowInitialWalk = false)
        const routes = router.findRoutes(state, ns.stop.id, toStop.id, false);
        for (const route of routes) {
          if (!route.reachable || route.walkOnly || !route.firstLineId) continue;
          const totalCost = ns.accessWalkSec + route.generalizedCostSec;
          const prev = bestByLine.get(route.firstLineId);
          if (prev && prev.totalCost <= totalCost) continue;
          const distStopToStop = Math.hypot(toStop.x - ns.stop.x, toStop.y - ns.stop.y);
          const minRideM = DEMAND_CONFIG.minUsefulRideMeters;
          const shortRideFactor =
            distStopToStop >= minRideM + 30
              ? 1.0
              : distStopToStop <= minRideM
                ? 0.05
                : 0.05 + ((distStopToStop - minRideM) / 30) * 0.95;
          const modeShare =
            computeTransitModeShare(
              distCellToDest,
              route.totalTravelTimeSec,
              route.transfers,
              route.firstFareCents,
              preset.fareSensitivityMult
            ) * shortRideFactor;
          bestByLine.set(route.firstLineId, {
            fromStopId: ns.stop.id,
            route,
            totalCost,
            modeShare,
          });
        }
      }

      if (bestByLine.size === 0) continue;
      const rawCandidates = Array.from(bestByLine.values());

      // Softmax (Multinomial Logit) across all (nearby stop x top-3 route) candidates for (cell -> toStop)
      let minTotalCost = Infinity;
      for (const c of rawCandidates) {
        if (c.totalCost < minTotalCost) minTotalCost = c.totalCost;
      }

      let sumExpU = 0;
      const expUs = new Array<number>(rawCandidates.length);
      for (let k = 0; k < rawCandidates.length; k++) {
        const u = Math.exp(-CHOICE_LOGIT_BETA * (rawCandidates[k].totalCost - minTotalCost));
        expUs[k] = u;
        sumExpU += u;
      }
      if (sumExpU <= 0) continue;

      const chosenCandidates: CellDestChoice['candidates'] = [];
      let keptProbSum = 0;
      for (let k = 0; k < rawCandidates.length; k++) {
        const prob = expUs[k] / sumExpU;
        if (prob < 0.002) continue;
        chosenCandidates.push({
          fromStopId: rawCandidates[k].fromStopId,
          route: rawCandidates[k].route,
          prob,
          modeShare: rawCandidates[k].modeShare,
        });
        keptProbSum += prob;
      }
      if (chosenCandidates.length === 0 || keptProbSum <= 0) continue;

      let weightedModeShare = 0;
      let minTransfers = Infinity;
      for (const c of chosenCandidates) {
        c.prob /= keptProbSum;
        weightedModeShare += c.prob * c.modeShare;
        if (c.route.transfers < minTransfers) minTransfers = c.route.transfers;
        reachableLineIds.add(c.route.firstLineId);
        if (c.route.transfers > 0) hasTransferReach = true;
      }

      const toProf = destStopProfiles.get(toStop.id)!;
      const purposePull = computePurposeAffinity(cellProf, toProf, timeCurve) / normCell;
      const destEffectiveWeight = purposePull * weightedModeShare;
      if (destEffectiveWeight <= 0.01) continue;

      reachableDests.push({
        toStopId: toStop.id,
        destEffectiveWeight,
        candidates: chosenCandidates,
      });
      effectiveReachableDestWeight += destEffectiveWeight;
      // Spatial network reach depends on connected destinations (not bus spam headway)
      const minRideM = DEMAND_CONFIG.minUsefulRideMeters;
      const bestFromStop = state.stops[chosenCandidates[0].fromStopId];
      const rideDist = bestFromStop
        ? Math.hypot(toStop.x - bestFromStop.x, toStop.y - bestFromStop.y)
        : distCellToDest;
      const spatialShortFactor =
        rideDist >= minRideM + 30
          ? 1.0
          : rideDist <= minRideM
            ? 0.05
            : 0.05 + ((rideDist - minRideM) / 30) * 0.95;
      const toStopAttraction = toProf.res + toProf.work + toProf.fun;
      reachableDestAttraction +=
        (toStopAttraction * spatialShortFactor) / (1 + 0.15 * Math.max(0, minTransfers));
    }

    if (reachableDests.length === 0 || effectiveReachableDestWeight <= 0) continue;

    // Network synergy: connecting a cell into a multi-line transfer network raises transit adoption
    const effectiveLineCount =
      reachableLineIds.size + (hasTransferReach && reachableLineIds.size === 1 ? 1 : 0);
    const networkSynergy =
      1 + DEMAND_CONFIG.networkLineSynergyBonus * Math.min(3, Math.max(0, effectiveLineCount - 1));
    const networkReachFactor = Math.min(
      1.0,
      (reachableDestAttraction * networkSynergy) / virtualMetroAttraction
    );

    for (const dest of reachableDests) {
      const destShare = dest.destEffectiveWeight / effectiveReachableDestWeight;
      const destBoost = stopEventBonus.get(dest.toStopId) ?? 1.0;

      for (const cand of dest.candidates) {
        const line = state.lines[cand.route.firstLineId];
        if (!line) continue;

        const originBoost = stopEventBonus.get(cand.fromStopId) ?? 1.0;
        const flowPerSec =
          cellTripsPerSec *
          networkReachFactor *
          destShare *
          cand.prob *
          cand.modeShare *
          line.utilization *
          Math.max(originBoost, destBoost);

        if (flowPerSec <= 0) continue;

        const resKey = `${cand.fromStopId}>${dest.toStopId}>${cand.route.firstLineId}`;
        const existing = flowMap.get(resKey);
        if (existing) {
          existing.flowPerSec += flowPerSec;
        } else {
          flowMap.set(resKey, {
            resKey,
            fromStopId: cand.fromStopId,
            toStopId: dest.toStopId,
            firstLineId: cand.route.firstLineId,
            firstAlightStopId: cand.route.firstAlightStopId,
            fareCents: cand.route.firstFareCents,
            flowPerSec,
          });
        }
      }
    }
  }

  return Array.from(flowMap.values());
}

function getCachedPassengerFlowData(
  state: WorldState,
  router: TransitRouter
): PassengerFlowCache {
  const eventsSig = buildEventsSignature(state);
  const routerVersion = router.getVersion();
  const cached = flowCacheByWorld.get(state);

  if (
    cached &&
    cached.router === router &&
    cached.routerVersion === routerVersion &&
    cached.allowInterCompanyTransfers === state.allowInterCompanyTransfers &&
    cached.eventsSignature === eventsSig &&
    cached.demandCellCount === state.demandCells.length &&
    Math.abs(state.simTimeSec - cached.computedAtSimSec) < FLOW_CACHE_TTL_SIM_SEC
  ) {
    return cached;
  }

  const entries = recomputePassengerFlows(state, router);
  const stopGroups = buildStopFlowGroups(entries);
  const activeReservoirKeys = new Set<string>();
  for (let i = 0; i < stopGroups.length; i++) {
    activeReservoirKeys.add(stopGroups[i].resKey);
  }
  for (const existingKey of Object.keys(state.reservoirs)) {
    if (!activeReservoirKeys.has(existingKey)) {
      delete state.reservoirs[existingKey];
    }
  }

  const nextCache: PassengerFlowCache = {
    router,
    routerVersion: router.getVersion(),
    allowInterCompanyTransfers: state.allowInterCompanyTransfers,
    eventsSignature: eventsSig,
    demandCellCount: state.demandCells.length,
    computedAtSimSec: state.simTimeSec,
    entries,
    stopGroups,
  };
  flowCacheByWorld.set(state, nextCache);
  return nextCache;
}

/**
 * Returns the cached flat passenger arrival flow array, recomputing only when the transit graph
 * version changes, active events change, or 600 sim-seconds (10 sim-minutes) have elapsed.
 */
export function getCachedPassengerFlows(
  state: WorldState,
  router: TransitRouter
): CachedFlowEntry[] {
  return getCachedPassengerFlowData(state, router).entries;
}

/**
 * Steps passenger arrivals using cached cell-level Logit flows aggregated into per-stop
 * fractional reservoirs (with deterministic weighted OD sampling via SeededRng so multi-stop
 * networks never starve behind N^2 cold-start accumulators), and advances stop queue waiting
 * timers & abandonment.
 */
export function stepPassengers(
  state: WorldState,
  dtSimSec: number,
  router: TransitRouter,
  finance: FinanceManager,
  rng: SeededRng,
  nextId: () => string
): void {
  const stops = Object.values(state.stops);
  if (stops.length < 2) return;

  const preset = getDifficultyPreset(state.city.difficulty);
  const { stopGroups } = getCachedPassengerFlowData(state, router);

  // Fast O(activeStops) tick loop: advance per-stop arrival reservoirs and spawn waiting passengers
  for (let i = 0; i < stopGroups.length; i++) {
    const group = stopGroups[i];
    const fromStop = state.stops[group.fromStopId];
    if (!fromStop || fromStop.waiting.length >= STOP_MAX_QUEUE) continue;

    let res = state.reservoirs[group.resKey];
    if (!res) {
      // Seed each newly active stop with a deterministic sub-1.0 arrival phase so active stops
      // begin receiving riders promptly instead of waiting through an empty cold-start cycle.
      res = {
        fromStopId: group.fromStopId,
        toStopId: '*',
        accumulator: rng.range(0.55, 0.96),
      };
      state.reservoirs[group.resKey] = res;
    }

    res.accumulator += group.totalFlowPerSec * dtSimSec;
    while (res.accumulator >= 1.0 && fromStop.waiting.length < STOP_MAX_QUEUE) {
      res.accumulator -= 1.0;
      const entry = pickWeightedFlowEntry(group, rng);
      const isTrolleyLine = state.lines[entry.firstLineId]?.mode === 'trolleybus';
      const patienceMult =
        (isTrolleyLine ? DEMAND_CONFIG.trolleybusPatienceMult : 1.0) * preset.patienceMult;
      const p: StopPassenger = {
        id: nextId(),
        originStopId: entry.fromStopId,
        destinationStopId: entry.toStopId,
        nextLineId: entry.firstLineId,
        nextAlighStopId: entry.firstAlightStopId,
        waitTimeSec: 0,
        maxPatienceSec: BASE_PATIENCE_SEC * patienceMult * rng.range(0.85, 1.25),
        fareCents: entry.fareCents,
        isTransfer: false,
      };
      fromStop.waiting.push(p);
    }
  }

  // Advance waiting timers and handle abandonment smoothly (attributed to the line's operator in multiplayer)
  for (const stop of stops) {
    if (stop.waiting.length === 0) continue;
    const kept: StopPassenger[] = [];

    for (const pax of stop.waiting) {
      pax.waitTimeSec += dtSimSec;
      if (pax.waitTimeSec >= pax.maxPatienceSec) {
        stop.totalAbandoned += 1;
        const lineOwnerId = state.lines[pax.nextLineId]?.companyId ?? stop.companyId;
        const company = state.companies[lineOwnerId];
        if (company) {
          company.totalPassengersAbandoned += 1;
          company.todayLedger.passengersAbandoned += 1;
          company.satisfaction = Math.max(
            DEMAND_CONFIG.minSatisfaction,
            company.satisfaction - DEMAND_CONFIG.abandonSatisfactionPenalty
          );
          if (state.lines[pax.nextLineId]) {
            const perf = finance.ensureLinePerf(company, pax.nextLineId);
            perf.todayAbandoned += 1;
          }
        }
      } else {
        kept.push(pax);
      }
    }
    stop.waiting = kept;
  }
}
