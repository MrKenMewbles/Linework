import { BUS_MODELS, DEFAULT_FARE_CENTS, type WorldState } from '../state';

export const MAX_TRANSFER_WALK_METERS = 150;
const WALK_SPEED_MPS = 1.35;
const TRANSFER_PENALTY_SEC = 180;

export interface TransitRouteDecision {
  reachable: boolean;
  firstLineId: string;
  firstAlightStopId: string;
  totalTravelTimeSec: number;
  transfers: number;
  firstFareCents: number;
}

interface TransitGraphEdge {
  toStopId: string;
  lineId: string | null; // null = walk transfer
  companyId: string | null;
  weightSec: number;
  fareCents: number;
}

/**
 * Cached stop-to-stop transit routing graph supporting multi-hop transfers (<= 150m walking),
 * actual vehicle speeds, headway wait penalties, and cross-company competition & transfers.
 */
export class TransitRouter {
  private dirty = true;
  private edgesByStop = new Map<string, TransitGraphEdge[]>();
  private routeCache = new Map<string, TransitRouteDecision | null>();

  invalidate(): void {
    this.dirty = true;
    this.routeCache.clear();
  }

  private rebuild(state: WorldState): void {
    this.edgesByStop.clear();
    this.routeCache.clear();

    const fleetStatsByLine = new Map<string, { count: number; speedSumMps: number }>();
    for (const bus of Object.values(state.buses)) {
      const spec = BUS_MODELS[bus.modelId];
      const cruiseMps = spec ? (spec.maxSpeedKmh / 3.6) * 0.72 : 9.2;
      const entry = fleetStatsByLine.get(bus.lineId) ?? { count: 0, speedSumMps: 0 };
      entry.count += 1;
      entry.speedSumMps += cruiseMps;
      fleetStatsByLine.set(bus.lineId, entry);
    }

    const addEdge = (from: string, edge: TransitGraphEdge) => {
      let arr = this.edgesByStop.get(from);
      if (!arr) {
        arr = [];
        this.edgesByStop.set(from, arr);
      }
      arr.push(edge);
    };

    // 1. Direct transit legs for every active line with at least 1 assigned vehicle
    for (const line of Object.values(state.lines)) {
      const fleet = fleetStatsByLine.get(line.id);
      if (line.isBroken || !fleet || fleet.count <= 0 || line.stopIds.length < 2) continue;

      const modeReliabilityBonus =
        line.mode === 'tram' ? 1.12 : line.mode === 'trolleybus' ? 1.04 : 1.0;
      const avgSpeedMps = Math.max(5.5, (fleet.speedSumMps / fleet.count) * modeReliabilityBonus);
      const cycleLength = Math.max(
        250,
        line.isLoop ? line.totalLengthMeters : line.totalLengthMeters * 2
      );
      const estHeadwaySec = Math.max(
        75,
        Math.min(1100, (cycleLength / avgSpeedMps + line.stopIds.length * 10) / fleet.count)
      );
      // Symmetric fare utility: cheaper tickets attract riders from competitors; high fares deter them
      const fareUtilitySec = (line.fareCents - DEFAULT_FARE_CENTS) * 0.85;
      const boardingCost = Math.max(30, estHeadwaySec * 0.45 + fareUtilitySec);

      // Direct ride edge from stop A to any downstream stop B on the same line
      const addChain = (legs: typeof line.legs, wrapAround: boolean) => {
        const n = legs.length;
        for (let i = 0; i < n; i++) {
          let accDist = 0;
          const fromStopId = legs[i].fromStopId;
          const maxSteps = wrapAround ? n : n - i;
          for (let step = 0; step < maxSteps; step++) {
            const j = (i + step) % n;
            accDist += legs[j].lengthMeters;
            const toStopId = legs[j].toStopId;
            if (toStopId === fromStopId) break;
            const rideSec = accDist / avgSpeedMps + step * 13;
            addEdge(fromStopId, {
              toStopId,
              lineId: line.id,
              companyId: line.companyId,
              weightSec: Math.max(25, boardingCost + rideSec),
              fareCents: line.fareCents,
            });
          }
        }
      };

      addChain(line.legs, line.isLoop);
      if (!line.isLoop && line.returnLegs.length > 0) {
        addChain(line.returnLegs, false);
      }
    }

    // 2. Walk transfers between distinct nearby stops (<= 150m)
    const stops = Object.values(state.stops);
    for (let i = 0; i < stops.length; i++) {
      for (let j = i + 1; j < stops.length; j++) {
        const a = stops[i];
        const b = stops[j];
        if (!state.allowInterCompanyTransfers && a.companyId !== b.companyId) continue;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d <= MAX_TRANSFER_WALK_METERS) {
          const walkSec = d / WALK_SPEED_MPS + TRANSFER_PENALTY_SEC;
          addEdge(a.id, {
            toStopId: b.id,
            lineId: null,
            companyId: null,
            weightSec: walkSec,
            fareCents: 0,
          });
          addEdge(b.id, {
            toStopId: a.id,
            lineId: null,
            companyId: null,
            weightSec: walkSec,
            fareCents: 0,
          });
        }
      }
    }

    this.dirty = false;
  }

  findRoute(
    state: WorldState,
    originStopId: string,
    destinationStopId: string
  ): TransitRouteDecision | null {
    if (originStopId === destinationStopId) return null;
    if (this.dirty) this.rebuild(state);

    const cacheKey = `${originStopId}>${destinationStopId}`;
    if (this.routeCache.has(cacheKey)) {
      return this.routeCache.get(cacheKey) ?? null;
    }

    // Dijkstra over stops (small graph: tens to low hundreds of stops)
    const dist = new Map<string, number>([[originStopId, 0]]);
    const prev = new Map<
      string,
      { from: string; lineId: string | null; fareCents: number; transfers: number }
    >();
    const visited = new Set<string>();

    const queue: Array<{ stopId: string; cost: number; transfers: number }> = [
      { stopId: originStopId, cost: 0, transfers: 0 },
    ];

    while (queue.length > 0) {
      let bestIdx = 0;
      for (let i = 1; i < queue.length; i++) {
        if (queue[i].cost < queue[bestIdx].cost) bestIdx = i;
      }
      const curr = queue.splice(bestIdx, 1)[0];
      if (visited.has(curr.stopId)) continue;
      visited.add(curr.stopId);

      if (curr.stopId === destinationStopId) break;

      const edges = this.edgesByStop.get(curr.stopId);
      if (!edges) continue;

      for (const edge of edges) {
        if (visited.has(edge.toStopId)) continue;
        // Max 2 transfers so commuters don't take absurd zig-zag trips
        const isTransitHop = edge.lineId !== null;
        const nextTransfers = curr.stopId === originStopId
          ? 0
          : curr.transfers + (isTransitHop ? 1 : 0);
        if (nextTransfers > 2) continue;

        const nextCost = curr.cost + edge.weightSec + (nextTransfers > curr.transfers ? TRANSFER_PENALTY_SEC * 0.5 : 0);
        if (nextCost < (dist.get(edge.toStopId) ?? Infinity)) {
          dist.set(edge.toStopId, nextCost);
          prev.set(edge.toStopId, {
            from: curr.stopId,
            lineId: edge.lineId,
            fareCents: edge.fareCents,
            transfers: nextTransfers,
          });
          queue.push({ stopId: edge.toStopId, cost: nextCost, transfers: nextTransfers });
        }
      }
    }

    const totalCost = dist.get(destinationStopId);
    if (totalCost === undefined || !prev.has(destinationStopId)) {
      this.routeCache.set(cacheKey, null);
      return null;
    }

    // Reconstruct the first transit leg from origin
    const hops: Array<{ from: string; to: string; lineId: string | null; fareCents: number }> = [];
    let cursor = destinationStopId;
    while (cursor !== originStopId) {
      const p = prev.get(cursor);
      if (!p) break;
      hops.push({ from: p.from, to: cursor, lineId: p.lineId, fareCents: p.fareCents });
      cursor = p.from;
    }
    hops.reverse();

    // First hop must be a bus ride (if walk transfer was first, passenger starts at originStopId only if ride is first)
    const firstRide = hops.find((h) => h.lineId !== null);
    if (!firstRide || !firstRide.lineId || firstRide.from !== originStopId) {
      this.routeCache.set(cacheKey, null);
      return null;
    }

    const decision: TransitRouteDecision = {
      reachable: true,
      firstLineId: firstRide.lineId,
      firstAlightStopId: firstRide.to,
      totalTravelTimeSec: totalCost,
      transfers: prev.get(destinationStopId)?.transfers ?? 0,
      firstFareCents: firstRide.fareCents,
    };

    this.routeCache.set(cacheKey, decision);
    return decision;
  }
}
