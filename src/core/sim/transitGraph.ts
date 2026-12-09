import {
  BUS_MODELS,
  DEFAULT_FARE_CENTS,
  DEMAND_CONFIG,
  getDifficultyPreset,
  type WorldState,
} from '../state';
import { evaluateLegTraffic, getTrafficTimeBucket } from './traffic';

export const MAX_TRANSFER_WALK_METERS = DEMAND_CONFIG.maxTransferWalkMeters;
const WALK_SPEED_MPS = DEMAND_CONFIG.logit.walkSpeedMps;
const TRANSFER_PENALTY_SEC = DEMAND_CONFIG.routing.transferPenaltySec;
const INITIAL_WALK_FRICTION_SEC = DEMAND_CONFIG.routing.initialWalkFrictionSec;
const MAX_TRANSIT_HOPS = DEMAND_CONFIG.routing.maxTransitHops;
const MAX_ALT_ROUTES = DEMAND_CONFIG.routing.maxAltRoutes;
const MAX_ALT_COST_RATIO = DEMAND_CONFIG.routing.maxAltCostRatio;

export interface TransitRouteDecision {
  reachable: boolean;
  firstLineId: string;
  firstBoardStopId: string;
  firstAlightStopId: string;
  /** Pure physical travel time in sim-sec (expected wait + ride + walk transfer, without fare or transfer penalties) */
  totalTravelTimeSec: number;
  /** Generalized routing cost in sim-sec (includes transfer penalty & fare utility for line competition) */
  generalizedCostSec: number;
  transfers: number;
  firstFareCents: number;
  /** True only when allowInitialWalk=true and destination is reached purely on foot without boarding transit */
  walkOnly?: boolean;
}

interface TransitGraphEdge {
  toStopId: string;
  lineId: string | null; // null = pedestrian transfer walk edge
  companyId: string | null;
  /** Generalized routing cost (sim-sec) used for shortest-path competition */
  weightSec: number;
  /** Pure physical sim-sec (wait + ride, or walk time) without fare/transfer penalty */
  pureTimeSec: number;
  fareCents: number;
}

interface HeapNode {
  stopId: string;
  transitHops: number;
  lastWasWalk: boolean;
  companyId: string | null;
  cost: number;
  pureTime: number;
  firstLineId: string;
  firstBoardStopId: string;
  firstAlightStopId: string;
  firstFareCents: number;
}

/**
 * Lightweight binary MinHeap keyed by generalized routing `cost` for O((V + E) log V) Dijkstra.
 */
class RouteMinHeap {
  private data: HeapNode[] = [];

  get size(): number {
    return this.data.length;
  }

  push(node: HeapNode): void {
    const arr = this.data;
    arr.push(node);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (arr[parent].cost <= arr[idx].cost) break;
      const tmp = arr[parent];
      arr[parent] = arr[idx];
      arr[idx] = tmp;
      idx = parent;
    }
  }

  pop(): HeapNode | undefined {
    const arr = this.data;
    const len = arr.length;
    if (len === 0) return undefined;
    const top = arr[0];
    const last = arr.pop()!;
    if (len > 1) {
      arr[0] = last;
      let idx = 0;
      const n = arr.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < n && arr[left].cost < arr[smallest].cost) smallest = left;
        if (right < n && arr[right].cost < arr[smallest].cost) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }
}

interface LineFleetStats {
  count: number;
  speedSumMps: number;
  capSum: number;
}

/** Fallback vehicle capacity when a bus references an unknown model id (e.g. old saves) */
const FALLBACK_VEHICLE_CAPACITY = BUS_MODELS.diesel.capacity;

function collectFleetStats(state: WorldState): Map<string, LineFleetStats> {
  const stats = new Map<string, LineFleetStats>();
  for (const bus of Object.values(state.buses)) {
    const spec = BUS_MODELS[bus.modelId];
    const cruiseMps = spec ? (spec.maxSpeedKmh / 3.6) * 0.72 : 9.2;
    let entry = stats.get(bus.lineId);
    if (!entry) {
      entry = { count: 0, speedSumMps: 0, capSum: 0 };
      stats.set(bus.lineId, entry);
    }
    entry.count += 1;
    entry.speedSumMps += cruiseMps;
    entry.capSum += spec?.capacity ?? FALLBACK_VEHICLE_CAPACITY;
  }
  return stats;
}

/**
 * Waiting riders per (stop, line): only passengers whose NEXT boarding is that line count towards
 * its queue-denial penalty, so an overloaded line A never penalises a free line B at a shared hub.
 */
function collectLineQueues(state: WorldState): Map<string, number> {
  const queues = new Map<string, number>();
  for (const stop of Object.values(state.stops)) {
    for (const p of stop.waiting) {
      const key = `${stop.id}|${p.nextLineId}`;
      queues.set(key, (queues.get(key) ?? 0) + 1);
    }
  }
  return queues;
}

/**
 * Smoothed crowding wait penalty (sim-sec). Uses the rolling line average occupancy, never the
 * instantaneous load of one bus, and is capped so ridership degrades gradually instead of
 * collapsing to zero and bouncing back (bang-bang oscillation).
 */
export function computeCrowdingWaitSec(avgOccupancyPct: number, headwaySec: number): number {
  const cfg = DEMAND_CONFIG.crowding;
  if (!(avgOccupancyPct > cfg.occupancyThresholdPct)) return 0;
  const overloadRatio = Math.min(
    1.0,
    (avgOccupancyPct - cfg.occupancyThresholdPct) / Math.max(1, 100 - cfg.occupancyThresholdPct)
  );
  return Math.min(cfg.maxCrowdingWaitSec, headwaySec * cfg.fullLoadExtraHeadwayMult * overloadRatio);
}

/** Missed-vehicle penalty (sim-sec) when THIS line's queue at a stop exceeds one vehicle load. */
export function computeQueueDenialWaitSec(
  lineQueue: number,
  avgVehicleCapacity: number,
  headwaySec: number
): number {
  const cfg = DEMAND_CONFIG.crowding;
  const cap = Math.max(1, avgVehicleCapacity);
  if (!(lineQueue > cap)) return 0;
  const excessRatio = Math.min(2.0, (lineQueue - cap) / cap);
  return Math.min(cfg.maxQueueDenialWaitSec, headwaySec * cfg.queueDenialMultiplier * excessRatio);
}

/**
 * Cached 1-to-all stop transit routing graph supporting multi-hop transfers (<= 150m walking),
 * top-K (K=3) distinct-first-line alternative routes per destination, physical-scale vehicle speeds & headways,
 * binary-heap Dijkstra over (stop, transfers, walk, company, firstLineId) state,
 * separated generalized vs pure travel time, and cross-company competition & transfer rules.
 */
export class TransitRouter {
  private dirty = true;
  private version = 1;
  private lastAllowInterCompanyTransfers: boolean | null = null;
  private lastTrafficBucket: number | null = null;
  private lastCrowdingSignature = '';
  private edgesByStop = new Map<string, TransitGraphEdge[]>();
  /** 1-to-all shortest-path trees cached per (originStopId, allowInitialWalk, restrictCompanyId) */
  private treeCache = new Map<string, Map<string, TransitRouteDecision[]>>();

  /**
   * Coarse signature of every input that changes crowding penalties. Buckets are aligned with the
   * penalty formulas so the graph (and the passenger flow cache keyed on its version) is only
   * rebuilt when a penalty would actually change. Fast path skips stops whose total queue cannot
   * exceed any vehicle's capacity, avoiding allocations when stops are uncrowded.
   */
  private computeCrowdingSignature(state: WorldState): string {
    const threshold = DEMAND_CONFIG.crowding.occupancyThresholdPct;
    const parts: string[] = [];

    for (const line of Object.values(state.lines)) {
      if (line.isBroken) continue;
      const occ = state.companies[line.companyId]?.linePerformance[line.id]?.avgOccupancyPct ?? 0;
      if (occ > threshold) {
        const bucket = Math.min(20, Math.floor((occ - threshold) / 5) + 1);
        parts.push(`L:${line.id}:${bucket}`);
      }
    }

    // Only inspect per-line queues on stops that actually have enough waiting riders to exceed
    // even the smallest vehicle (minibus), keeping the common uncrowded path allocation-free.
    const minVehicleCap = BUS_MODELS.minibus.capacity;
    let fleet: Map<string, LineFleetStats> | null = null;
    for (const stop of Object.values(state.stops)) {
      if (stop.waiting.length <= minVehicleCap) continue;
      if (!fleet) fleet = collectFleetStats(state);
      const perLine = new Map<string, number>();
      for (let i = 0; i < stop.waiting.length; i++) {
        const lid = stop.waiting[i].nextLineId;
        perLine.set(lid, (perLine.get(lid) ?? 0) + 1);
      }
      for (const [lineId, count] of perLine) {
        const stats = fleet.get(lineId);
        if (!stats || stats.count <= 0) continue;
        const avgCap = Math.max(1, stats.capSum / stats.count);
        if (count > avgCap) {
          parts.push(`Q:${stop.id}|${lineId}:${Math.min(8, Math.floor((count - avgCap) / (avgCap / 4)))}`);
        }
      }
    }

    if (parts.length > 1) parts.sort();
    return parts.join('|');
  }

  getVersion(): number {
    return this.version;
  }

  invalidate(): void {
    this.dirty = true;
    this.treeCache.clear();
    this.version += 1;
  }

  private rebuild(state: WorldState): void {
    this.edgesByStop.clear();
    this.treeCache.clear();

    const fleetStatsByLine = collectFleetStats(state);
    const lineQueues = collectLineQueues(state);

    const addEdge = (from: string, edge: TransitGraphEdge) => {
      let arr = this.edgesByStop.get(from);
      if (!arr) {
        arr = [];
        this.edgesByStop.set(from, arr);
      }
      arr.push(edge);
    };

    const routingCfg = DEMAND_CONFIG.routing;
    const fareSensitivityMult = getDifficultyPreset(state.city.difficulty).fareSensitivityMult;

    // 1. Direct transit legs for every active line with at least 1 assigned vehicle
    for (const line of Object.values(state.lines)) {
      const fleet = fleetStatsByLine.get(line.id);
      if (line.isBroken || !fleet || fleet.count <= 0 || line.stopIds.length < 2) continue;

      const modeReliabilityBonus =
        line.mode === 'tram'
          ? routingCfg.tramReliabilityBonus
          : line.mode === 'trolleybus'
            ? routingCfg.trolleybusReliabilityBonus
            : 1.0;
      const effectiveSpeedMps = Math.max(
        1.8,
        (fleet.speedSumMps / fleet.count) * modeReliabilityBonus
      );

      // Compute traffic-adjusted ride seconds for every leg so rush hour slows mixed-traffic buses
      // while trams and dedicated bus lanes keep fast travel times & headways
      const outLegRideSecs = line.legs.map((leg) => {
        const { speedMultiplier } = evaluateLegTraffic(
          state.roadGraph,
          leg,
          line.mode,
          state.simTimeSec
        );
        return leg.lengthMeters / Math.max(1.2, effectiveSpeedMps * speedMultiplier);
      });
      const retLegRideSecs =
        !line.isLoop && line.returnLegs.length > 0
          ? line.returnLegs.map((leg) => {
              const { speedMultiplier } = evaluateLegTraffic(
                state.roadGraph,
                leg,
                line.mode,
                state.simTimeSec
              );
              return leg.lengthMeters / Math.max(1.2, effectiveSpeedMps * speedMultiplier);
            })
          : [];

      let cycleRideSec = outLegRideSecs.reduce((acc, v) => acc + v, 0);
      if (!line.isLoop) {
        cycleRideSec +=
          retLegRideSecs.length > 0
            ? retLegRideSecs.reduce((acc, v) => acc + v, 0)
            : cycleRideSec;
      }
      const cycleSimSec = Math.max(90, cycleRideSec) + line.stopIds.length * routingCfg.stopDwellEstimateSec;
      const estHeadwaySec = Math.max(
        routingCfg.minHeadwaySec,
        Math.min(routingCfg.maxHeadwaySec, cycleSimSec / fleet.count)
      );
      const pureWaitSec = estHeadwaySec * routingCfg.waitHeadwayFraction;

      // Crowding feedback (smoothed rolling occupancy + per-line queue overflow add real wait time)
      const avgCap = Math.max(1, fleet.capSum / fleet.count);
      const smoothedOccupancyPct =
        state.companies[line.companyId]?.linePerformance[line.id]?.avgOccupancyPct ?? 0;
      const crowdingWaitSec = computeCrowdingWaitSec(smoothedOccupancyPct, estHeadwaySec);

      // Symmetric fare utility for line-vs-line competition (excluded from pure totalTravelTimeSec)
      const fareUtilitySec =
        (line.fareCents - DEFAULT_FARE_CENTS) * routingCfg.fareUtilityPerCentSec * fareSensitivityMult;

      // Direct ride edge from stop A to any downstream stop B on the same line
      const addChain = (legs: typeof line.legs, legRideSecs: number[], wrapAround: boolean) => {
        const n = legs.length;
        for (let i = 0; i < n; i++) {
          let accRideSec = 0;
          const fromStopId = legs[i].fromStopId;
          const queueForThisLine = lineQueues.get(`${fromStopId}|${line.id}`) ?? 0;
          const queueDenialWaitSec = computeQueueDenialWaitSec(
            queueForThisLine,
            avgCap,
            estHeadwaySec
          );
          const effectiveWaitSec = pureWaitSec + crowdingWaitSec + queueDenialWaitSec;
          const visitedStopsAndPairs = new Set<string>([fromStopId]);
          const fromPaired = state.stops[fromStopId]?.pairedStopId;
          if (fromPaired) visitedStopsAndPairs.add(fromPaired);
          const maxSteps = wrapAround ? n : n - i;
          for (let step = 0; step < maxSteps; step++) {
            const j = (i + step) % n;
            accRideSec += legRideSecs[j];
            const toStopId = legs[j].toStopId;
            if (toStopId === fromStopId) break;
            const alreadyVisitedOrPaired = visitedStopsAndPairs.has(toStopId);
            visitedStopsAndPairs.add(toStopId);
            const toPaired = state.stops[toStopId]?.pairedStopId;
            if (toPaired) visitedStopsAndPairs.add(toPaired);
            if (alreadyVisitedOrPaired) continue;
            const rideSec = accRideSec + step * 10;
            const pureTimeSec = Math.max(25, effectiveWaitSec + rideSec);
            const weightSec = Math.max(25, pureTimeSec + fareUtilitySec);
            addEdge(fromStopId, {
              toStopId,
              lineId: line.id,
              companyId: line.companyId,
              weightSec,
              pureTimeSec,
              fareCents: line.fareCents,
            });
          }
        }
      };

      addChain(line.legs, outLegRideSecs, line.isLoop);
      if (!line.isLoop && line.returnLegs.length > 0) {
        addChain(line.returnLegs, retLegRideSecs, false);
      }
    }

    // 2. Pedestrian transfer edges between distinct nearby stops (<= 150m) via O(Stops) spatial grid
    const stops = Object.values(state.stops);
    const cellSize = Math.max(1, MAX_TRANSFER_WALK_METERS);
    const maxDistSq = MAX_TRANSFER_WALK_METERS * MAX_TRANSFER_WALK_METERS;
    const grid = new Map<string, number[]>();

    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const cx = Math.floor(s.x / cellSize);
      const cy = Math.floor(s.y / cellSize);
      const key = `${cx}_${cy}`;
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(i);
    }

    const neighborIndices: number[] = [];
    for (let i = 0; i < stops.length; i++) {
      const a = stops[i];
      const cx = Math.floor(a.x / cellSize);
      const cy = Math.floor(a.y / cellSize);
      neighborIndices.length = 0;

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(`${cx + dx}_${cy + dy}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const j = bucket[k];
            if (j > i) neighborIndices.push(j);
          }
        }
      }

      if (neighborIndices.length > 1) {
        neighborIndices.sort((p, q) => p - q);
      }

      for (let k = 0; k < neighborIndices.length; k++) {
        const b = stops[neighborIndices[k]];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= maxDistSq) {
          const d = Math.sqrt(dSq);
          const pureWalkSec = d / WALK_SPEED_MPS;
          const walkWeightSec = pureWalkSec + TRANSFER_PENALTY_SEC;
          addEdge(a.id, {
            toStopId: b.id,
            lineId: null,
            companyId: null,
            weightSec: walkWeightSec,
            pureTimeSec: pureWalkSec,
            fareCents: 0,
          });
          addEdge(b.id, {
            toStopId: a.id,
            lineId: null,
            companyId: null,
            weightSec: walkWeightSec,
            pureTimeSec: pureWalkSec,
            fareCents: 0,
          });
        }
      }
    }

    this.dirty = false;
    this.lastAllowInterCompanyTransfers = state.allowInterCompanyTransfers;
    this.lastTrafficBucket = getTrafficTimeBucket(state.simTimeSec);
    this.lastCrowdingSignature = this.computeCrowdingSignature(state);
  }

  private computeTree(
    state: WorldState,
    originStopId: string,
    allowInitialWalk: boolean,
    restrictCompanyId?: string
  ): Map<string, TransitRouteDecision[]> {
    const bestByDest = new Map<string, TransitRouteDecision[]>();
    const allowInterCompany = state.allowInterCompanyTransfers;
    const initCompany = !allowInterCompany && restrictCompanyId ? restrictCompanyId : null;

    const makeBaseKey = (
      stopId: string,
      transitHops: number,
      lastWasWalk: boolean,
      companyId: string | null
    ): string =>
      allowInterCompany
        ? `${stopId}|${transitHops}|${lastWasWalk ? 1 : 0}`
        : `${stopId}|${transitHops}|${lastWasWalk ? 1 : 0}|${companyId ?? ''}`;

    // Track up to MAX_ALT_ROUTES distinct firstLineIds per base state so competing lines
    // remain visible through shared corridors and transfers without unbounded search blowup
    const dist = new Map<string, number>();
    const visitedFull = new Set<string>();
    const settledLinesByBase = new Map<string, Set<string>>();
    const heap = new RouteMinHeap();

    const startBaseKey = makeBaseKey(originStopId, 0, false, initCompany);
    const startFullKey = `${startBaseKey}|`;
    dist.set(startFullKey, 0);
    heap.push({
      stopId: originStopId,
      transitHops: 0,
      lastWasWalk: false,
      companyId: initCompany,
      cost: 0,
      pureTime: 0,
      firstLineId: '',
      firstBoardStopId: '',
      firstAlightStopId: '',
      firstFareCents: 0,
    });

    while (heap.size > 0) {
      const curr = heap.pop()!;
      const currBaseKey = makeBaseKey(
        curr.stopId,
        curr.transitHops,
        curr.lastWasWalk,
        curr.companyId
      );
      const currFullKey = `${currBaseKey}|${curr.firstLineId}`;
      if (visitedFull.has(currFullKey)) continue;

      let settledLines = settledLinesByBase.get(currBaseKey);
      if (settledLines && settledLines.size >= MAX_ALT_ROUTES && !settledLines.has(curr.firstLineId)) {
        continue;
      }
      visitedFull.add(currFullKey);
      if (!settledLines) {
        settledLines = new Set<string>();
        settledLinesByBase.set(currBaseKey, settledLines);
      }
      settledLines.add(curr.firstLineId);

      // Record up to K=3 best distinct-firstLineId routes per destination (in ascending generalizedCostSec)
      if (curr.stopId !== originStopId) {
        let destRoutes = bestByDest.get(curr.stopId);
        const bestCost = destRoutes && destRoutes.length > 0 ? destRoutes[0].generalizedCostSec : Infinity;
        const withinRatio =
          !destRoutes || destRoutes.length === 0 || curr.cost <= bestCost * MAX_ALT_COST_RATIO;

        if ((!destRoutes || destRoutes.length < MAX_ALT_ROUTES) && withinRatio) {
          if (curr.firstLineId !== '') {
            if (!destRoutes || !destRoutes.some((r) => !r.walkOnly && r.firstLineId === curr.firstLineId)) {
              if (!destRoutes) {
                destRoutes = [];
                bestByDest.set(curr.stopId, destRoutes);
              }
              destRoutes.push({
                reachable: true,
                firstLineId: curr.firstLineId,
                firstBoardStopId: curr.firstBoardStopId,
                firstAlightStopId: curr.firstAlightStopId,
                totalTravelTimeSec: curr.pureTime,
                generalizedCostSec: curr.cost,
                transfers: Math.max(0, curr.transitHops - 1),
                firstFareCents: curr.firstFareCents,
                walkOnly: false,
              });
            }
          } else if (allowInitialWalk) {
            if (!destRoutes || !destRoutes.some((r) => r.walkOnly)) {
              if (!destRoutes) {
                destRoutes = [];
                bestByDest.set(curr.stopId, destRoutes);
              }
              destRoutes.push({
                reachable: true,
                firstLineId: '',
                firstBoardStopId: curr.stopId,
                firstAlightStopId: curr.stopId,
                totalTravelTimeSec: curr.pureTime,
                generalizedCostSec: curr.cost,
                transfers: 0,
                firstFareCents: 0,
                walkOnly: true,
              });
            }
          }
        }
      }

      const edges = this.edgesByStop.get(curr.stopId);
      if (!edges) continue;

      for (const edge of edges) {
        const isWalk = edge.lineId === null;

        if (isWalk) {
          // Never chain consecutive walk edges; only allow initial walk if explicitly permitted
          if (curr.lastWasWalk) continue;
          if (curr.transitHops === 0 && !allowInitialWalk) continue;

          const edgeCost =
            curr.transitHops === 0
              ? edge.pureTimeSec + INITIAL_WALK_FRICTION_SEC
              : edge.weightSec;
          const nextCost = curr.cost + edgeCost;
          const nextPureTime = curr.pureTime + edge.pureTimeSec;
          const nextBaseKey = makeBaseKey(edge.toStopId, curr.transitHops, true, curr.companyId);
          const nextFullKey = `${nextBaseKey}|${curr.firstLineId}`;

          if (visitedFull.has(nextFullKey)) continue;
          const nextSettled = settledLinesByBase.get(nextBaseKey);
          if (nextSettled && nextSettled.size >= MAX_ALT_ROUTES && !nextSettled.has(curr.firstLineId)) {
            continue;
          }
          if (nextCost < (dist.get(nextFullKey) ?? Infinity)) {
            dist.set(nextFullKey, nextCost);
            heap.push({
              stopId: edge.toStopId,
              transitHops: curr.transitHops,
              lastWasWalk: true,
              companyId: curr.companyId,
              cost: nextCost,
              pureTime: nextPureTime,
              firstLineId: curr.firstLineId,
              firstBoardStopId: curr.firstBoardStopId,
              firstAlightStopId: curr.firstAlightStopId,
              firstFareCents: curr.firstFareCents,
            });
          }
          continue;
        }

        // Transit ride edge
        const nextTransitHops = curr.transitHops + 1;
        if (nextTransitHops > MAX_TRANSIT_HOPS) continue;

        // Enforce allowInterCompanyTransfers even for same-stop line-to-line transfers
        if (!allowInterCompany && curr.companyId !== null && edge.companyId !== curr.companyId) {
          continue;
        }
        const nextCompanyId = allowInterCompany ? null : (curr.companyId ?? edge.companyId);

        const isFirstRide = curr.firstLineId === '';
        const nextFirstLineId = isFirstRide ? edge.lineId! : curr.firstLineId;

        // Apply transfer penalty once on same-stop transfers (walk transfers already paid it on the walk edge)
        const sameStopTransferPenalty =
          curr.transitHops >= 1 && !curr.lastWasWalk ? TRANSFER_PENALTY_SEC : 0;
        const nextCost = curr.cost + edge.weightSec + sameStopTransferPenalty;
        const nextPureTime = curr.pureTime + edge.pureTimeSec;
        const nextBaseKey = makeBaseKey(edge.toStopId, nextTransitHops, false, nextCompanyId);
        const nextFullKey = `${nextBaseKey}|${nextFirstLineId}`;

        if (visitedFull.has(nextFullKey)) continue;
        const nextSettled = settledLinesByBase.get(nextBaseKey);
        if (nextSettled && nextSettled.size >= MAX_ALT_ROUTES && !nextSettled.has(nextFirstLineId)) {
          continue;
        }
        if (nextCost < (dist.get(nextFullKey) ?? Infinity)) {
          dist.set(nextFullKey, nextCost);
          heap.push({
            stopId: edge.toStopId,
            transitHops: nextTransitHops,
            lastWasWalk: false,
            companyId: nextCompanyId,
            cost: nextCost,
            pureTime: nextPureTime,
            firstLineId: nextFirstLineId,
            firstBoardStopId: isFirstRide ? curr.stopId : curr.firstBoardStopId,
            firstAlightStopId: isFirstRide ? edge.toStopId : curr.firstAlightStopId,
            firstFareCents: isFirstRide ? edge.fareCents : curr.firstFareCents,
          });
        }
      }
    }

    return bestByDest;
  }

  /**
   * Ensures the cached transit graph matches current inter-company, traffic, and crowding state.
   * Call once before a batch of `getStopTree` queries to avoid redundant crowding scans.
   */
  ensureUpToDate(state: WorldState): void {
    const trafficBucket = getTrafficTimeBucket(state.simTimeSec);
    const crowdingSig = this.computeCrowdingSignature(state);
    if (
      this.dirty ||
      this.lastAllowInterCompanyTransfers !== state.allowInterCompanyTransfers ||
      this.lastTrafficBucket !== trafficBucket ||
      this.lastCrowdingSignature !== crowdingSig
    ) {
      if (
        !this.dirty &&
        (this.lastAllowInterCompanyTransfers !== state.allowInterCompanyTransfers ||
          this.lastTrafficBucket !== trafficBucket ||
          this.lastCrowdingSignature !== crowdingSig)
      ) {
        this.version += 1;
      }
      this.rebuild(state);
    }
  }

  /**
   * Returns the cached 1-to-all destination map for an origin stop (caller must have called `ensureUpToDate`
   * for the current state, or use `findRoutes`).
   */
  getStopTree(
    state: WorldState,
    originStopId: string,
    allowInitialWalk = false,
    restrictCompanyId?: string
  ): Map<string, TransitRouteDecision[]> {
    const effectiveRestrict =
      !state.allowInterCompanyTransfers && restrictCompanyId ? restrictCompanyId : '';
    const treeKey = `${originStopId}|${allowInitialWalk ? 1 : 0}|${effectiveRestrict}`;

    let tree = this.treeCache.get(treeKey);
    if (!tree) {
      tree = this.computeTree(
        state,
        originStopId,
        allowInitialWalk,
        effectiveRestrict || undefined
      );
      this.treeCache.set(treeKey, tree);
    }
    return tree;
  }

  /**
   * Returns up to K=3 best routes with distinct firstLineId (sorted by ascending generalizedCostSec),
   * pruning alternatives worse than 1.75x the best option.
   */
  findRoutes(
    state: WorldState,
    originStopId: string,
    destinationStopId: string,
    allowInitialWalk = false,
    restrictCompanyId?: string
  ): TransitRouteDecision[] {
    if (originStopId === destinationStopId) return [];
    this.ensureUpToDate(state);
    return this.getStopTree(state, originStopId, allowInitialWalk, restrictCompanyId).get(destinationStopId) ?? [];
  }

  findRoute(
    state: WorldState,
    originStopId: string,
    destinationStopId: string,
    allowInitialWalk = false,
    restrictCompanyId?: string
  ): TransitRouteDecision | null {
    return (
      this.findRoutes(state, originStopId, destinationStopId, allowInitialWalk, restrictCompanyId)[0] ??
      null
    );
  }
}
