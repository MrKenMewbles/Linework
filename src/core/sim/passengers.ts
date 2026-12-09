import {
  DEMAND_CONFIG,
  getDifficultyPreset,
  type StopPassenger,
  type StopState,
  type WorldState,
} from '../state';
import type { FinanceManager } from '../economy/finance';
import {
  computeDailyTripsFromDemographics,
  computeNetworkReachFactor,
  computePurposeAffinity,
  computeTransitModeShare,
  computeUsefulRideFactor,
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
const WALK_SPEED_MPS = DEMAND_CONFIG.logit.walkSpeedMps;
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

  // Spatial grid over activeStops for fast O(1) demandCell -> nearby stops lookup
  const catchmentR = STOP_CATCHMENT_RADIUS_M;
  const catchmentR2 = catchmentR * catchmentR;
  const stopGrid = new Map<string, number[]>();
  for (let i = 0; i < activeStops.length; i++) {
    const st = activeStops[i];
    const key = `${Math.floor(st.x / catchmentR)}_${Math.floor(st.y / catchmentR)}`;
    let bucket = stopGrid.get(key);
    if (!bucket) {
      bucket = [];
      stopGrid.set(key, bucket);
    }
    bucket.push(i);
  }

  // Build non-double-counted destination catchment profiles per active stop,
  // and remember active stops within catchment radius of each demand cell for origin stop/route choice.
  const destStopProfiles = new Map<string, StopCatchmentProfile>();
  for (const st of activeStops) {
    destStopProfiles.set(st.id, { res: 0, work: 0, fun: 0 });
  }

  interface NearStopEntry {
    stop: StopState;
    dist: number;
    accessWalkSec: number;
    tree: Map<string, TransitRouteDecision[]>;
  }

  // Validate TransitRouter once for this flow recomputation and cache 1-to-all trees per active stop
  router.ensureUpToDate(state);
  const originTrees = new Map<string, Map<string, TransitRouteDecision[]>>();
  for (let i = 0; i < activeStops.length; i++) {
    const sid = activeStops[i].id;
    originTrees.set(sid, router.getStopTree(state, sid, false));
  }

  const cellNearStopsList: Array<NearStopEntry[]> = new Array(state.demandCells.length);
  const candidateStopIdx: number[] = [];

  for (let ci = 0; ci < state.demandCells.length; ci++) {
    const cell = state.demandCells[ci];
    const baseCx = Math.floor(cell.x / catchmentR);
    const baseCy = Math.floor(cell.y / catchmentR);
    candidateStopIdx.length = 0;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = stopGrid.get(`${baseCx + dx}_${baseCy + dy}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          candidateStopIdx.push(bucket[k]);
        }
      }
    }

    if (candidateStopIdx.length === 0) {
      cellNearStopsList[ci] = [];
      continue;
    }
    if (candidateStopIdx.length > 1) {
      candidateStopIdx.sort((a, b) => a - b);
    }

    let nearWeightSum = 0;
    const near: Array<{ stop: StopState; dist: number; accessWalkSec: number; w: number }> = [];
    for (let k = 0; k < candidateStopIdx.length; k++) {
      const st = activeStops[candidateStopIdx[k]];
      const dx = st.x - cell.x;
      const dy = st.y - cell.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= catchmentR2) {
        const d = Math.sqrt(dSq);
        const w = 1.25 - d / catchmentR;
        near.push({ stop: st, dist: d, accessWalkSec: d / WALK_SPEED_MPS, w });
        nearWeightSum += w;
      }
    }

    if (near.length === 0) {
      cellNearStopsList[ci] = [];
      continue;
    }

    const nearEntries: NearStopEntry[] = new Array(near.length);
    for (let k = 0; k < near.length; k++) {
      const ns = near[k];
      nearEntries[k] = {
        stop: ns.stop,
        dist: ns.dist,
        accessWalkSec: ns.accessWalkSec,
        tree: originTrees.get(ns.stop.id)!,
      };
      // Distribute destination attraction proportionally across nearby stops so destination spam never duplicates pull
      const frac = ns.w / nearWeightSum;
      const prof = destStopProfiles.get(ns.stop.id)!;
      prof.res += cell.residentialWeight * frac;
      prof.work += cell.workWeight * frac;
      prof.fun += cell.funWeight * frac;
    }
    cellNearStopsList[ci] = nearEntries;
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
      const evR2 = ev.radiusMeters * ev.radiusMeters;
      for (const st of activeStops) {
        const dx = st.x - ev.x;
        const dy = st.y - ev.y;
        if (dx * dx + dy * dy <= evR2) {
          stopEventBonus.set(st.id, Math.max(stopEventBonus.get(st.id) ?? 1.0, ev.demandMultiplier));
        }
      }
    }
  }

  // Group active paired opposite-curb stops {S, S.pairedStopId} into a single destination district
  // so riders choose whichever side of the street is reached best without a 110s curb-crossing penalty
  // or artificial 50/50 splitting, while inter-line transfers across paired stops still work normally.
  interface DestStopGroup {
    stops: StopState[];
    stopId0: string;
    stopId1: string | null;
    x: number;
    y: number;
    profile: StopCatchmentProfile;
    totalAttraction: number;
    eventBonus: number;
  }

  const destGroups: DestStopGroup[] = [];
  const groupedStopIds = new Set<string>();
  for (const st of activeStops) {
    if (groupedStopIds.has(st.id)) continue;
    groupedStopIds.add(st.id);

    const groupStops: StopState[] = [st];
    if (st.pairedStopId && activeStopIds.has(st.pairedStopId) && !groupedStopIds.has(st.pairedStopId)) {
      const paired = state.stops[st.pairedStopId];
      if (paired) {
        groupedStopIds.add(paired.id);
        groupStops.push(paired);
      }
    }

    let gx = 0;
    let gy = 0;
    const profile: StopCatchmentProfile = { res: 0, work: 0, fun: 0 };
    let eventBonus = 1.0;
    for (const gs of groupStops) {
      gx += gs.x;
      gy += gs.y;
      const p = destStopProfiles.get(gs.id)!;
      profile.res += p.res;
      profile.work += p.work;
      profile.fun += p.fun;
      eventBonus = Math.max(eventBonus, stopEventBonus.get(gs.id) ?? 1.0);
    }
    destGroups.push({
      stops: groupStops,
      stopId0: groupStops[0].id,
      stopId1: groupStops.length > 1 ? groupStops[1].id : null,
      x: gx / groupStops.length,
      y: gy / groupStops.length,
      profile,
      totalAttraction: profile.res + profile.work + profile.fun,
      eventBonus,
    });
  }

  const { virtualMetroAttraction } = computeVirtualMetroAttraction(state);
  const secondsPerDay = DEMAND_CONFIG.trips.secondsPerDay;
  const minCellToDestSq = MIN_CELL_TO_DEST_METERS * MIN_CELL_TO_DEST_METERS;

  // Reusable scratch containers across all (cell, destGroup) iterations to minimize GC pressure
  interface BestLineCandidate {
    fromStopId: string;
    toStopId: string;
    route: TransitRouteDecision;
    totalCost: number;
    modeShare: number;
  }
  interface ChosenCandidate {
    fromStopId: string;
    toStopId: string;
    route: TransitRouteDecision;
    prob: number;
    modeShare: number;
  }
  interface CellDestChoice {
    destBoost: number;
    destEffectiveWeight: number;
    candidates: ChosenCandidate[];
  }

  const bestByLine = new Map<string, BestLineCandidate>();
  const rawCandidates: BestLineCandidate[] = [];
  const expUs: number[] = [];
  const reachableLineIds = new Set<string>();
  const reachableDests: CellDestChoice[] = [];
  const cellProf: StopCatchmentProfile = { res: 0, work: 0, fun: 0 };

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

    cellProf.res = cell.residentialWeight;
    cellProf.work = cell.workWeight;
    cellProf.fun = cell.funWeight;
    const normCell = Math.max(1, cellProf.res + cellProf.work + cellProf.fun);

    reachableDests.length = 0;
    let effectiveReachableDestWeight = 0;
    let reachableDestAttraction = 0;
    reachableLineIds.clear();
    let hasTransferReach = false;

    for (let di = 0; di < destGroups.length; di++) {
      const destGroup = destGroups[di];
      const dgx = destGroup.x - cell.x;
      const dgy = destGroup.y - cell.y;
      const distCellToDestSq = dgx * dgx + dgy * dgy;
      // People walk ultra-short (<120m) hops rather than boarding a bus across the street
      if (distCellToDestSq < minCellToDestSq) continue;
      const distCellToDest = Math.sqrt(distCellToDestSq);

      // For each distinct firstLineId, pick the optimal (boardingStop -> arrivalSideOfPair) option
      // so paired stops at origin or destination never cause backwards detours, 110s curb penalties, or IIA distortion.
      bestByLine.clear();
      const dStop0 = destGroup.stopId0;
      const dStop1 = destGroup.stopId1;

      for (let ni = 0; ni < nearStops.length; ni++) {
        const ns = nearStops[ni];
        const originId = ns.stop.id;
        if (originId === dStop0 || originId === dStop1) continue;
        const tree = ns.tree;
        if (tree.size === 0) continue;

        const destStops = destGroup.stops;
        for (let ti = 0; ti < destStops.length; ti++) {
          const targetStop = destStops[ti];
          if (originId === targetStop.id || ns.stop.pairedStopId === targetStop.id) continue;
          const routes = tree.get(targetStop.id);
          if (!routes || routes.length === 0) continue;

          let distStopToStop = -1;
          for (let ri = 0; ri < routes.length; ri++) {
            const route = routes[ri];
            if (!route.reachable || route.walkOnly || !route.firstLineId) continue;
            const totalCost = ns.accessWalkSec + route.generalizedCostSec;
            const prev = bestByLine.get(route.firstLineId);
            if (prev && prev.totalCost <= totalCost) continue;
            if (distStopToStop < 0) {
              distStopToStop = Math.hypot(targetStop.x - ns.stop.x, targetStop.y - ns.stop.y);
            }
            // Stub-ride cutoff is applied once, inside computeTransitModeShare
            const modeShare = computeTransitModeShare(
              distCellToDest,
              route.totalTravelTimeSec,
              route.transfers,
              route.firstFareCents,
              preset.fareSensitivityMult,
              distStopToStop
            );
            if (modeShare <= 0) continue;
            bestByLine.set(route.firstLineId, {
              fromStopId: originId,
              toStopId: targetStop.id,
              route,
              totalCost,
              modeShare,
            });
          }
        }
      }

      if (bestByLine.size === 0) continue;
      rawCandidates.length = 0;
      let minTotalCost = Infinity;
      for (const cand of bestByLine.values()) {
        rawCandidates.push(cand);
        if (cand.totalCost < minTotalCost) minTotalCost = cand.totalCost;
      }

      // Softmax (Multinomial Logit) across all best-per-line candidates for (cell -> destGroup)
      let sumExpU = 0;
      expUs.length = rawCandidates.length;
      for (let k = 0; k < rawCandidates.length; k++) {
        const u = Math.exp(-CHOICE_LOGIT_BETA * (rawCandidates[k].totalCost - minTotalCost));
        expUs[k] = u;
        sumExpU += u;
      }
      if (sumExpU <= 0) continue;

      const chosenCandidates: ChosenCandidate[] = [];
      let keptProbSum = 0;
      for (let k = 0; k < rawCandidates.length; k++) {
        const prob = expUs[k] / sumExpU;
        if (prob < 0.002) continue;
        const rc = rawCandidates[k];
        chosenCandidates.push({
          fromStopId: rc.fromStopId,
          toStopId: rc.toStopId,
          route: rc.route,
          prob,
          modeShare: rc.modeShare,
        });
        keptProbSum += prob;
      }
      if (chosenCandidates.length === 0 || keptProbSum <= 0) continue;

      let weightedModeShare = 0;
      let minTransfers = Infinity;
      for (let k = 0; k < chosenCandidates.length; k++) {
        const c = chosenCandidates[k];
        c.prob /= keptProbSum;
        weightedModeShare += c.prob * c.modeShare;
        if (c.route.transfers < minTransfers) minTransfers = c.route.transfers;
        reachableLineIds.add(c.route.firstLineId);
        if (c.route.transfers > 0) hasTransferReach = true;
      }

      const toProf = destGroup.profile;
      const purposePull = computePurposeAffinity(cellProf, toProf, timeCurve) / normCell;
      const destEffectiveWeight = purposePull * weightedModeShare;
      if (destEffectiveWeight <= 0.01) continue;

      reachableDests.push({
        destBoost: destGroup.eventBonus,
        destEffectiveWeight,
        candidates: chosenCandidates,
      });
      effectiveReachableDestWeight += destEffectiveWeight;
      // Spatial network reach depends on connected destinations (not bus spam headway);
      // stub rides never inflate reach.
      const bestFromStop = state.stops[chosenCandidates[0].fromStopId];
      const bestToStop = state.stops[chosenCandidates[0].toStopId];
      const rideDist =
        bestFromStop && bestToStop
          ? Math.hypot(bestToStop.x - bestFromStop.x, bestToStop.y - bestFromStop.y)
          : distCellToDest;
      reachableDestAttraction +=
        (destGroup.totalAttraction * computeUsefulRideFactor(rideDist)) /
        (1 + 0.15 * Math.max(0, minTransfers));
    }

    if (reachableDests.length === 0 || effectiveReachableDestWeight <= 0) continue;

    // Network synergy: connecting a cell into a multi-line transfer network raises transit adoption
    const effectiveLineCount =
      reachableLineIds.size + (hasTransferReach ? 1 : 0);
    const networkSynergy =
      1 + DEMAND_CONFIG.networkLineSynergyBonus * Math.min(3, Math.max(0, effectiveLineCount - 1));
    const networkReachFactor = computeNetworkReachFactor(
      reachableDestAttraction,
      virtualMetroAttraction,
      networkSynergy
    );

    for (let di = 0; di < reachableDests.length; di++) {
      const dest = reachableDests[di];
      const destShare = dest.destEffectiveWeight / effectiveReachableDestWeight;
      const destBoost = dest.destBoost;

      for (let ki = 0; ki < dest.candidates.length; ki++) {
        const cand = dest.candidates[ki];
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

        const resKey = `${cand.fromStopId}>${cand.toStopId}>${cand.route.firstLineId}`;
        const existing = flowMap.get(resKey);
        if (existing) {
          existing.flowPerSec += flowPerSec;
        } else {
          flowMap.set(resKey, {
            resKey,
            fromStopId: cand.fromStopId,
            toStopId: cand.toStopId,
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
    // Queue overflow: discard the unspawned backlog so a freed-up stop never receives a
    // burst of stale riders (and long frames at 3x never pile up thousands of arrivals).
    if (res.accumulator > 1.0) res.accumulator = 1.0;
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
