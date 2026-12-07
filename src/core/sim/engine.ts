import type { CommandResult, GameCommand, PlannedStopDraft, StopKind, TransitMode } from '../commands';
import {
  BUS_MODELS,
  COMPANY_PALETTE,
  DEFAULT_FARE_CENTS,
  LINE_PALETTE,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  STOP_BUILD_COST_CENTS,
  TRAM_STOP_BUILD_COST_CENTS,
  TRAM_TRACK_COST_PER_100M_CENTS,
  TRANSIT_MODE_LABELS,
  type BlueprintLineForecast,
  type BusState,
  type CityConfig,
  type CompanyState,
  type CompetitorHudInfo,
  type DemandCellAnalytics,
  type GameHudSnapshot,
  type LineDetailedAnalytics,
  type LineEditDemandOverlay,
  type LineLeg,
  type LineValidationIssue,
  type LiveBusPose,
  type LiveRuntimeSyncPayload,
  type SerializedSaveData,
  type StopCatchmentSummary,
  type StopDesireTarget,
  type StopDetailedAnalytics,
  type StopPassenger,
  type StopState,
  type TransitLineState,
  type UnlockableNeighborTile,
  type VisualEvent,
  type WorldState,
} from '../state';
import type { NormalizedTileData, TileKey, Vec2 } from '../types/map';
import {
  makeTileKey,
  parseTileKey,
  tileToLocalBounds,
} from '../map/projection';
import {
  buildStitchedRoadGraph,
  cloneRoadGraph,
  computeNodeLanePlacement,
  findShortestRoadPath,
  findValidMidSegmentStopPoint,
  projectPointToRoadGraph,
  samplePolyline,
  splitRoadEdgeAtPoint,
} from '../map/roadGraph';
import {
  createEmptyLedger,
  createEmptyLinePerformance,
  FinanceManager,
} from '../economy/finance';
import {
  processDailyLoanPayments,
  repayCompanyLoanEarly,
  takeCompanyLoan,
} from '../economy/loans';
import {
  computeTileUnlockCostCents,
  evaluateCompanyMilestones,
} from '../economy/progression';
import {
  assignDemandCellsToStops,
  buildDemandCells,
  computeBlueprintForecast,
  computeLineEditDemandOverlay,
  computeOverlayAnalytics,
  computeStopDesireTargets,
  getTimeOfDayDemandMultiplier,
  updateLineDemandRampUp,
} from './demand';
import { TransitRouter } from './transitGraph';
import { stepPassengers, STOP_MAX_QUEUE } from './passengers';
import { stepBuses } from './buses';
import { stepCityEvents } from './events';
import { SeededRng } from './prng';
import {
  computeLineDetailedAnalytics,
  computeStopCatchmentStats,
  computeStopDetailedAnalytics,
} from './analytics';

/** Fixed real-time simulation step (seconds) for deterministic, silky-smooth vehicle motion */
export const FIXED_DT_REAL_SEC = 0.05;
/** At 1x speed, 1 real second advances 10 in-game seconds so bus headways match city scale */
const SIM_SECONDS_PER_REAL_SEC = 10;
const STARTING_CASH_CENTS = 1_500_000; // €15,000
const START_OF_DAY_SEC = 7 * 3600 + 30 * 60; // Start at 07:30 morning rush!

function getPolylineEndHeading(pts: Vec2[]): number | undefined {
  if (pts.length < 2) return undefined;
  const last = pts[pts.length - 1];
  for (let i = pts.length - 2; i >= 0; i--) {
    const dx = last.x - pts[i].x;
    const dy = last.y - pts[i].y;
    if (Math.hypot(dx, dy) > 0.5) {
      return Math.atan2(dy, dx);
    }
  }
  return undefined;
}

export class CoreEngine {
  private state: WorldState;
  private finance = new FinanceManager();
  private router = new TransitRouter();
  private rng: SeededRng;
  private accumulator = 0;
  private visualEventQueue: VisualEvent[] = [];
  private surplusTickAccum = 0;
  private stopCatchmentCache = new Map<string, { tileCount: number; summary: StopCatchmentSummary }>();
  private pendingTileUnlocks = new Map<TileKey, { companyId: string; costCents: number }>();
  private activeCompanyId: string;

  constructor(
    city: CityConfig,
    initialTiles: NormalizedTileData[],
    playerCompanyId = 'player-1',
    bootstrapStarterNetwork = true
  ) {
    this.activeCompanyId = playerCompanyId;
    this.rng = new SeededRng(city.seed);
    const tileMap: Record<TileKey, NormalizedTileData> = {};
    const unlockedKeys: TileKey[] = [];
    for (const t of initialTiles) {
      tileMap[t.tileKey] = t;
      unlockedKeys.push(t.tileKey);
    }

    const roadGraph = buildStitchedRoadGraph(initialTiles);
    const demandCells = buildDemandCells(initialTiles);

    const company: CompanyState = {
      id: playerCompanyId,
      name: 'Городской Транзит',
      color: '#38bdf8',
      cashCents: STARTING_CASH_CENTS,
      unlockedTileKeys: [...unlockedKeys],
      loans: [],
      ledgerHistory: [],
      todayLedger: createEmptyLedger(1),
      linePerformance: {},
      completedMilestones: [],
      starRating: 1,
      satisfaction: 84,
      totalPassengersCarried: 0,
      totalPassengersAbandoned: 0,
      operatingSurplusCents: 0,
      operatingPerHourCents: 0,
    };

    this.state = {
      city,
      simTimeSec: START_OF_DAY_SEC,
      day: 1,
      speed: 1,
      allowInterCompanyTransfers: true,
      tiles: tileMap,
      roadGraph,
      demandCells,
      stops: {},
      lines: {},
      buses: {},
      companies: { [playerCompanyId]: company },
      activeEvents: [],
      reservoirs: {},
      rngState: this.rng.getState(),
      nextSeq: 1,
    };

    if (bootstrapStarterNetwork) {
      this.bootstrapStarterLine(playerCompanyId);
    }
  }

  /**
   * Registers a new transit operator company in the shared city (idempotent).
   * Used by multiplayer rooms when additional players join the same world.
   */
  addCompany(
    companyId: string,
    name: string,
    color?: string,
    bootstrapStarter = false
  ): CompanyState {
    const existing = this.state.companies[companyId];
    if (existing) {
      if (name.trim()) existing.name = name.trim();
      return existing;
    }

    const idx = Object.keys(this.state.companies).length;
    const assignedColor = color || COMPANY_PALETTE[idx % COMPANY_PALETTE.length];
    const company: CompanyState = {
      id: companyId,
      name: name.trim() || `Перевозчик #${idx + 1}`,
      color: assignedColor,
      cashCents: STARTING_CASH_CENTS,
      unlockedTileKeys: Object.keys(this.state.tiles) as TileKey[],
      loans: [],
      ledgerHistory: [],
      todayLedger: createEmptyLedger(this.state.day),
      linePerformance: {},
      completedMilestones: [],
      starRating: 1,
      satisfaction: 84,
      totalPassengersCarried: 0,
      totalPassengersAbandoned: 0,
      operatingSurplusCents: 0,
      operatingPerHourCents: 0,
    };

    this.state.companies[companyId] = company;
    if (bootstrapStarter) {
      this.bootstrapStarterLine(companyId);
    }
    return company;
  }

  private nextId = (prefix = 'id'): string => {
    const id = `${prefix}_${this.state.nextSeq++}`;
    return id;
  };

  private emitVisualEvent = (ev: VisualEvent): void => {
    this.visualEventQueue.push(ev);
    if (this.visualEventQueue.length > 40) {
      this.visualEventQueue.shift();
    }
  };

  drainVisualEvents(): VisualEvent[] {
    if (this.visualEventQueue.length === 0) return [];
    const copy = this.visualEventQueue;
    this.visualEventQueue = [];
    return copy;
  }

  getState(): WorldState {
    return this.state;
  }

  getOverlayAnalytics(): DemandCellAnalytics[] {
    return computeOverlayAnalytics(this.state, this.router);
  }

  getStopDesireTargets(x: number, y: number, stopId?: string): StopDesireTarget[] {
    return computeStopDesireTargets(this.state, this.router, x, y, stopId);
  }

  getBlueprintForecast(
    stops: PlannedStopDraft[],
    mode: TransitMode,
    isLoop: boolean
  ): BlueprintLineForecast {
    return computeBlueprintForecast(this.state, stops, mode, isLoop);
  }

  getLineAnalytics(lineId: string): LineDetailedAnalytics | null {
    return computeLineDetailedAnalytics(this.state, this.router, lineId);
  }

  getStopAnalytics(stopId: string): StopDetailedAnalytics | null {
    return computeStopDetailedAnalytics(this.state, stopId);
  }

  getLineEditDemandOverlay(lineId: string): LineEditDemandOverlay | null {
    return computeLineEditDemandOverlay(this.state, this.router, lineId);
  }

  private getCachedStopCatchment(stop: StopState): StopCatchmentSummary {
    const tileCount = Object.keys(this.state.tiles).length;
    const hit = this.stopCatchmentCache.get(stop.id);
    if (hit && hit.tileCount === tileCount) return hit.summary;
    const summary = computeStopCatchmentStats(this.state, stop.x, stop.y);
    this.stopCatchmentCache.set(stop.id, { tileCount, summary });
    return summary;
  }

  /**
   * Builds a showcase starter line A → B → C → B (обр.) → A on strictly validated mid-segment
   * street spots (never on intersections or sharp turns):
   *  - A: 1-sided terminal facing toward B
   *  - B: paired 2-sided mid-route stop (B_fwd + B_rev on opposite curbs of a two-way street!)
   *  - C: 1-sided terminal facing the arrival direction from B
   */
  private bootstrapStarterLine(companyId: string): void {
    const graph = this.state.roadGraph;

    interface MidSpot {
      edgeId: string;
      snapX: number;
      snapY: number;
      isOneWay: boolean;
      roadClass: string;
      hasName: boolean;
      refNodeId: string;
      centerDist: number;
    }

    const spots: MidSpot[] = [];
    for (const edge of Object.values(graph.edges)) {
      if (!edge.busAccess || edge.roadClass === 'tram' || edge.roadClass === 'service') continue;
      if (edge.lengthMeters < 32) continue;
      const proj = findValidMidSegmentStopPoint(graph, edge.id, 0.5);
      if (!proj) continue;
      spots.push({
        edgeId: edge.id,
        snapX: proj.snapX,
        snapY: proj.snapY,
        isOneWay: proj.isOneWay,
        roadClass: edge.roadClass,
        hasName: Boolean(proj.streetName),
        refNodeId: edge.from,
        centerDist: Math.hypot(proj.snapX, proj.snapY),
      });
    }

    if (spots.length < 2) return;

    const classBonus = (cls: string): number =>
      cls === 'primary' || cls === 'secondary' ? 140 : cls === 'tertiary' ? 80 : 0;

    spots.sort(
      (a, b) =>
        a.centerDist -
        (a.hasName ? 110 : 0) -
        classBonus(a.roadClass) -
        (b.centerDist - (b.hasName ? 110 : 0) - classBonus(b.roadClass))
    );

    // Pick middle stop B on a central TWO-WAY street so we demonstrate paired two-way stops
    const twoWaySpots = spots.filter((s) => !s.isOneWay);
    const spotB = twoWaySpots[0] ?? spots[0];

    const pickPartner = (
      minDist: number,
      maxDist: number,
      exclude: MidSpot[],
      forwardFrom?: MidSpot
    ): MidSpot | null => {
      for (const cand of spots) {
        if (exclude.some((e) => e.edgeId === cand.edgeId)) continue;
        const d = Math.hypot(cand.snapX - spotB.snapX, cand.snapY - spotB.snapY);
        if (d < minDist || d > maxDist) continue;
        if (
          exclude.some(
            (e) => Math.hypot(cand.snapX - e.snapX, cand.snapY - e.snapY) < minDist * 0.85
          )
        ) {
          continue;
        }
        if (forwardFrom) {
          const v1x = spotB.snapX - forwardFrom.snapX;
          const v1y = spotB.snapY - forwardFrom.snapY;
          const v2x = cand.snapX - spotB.snapX;
          const v2y = cand.snapY - spotB.snapY;
          const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
          if (mag > 1 && (v1x * v2x + v1y * v2y) / mag < 0.05) {
            continue;
          }
        }
        const p1 = findShortestRoadPath(graph, spotB.refNodeId, cand.refNodeId);
        const p2 = findShortestRoadPath(graph, cand.refNodeId, spotB.refNodeId);
        if (
          p1.found &&
          p2.found &&
          p1.lengthMeters <= maxDist * 2.1 &&
          p2.lengthMeters <= maxDist * 2.1
        ) {
          return cand;
        }
      }
      return null;
    };

    const spotA =
      pickPartner(340, 680, [spotB]) ?? pickPartner(220, 820, [spotB]);
    if (!spotA) return;

    const spotC =
      pickPartner(340, 680, [spotB, spotA], spotA) ??
      pickPartner(220, 840, [spotB, spotA], spotA) ??
      pickPartner(220, 860, [spotB, spotA]);

    // Helper: split road edge cleanly at (snapX, snapY) and align heading to desired vector
    const materializeSpot = (
      spot: MidSpot,
      desiredDx: number,
      desiredDy: number,
      createPair: boolean,
      fallbackIdx: number
    ): { fwdId: string; revId?: string } | null => {
      const proj = projectPointToRoadGraph(graph, spot.snapX, spot.snapY, 18, false);
      if (!proj) return null;
      const nodeId =
        proj.nearNodeId ??
        splitRoadEdgeAtPoint(graph, proj.edgeId, proj.snapX, proj.snapY, proj.distAlongEdge);
      if (!nodeId || !graph.nodes[nodeId]) return null;

      let headingRad = proj.headingRad;
      let curbX = proj.curbX;
      let curbY = proj.curbY;
      let oppHeadingRad = proj.oppositeHeadingRad;
      let oppCurbX = proj.oppositeCurbX;
      let oppCurbY = proj.oppositeCurbY;

      if (!proj.isOneWay) {
        const dotFwd = Math.cos(headingRad) * desiredDx + Math.sin(headingRad) * desiredDy;
        if (dotFwd < 0) {
          headingRad = proj.oppositeHeadingRad;
          curbX = proj.oppositeCurbX;
          curbY = proj.oppositeCurbY;
          oppHeadingRad = proj.headingRad;
          oppCurbX = proj.curbX;
          oppCurbY = proj.curbY;
        }
      }

      const node = graph.nodes[nodeId];
      const baseName = this.deriveStopName(node.id, fallbackIdx);
      const fwdId = this.nextId('stop');
      const tileKey = this.findTileKeyForPoint(node.x, node.y);

      this.state.stops[fwdId] = {
        id: fwdId,
        companyId,
        stopKind: 'bus',
        roadNodeId: node.id,
        name: baseName,
        x: node.x,
        y: node.y,
        curbX,
        curbY,
        headingRad,
        tileKey,
        waiting: [],
        capacity: STOP_MAX_QUEUE,
        todayBoardings: 0,
        todayAlightings: 0,
        totalBoardings: 0,
        totalAbandoned: 0,
        lastDepartureByLine: {},
      };

      if (createPair && !proj.isOneWay) {
        const revId = this.nextId('stop');
        this.state.stops[fwdId].pairedStopId = revId;
        this.state.stops[revId] = {
          id: revId,
          companyId,
          stopKind: 'bus',
          roadNodeId: node.id,
          name: `${baseName} (обр.)`,
          x: node.x,
          y: node.y,
          curbX: oppCurbX,
          curbY: oppCurbY,
          headingRad: oppHeadingRad,
          pairedStopId: fwdId,
          tileKey,
          waiting: [],
          capacity: STOP_MAX_QUEUE,
          todayBoardings: 0,
          todayAlightings: 0,
          totalBoardings: 0,
          totalAbandoned: 0,
          lastDepartureByLine: {},
        };
        return { fwdId, revId };
      }

      return { fwdId };
    };

    const resA = materializeSpot(
      spotA,
      spotB.snapX - spotA.snapX,
      spotB.snapY - spotA.snapY,
      false,
      1
    );
    const resB = materializeSpot(
      spotB,
      (spotC?.snapX ?? spotB.snapX + (spotB.snapX - spotA.snapX)) - spotA.snapX,
      (spotC?.snapY ?? spotB.snapY + (spotB.snapY - spotA.snapY)) - spotA.snapY,
      Boolean(spotC && !spotB.isOneWay),
      2
    );
    const resC = spotC
      ? materializeSpot(
          spotC,
          spotC.snapX - spotB.snapX,
          spotC.snapY - spotB.snapY,
          false,
          3
        )
      : null;

    if (!resA || !resB) return;

    // Showcase corridor: A → B (вперёд) → C → B (обр.) → A
    const stopIds: string[] = [resA.fwdId, resB.fwdId];
    let isLoop = false;
    if (resC) {
      stopIds.push(resC.fwdId);
      if (resB.revId) {
        stopIds.push(resB.revId);
        isLoop = true;
      }
    }

    const lineId = this.nextId('line');
    const line: TransitLineState = {
      id: lineId,
      companyId,
      mode: 'bus',
      code: 'M1',
      name: 'Линия M1',
      color: LINE_PALETTE[0],
      stopIds,
      isLoop,
      fareCents: DEFAULT_FARE_CENTS,
      headwayHoldEnabled: true,
      legs: [],
      returnLegs: [],
      totalLengthMeters: 0,
      utilization: 0.78,
      activeSinceSimSec: this.state.simTimeSec,
      issues: [],
      isBroken: false,
    };
    this.recomputeLineGeometry(line);
    this.state.lines[lineId] = line;

    const company = this.state.companies[companyId];
    if (company) {
      company.linePerformance[lineId] = createEmptyLinePerformance(lineId);
    }

    if (line.legs.length > 0) {
      const busId = this.nextId('bus');
      const startPose = samplePolyline(line.legs[0].polyline, 0);
      this.state.buses[busId] = {
        id: busId,
        companyId,
        modelId: 'diesel',
        lineId,
        direction: 1,
        legIndex: 0,
        distanceOnLeg: 0,
        x: startPose.x,
        y: startPose.y,
        angle: startPose.angle,
        speedMps: 0,
        dwellRemainingSec: 2,
        holdingForHeadway: false,
        passengers: [],
        odometerMeters: 0,
        occupancySamples: 0,
        occupancySum: 0,
        todayRevenueCents: 0,
        todayFuelCents: 0,
        todayUpkeepCents: 0,
        todayBoardings: 0,
      };
    }

    assignDemandCellsToStops(this.state);
    this.router.invalidate();
  }

  private findTileKeyForPoint(x: number, y: number): TileKey {
    for (const tile of Object.values(this.state.tiles)) {
      const b = tile.boundsMeters;
      if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) {
        return tile.tileKey;
      }
    }
    return Object.keys(this.state.tiles)[0] as TileKey;
  }

  private deriveStopName(roadNodeId: string, fallbackIdx: number): string {
    const node = this.state.roadGraph.nodes[roadNodeId];
    if (!node) return `Остановка #${fallbackIdx}`;

    // 1. Prefer a named nearby POI (station/university/hospital) within 95m
    let bestPoi: { name: string; d: number } | null = null;
    for (const tile of Object.values(this.state.tiles)) {
      for (const poi of tile.pois) {
        if (!poi.name) continue;
        const d = Math.hypot(poi.x - node.x, poi.y - node.y);
        if (d < 95 && (!bestPoi || d < bestPoi.d)) {
          bestPoi = { name: poi.name, d };
        }
      }
    }
    if (bestPoi) return bestPoi.name;

    // 2. Collect real street names from incident road edges
    const streetNames = new Set<string>();
    if (node.streetName) streetNames.add(node.streetName);
    for (const eid of this.state.roadGraph.adjacency[roadNodeId] ?? []) {
      const e = this.state.roadGraph.edges[eid];
      if (e?.name) streetNames.add(e.name);
    }

    const list = Array.from(streetNames);
    if (list.length >= 2) {
      return `${list[0]} / ${list[1]}`;
    }
    if (list.length === 1) {
      return list[0];
    }

    // 3. Nearest street label in tile
    let nearestLabel: { name: string; d: number } | null = null;
    for (const tile of Object.values(this.state.tiles)) {
      for (const lbl of tile.streetLabels) {
        const d = Math.hypot(lbl.x - node.x, lbl.y - node.y);
        if (d < 180 && (!nearestLabel || d < nearestLabel.d)) {
          nearestLabel = { name: lbl.name, d };
        }
      }
    }
    if (nearestLabel) return nearestLabel.name;

    return `Узел ${fallbackIdx}`;
  }

  private nextLineCode(companyId: string, mode: TransitMode): string {
    const used = new Set<string>();
    for (const l of Object.values(this.state.lines)) {
      if (l.companyId === companyId) used.add(l.code);
    }
    const prefix = TRANSIT_MODE_LABELS[mode].prefix;
    let n = 1;
    while (used.has(`${prefix}${n}`)) n++;
    return `${prefix}${n}`;
  }

  private computeNewTramRailCost(legs: LineLeg[]): { costCents: number; edgeIds: string[] } {
    let newRailMeters = 0;
    const seen = new Set<string>();
    const edgeIds: string[] = [];
    for (const leg of legs) {
      for (const eid of leg.edgeIds) {
        if (seen.has(eid)) continue;
        seen.add(eid);
        const e = this.state.roadGraph.edges[eid];
        if (e && !e.tramTrack && e.roadClass !== 'tram') {
          newRailMeters += e.lengthMeters;
          edgeIds.push(eid);
        }
      }
    }
    const costCents = Math.round((newRailMeters / 100) * TRAM_TRACK_COST_PER_100M_CENTS);
    return { costCents, edgeIds };
  }

  private markTramTrackEdges(edgeIds: string[]): void {
    for (const eid of edgeIds) {
      const e = this.state.roadGraph.edges[eid];
      if (e) e.tramTrack = true;
    }
  }

  private pruneOrRerouteWaitingPassengers(
    deletedLineId?: string,
    deletedStopId?: string,
    modifiedLineId?: string
  ): void {
    const modLine = modifiedLineId ? this.state.lines[modifiedLineId] : undefined;
    const modStopSet = modLine ? new Set(modLine.stopIds) : null;

    for (const stop of Object.values(this.state.stops)) {
      if (stop.waiting.length === 0) continue;
      const kept = [];
      for (const pax of stop.waiting) {
        if (
          deletedStopId &&
          (pax.destinationStopId === deletedStopId || pax.originStopId === deletedStopId)
        ) {
          continue;
        }
        let needsReroute =
          (deletedLineId !== undefined && pax.nextLineId === deletedLineId) ||
          !this.state.lines[pax.nextLineId] ||
          (deletedStopId !== undefined && pax.nextAlighStopId === deletedStopId);

        if (!needsReroute && modifiedLineId !== undefined && pax.nextLineId === modifiedLineId) {
          if (
            !modLine ||
            modLine.isBroken ||
            !modStopSet!.has(stop.id) ||
            !modStopSet!.has(pax.nextAlighStopId)
          ) {
            needsReroute = true;
          } else {
            // Check whether modifiedLineId still connects stop.id -> nextAlighStopId in a valid direction
            const routes = this.router.findRoutes(
              this.state,
              stop.id,
              pax.nextAlighStopId,
              false,
              this.state.allowInterCompanyTransfers ? undefined : pax.paidCompanyId
            );
            const stillValid = routes.some(
              (r) =>
                r.firstLineId === modifiedLineId &&
                r.firstBoardStopId === stop.id &&
                r.firstAlightStopId === pax.nextAlighStopId
            );
            if (!stillValid) needsReroute = true;
          }
        }

        if (!needsReroute) {
          kept.push(pax);
          continue;
        }
        const alt = this.router.findRoute(
          this.state,
          stop.id,
          pax.destinationStopId,
          false,
          this.state.allowInterCompanyTransfers ? undefined : pax.paidCompanyId
        );
        if (alt && !alt.walkOnly && alt.firstLineId && alt.firstBoardStopId === stop.id) {
          pax.nextLineId = alt.firstLineId;
          pax.nextAlighStopId = alt.firstAlightStopId;
          pax.fareCents = alt.firstFareCents;
          kept.push(pax);
        }
      }
      stop.waiting = kept;
    }

    for (const key of Object.keys(this.state.reservoirs)) {
      const parts = key.split('>');
      if (
        (deletedStopId && (parts[0] === deletedStopId || parts[1] === deletedStopId)) ||
        (deletedLineId && parts[2] === deletedLineId) ||
        (modifiedLineId && parts[2] === modifiedLineId)
      ) {
        delete this.state.reservoirs[key];
      }
    }
  }

  cancelPendingTileUnlock(tileKey: TileKey): void {
    const pending = this.pendingTileUnlocks.get(tileKey);
    if (!pending) return;
    this.pendingTileUnlocks.delete(tileKey);
    const company = this.state.companies[pending.companyId];
    if (company && pending.costCents > 0) {
      company.cashCents += pending.costCents;
      company.todayLedger.capexCents = Math.max(
        0,
        company.todayLedger.capexCents - pending.costCents
      );
    }
  }

  private recomputeLineGeometry(line: TransitLineState): void {
    line.legs = [];
    line.returnLegs = [];
    line.totalLengthMeters = 0;
    const issues: LineValidationIssue[] = [];

    if (line.isLoop && line.stopIds.length < 3) {
      line.isLoop = false;
    }

    if (line.stopIds.length < 2) {
      issues.push({
        code: 'too_few_stops',
        message: 'На линии должно быть минимум 2 остановки.',
      });
      line.issues = issues;
      line.isBroken = true;
      this.syncBusesToLineGeometry(line);
      return;
    }

    const expectedStopKind: StopKind = line.mode === 'tram' ? 'tram' : 'bus';
    const seenIndex = new Map<string, number>();

    for (let i = 0; i < line.stopIds.length; i++) {
      const sid = line.stopIds[i];
      const st = this.state.stops[sid];
      const label = st?.name ?? sid;

      if (st && st.stopKind !== expectedStopKind) {
        issues.push({
          code: 'incompatible_stop_kind',
          stopIndex: i,
          stopId: sid,
          message:
            expectedStopKind === 'tram'
              ? `Остановка #${i + 1} «${label}» автобусная — для трамвая нужна трамвайная.`
              : `Станция #${i + 1} «${label}» трамвайная — для автобуса/троллейбуса нужна автобусная.`,
        });
      }

      if (i > 0 && line.stopIds[i - 1] === sid) {
        issues.push({
          code: 'consecutive_duplicate',
          stopIndex: i - 1,
          secondStopIndex: i,
          stopId: sid,
          message: `Остановка «${label}» указана дважды подряд (#${i} и #${i + 1}).`,
        });
      } else if (seenIndex.has(sid)) {
        const firstIdx = seenIndex.get(sid)!;
        issues.push({
          code: 'duplicate_stop',
          stopIndex: firstIdx,
          secondStopIndex: i,
          stopId: sid,
          message: `Остановка «${label}» повторяется (#${firstIdx + 1} и #${i + 1}) — уберите дубль или выберите парную остановку напротив.`,
        });
      } else {
        seenIndex.set(sid, i);
      }
    }

    if (line.isLoop && line.stopIds.length >= 2) {
      const lastIdx = line.stopIds.length - 1;
      if (line.stopIds[lastIdx] === line.stopIds[0]) {
        const label = this.state.stops[line.stopIds[0]]?.name ?? line.stopIds[0];
        if (!issues.some((iss) => iss.code === 'duplicate_stop' && iss.stopId === line.stopIds[0])) {
          issues.push({
            code: 'consecutive_duplicate',
            stopIndex: lastIdx,
            secondStopIndex: 0,
            stopId: line.stopIds[0],
            message: `В кольцевой линии «${label}» замыкается сама на себя — не дублируйте первую остановку в конце.`,
          });
        }
      }
    }

    const preferTramTracks = line.mode === 'tram';

    const buildPair = (
      fromStopId: string,
      toStopId: string,
      startHeadingRad?: number,
      endHeadingRad?: number
    ): LineLeg | null => {
      const a = this.state.stops[fromStopId];
      const b = this.state.stops[toStopId];
      if (!a || !b || fromStopId === toStopId) return null;
      const path = findShortestRoadPath(this.state.roadGraph, a.roadNodeId, b.roadNodeId, {
        startHeadingRad,
        endHeadingRad,
        preferTramTracks,
      });
      if (!path.found || path.polyline.length < 2) return null;
      return {
        fromStopId,
        toStopId,
        edgeIds: path.edgeIds,
        polyline: path.polyline,
        lengthMeters: Math.max(5, path.lengthMeters),
      };
    };

    // Track actual forward arrival heading so buses pull away forward from every stop (no instant 180° flips)
    let prevArriveHeading: number | undefined = this.state.stops[line.stopIds[0]]?.headingRad;

    for (let i = 0; i < line.stopIds.length - 1; i++) {
      const fromId = line.stopIds[i];
      const toId = line.stopIds[i + 1];
      if (fromId === toId) continue;
      const toStop = this.state.stops[toId];
      const leg = buildPair(fromId, toId, prevArriveHeading, toStop?.headingRad);
      if (leg) {
        line.legs.push(leg);
        line.totalLengthMeters += leg.lengthMeters;
        prevArriveHeading = getPolylineEndHeading(leg.polyline) ?? toStop?.headingRad;
      } else {
        const fromName = this.state.stops[fromId]?.name ?? fromId;
        const toName = toStop?.name ?? toId;
        issues.push({
          code: 'unreachable_segment',
          stopIndex: i,
          secondStopIndex: i + 1,
          stopId: fromId,
          message: `Нет дорожного проезда от #${i + 1} «${fromName}» к #${i + 2} «${toName}».`,
        });
      }
    }

    if (line.isLoop && line.stopIds.length >= 3) {
      const firstId = line.stopIds[0];
      const lastId = line.stopIds[line.stopIds.length - 1];
      if (firstId !== lastId) {
        const firstStop = this.state.stops[firstId];
        const closeLeg = buildPair(
          lastId,
          firstId,
          prevArriveHeading,
          firstStop?.headingRad
        );
        if (closeLeg) {
          line.legs.push(closeLeg);
          line.totalLengthMeters += closeLeg.lengthMeters;
        } else {
          const fromName = this.state.stops[lastId]?.name ?? lastId;
          const toName = firstStop?.name ?? firstId;
          issues.push({
            code: 'unreachable_segment',
            stopIndex: line.stopIds.length - 1,
            secondStopIndex: 0,
            stopId: lastId,
            message: `Нет проезда на замыкающем участке кольца «${fromName}» → «${toName}».`,
          });
        }
      }
    } else if (!line.isLoop) {
      // Return journey departs FORWARD from the terminal stop along its arrival heading
      // so vehicles realistically loop around the intersection/block instead of spinning 180° in place!
      let returnHeading: number | undefined = prevArriveHeading;
      for (let i = line.stopIds.length - 1; i > 0; i--) {
        const fromId = line.stopIds[i];
        const toId = line.stopIds[i - 1];
        if (fromId === toId) continue;
        const leg = buildPair(fromId, toId, returnHeading, undefined);
        if (leg) {
          line.returnLegs.push(leg);
          returnHeading = getPolylineEndHeading(leg.polyline);
        } else {
          const fromName = this.state.stops[fromId]?.name ?? fromId;
          const toName = this.state.stops[toId]?.name ?? toId;
          issues.push({
            code: 'unreachable_segment',
            stopIndex: i,
            secondStopIndex: i - 1,
            stopId: fromId,
            message: `Нет обратного проезда от «${fromName}» к «${toName}» (проверьте односторонние улицы).`,
          });
        }
      }
    }

    line.issues = issues;
    line.isBroken = issues.length > 0 || line.legs.length === 0;
    this.syncBusesToLineGeometry(line);
  }

  private syncBusesToLineGeometry(line: TransitLineState): void {
    for (const bus of Object.values(this.state.buses)) {
      if (bus.lineId !== line.id) continue;
      if (line.isBroken || line.legs.length === 0) {
        bus.speedMps = 0;
        continue;
      }
      const activeLegs =
        bus.direction === 1 || line.isLoop || line.returnLegs.length === 0
          ? line.legs
          : line.returnLegs;
      if (activeLegs.length === 0) continue;
      if (bus.legIndex >= activeLegs.length) {
        bus.legIndex = 0;
        bus.distanceOnLeg = 0;
      }
      const leg = activeLegs[bus.legIndex];
      if (leg && bus.distanceOnLeg > leg.lengthMeters) {
        bus.distanceOnLeg = Math.max(0, leg.lengthMeters * 0.5);
        const pose = samplePolyline(leg.polyline, bus.distanceOnLeg);
        bus.x = pose.x;
        bus.y = pose.y;
        bus.angle = pose.angle;
      }
    }
  }

  /**
   * Integrates a newly unlocked tile into the live world, re-stitching the road graph
   * and recalculating all demand cells and transit lines cleanly.
   */
  addLoadedTile(tile: NormalizedTileData, _companyId: string): void {
    this.pendingTileUnlocks.delete(tile.tileKey);
    this.state.tiles[tile.tileKey] = tile;
    this.stopCatchmentCache.clear();
    // Shared city expansion: every company in the world gains access to the newly loaded map sector
    for (const c of Object.values(this.state.companies)) {
      if (!c.unlockedTileKeys.includes(tile.tileKey)) {
        c.unlockedTileKeys.push(tile.tileKey);
      }
    }

    const allTiles = Object.values(this.state.tiles);
    this.state.roadGraph = buildStitchedRoadGraph(allTiles);
    this.state.demandCells = buildDemandCells(allTiles);

    for (const stop of Object.values(this.state.stops)) {
      if (!this.state.roadGraph.nodes[stop.roadNodeId]) {
        const proj = projectPointToRoadGraph(
          this.state.roadGraph,
          stop.x,
          stop.y,
          60,
          false
        );
        if (proj) {
          const reNodeId =
            proj.nearNodeId ??
            splitRoadEdgeAtPoint(
              this.state.roadGraph,
              proj.edgeId,
              proj.snapX,
              proj.snapY,
              proj.distAlongEdge
            );
          if (reNodeId && this.state.roadGraph.nodes[reNodeId]) {
            stop.roadNodeId = reNodeId;
          }
        }
        if (!this.state.roadGraph.nodes[stop.roadNodeId]) {
          let bestId = stop.roadNodeId;
          let bestD = Infinity;
          for (const n of Object.values(this.state.roadGraph.nodes)) {
            const d = Math.hypot(n.x - stop.x, n.y - stop.y);
            if (d < bestD) {
              bestD = d;
              bestId = n.id;
            }
          }
          stop.roadNodeId = bestId;
        }
      }
      const snappedNode = this.state.roadGraph.nodes[stop.roadNodeId];
      if (snappedNode) {
        stop.x = snappedNode.x;
        stop.y = snappedNode.y;
      }
      const placement = computeNodeLanePlacement(
        this.state.roadGraph,
        stop.roadNodeId,
        stop.curbX,
        stop.curbY
      );
      stop.curbX = placement.curbX;
      stop.curbY = placement.curbY;
      stop.headingRad = placement.headingRad;
    }

    for (const line of Object.values(this.state.lines)) {
      this.recomputeLineGeometry(line);
      if (line.mode === 'tram') {
        for (const leg of [...line.legs, ...line.returnLegs]) {
          this.markTramTrackEdges(leg.edgeIds);
        }
      }
    }
    assignDemandCellsToStops(this.state);
    this.router.invalidate();

    this.emitVisualEvent({
      id: this.nextId('ev'),
      kind: 'tile_unlocked',
      text: `Открыт новый сектор (${tile.buildings.length} зд.)`,
      color: '#38bdf8',
    });
  }

  /**
   * Processes any player/network command strictly through the serializable GameCommand contract.
   */
  dispatch(cmd: GameCommand): CommandResult {
    const company = this.state.companies[cmd.companyId];
    if (!company) return { ok: false, reason: 'Компания не найдена' };

    switch (cmd.type) {
      case 'SET_SPEED': {
        if (
          typeof cmd.speed !== 'number' ||
          !Number.isFinite(cmd.speed) ||
          (cmd.speed !== 0 && cmd.speed !== 1 && cmd.speed !== 2 && cmd.speed !== 5 && cmd.speed !== 10)
        ) {
          return { ok: false, reason: 'Некорректная скорость симуляции' };
        }
        this.state.speed = cmd.speed;
        return { ok: true };
      }

      case 'BUILD_STOP': {
        const stopKind: StopKind = cmd.stopKind ?? 'bus';
        if (stopKind !== 'bus' && stopKind !== 'tram') {
          return { ok: false, reason: 'Некорректный тип остановки' };
        }
        const buildCost =
          stopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS;

        if (company.cashCents < buildCost) {
          return { ok: false, reason: 'Недостаточно средств на постройку остановки' };
        }

        // Resolve placement point & check spacing BEFORE mutating the road graph
        let targetX = 0;
        let targetY = 0;
        let curbX = 0;
        let curbY = 0;
        let headingRad = 0;
        let resolvedNodeId: string | null = null;
        let splitEdgeId: string | null = null;
        let splitDistAlongEdge: number | undefined;

        const hasProjCoords =
          (cmd.cursorX !== undefined &&
            cmd.cursorY !== undefined &&
            Number.isFinite(cmd.cursorX) &&
            Number.isFinite(cmd.cursorY)) ||
          (cmd.snapX !== undefined &&
            cmd.snapY !== undefined &&
            Number.isFinite(cmd.snapX) &&
            Number.isFinite(cmd.snapY));

        if (hasProjCoords && (cmd.edgeId !== undefined || !cmd.roadNodeId || !this.state.roadGraph.nodes[cmd.roadNodeId])) {
          const queryX = cmd.cursorX !== undefined && Number.isFinite(cmd.cursorX) ? cmd.cursorX : cmd.snapX!;
          const queryY = cmd.cursorY !== undefined && Number.isFinite(cmd.cursorY) ? cmd.cursorY : cmd.snapY!;
          const proj = projectPointToRoadGraph(
            this.state.roadGraph,
            queryX,
            queryY,
            52,
            stopKind === 'tram'
          );
          if (!proj) {
            return { ok: false, reason: 'Выберите прямой участок дороги для остановки' };
          }
          if (!proj.isValidStopSpot) {
            return {
              ok: false,
              reason: proj.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
            };
          }
          targetX = proj.snapX;
          targetY = proj.snapY;
          curbX = proj.curbX;
          curbY = proj.curbY;
          headingRad = proj.headingRad;
          if (proj.nearNodeId && this.state.roadGraph.nodes[proj.nearNodeId]) {
            resolvedNodeId = proj.nearNodeId;
          } else {
            splitEdgeId = proj.edgeId;
            splitDistAlongEdge = proj.distAlongEdge;
          }
        } else if (cmd.roadNodeId && this.state.roadGraph.nodes[cmd.roadNodeId]) {
          const existing = this.state.roadGraph.nodes[cmd.roadNodeId];
          if (existing.degree >= 3) {
            return { ok: false, reason: 'Нельзя ставить остановку на перекрёстке' };
          }
          const placement = computeNodeLanePlacement(
            this.state.roadGraph,
            existing.id,
            cmd.cursorX,
            cmd.cursorY
          );
          targetX = existing.x;
          targetY = existing.y;
          curbX = placement.curbX;
          curbY = placement.curbY;
          headingRad = placement.headingRad;
          resolvedNodeId = existing.id;
        } else {
          return { ok: false, reason: 'Выберите прямой участок дороги для остановки' };
        }

        // Allow opposite-side paired stop across a two-way street (different curb, opposite heading);
        // reject same-side overlaps (<18m) or curb collisions (<5.5m)
        let pairedTargetStop: StopState | undefined;
        for (const s of Object.values(this.state.stops)) {
          const curbDist = Math.hypot(s.curbX - curbX, s.curbY - curbY);
          const centerDist = Math.hypot(s.x - targetX, s.y - targetY);
          const oppositeHeading = Math.cos(s.headingRad - headingRad) < -0.5;
          if (oppositeHeading && s.stopKind === stopKind && curbDist >= 5.5 && centerDist < 18 && !s.pairedStopId) {
            pairedTargetStop = s;
            continue;
          }
          if (curbDist < 17 || (centerDist < 16 && !oppositeHeading)) {
            return { ok: false, reason: `Слишком близко к остановке «${s.name}»` };
          }
        }

        // Perform mid-segment edge split if placing between intersections
        if (pairedTargetStop) {
          resolvedNodeId = pairedTargetStop.roadNodeId;
          curbX = pairedTargetStop.x - (pairedTargetStop.curbX - pairedTargetStop.x);
          curbY = pairedTargetStop.y - (pairedTargetStop.curbY - pairedTargetStop.y);
          headingRad = Math.atan2(
            -Math.sin(pairedTargetStop.headingRad),
            -Math.cos(pairedTargetStop.headingRad)
          );
        } else if (splitEdgeId && splitDistAlongEdge !== undefined) {
          resolvedNodeId = splitRoadEdgeAtPoint(
            this.state.roadGraph,
            splitEdgeId,
            targetX,
            targetY,
            splitDistAlongEdge
          );
          if (!resolvedNodeId) {
            return { ok: false, reason: 'Не удалось привязать остановку к сегменту дороги' };
          }
          const placement = computeNodeLanePlacement(
            this.state.roadGraph,
            resolvedNodeId,
            cmd.cursorX ?? curbX,
            cmd.cursorY ?? curbY
          );
          curbX = placement.curbX;
          curbY = placement.curbY;
          headingRad = placement.headingRad;

          for (const line of Object.values(this.state.lines)) {
            const usesSplit =
              line.legs.some((leg) => leg.edgeIds.includes(splitEdgeId!)) ||
              line.returnLegs.some((leg) => leg.edgeIds.includes(splitEdgeId!));
            if (usesSplit) {
              this.recomputeLineGeometry(line);
            }
          }
        }

        const node = resolvedNodeId ? this.state.roadGraph.nodes[resolvedNodeId] : undefined;
        if (!node) return { ok: false, reason: 'Узел дороги не найден' };

        const stopId = this.nextId('stop');
        const stopCount = Object.keys(this.state.stops).length + 1;
        const name =
          cmd.name?.trim() ||
          (pairedTargetStop
            ? `${pairedTargetStop.name} (обр.)`
            : this.deriveStopName(node.id, stopCount));

        this.finance.recordTransaction(company, 'capexStop', buildCost);
        this.state.stops[stopId] = {
          id: stopId,
          companyId: company.id,
          stopKind,
          roadNodeId: node.id,
          name,
          x: node.x,
          y: node.y,
          curbX,
          curbY,
          headingRad,
          pairedStopId: pairedTargetStop?.id,
          tileKey: this.findTileKeyForPoint(node.x, node.y),
          waiting: [],
          capacity: STOP_MAX_QUEUE,
          todayBoardings: 0,
          todayAlightings: 0,
          totalBoardings: 0,
          totalAbandoned: 0,
          lastDepartureByLine: {},
        };
        if (pairedTargetStop) {
          pairedTargetStop.pairedStopId = stopId;
        }
        assignDemandCellsToStops(this.state);
        this.router.invalidate();
        return { ok: true, createdId: stopId };
      }

      case 'REMOVE_STOP': {
        const stop = this.state.stops[cmd.stopId];
        if (!stop || stop.companyId !== company.id) {
          return { ok: false, reason: 'Можно сносить только свои остановки' };
        }
        if (stop.pairedStopId && this.state.stops[stop.pairedStopId]) {
          this.state.stops[stop.pairedStopId].pairedStopId = undefined;
        }
        delete this.state.stops[cmd.stopId];

        for (const line of Object.values(this.state.lines)) {
          if (line.stopIds.includes(cmd.stopId)) {
            line.stopIds = line.stopIds.filter((id) => id !== cmd.stopId);
            this.recomputeLineGeometry(line);
          }
        }
        assignDemandCellsToStops(this.state);
        this.router.invalidate();
        this.pruneOrRerouteWaitingPassengers(undefined, cmd.stopId);
        return { ok: true };
      }

      case 'CREATE_LINE': {
        const mode: TransitMode = cmd.mode ?? 'bus';
        if (!(mode in TRANSIT_MODE_LABELS)) {
          return { ok: false, reason: 'Некорректный вид транспорта' };
        }
        const companyLines = Object.values(this.state.lines).filter(
          (l) => l.companyId === company.id
        );
        const code = this.nextLineCode(company.id, mode);
        const lineId = this.nextId('line');
        const color =
          cmd.color || LINE_PALETTE[companyLines.length % LINE_PALETTE.length];

        this.state.lines[lineId] = {
          id: lineId,
          companyId: company.id,
          mode,
          code,
          name: cmd.name?.trim() || `${TRANSIT_MODE_LABELS[mode].name} ${code}`,
          color,
          stopIds: [],
          isLoop: false,
          fareCents: DEFAULT_FARE_CENTS,
          headwayHoldEnabled: true,
          legs: [],
          returnLegs: [],
          totalLengthMeters: 0,
          utilization: 0.55,
          activeSinceSimSec: this.state.simTimeSec,
          issues: [
            {
              code: 'too_few_stops',
              message: 'На линии должно быть минимум 2 остановки.',
            },
          ],
          isBroken: true,
        };
        company.linePerformance[lineId] = createEmptyLinePerformance(lineId);
        return { ok: true, createdId: lineId };
      }

      case 'BUILD_PLANNED_LINE': {
        if (!Array.isArray(cmd.stops) || cmd.stops.length < 2) {
          return { ok: false, reason: 'Поставьте минимум 2 станции на маршруте' };
        }
        if (!(cmd.mode in TRANSIT_MODE_LABELS)) {
          return { ok: false, reason: 'Некорректный вид транспорта' };
        }
        const forecast = computeBlueprintForecast(
          this.state,
          cmd.stops,
          cmd.mode,
          cmd.isLoop
        );
        if (company.cashCents < forecast.totalBuildCostCents) {
          return {
            ok: false,
            reason: `Недостаточно средств (нужно €${Math.round(forecast.totalBuildCostCents / 100)})`,
          };
        }

        const expectedStopKind: StopKind = cmd.mode === 'tram' ? 'tram' : 'bus';
        const stopCost =
          expectedStopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS;

        // Phase 1: pre-validate every draft and verify >= 2 distinct stops + stop capex BEFORE mutating world state
        interface SimDraftEntry {
          fwdKey: string;
          revKey?: string;
        }
        const simEntries: SimDraftEntry[] = [];
        const plannedNewCurbs: Array<{ key: string; curbX: number; curbY: number; revKey?: string }> = [];
        const plannedNewPairForExisting = new Set<string>();
        let plannedStopCapexCents = 0;

        for (let di = 0; di < cmd.stops.length; di++) {
          const draft = cmd.stops[di];
          if (draft.existingStopId && this.state.stops[draft.existingStopId]) {
            const ex = this.state.stops[draft.existingStopId];
            if (ex.stopKind !== expectedStopKind) {
              return {
                ok: false,
                reason:
                  expectedStopKind === 'tram'
                    ? `Остановка «${ex.name}» автобусная — для трамвая нужна трамвайная`
                    : `Станция «${ex.name}» трамвайная — выберите автобусную`,
              };
            }
            const exPlacement = computeNodeLanePlacement(
              this.state.roadGraph,
              ex.roadNodeId,
              ex.curbX,
              ex.curbY
            );
            const isExOneWay = draft.isOneWay || exPlacement.isOneWay;
            let revKey: string | undefined;
            if (draft.bidirectional && !isExOneWay) {
              if (ex.pairedStopId && this.state.stops[ex.pairedStopId]) {
                revKey = ex.pairedStopId;
              } else {
                revKey = `pair:${ex.id}`;
                if (!plannedNewPairForExisting.has(ex.id)) {
                  plannedNewPairForExisting.add(ex.id);
                  plannedStopCapexCents += stopCost;
                }
              }
            }
            simEntries.push({ fwdKey: ex.id, revKey });
            continue;
          }

          const proj = projectPointToRoadGraph(
            this.state.roadGraph,
            draft.cursorX ?? draft.snapX,
            draft.cursorY ?? draft.snapY,
            56,
            expectedStopKind === 'tram'
          );
          if (!proj) {
            return { ok: false, reason: 'Не удалось привязать запланированную станцию к дороге' };
          }
          if (!proj.isValidStopSpot) {
            return {
              ok: false,
              reason: proj.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
            };
          }

          const veryCloseExisting = Object.values(this.state.stops).find(
            (s) =>
              s.stopKind === expectedStopKind &&
              Math.hypot(s.curbX - proj.curbX, s.curbY - proj.curbY) < 16
          );
          if (veryCloseExisting) {
            simEntries.push({
              fwdKey: veryCloseExisting.id,
              revKey:
                draft.bidirectional && veryCloseExisting.pairedStopId
                  ? veryCloseExisting.pairedStopId
                  : undefined,
            });
            continue;
          }

          const veryClosePlanned = plannedNewCurbs.find(
            (p) => Math.hypot(p.curbX - proj.curbX, p.curbY - proj.curbY) < 16
          );
          if (veryClosePlanned) {
            simEntries.push({
              fwdKey: veryClosePlanned.key,
              revKey: draft.bidirectional ? veryClosePlanned.revKey : undefined,
            });
            continue;
          }

          const fwdKey = `new:${di}`;
          const revKey = draft.bidirectional && !proj.isOneWay ? `new_rev:${di}` : undefined;
          plannedStopCapexCents += revKey ? stopCost * 2 : stopCost;
          plannedNewCurbs.push({ key: fwdKey, curbX: proj.curbX, curbY: proj.curbY, revKey });
          simEntries.push({ fwdKey, revKey });
        }

        const simHasBidirectional = simEntries.some((e) => Boolean(e.revKey));
        const simResolved: string[] = [];
        const pushSimSeq = (k: string) => {
          if (simResolved[simResolved.length - 1] !== k) simResolved.push(k);
        };
        if (simHasBidirectional && !cmd.isLoop) {
          for (const e of simEntries) pushSimSeq(e.fwdKey);
          const last = simEntries[simEntries.length - 1];
          if (last?.revKey) pushSimSeq(last.revKey);
          for (let i = simEntries.length - 2; i >= 1; i--) {
            pushSimSeq(simEntries[i].revKey ?? simEntries[i].fwdKey);
          }
          const first = simEntries[0];
          if (first?.revKey) pushSimSeq(first.revKey);
        } else {
          for (const e of simEntries) {
            if (!simResolved.includes(e.fwdKey)) simResolved.push(e.fwdKey);
          }
        }
        if (simResolved.length < 2) {
          return { ok: false, reason: 'Нужно минимум 2 разные станции для создания линии' };
        }
        if (company.cashCents < plannedStopCapexCents) {
          return {
            ok: false,
            reason: `Недостаточно средств (нужно €${Math.round(plannedStopCapexCents / 100)})`,
          };
        }

        // Phase 2: materialize stops & line with full rollback protection (including roadGraph splits)
        interface DraftResolved {
          fwdId: string;
          revId?: string;
        }
        const roadGraphSnapshot = cloneRoadGraph(this.state.roadGraph);
        let didSplitRoadGraph = false;
        const entries: DraftResolved[] = [];
        const createdStopIds: string[] = [];
        const modifiedPairedStops: Array<{ stopId: string; prevPairedStopId?: string }> = [];
        let pendingStopCostCents = 0;

        const rollbackCreated = (createdLineId?: string) => {
          if (createdLineId) {
            delete this.state.lines[createdLineId];
            delete company.linePerformance[createdLineId];
          }
          for (const sid of createdStopIds) {
            delete this.state.stops[sid];
          }
          for (const m of modifiedPairedStops) {
            const st = this.state.stops[m.stopId];
            if (st) st.pairedStopId = m.prevPairedStopId;
          }
          if (didSplitRoadGraph) {
            this.state.roadGraph = roadGraphSnapshot;
            for (const existingLine of Object.values(this.state.lines)) {
              this.recomputeLineGeometry(existingLine);
            }
          }
        };

        for (const draft of cmd.stops) {
          if (draft.existingStopId && this.state.stops[draft.existingStopId]) {
            const ex = this.state.stops[draft.existingStopId];
            const exPlacement = computeNodeLanePlacement(
              this.state.roadGraph,
              ex.roadNodeId,
              ex.curbX,
              ex.curbY
            );
            const isExOneWay = draft.isOneWay || exPlacement.isOneWay;
            let revId: string | undefined;
            if (draft.bidirectional && !isExOneWay) {
              if (ex.pairedStopId && this.state.stops[ex.pairedStopId]) {
                revId = ex.pairedStopId;
              } else {
                const oppHeading = Math.atan2(-Math.sin(ex.headingRad), -Math.cos(ex.headingRad));
                const oppCurbX = ex.x - (ex.curbX - ex.x);
                const oppCurbY = ex.y - (ex.curbY - ex.y);
                const pairId = this.nextId('stop');
                pendingStopCostCents += stopCost;
                modifiedPairedStops.push({ stopId: ex.id, prevPairedStopId: ex.pairedStopId });
                createdStopIds.push(pairId);
                this.state.stops[pairId] = {
                  id: pairId,
                  companyId: company.id,
                  stopKind: expectedStopKind,
                  roadNodeId: ex.roadNodeId,
                  name: `${ex.name} (обр.)`,
                  x: ex.x,
                  y: ex.y,
                  curbX: oppCurbX,
                  curbY: oppCurbY,
                  headingRad: oppHeading,
                  pairedStopId: ex.id,
                  tileKey: ex.tileKey,
                  waiting: [],
                  capacity: STOP_MAX_QUEUE,
                  todayBoardings: 0,
                  todayAlightings: 0,
                  totalBoardings: 0,
                  totalAbandoned: 0,
                  lastDepartureByLine: {},
                };
                ex.pairedStopId = pairId;
                revId = pairId;
              }
            }
            entries.push({ fwdId: ex.id, revId });
            continue;
          }

          // Re-project freshly against current roadGraph so multiple stops on the same street split cleanly
          const proj = projectPointToRoadGraph(
            this.state.roadGraph,
            draft.cursorX ?? draft.snapX,
            draft.cursorY ?? draft.snapY,
            56,
            expectedStopKind === 'tram'
          );
          if (!proj || !proj.isValidStopSpot) {
            rollbackCreated();
            return {
              ok: false,
              reason: proj?.invalidReason ?? 'Не удалось привязать запланированную станцию к дороге',
            };
          }

          const veryClose = Object.values(this.state.stops).find(
            (s) =>
              s.stopKind === expectedStopKind &&
              Math.hypot(s.curbX - proj.curbX, s.curbY - proj.curbY) < 16
          );
          if (veryClose) {
            entries.push({
              fwdId: veryClose.id,
              revId:
                draft.bidirectional && veryClose.pairedStopId
                  ? veryClose.pairedStopId
                  : undefined,
            });
            continue;
          }

          let nodeId = proj.nearNodeId;
          if (!nodeId) {
            const splitId = splitRoadEdgeAtPoint(
              this.state.roadGraph,
              proj.edgeId,
              proj.snapX,
              proj.snapY,
              proj.distAlongEdge
            );
            if (!splitId) {
              rollbackCreated();
              return { ok: false, reason: 'Не удалось встроить станцию в сегмент дороги' };
            }
            didSplitRoadGraph = true;
            nodeId = splitId;
            for (const existingLine of Object.values(this.state.lines)) {
              const usesSplit =
                existingLine.legs.some((leg) => leg.edgeIds.includes(proj.edgeId)) ||
                existingLine.returnLegs.some((leg) => leg.edgeIds.includes(proj.edgeId));
              if (usesSplit) this.recomputeLineGeometry(existingLine);
            }
          }

          const node = this.state.roadGraph.nodes[nodeId];
          if (!node) continue;

          pendingStopCostCents += stopCost;

          const fwdId = this.nextId('stop');
          createdStopIds.push(fwdId);
          const stopCount = Object.keys(this.state.stops).length + 1;
          const baseName = draft.label || this.deriveStopName(node.id, stopCount);
          const tileKey = this.findTileKeyForPoint(node.x, node.y);

          this.state.stops[fwdId] = {
            id: fwdId,
            companyId: company.id,
            stopKind: expectedStopKind,
            roadNodeId: node.id,
            name: baseName,
            x: node.x,
            y: node.y,
            curbX: proj.curbX,
            curbY: proj.curbY,
            headingRad: proj.headingRad,
            tileKey,
            waiting: [],
            capacity: STOP_MAX_QUEUE,
            todayBoardings: 0,
            todayAlightings: 0,
            totalBoardings: 0,
            totalAbandoned: 0,
            lastDepartureByLine: {},
          };

          let revId: string | undefined;
          if (draft.bidirectional && !proj.isOneWay) {
            pendingStopCostCents += stopCost;
            revId = this.nextId('stop');
            createdStopIds.push(revId);
            this.state.stops[fwdId].pairedStopId = revId;
            this.state.stops[revId] = {
              id: revId,
              companyId: company.id,
              stopKind: expectedStopKind,
              roadNodeId: node.id,
              name: `${baseName} (обр.)`,
              x: node.x,
              y: node.y,
              curbX: proj.oppositeCurbX,
              curbY: proj.oppositeCurbY,
              headingRad: proj.oppositeHeadingRad,
              pairedStopId: fwdId,
              tileKey,
              waiting: [],
              capacity: STOP_MAX_QUEUE,
              todayBoardings: 0,
              todayAlightings: 0,
              totalBoardings: 0,
              totalAbandoned: 0,
              lastDepartureByLine: {},
            };
          }

          entries.push({ fwdId, revId });
        }

        const hasBidirectional = entries.some((e) => Boolean(e.revId));
        const resolvedStopIds: string[] = [];
        const pushUniqueSeq = (sid: string) => {
          if (resolvedStopIds[resolvedStopIds.length - 1] !== sid) {
            resolvedStopIds.push(sid);
          }
        };

        if (hasBidirectional && !cmd.isLoop) {
          // Build realistic two-way corridor: A → B_fwd → C → (C_rev?) → B_rev → (A_rev?) → A
          for (const e of entries) pushUniqueSeq(e.fwdId);
          const last = entries[entries.length - 1];
          if (last?.revId) pushUniqueSeq(last.revId);
          for (let i = entries.length - 2; i >= 1; i--) {
            pushUniqueSeq(entries[i].revId ?? entries[i].fwdId);
          }
          const first = entries[0];
          if (first?.revId) pushUniqueSeq(first.revId);
        } else {
          for (const e of entries) {
            if (!resolvedStopIds.includes(e.fwdId)) {
              resolvedStopIds.push(e.fwdId);
            }
          }
        }

        if (resolvedStopIds.length < 2) {
          rollbackCreated();
          return { ok: false, reason: 'Нужно минимум 2 разные станции для создания линии' };
        }

        const companyLines = Object.values(this.state.lines).filter(
          (l) => l.companyId === company.id
        );
        const code = this.nextLineCode(company.id, cmd.mode);
        const lineId = this.nextId('line');
        const color = LINE_PALETTE[companyLines.length % LINE_PALETTE.length];

        const finalIsLoop =
          (hasBidirectional && resolvedStopIds.length >= 3) ||
          (cmd.isLoop && resolvedStopIds.length >= 3);

        const line: TransitLineState = {
          id: lineId,
          companyId: company.id,
          mode: cmd.mode,
          code,
          name: cmd.name?.trim() || `${TRANSIT_MODE_LABELS[cmd.mode].name} ${code}`,
          color,
          stopIds: resolvedStopIds,
          isLoop: finalIsLoop,
          fareCents: DEFAULT_FARE_CENTS,
          headwayHoldEnabled: true,
          legs: [],
          returnLegs: [],
          totalLengthMeters: 0,
          utilization: 0.65,
          activeSinceSimSec: this.state.simTimeSec,
          issues: [],
          isBroken: false,
        };
        this.state.lines[lineId] = line;
        company.linePerformance[lineId] = createEmptyLinePerformance(lineId);
        this.recomputeLineGeometry(line);

        const rail =
          cmd.mode === 'tram'
            ? this.computeNewTramRailCost([...line.legs, ...line.returnLegs])
            : { costCents: 0, edgeIds: [] };
        const totalActualCostCents = pendingStopCostCents + rail.costCents;
        if (company.cashCents < totalActualCostCents) {
          rollbackCreated(lineId);
          return {
            ok: false,
            reason: `Недостаточно средств (нужно €${Math.round(totalActualCostCents / 100)})`,
          };
        }

        if (pendingStopCostCents > 0) {
          this.finance.recordTransaction(company, 'capexStop', pendingStopCostCents);
        }
        if (rail.costCents > 0) {
          this.finance.recordTransaction(company, 'capexStop', rail.costCents);
        }
        if (rail.edgeIds.length > 0) {
          this.markTramTrackEdges(rail.edgeIds);
        }

        assignDemandCellsToStops(this.state);
        this.router.invalidate();
        return { ok: true, createdId: lineId };
      }

      case 'APPEND_STOP_TO_LINE': {
        const line = this.state.lines[cmd.lineId];
        const stop = this.state.stops[cmd.stopId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        if (!stop) return { ok: false, reason: 'Остановка не найдена' };

        // Enforce distinct station types: trams use tram stations; buses/trolleybuses use bus stops
        if (line.mode === 'tram' && stop.stopKind !== 'tram') {
          return {
            ok: false,
            reason: 'Трамвайная линия подключается только к трамвайным станциям (жёлтым)',
          };
        }
        if (line.mode !== 'tram' && stop.stopKind === 'tram') {
          return {
            ok: false,
            reason: 'Автобусы и троллейбусы используют автобусные остановки (синие)',
          };
        }

        if (line.stopIds[line.stopIds.length - 1] === stop.id) {
          return { ok: false, reason: 'Эта остановка уже последняя на линии' };
        }
        if (line.stopIds.includes(stop.id)) {
          if (line.stopIds[0] === stop.id && line.stopIds.length >= 3) {
            const prevIsLoop = line.isLoop;
            line.isLoop = true;
            this.recomputeLineGeometry(line);
            if (line.mode === 'tram' && !line.isBroken) {
              const rail = this.computeNewTramRailCost([...line.legs, ...line.returnLegs]);
              if (rail.costCents > 0 && company.cashCents < rail.costCents) {
                line.isLoop = prevIsLoop;
                this.recomputeLineGeometry(line);
                return {
                  ok: false,
                  reason: `Нужно €${Math.round(rail.costCents / 100)} на укладку трамвайных рельсов`,
                };
              }
              if (rail.costCents > 0) {
                this.finance.recordTransaction(company, 'capexStop', rail.costCents);
              }
              this.markTramTrackEdges(rail.edgeIds);
            }
            this.router.invalidate();
            return { ok: true };
          }
          return { ok: false, reason: 'Остановка уже входит в эту линию' };
        }

        if (line.stopIds.length > 0) {
          const prevStop = this.state.stops[line.stopIds[line.stopIds.length - 1]];
          if (prevStop) {
            const lastLeg = line.legs[line.legs.length - 1];
            const startHeading = lastLeg
              ? getPolylineEndHeading(lastLeg.polyline) ?? prevStop.headingRad
              : prevStop.headingRad;
            const test = findShortestRoadPath(
              this.state.roadGraph,
              prevStop.roadNodeId,
              stop.roadNodeId,
              {
                startHeadingRad: startHeading,
                endHeadingRad: stop.headingRad,
                preferTramTracks: line.mode === 'tram',
              }
            );
            if (!test.found) {
              return { ok: false, reason: 'Нет дорожного проезда между остановками' };
            }
          }
        }

        const prevStopIds = [...line.stopIds];
        const prevIsLoop = line.isLoop;
        line.stopIds.push(stop.id);
        this.recomputeLineGeometry(line);

        if (line.mode === 'tram') {
          const rail = this.computeNewTramRailCost([...line.legs, ...line.returnLegs]);
          if (rail.costCents > 0 && company.cashCents < rail.costCents) {
            line.stopIds = prevStopIds;
            line.isLoop = prevIsLoop;
            this.recomputeLineGeometry(line);
            return {
              ok: false,
              reason: `Нужно €${Math.round(rail.costCents / 100)} на укладку трамвайных рельсов`,
            };
          }
          if (rail.costCents > 0) {
            this.finance.recordTransaction(company, 'capexStop', rail.costCents);
          }
          this.markTramTrackEdges(rail.edgeIds);
        }

        this.router.invalidate();
        return { ok: true };
      }

      case 'SET_LINE_STOPS': {
        const line = this.state.lines[cmd.lineId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        if (!Array.isArray(cmd.stopIds)) {
          return { ok: false, reason: 'Некорректный список остановок' };
        }
        const prevStopIds = [...line.stopIds];
        const prevIsLoop = line.isLoop;
        const cleanedIds = cmd.stopIds.filter((sid) => Boolean(this.state.stops[sid]));
        line.stopIds = cleanedIds;
        if (cmd.isLoop !== undefined) {
          line.isLoop = cmd.isLoop && cleanedIds.length >= 3;
        } else if (cleanedIds.length < 3) {
          line.isLoop = false;
        }
        this.recomputeLineGeometry(line);

        if (line.mode === 'tram' && !line.isBroken) {
          const rail = this.computeNewTramRailCost([...line.legs, ...line.returnLegs]);
          if (rail.costCents > 0 && company.cashCents < rail.costCents) {
            line.stopIds = prevStopIds;
            line.isLoop = prevIsLoop;
            this.recomputeLineGeometry(line);
            return {
              ok: false,
              reason: `Нужно €${Math.round(rail.costCents / 100)} на укладку трамвайных рельсов`,
            };
          }
          if (rail.costCents > 0) {
            this.finance.recordTransaction(company, 'capexStop', rail.costCents);
          }
          this.markTramTrackEdges(rail.edgeIds);
        }

        this.router.invalidate();
        this.pruneOrRerouteWaitingPassengers(undefined, undefined, line.id);
        return { ok: true };
      }

      case 'INSERT_STOP_INTO_LINE': {
        const line = this.state.lines[cmd.lineId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        const insertAt = Math.max(0, Math.min(line.stopIds.length, Math.round(cmd.insertIndex)));
        const expectedStopKind: StopKind = line.mode === 'tram' ? 'tram' : 'bus';
        const stopCost =
          expectedStopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS;

        let insertedStopId: string | null = null;
        let pendingStopCostCents = 0;
        const createdStopIds: string[] = [];

        if (cmd.existingStopId) {
          const ex = this.state.stops[cmd.existingStopId];
          if (!ex) return { ok: false, reason: 'Остановка не найдена' };
          insertedStopId = ex.id;
        } else if (cmd.roadDraft) {
          const draft = cmd.roadDraft;
          if (draft.existingStopId && this.state.stops[draft.existingStopId]) {
            insertedStopId = draft.existingStopId;
          } else {
            const proj = projectPointToRoadGraph(
              this.state.roadGraph,
              draft.cursorX ?? draft.snapX,
              draft.cursorY ?? draft.snapY,
              56,
              expectedStopKind === 'tram'
            );
            if (!proj) {
              return { ok: false, reason: 'Кликните ближе к дороге' };
            }
            if (!proj.isValidStopSpot) {
              return {
                ok: false,
                reason: proj.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
              };
            }

            // Check if player clicked right on top of an existing compatible stop
            const veryClose = Object.values(this.state.stops).find(
              (s) =>
                s.stopKind === expectedStopKind &&
                Math.hypot(s.curbX - proj.curbX, s.curbY - proj.curbY) < 16
            );
            if (veryClose) {
              insertedStopId = veryClose.id;
            } else {
              const pairNeeded = Boolean(draft.bidirectional && !proj.isOneWay);
              const totalStopCost = stopCost * (pairNeeded ? 2 : 1);
              if (company.cashCents < totalStopCost) {
                return {
                  ok: false,
                  reason: `Недостаточно средств (нужно €${Math.round(totalStopCost / 100)})`,
                };
              }

              let nodeId = proj.nearNodeId;
              if (!nodeId) {
                const splitId = splitRoadEdgeAtPoint(
                  this.state.roadGraph,
                  proj.edgeId,
                  proj.snapX,
                  proj.snapY,
                  proj.distAlongEdge
                );
                if (!splitId) {
                  return { ok: false, reason: 'Не удалось встроить остановку в сегмент дороги' };
                }
                nodeId = splitId;
                for (const existingLine of Object.values(this.state.lines)) {
                  if (existingLine.id === line.id) continue;
                  const usesSplit =
                    existingLine.legs.some((leg) => leg.edgeIds.includes(proj.edgeId)) ||
                    existingLine.returnLegs.some((leg) => leg.edgeIds.includes(proj.edgeId));
                  if (usesSplit) this.recomputeLineGeometry(existingLine);
                }
              }

              const node = this.state.roadGraph.nodes[nodeId];
              if (!node) return { ok: false, reason: 'Узел дороги не найден' };

              pendingStopCostCents += stopCost;
              const fwdId = this.nextId('stop');
              createdStopIds.push(fwdId);
              const stopCount = Object.keys(this.state.stops).length + 1;
              const baseName = draft.label || this.deriveStopName(node.id, stopCount);
              const tileKey = this.findTileKeyForPoint(node.x, node.y);

              this.state.stops[fwdId] = {
                id: fwdId,
                companyId: company.id,
                stopKind: expectedStopKind,
                roadNodeId: node.id,
                name: baseName,
                x: node.x,
                y: node.y,
                curbX: proj.curbX,
                curbY: proj.curbY,
                headingRad: proj.headingRad,
                tileKey,
                waiting: [],
                capacity: STOP_MAX_QUEUE,
                todayBoardings: 0,
                todayAlightings: 0,
                totalBoardings: 0,
                totalAbandoned: 0,
                lastDepartureByLine: {},
              };

              if (pairNeeded) {
                pendingStopCostCents += stopCost;
                const revId = this.nextId('stop');
                createdStopIds.push(revId);
                this.state.stops[fwdId].pairedStopId = revId;
                this.state.stops[revId] = {
                  id: revId,
                  companyId: company.id,
                  stopKind: expectedStopKind,
                  roadNodeId: node.id,
                  name: `${baseName} (обр.)`,
                  x: node.x,
                  y: node.y,
                  curbX: proj.oppositeCurbX,
                  curbY: proj.oppositeCurbY,
                  headingRad: proj.oppositeHeadingRad,
                  pairedStopId: fwdId,
                  tileKey,
                  waiting: [],
                  capacity: STOP_MAX_QUEUE,
                  todayBoardings: 0,
                  todayAlightings: 0,
                  totalBoardings: 0,
                  totalAbandoned: 0,
                  lastDepartureByLine: {},
                };
              }

              insertedStopId = fwdId;
            }
          }
        }

        if (!insertedStopId) {
          return { ok: false, reason: 'Не указана остановка для вставки' };
        }

        const prevStopIds = [...line.stopIds];
        const prevIsLoop = line.isLoop;
        const nextStops = [...line.stopIds];
        nextStops.splice(insertAt, 0, insertedStopId);
        line.stopIds = nextStops;
        this.recomputeLineGeometry(line);

        const rail =
          line.mode === 'tram' && !line.isBroken
            ? this.computeNewTramRailCost([...line.legs, ...line.returnLegs])
            : { costCents: 0, edgeIds: [] };
        const totalCostCents = pendingStopCostCents + rail.costCents;
        if (totalCostCents > 0 && company.cashCents < totalCostCents) {
          line.stopIds = prevStopIds;
          line.isLoop = prevIsLoop;
          for (const sid of createdStopIds) {
            delete this.state.stops[sid];
          }
          this.recomputeLineGeometry(line);
          return {
            ok: false,
            reason: `Недостаточно средств (нужно €${Math.round(totalCostCents / 100)})`,
          };
        }

        if (pendingStopCostCents > 0) {
          this.finance.recordTransaction(company, 'capexStop', pendingStopCostCents);
        }
        if (rail.costCents > 0) {
          this.finance.recordTransaction(company, 'capexStop', rail.costCents);
        }
        if (rail.edgeIds.length > 0) {
          this.markTramTrackEdges(rail.edgeIds);
        }
        if (createdStopIds.length > 0) {
          assignDemandCellsToStops(this.state);
        }

        this.router.invalidate();
        return { ok: true, createdId: insertedStopId };
      }

      case 'TOGGLE_LINE_LOOP': {
        const line = this.state.lines[cmd.lineId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        if (line.stopIds.length < 3 && !line.isLoop) {
          return { ok: false, reason: 'Для кольца нужно минимум 3 остановки' };
        }
        const prevIsLoop = line.isLoop;
        line.isLoop = !line.isLoop;
        this.recomputeLineGeometry(line);
        if (line.mode === 'tram' && !line.isBroken) {
          const rail = this.computeNewTramRailCost([...line.legs, ...line.returnLegs]);
          if (rail.costCents > 0 && company.cashCents < rail.costCents) {
            line.isLoop = prevIsLoop;
            this.recomputeLineGeometry(line);
            return {
              ok: false,
              reason: `Нужно €${Math.round(rail.costCents / 100)} на укладку трамвайных рельсов`,
            };
          }
          if (rail.costCents > 0) {
            this.finance.recordTransaction(company, 'capexStop', rail.costCents);
          }
          this.markTramTrackEdges(rail.edgeIds);
        }
        this.router.invalidate();
        this.pruneOrRerouteWaitingPassengers(undefined, undefined, line.id);
        return { ok: true };
      }

      case 'SET_LINE_FARE': {
        const line = this.state.lines[cmd.lineId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        if (typeof cmd.fareCents !== 'number' || !Number.isFinite(cmd.fareCents)) {
          return { ok: false, reason: 'Некорректная цена билета' };
        }
        line.fareCents = Math.max(
          MIN_FARE_CENTS,
          Math.min(MAX_FARE_CENTS, Math.round(cmd.fareCents))
        );
        this.router.invalidate();
        return { ok: true };
      }

      case 'SET_ALL_FARES': {
        if (typeof cmd.fareCents !== 'number' || !Number.isFinite(cmd.fareCents)) {
          return { ok: false, reason: 'Некорректная цена билета' };
        }
        const clamped = Math.max(
          MIN_FARE_CENTS,
          Math.min(MAX_FARE_CENTS, Math.round(cmd.fareCents))
        );
        for (const line of Object.values(this.state.lines)) {
          if (line.companyId === company.id) {
            line.fareCents = clamped;
          }
        }
        this.router.invalidate();
        return { ok: true };
      }

      case 'TOGGLE_HEADWAY_HOLD': {
        const line = this.state.lines[cmd.lineId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        line.headwayHoldEnabled = !line.headwayHoldEnabled;
        return { ok: true };
      }

      case 'DELETE_LINE': {
        const line = this.state.lines[cmd.lineId];
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Линия не найдена' };
        }
        for (const bus of Object.values(this.state.buses)) {
          if (bus.lineId === line.id) {
            const refund = Math.round(BUS_MODELS[bus.modelId].purchaseCostCents * 0.65);
            this.finance.recordTransaction(company, 'busSale', refund);
            delete this.state.buses[bus.id];
          }
        }
        delete this.state.lines[cmd.lineId];
        delete company.linePerformance[cmd.lineId];
        this.router.invalidate();
        this.pruneOrRerouteWaitingPassengers(cmd.lineId, undefined);
        return { ok: true };
      }

      case 'BUY_BUS': {
        const spec = BUS_MODELS[cmd.modelId];
        const line = this.state.lines[cmd.lineId];
        if (!spec) return { ok: false, reason: 'Неизвестная модель транспорта' };
        if (!line || line.companyId !== company.id) {
          return { ok: false, reason: 'Выберите линию для выпуска транспорта' };
        }
        if (spec.mode !== line.mode) {
          const lineModeLabel = TRANSIT_MODE_LABELS[line.mode].name.toLowerCase();
          return {
            ok: false,
            reason: `На линию ${line.code} (${lineModeLabel}) нельзя выпустить другой вид транспорта`,
          };
        }
        if (line.legs.length === 0) {
          return { ok: false, reason: 'На линии должно быть минимум 2 остановки' };
        }
        if (company.starRating < spec.unlockStars) {
          return {
            ok: false,
            reason: `Модель открывается на уровне ${spec.unlockStars}★`,
          };
        }
        if (company.cashCents < spec.purchaseCostCents) {
          return { ok: false, reason: 'Недостаточно средств на покупку транспорта' };
        }

        this.finance.recordTransaction(company, 'capexBus', spec.purchaseCostCents);

        const existingOnLine = Object.values(this.state.buses).filter(
          (b) => b.lineId === line.id
        ).length;
        const startLegIdx = existingOnLine % line.legs.length;
        const startLeg = line.legs[startLegIdx];
        const startDist = Math.min(
          startLeg.lengthMeters * 0.35,
          (existingOnLine * 40) % startLeg.lengthMeters
        );
        const pose = samplePolyline(startLeg.polyline, startDist);

        const busId = this.nextId('bus');
        this.state.buses[busId] = {
          id: busId,
          companyId: company.id,
          modelId: cmd.modelId,
          lineId: line.id,
          direction: 1,
          legIndex: startLegIdx,
          distanceOnLeg: startDist,
          x: pose.x,
          y: pose.y,
          angle: pose.angle,
          speedMps: 0,
          dwellRemainingSec: startDist > 0 ? 0 : 1.5,
          holdingForHeadway: false,
          passengers: [],
          odometerMeters: 0,
          occupancySamples: 0,
          occupancySum: 0,
          todayRevenueCents: 0,
          todayFuelCents: 0,
          todayUpkeepCents: 0,
          todayBoardings: 0,
        };
        this.router.invalidate();
        return { ok: true, createdId: busId };
      }

      case 'ASSIGN_BUS': {
        const bus = this.state.buses[cmd.busId];
        const line = this.state.lines[cmd.lineId];
        if (!bus || bus.companyId !== company.id) {
          return { ok: false, reason: 'Транспорт не найден' };
        }
        if (!line || line.companyId !== company.id || line.legs.length === 0) {
          return { ok: false, reason: 'Целевая линия не готова' };
        }
        const spec = BUS_MODELS[bus.modelId];
        if (spec.mode !== line.mode) {
          return { ok: false, reason: 'Тип транспорта не совпадает с типом линии' };
        }
        bus.lineId = line.id;
        bus.direction = 1;
        bus.legIndex = 0;
        bus.distanceOnLeg = 0;
        bus.passengers = [];
        const pose = samplePolyline(line.legs[0].polyline, 0);
        bus.x = pose.x;
        bus.y = pose.y;
        bus.angle = pose.angle;
        this.router.invalidate();
        return { ok: true };
      }

      case 'SELL_BUS': {
        const bus = this.state.buses[cmd.busId];
        if (!bus || bus.companyId !== company.id) {
          return { ok: false, reason: 'Транспорт не найден' };
        }
        const refund = Math.round(BUS_MODELS[bus.modelId].purchaseCostCents * 0.65);
        this.finance.recordTransaction(company, 'busSale', refund);
        delete this.state.buses[cmd.busId];
        this.router.invalidate();
        return { ok: true };
      }

      case 'UNLOCK_TILE': {
        if (this.state.tiles[cmd.tileKey]) {
          return { ok: false, reason: 'Этот сектор уже открыт' };
        }
        if (this.pendingTileUnlocks.has(cmd.tileKey)) {
          return { ok: false, reason: 'Этот сектор уже загружается' };
        }
        const neighbors = this.getUnlockableNeighbors(company.id);
        const target = neighbors.find((n) => n.tileKey === cmd.tileKey);
        if (!target) {
          return { ok: false, reason: 'Можно открывать только соседние сектора' };
        }
        if (company.cashCents < target.costCents) {
          return { ok: false, reason: 'Недостаточно средств для открытия сектора' };
        }
        this.pendingTileUnlocks.set(cmd.tileKey, {
          companyId: company.id,
          costCents: target.costCents,
        });
        this.finance.recordTransaction(company, 'capexTile', target.costCents);
        return { ok: true, tileKeyToLoad: cmd.tileKey };
      }

      case 'TAKE_LOAN': {
        return takeCompanyLoan(company, cmd.tierId, this.state.day, () => this.nextId('loan'));
      }

      case 'REPAY_LOAN': {
        return repayCompanyLoanEarly(company, cmd.loanId, this.finance);
      }

      default:
        return { ok: false, reason: 'Неизвестная команда' };
    }
  }

  /**
   * Advances the simulation with a fixed-timestep accumulator.
   */
  advanceRealTime(dtRealSec: number): void {
    if (this.state.speed === 0) return;
    const clamped = Math.min(0.25, Math.max(0, dtRealSec));
    this.accumulator += clamped * this.state.speed;

    let steps = 0;
    while (this.accumulator >= FIXED_DT_REAL_SEC && steps < 30) {
      this.accumulator -= FIXED_DT_REAL_SEC;
      this.stepFixed(FIXED_DT_REAL_SEC * SIM_SECONDS_PER_REAL_SEC);
      steps++;
    }
  }

  private stepFixed(dtSimSec: number): void {
    const prevDayIndex = Math.floor(this.state.simTimeSec / 86400);
    this.state.simTimeSec += dtSimSec;
    const nextDayIndex = Math.floor(this.state.simTimeSec / 86400);

    updateLineDemandRampUp(this.state, dtSimSec);
    this.finance.applyContinuousUpkeep(this.state, dtSimSec);

    stepCityEvents(
      this.state,
      dtSimSec,
      this.rng,
      () => this.nextId('ev'),
      this.emitVisualEvent
    );

    stepPassengers(
      this.state,
      dtSimSec,
      this.router,
      this.finance,
      this.rng,
      () => this.nextId('pax')
    );

    stepBuses(
      this.state,
      dtSimSec,
      this.router,
      this.finance,
      () => this.nextId('bus_ev'),
      this.emitVisualEvent
    );

    if (nextDayIndex > prevDayIndex) {
      this.state.day += 1;
      for (const company of Object.values(this.state.companies)) {
        processDailyLoanPayments(company, this.finance);
        this.finance.rolloverDay(company, this.state.day);
      }
      for (const bus of Object.values(this.state.buses)) {
        bus.todayRevenueCents = 0;
        bus.todayFuelCents = 0;
        bus.todayUpkeepCents = 0;
        bus.todayBoardings = 0;
      }
      for (const stop of Object.values(this.state.stops)) {
        stop.todayBoardings = 0;
        stop.todayAlightings = 0;
      }
      for (const line of Object.values(this.state.lines)) {
        for (const leg of line.legs) leg.todayRidersCarried = 0;
        for (const leg of line.returnLegs) leg.todayRidersCarried = 0;
      }
    }

    this.surplusTickAccum += dtSimSec;
    if (this.surplusTickAccum >= 30) {
      this.surplusTickAccum = 0;
      for (const company of Object.values(this.state.companies)) {
        this.finance.updateRollingSurplus(this.state, company);
        const { newlyCompleted } = evaluateCompanyMilestones(this.state, company);
        for (const m of newlyCompleted) {
          this.emitVisualEvent({
            id: this.nextId('ms'),
            kind: 'milestone',
            companyId: company.id,
            text: `Достижение: ${m.title} (+1★)`,
            color: '#10b981',
          });
        }
      }
    }

    this.state.rngState = this.rng.getState();
  }

  getUnlockableNeighbors(companyId: string): UnlockableNeighborTile[] {
    const company = this.state.companies[companyId];
    const unlockedCount = Object.keys(this.state.tiles).length;
    const candidateMap = new Map<TileKey, UnlockableNeighborTile>();

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    for (const tile of Object.values(this.state.tiles)) {
      for (const [dx, dy] of dirs) {
        const nId = {
          z: tile.tileId.z,
          x: tile.tileId.x + dx,
          y: tile.tileId.y + dy,
        };
        const nKey = makeTileKey(nId);
        if (this.state.tiles[nKey] || candidateMap.has(nKey)) continue;

        if (
          Math.abs(nId.x - this.state.city.centerTile.x) > 2 ||
          Math.abs(nId.y - this.state.city.centerTile.y) > 2
        ) {
          continue;
        }

        const boundsMeters = tileToLocalBounds(
          nId,
          this.state.city.originLat,
          this.state.city.originLon
        );
        const costCents = computeTileUnlockCostCents(
          company ? company.unlockedTileKeys.length : unlockedCount,
          nKey
        );
        candidateMap.set(nKey, {
          tileKey: nKey,
          tileId: nId,
          costCents,
          boundsMeters,
        });
      }
    }

    return Array.from(candidateMap.values());
  }

  private getBusRoadLayer(bus: BusState, line: TransitLineState | undefined): number {
    if (!line) return 0;
    const activeLegs =
      bus.direction === 1 || line.isLoop || line.returnLegs.length === 0
        ? line.legs
        : line.returnLegs;
    const leg = activeLegs[bus.legIndex] ?? activeLegs[0];
    if (!leg || leg.edgeIds.length === 0) return 0;
    let accum = 0;
    let lastLayer = 0;
    for (const eid of leg.edgeIds) {
      const edge = this.state.roadGraph.edges[eid];
      if (!edge) continue;
      lastLayer = edge.layer;
      accum += edge.lengthMeters;
      if (bus.distanceOnLeg <= accum + 0.5) {
        return edge.layer;
      }
    }
    return lastLayer;
  }

  getLiveBusPoses(): LiveBusPose[] {
    const poses: LiveBusPose[] = [];
    for (const bus of Object.values(this.state.buses)) {
      const line = this.state.lines[bus.lineId];
      const spec = BUS_MODELS[bus.modelId];
      const layer = this.getBusRoadLayer(bus, line);
      poses.push({
        id: bus.id,
        companyId: bus.companyId,
        modelId: bus.modelId,
        mode: spec.mode,
        lineId: bus.lineId,
        lineCode: line?.code ?? '—',
        lineColor: line?.color ?? '#38bdf8',
        x: bus.x,
        y: bus.y,
        angle: bus.angle,
        occupancy: bus.passengers.length,
        capacity: spec.capacity,
        dwelling: bus.dwellRemainingSec > 0,
        holding: bus.holdingForHeadway,
        layer: layer !== 0 ? layer : undefined,
      });
    }
    return poses;
  }

  /**
   * Produces a compact runtime analytics sync packet for multiplayer mirror engines so
   * detailed Line/Stop analytics & map overlays match the authoritative server.
   */
  getLiveRuntimeSync(): LiveRuntimeSyncPayload {
    const legRiders: LiveRuntimeSyncPayload['legRiders'] = {};
    for (const line of Object.values(this.state.lines)) {
      legRiders[line.id] = {
        outbound: line.legs.map((l) => l.todayRidersCarried ?? 0),
        return: line.returnLegs.map((l) => l.todayRidersCarried ?? 0),
      };
    }

    const stopWaiting: LiveRuntimeSyncPayload['stopWaiting'] = {};
    for (const stop of Object.values(this.state.stops)) {
      if (stop.waiting.length === 0) continue;
      const grouped = new Map<string, { destId: string; lineId: string; count: number }>();
      for (const pax of stop.waiting) {
        const k = `${pax.destinationStopId}|${pax.nextLineId}`;
        const prev = grouped.get(k);
        if (prev) prev.count += 1;
        else grouped.set(k, { destId: pax.destinationStopId, lineId: pax.nextLineId, count: 1 });
      }
      stopWaiting[stop.id] = Array.from(grouped.values());
    }

    return {
      simTimeSec: this.state.simTimeSec,
      legRiders,
      stopWaiting,
    };
  }

  /**
   * Hydrates a read-only client mirror engine with live server tick counters without triggering simulation.
   */
  applyLiveRuntimeSync(
    snapshot: GameHudSnapshot,
    busPoses: LiveBusPose[],
    liveRuntime?: LiveRuntimeSyncPayload
  ): void {
    this.state.day = snapshot.day;
    this.state.speed = snapshot.speed;
    this.state.activeEvents = snapshot.activeEvents.map((e) => ({ ...e }));

    const myCompany = this.state.companies[snapshot.companyId];
    if (myCompany) {
      myCompany.cashCents = snapshot.cashCents;
      myCompany.operatingSurplusCents = snapshot.operatingSurplusCents;
      myCompany.operatingPerHourCents = snapshot.operatingPerHourCents;
      myCompany.satisfaction = snapshot.satisfaction;
      myCompany.starRating = snapshot.starRating;
      myCompany.totalPassengersCarried = snapshot.totalPassengersCarried;
      myCompany.todayLedger = { ...snapshot.todayLedger };
      myCompany.ledgerHistory = snapshot.ledgerHistory.map((d) => ({ ...d }));
    }

    for (const sHud of snapshot.stops) {
      const st = this.state.stops[sHud.id];
      if (!st) continue;
      st.todayBoardings = sHud.todayBoardings;
      st.todayAlightings = sHud.todayAlightings;
      st.totalBoardings = sHud.totalBoardings;
      st.totalAbandoned = sHud.totalAbandoned;
    }

    for (const lHud of snapshot.lines) {
      const line = this.state.lines[lHud.id];
      if (!line) continue;
      line.utilization = lHud.utilization;
      line.fareCents = lHud.fareCents;
      line.isBroken = lHud.isBroken;
      const owner = this.state.companies[line.companyId];
      if (owner) {
        owner.linePerformance[line.id] = { ...lHud.performance };
      }
    }

    const poseById = new Map<string, LiveBusPose>();
    for (const p of busPoses) poseById.set(p.id, p);

    for (const bHud of snapshot.buses) {
      const bus = this.state.buses[bHud.id];
      if (!bus) continue;
      bus.odometerMeters = bHud.odometerKm * 1000;
      bus.todayRevenueCents = bHud.todayRevenueCents;
      bus.todayBoardings = bHud.todayBoardings;
      const p = poseById.get(bHud.id);
      if (p) {
        bus.x = p.x;
        bus.y = p.y;
        bus.angle = p.angle;
      }
    }

    if (liveRuntime) {
      this.state.simTimeSec = liveRuntime.simTimeSec;
      for (const [lineId, counts] of Object.entries(liveRuntime.legRiders)) {
        const line = this.state.lines[lineId];
        if (!line) continue;
        for (let i = 0; i < line.legs.length; i++) {
          line.legs[i].todayRidersCarried = counts.outbound[i] ?? 0;
        }
        for (let i = 0; i < line.returnLegs.length; i++) {
          line.returnLegs[i].todayRidersCarried = counts.return[i] ?? 0;
        }
      }

      for (const stop of Object.values(this.state.stops)) {
        const groups = liveRuntime.stopWaiting[stop.id];
        if (!groups || groups.length === 0) {
          stop.waiting = [];
          continue;
        }
        const rebuilt: StopPassenger[] = [];
        for (const g of groups) {
          const line = this.state.lines[g.lineId];
          const fare = line?.fareCents ?? DEFAULT_FARE_CENTS;
          for (let i = 0; i < g.count; i++) {
            rebuilt.push({
              id: `m_${stop.id}_${g.destId}_${i}`,
              originStopId: stop.id,
              destinationStopId: g.destId,
              nextLineId: g.lineId,
              nextAlighStopId: g.destId,
              waitTimeSec: 0,
              maxPatienceSec: 1800,
              fareCents: fare,
              isTransfer: false,
            });
          }
        }
        stop.waiting = rebuilt;
      }
    }
  }

  getHudSnapshot(companyId = 'player-1'): GameHudSnapshot {
    const company = this.state.companies[companyId] ?? Object.values(this.state.companies)[0];
    const tiles = Object.values(this.state.tiles);
    let buildingCount = 0;
    let mvtCount = 0;
    for (const t of tiles) {
      buildingCount += t.buildings.length;
      if (t.source === 'mvt') mvtCount++;
    }

    const totalSec = Math.floor(((this.state.simTimeSec % 86400) + 86400) % 86400);
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const demandCurve = getTimeOfDayDemandMultiplier(this.state.simTimeSec);

    const servedByStop = new Map<string, string[]>();
    for (const line of Object.values(this.state.lines)) {
      for (const sid of line.stopIds) {
        const arr = servedByStop.get(sid) ?? [];
        arr.push(line.code);
        servedByStop.set(sid, arr);
      }
    }

    let totalWaiting = 0;
    const stops = Object.values(this.state.stops).map((st) => {
      totalWaiting += st.waiting.length;
      const catchment = this.getCachedStopCatchment(st);
      const owner = this.state.companies[st.companyId];
      return {
        id: st.id,
        companyId: st.companyId,
        ownerCompanyName: owner?.name,
        ownerCompanyColor: owner?.color,
        stopKind: st.stopKind,
        roadNodeId: st.roadNodeId,
        name: st.name,
        x: st.x,
        y: st.y,
        curbX: st.curbX,
        curbY: st.curbY,
        headingRad: st.headingRad,
        pairedStopId: st.pairedStopId,
        tileKey: st.tileKey,
        waitingCount: st.waiting.length,
        capacity: st.capacity,
        todayBoardings: st.todayBoardings,
        todayAlightings: st.todayAlightings,
        totalBoardings: st.totalBoardings,
        totalAbandoned: st.totalAbandoned,
        servedLineCodes: servedByStop.get(st.id) ?? [],
        estimatedResidents: catchment.estimatedResidents,
        estimatedJobs: catchment.estimatedJobs,
        poiCount: catchment.poiCount,
      };
    });

    const busCountByLine = new Map<string, number>();
    const buses = Object.values(this.state.buses).map((b) => {
      busCountByLine.set(b.lineId, (busCountByLine.get(b.lineId) ?? 0) + 1);
      const line = this.state.lines[b.lineId];
      const spec = BUS_MODELS[b.modelId];
      const activeLegs =
        line && (b.direction === 1 || line.isLoop || line.returnLegs.length === 0)
          ? line.legs
          : line?.returnLegs ?? [];
      const curLeg = activeLegs[b.legIndex] ?? activeLegs[0];
      const nextStop = curLeg ? this.state.stops[curLeg.toStopId] : undefined;
      return {
        id: b.id,
        companyId: b.companyId,
        modelId: b.modelId,
        mode: spec.mode,
        lineId: b.lineId,
        lineCode: line?.code ?? '—',
        lineColor: line?.color ?? '#38bdf8',
        occupancy: b.passengers.length,
        capacity: spec.capacity,
        holdingForHeadway: b.holdingForHeadway,
        dwelling: b.dwellRemainingSec > 0,
        speedKmh: Math.round(b.speedMps * 3.6),
        nextStopName: nextStop?.name ?? '—',
        odometerKm: Math.round(b.odometerMeters / 100) / 10,
        avgOccupancyPct:
          b.occupancySamples > 0 ? Math.round(b.occupancySum / b.occupancySamples) : 0,
        todayRevenueCents: Math.round(b.todayRevenueCents),
        todayCostCents: Math.round(b.todayUpkeepCents) + Math.round(b.todayFuelCents),
        todayBoardings: b.todayBoardings,
      };
    });

    const lines = Object.values(this.state.lines).map((l) => {
      const owner = this.state.companies[l.companyId];
      const perf = owner?.linePerformance[l.id] ?? createEmptyLinePerformance(l.id);
      return {
        id: l.id,
        companyId: l.companyId,
        ownerCompanyName: owner?.name,
        ownerCompanyColor: owner?.color,
        mode: l.mode,
        code: l.code,
        name: l.name,
        color: l.color,
        stopIds: [...l.stopIds],
        isLoop: l.isLoop,
        fareCents: l.fareCents,
        headwayHoldEnabled: l.headwayHoldEnabled,
        busCount: busCountByLine.get(l.id) ?? 0,
        totalLengthMeters: Math.round(l.totalLengthMeters),
        utilization: l.utilization,
        performance: {
          ...perf,
          headwayMin: Math.round(perf.headwayMin * 10) / 10,
        },
        issues: l.issues.map((iss) => ({ ...iss })),
        isBroken: l.isBroken,
      };
    });

    const competitors: CompetitorHudInfo[] = Object.values(this.state.companies)
      .map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        cashCents: c.cashCents,
        operatingSurplusCents: c.operatingSurplusCents,
        starRating: c.starRating,
        satisfaction: Math.round(c.satisfaction),
        totalPassengersCarried: c.totalPassengersCarried,
        lineCount: Object.values(this.state.lines).filter((l) => l.companyId === c.id).length,
        busCount: Object.values(this.state.buses).filter((b) => b.companyId === c.id).length,
        stopCount: Object.values(this.state.stops).filter((s) => s.companyId === c.id).length,
      }))
      .sort(
        (a, b) =>
          b.totalPassengersCarried - a.totalPassengersCarried || b.cashCents - a.cashCents
      );

    const { milestones } = evaluateCompanyMilestones(this.state, company, false);
    const unlockableNeighbors = this.getUnlockableNeighbors(company.id);

    return {
      cityName: this.state.city.name,
      district: this.state.city.district,
      tileCount: tiles.length,
      buildingCount,
      sourceLabel: mvtCount > 0 ? 'MVT OSM' : 'Генерация',
      day: this.state.day,
      timeOfDayLabel: `${hh}:${mm}`,
      demandMultiplier: Math.round(demandCurve.total * 100) / 100,
      speed: this.state.speed,
      companyId: company.id,
      companyName: company.name,
      companyColor: company.color,
      cashCents: company.cashCents,
      operatingSurplusCents: company.operatingSurplusCents,
      operatingPerHourCents: company.operatingPerHourCents,
      satisfaction: Math.round(company.satisfaction),
      starRating: company.starRating,
      totalPassengersCarried: company.totalPassengersCarried,
      totalWaiting,
      stops,
      lines,
      buses,
      competitors,
      loans: company.loans.map((l) => ({ ...l })),
      todayLedger: { ...company.todayLedger },
      ledgerHistory: company.ledgerHistory.map((d) => ({ ...d })),
      milestones,
      activeEvents: this.state.activeEvents.map((e) => ({ ...e })),
      unlockableNeighbors,
      unlockedTileKeys: [...company.unlockedTileKeys],
      nextTileBaseCostCents: computeTileUnlockCostCents(
        company.unlockedTileKeys.length,
        'preview',
        1.0
      ),
    };
  }

  serialize(): SerializedSaveData {
    const companies: SerializedSaveData['companies'] = {};
    for (const [cid, c] of Object.entries(this.state.companies)) {
      const linePerformance: Record<string, ReturnType<typeof createEmptyLinePerformance>> = {};
      for (const [lid, perf] of Object.entries(c.linePerformance)) {
        linePerformance[lid] = { ...perf };
      }
      companies[cid] = {
        id: c.id,
        name: c.name,
        color: c.color,
        cashCents: c.cashCents,
        unlockedTileKeys: [...c.unlockedTileKeys],
        loans: c.loans.map((l) => ({ ...l })),
        ledgerHistory: c.ledgerHistory.map((d) => ({ ...d })),
        todayLedger: { ...c.todayLedger },
        completedMilestones: [...c.completedMilestones],
        starRating: c.starRating,
        satisfaction: c.satisfaction,
        totalPassengersCarried: c.totalPassengersCarried,
        totalPassengersAbandoned: c.totalPassengersAbandoned,
        operatingSurplusCents: c.operatingSurplusCents,
        operatingPerHourCents: c.operatingPerHourCents,
        linePerformance,
      };
    }

    return {
      version: 2,
      savedAtIso: new Date().toISOString(),
      activeCompanyId: this.activeCompanyId,
      city: { ...this.state.city },
      simTimeSec: this.state.simTimeSec,
      day: this.state.day,
      rngState: this.rng.getState(),
      nextSeq: this.state.nextSeq,
      unlockedTileKeys: Object.keys(this.state.tiles) as TileKey[],
      companies,
      stops: Object.values(this.state.stops).map((s) => ({
        id: s.id,
        companyId: s.companyId,
        stopKind: s.stopKind,
        roadNodeId: s.roadNodeId,
        name: s.name,
        x: s.x,
        y: s.y,
        tileKey: s.tileKey,
        curbX: s.curbX,
        curbY: s.curbY,
        headingRad: s.headingRad,
        pairedStopId: s.pairedStopId,
        todayBoardings: s.todayBoardings,
        todayAlightings: s.todayAlightings,
        totalBoardings: s.totalBoardings,
        totalAbandoned: s.totalAbandoned,
      })),
      lines: Object.values(this.state.lines).map((l) => ({
        id: l.id,
        companyId: l.companyId,
        mode: l.mode,
        code: l.code,
        name: l.name,
        color: l.color,
        stopIds: [...l.stopIds],
        isLoop: l.isLoop,
        fareCents: l.fareCents,
        headwayHoldEnabled: l.headwayHoldEnabled,
        utilization: l.utilization,
        activeSinceSimSec: l.activeSinceSimSec,
      })),
      buses: Object.values(this.state.buses).map((b) => ({
        id: b.id,
        companyId: b.companyId,
        modelId: b.modelId,
        lineId: b.lineId,
        odometerMeters: b.odometerMeters,
        direction: b.direction,
        legIndex: b.legIndex,
        distanceOnLeg: b.distanceOnLeg,
        todayRevenueCents: b.todayRevenueCents,
        todayFuelCents: b.todayFuelCents,
        todayUpkeepCents: b.todayUpkeepCents,
        todayBoardings: b.todayBoardings,
      })),
    };
  }

  loadSerialized(save: SerializedSaveData, loadedTiles: NormalizedTileData[]): void {
    this.finance.reset();
    this.pendingTileUnlocks.clear();
    const tileMap: Record<TileKey, NormalizedTileData> = {};
    for (const t of loadedTiles) {
      tileMap[t.tileKey] = t;
    }

    const roadGraph = buildStitchedRoadGraph(loadedTiles);
    const demandCells = buildDemandCells(loadedTiles);
    this.rng.setState(save.rngState);

    const companies: Record<string, CompanyState> = {};
    for (const [cid, c] of Object.entries(save.companies)) {
      const restoredPerf: CompanyState['linePerformance'] = {};
      if (c.linePerformance) {
        for (const [lid, perf] of Object.entries(c.linePerformance)) {
          restoredPerf[lid] = { ...perf };
        }
      }
      companies[cid] = {
        ...c,
        linePerformance: restoredPerf,
      };
    }

    const stops: Record<string, StopState> = {};
    for (const st of save.stops) {
      const stopKind: StopKind = st.stopKind ?? 'bus';
      let node = roadGraph.nodes[st.roadNodeId];
      if (!node && st.x !== undefined && st.y !== undefined) {
        // Re-snap strictly by geometric proximity (preferTram = false) so tram stops never shift onto a parallel street
        const proj = projectPointToRoadGraph(
          roadGraph,
          st.x,
          st.y,
          60,
          false
        );
        if (proj) {
          const nid =
            proj.nearNodeId ??
            splitRoadEdgeAtPoint(roadGraph, proj.edgeId, proj.snapX, proj.snapY, proj.distAlongEdge);
          if (nid) node = roadGraph.nodes[nid];
        }
      }
      if (!node) continue;
      const placement = computeNodeLanePlacement(roadGraph, node.id, st.curbX, st.curbY);
      stops[st.id] = {
        id: st.id,
        companyId: st.companyId,
        stopKind,
        roadNodeId: node.id,
        name: st.name,
        x: node.x,
        y: node.y,
        curbX: st.curbX ?? placement.curbX,
        curbY: st.curbY ?? placement.curbY,
        headingRad: st.headingRad ?? placement.headingRad,
        pairedStopId: st.pairedStopId,
        tileKey: st.tileKey,
        waiting: [],
        capacity: STOP_MAX_QUEUE,
        todayBoardings: st.todayBoardings ?? 0,
        todayAlightings: st.todayAlightings ?? 0,
        totalBoardings: st.totalBoardings,
        totalAbandoned: st.totalAbandoned,
        lastDepartureByLine: {},
      };
    }

    this.state = {
      city: save.city,
      simTimeSec: save.simTimeSec,
      day: save.day,
      speed: 1,
      allowInterCompanyTransfers: true,
      tiles: tileMap,
      roadGraph,
      demandCells,
      stops,
      lines: {},
      buses: {},
      companies,
      activeEvents: [],
      reservoirs: {},
      rngState: save.rngState,
      nextSeq: save.nextSeq,
    };

    this.stopCatchmentCache.clear();
    for (const l of save.lines) {
      const validStops = l.stopIds.filter((sid) => Boolean(this.state.stops[sid]));
      const line: TransitLineState = {
        ...l,
        mode: l.mode ?? 'bus',
        stopIds: validStops,
        legs: [],
        returnLegs: [],
        totalLengthMeters: 0,
        issues: [],
        isBroken: false,
      };
      this.recomputeLineGeometry(line);
      if (line.mode === 'tram') {
        for (const leg of [...line.legs, ...line.returnLegs]) {
          for (const eid of leg.edgeIds) {
            const e = this.state.roadGraph.edges[eid];
            if (e) e.tramTrack = true;
          }
        }
      }
      this.state.lines[l.id] = line;
      const comp = this.state.companies[l.companyId];
      if (comp && !comp.linePerformance[l.id]) {
        comp.linePerformance[l.id] = createEmptyLinePerformance(l.id);
      }
    }

    const legacySpreadIdxByLine = new Map<string, number>();
    for (const b of save.buses) {
      const line = this.state.lines[b.lineId];
      if (!line) continue;

      let direction: 1 | -1 = b.direction === -1 && !line.isLoop && line.returnLegs.length > 0 ? -1 : 1;
      const activeLegs =
        direction === 1 || line.isLoop || line.returnLegs.length === 0
          ? line.legs
          : line.returnLegs;

      let legIndex = 0;
      let distanceOnLeg = 0;
      let pose: { x: number; y: number; angle: number };

      if (activeLegs.length > 0) {
        if (b.legIndex !== undefined && Number.isFinite(b.legIndex)) {
          legIndex = Math.max(0, Math.min(activeLegs.length - 1, Math.floor(b.legIndex)));
          const leg = activeLegs[legIndex];
          distanceOnLeg =
            b.distanceOnLeg !== undefined && Number.isFinite(b.distanceOnLeg)
              ? Math.max(0, Math.min(leg.lengthMeters, b.distanceOnLeg))
              : 0;
          pose = samplePolyline(leg.polyline, distanceOnLeg);
        } else {
          // Legacy save without bus positions: spread fleet evenly across legs instead of bunching at stop 0
          const seq = legacySpreadIdxByLine.get(line.id) ?? 0;
          legacySpreadIdxByLine.set(line.id, seq + 1);
          legIndex = seq % activeLegs.length;
          const leg = activeLegs[legIndex];
          distanceOnLeg = Math.min(leg.lengthMeters * 0.4, (seq * 45) % Math.max(1, leg.lengthMeters));
          pose = samplePolyline(leg.polyline, distanceOnLeg);
        }
      } else {
        direction = 1;
        const firstStop = line.stopIds[0] ? this.state.stops[line.stopIds[0]] : undefined;
        pose = firstStop
          ? { x: firstStop.x, y: firstStop.y, angle: firstStop.headingRad }
          : { x: 0, y: 0, angle: 0 };
      }

      this.state.buses[b.id] = {
        id: b.id,
        companyId: b.companyId,
        modelId: b.modelId,
        lineId: b.lineId,
        direction,
        legIndex,
        distanceOnLeg,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        speedMps: 0,
        dwellRemainingSec: activeLegs.length > 0 && distanceOnLeg === 0 ? 1 : 0,
        holdingForHeadway: false,
        passengers: [],
        odometerMeters: b.odometerMeters,
        occupancySamples: 0,
        occupancySum: 0,
        todayRevenueCents: b.todayRevenueCents ?? 0,
        todayFuelCents: b.todayFuelCents ?? 0,
        todayUpkeepCents: b.todayUpkeepCents ?? 0,
        todayBoardings: b.todayBoardings ?? 0,
      };
    }

    assignDemandCellsToStops(this.state);
    this.router.invalidate();
  }
}

export { parseTileKey };
