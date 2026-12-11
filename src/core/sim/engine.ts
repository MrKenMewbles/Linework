import type { CommandResult, GameCommand, PlannedStopDraft, TransitMode } from '../commands';
import {
  COMPANY_PALETTE,
  normalizeHexColor,
  type BlueprintLineForecast,
  type CityConfig,
  type CompanyState,
  type DemandCellAnalytics,
  type GameHudSnapshot,
  type LineDetailedAnalytics,
  type LineEditDemandOverlay,
  type LiveBusPose,
  type LiveRuntimeSyncPayload,
  type ModeSplitDetailedAnalytics,
  type SerializedSaveData,
  type StopCatchmentSummary,
  type StopDesireTarget,
  type StopDetailedAnalytics,
  type StopState,
  type UnlockableNeighborTile,
  type VisualEvent,
  type WorldState,
} from '../state';
import type { NormalizedTileData, TileKey } from '../types/map';
import { parseTileKey } from '../map/projection';
import {
  buildStitchedRoadGraph,
  computeNodeLanePlacement,
  projectPointToRoadGraph,
  splitRoadEdgeAtPoint,
} from '../map/roadGraph';
import { createEmptyLedger, FinanceManager } from '../economy/finance';
import { processDailyLoanPayments } from '../economy/loans';
import { evaluateCompanyMilestones } from '../economy/progression';
import { ensureActiveContracts, evaluateCompanyContracts } from '../economy/contracts';
import {
  assignDemandCellsToStops,
  buildDemandCells,
  computeBlueprintForecast,
  computeLineEditDemandOverlay,
  computeOverlayAnalytics,
  computeStopDesireTargets,
  updateLineDemandRampUp,
} from './demand';
import { TransitRouter } from './transitGraph';
import { stepPassengers } from './passengers';
import { stepBuses } from './buses';
import { stepCityEvents } from './events';
import { SeededRng } from './prng';
import { computeRoadGraphTrafficLoads } from './traffic';
import {
  computeLineDetailedAnalytics,
  computeLineModeSplitAnalytics,
  computeNetworkModeSplitAnalytics,
  computeStopCatchmentStats,
  computeStopDetailedAnalytics,
} from './analytics';
import {
  bootstrapStarterLine,
  markTramTrackEdges,
  recomputeLineGeometry,
  type CommandContext,
} from './lineGeometry';
import { handleBuildStop, handleRemoveStop } from './handlers/stopCommands';
import {
  handleAppendStopToLine,
  handleBuildBusLane,
  handleBuildPlannedLine,
  handleCreateLine,
  handleDeleteLine,
  handleInsertStopIntoLine,
  handleSetAllFares,
  handleSetLineColor,
  handleSetLineFare,
  handleSetLineStops,
  handleToggleHeadwayHold,
  handleToggleLineLoop,
} from './handlers/lineCommands';
import {
  handleAssignBus,
  handleBuyBus,
  handleClaimCrisisGrant,
  handleRepayLoan,
  handleSellBus,
  handleSetBusDepotState,
  handleSetSpeed,
  handleTakeLoan,
  handleUnlockTile,
} from './handlers/fleetCommands';
import {
  applyLiveRuntimeSync,
  buildHudSnapshot,
  buildLiveRuntimeSync,
  getLiveBusPoses,
  getUnlockableNeighbors,
  loadSerializedWorld,
  serializeWorld,
} from './serialization';

import {
  DEPOT_CONFIG,
  TIME_CONFIG,
  getDifficultyPreset,
  getStartingCashCents,
  scaleCapexCents,
} from '../config/balance';
import { evaluateBuildingForDepot } from './depotUtils';

/** Fixed real-time simulation step (seconds) for deterministic, silky-smooth vehicle motion */
export const FIXED_DT_REAL_SEC = TIME_CONFIG.fixedDtRealSec;
/** Derived from TIME_CONFIG.gameDayRealMinutesAt1x (16 sim-s/real-s: 90 min at 1x, 45 min at 2x, 30 min at 3x) */
const SIM_SECONDS_PER_REAL_SEC = TIME_CONFIG.simSecondsPerRealSec;
const START_OF_DAY_SEC = TIME_CONFIG.startOfDaySec;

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

    const roadGraph = buildStitchedRoadGraph(initialTiles, {
      ignoreOneWay: city.ignoreOneWay,
    });
    const demandCells = buildDemandCells(initialTiles);
    computeRoadGraphTrafficLoads(roadGraph, demandCells);

    const startingCashCents = getStartingCashCents(city.difficulty);

    const company: CompanyState = {
      id: playerCompanyId,
      name: city.playerName?.trim() || 'Городской Транзит',
      color: normalizeHexColor(city.playerColor) ?? '#38bdf8',
      cashCents: startingCashCents,
      unlockedTileKeys: [...unlockedKeys],
      loans: [],
      ledgerHistory: [],
      todayLedger: createEmptyLedger(1),
      linePerformance: {},
      completedMilestones: [],
      contracts: [],
      completedContractCount: 0,
      contractBonusStars: 0,
      crisisGrantUsed: false,
      starRating: 1,
      satisfaction: 84,
      totalPassengersCarried: 0,
      totalPassengersAbandoned: 0,
      operatingSurplusCents: 0,
      operatingPerHourCents: 0,
      hourlyHistory: [],
    };

    this.state = {
      city,
      simTimeSec: START_OF_DAY_SEC,
      day: 1,
      speed: 1,
      allowInterCompanyTransfers: true,
      hideCompetitorAnalytics: Boolean(city.hideCompetitorAnalytics),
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
      bootstrapStarterLine(this.state, this.router, playerCompanyId, this.nextId);
    }
    ensureActiveContracts(this.state, company, this.rng, this.nextId);
  }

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
    const assignedColor =
      normalizeHexColor(color) ?? COMPANY_PALETTE[idx % COMPANY_PALETTE.length];
    const company: CompanyState = {
      id: companyId,
      name: name.trim() || `Перевозчик #${idx + 1}`,
      color: assignedColor,
      cashCents: getStartingCashCents(this.state.city.difficulty),
      unlockedTileKeys: Object.keys(this.state.tiles) as TileKey[],
      loans: [],
      ledgerHistory: [],
      todayLedger: createEmptyLedger(this.state.day),
      linePerformance: {},
      completedMilestones: [],
      contracts: [],
      completedContractCount: 0,
      contractBonusStars: 0,
      crisisGrantUsed: false,
      starRating: 1,
      satisfaction: 84,
      totalPassengersCarried: 0,
      totalPassengersAbandoned: 0,
      operatingSurplusCents: 0,
      operatingPerHourCents: 0,
      hourlyHistory: [],
    };

    this.state.companies[companyId] = company;
    if (bootstrapStarter) {
      bootstrapStarterLine(this.state, this.router, companyId, this.nextId);
    }
    ensureActiveContracts(this.state, company, this.rng, this.nextId);
    return company;
  }

  private nextId = (prefix = 'id'): string => {
    return `${prefix}_${this.state.nextSeq++}`;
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

  getModeSplitAnalytics(
    targetKey: string | null,
    companyId = this.activeCompanyId
  ): ModeSplitDetailedAnalytics {
    if (targetKey === 'room') {
      return computeNetworkModeSplitAnalytics(this.state, this.router, null);
    }
    if (targetKey && targetKey.startsWith('company:')) {
      const targetCompId = targetKey.slice('company:'.length);
      if (this.state.hideCompetitorAnalytics && targetCompId !== companyId) {
        return computeNetworkModeSplitAnalytics(this.state, this.router, companyId);
      }
      if (this.state.companies[targetCompId]) {
        return computeNetworkModeSplitAnalytics(this.state, this.router, targetCompId);
      }
      return computeNetworkModeSplitAnalytics(this.state, this.router, companyId);
    }
    if (targetKey) {
      const targetLine = this.state.lines[targetKey];
      if (targetLine && (!this.state.hideCompetitorAnalytics || targetLine.companyId === companyId)) {
        const lineSplit = computeLineModeSplitAnalytics(this.state, this.router, targetKey);
        if (lineSplit) return lineSplit;
      }
    }
    return computeNetworkModeSplitAnalytics(this.state, this.router, companyId);
  }

  private getCachedStopCatchment = (stop: StopState): StopCatchmentSummary => {
    const tileCount = Object.keys(this.state.tiles).length;
    const hit = this.stopCatchmentCache.get(stop.id);
    if (hit && hit.tileCount === tileCount) return hit.summary;
    const summary = computeStopCatchmentStats(this.state, stop.x, stop.y);
    this.stopCatchmentCache.set(stop.id, { tileCount, summary });
    return summary;
  };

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

  addLoadedTile(tile: NormalizedTileData, _companyId: string): void {
    this.pendingTileUnlocks.delete(tile.tileKey);
    this.state.tiles[tile.tileKey] = tile;
    this.stopCatchmentCache.clear();
    for (const c of Object.values(this.state.companies)) {
      if (!c.unlockedTileKeys.includes(tile.tileKey)) {
        c.unlockedTileKeys.push(tile.tileKey);
      }
    }

    // Remember existing dedicated bus lane midpoints so tile expansion preserves player upgrades
    const existingBusLaneMids: Array<{ x: number; y: number }> = [];
    for (const edge of Object.values(this.state.roadGraph.edges)) {
      if (edge.busLane && edge.points.length >= 2) {
        const mid = edge.points[Math.floor(edge.points.length / 2)];
        existingBusLaneMids.push({ x: mid.x, y: mid.y });
      }
    }

    const allTiles = Object.values(this.state.tiles);
    this.state.roadGraph = buildStitchedRoadGraph(allTiles, {
      ignoreOneWay: this.state.city.ignoreOneWay,
    });
    this.state.demandCells = buildDemandCells(allTiles);
    computeRoadGraphTrafficLoads(this.state.roadGraph, this.state.demandCells);

    if (existingBusLaneMids.length > 0) {
      for (const edge of Object.values(this.state.roadGraph.edges)) {
        if (edge.roadClass === 'tram' || edge.points.length < 2) continue;
        const mid = edge.points[Math.floor(edge.points.length / 2)];
        if (existingBusLaneMids.some((m) => Math.hypot(m.x - mid.x, m.y - mid.y) <= 8)) {
          edge.busLane = true;
        }
      }
    }

    for (const stop of Object.values(this.state.stops)) {
      if (!this.state.roadGraph.nodes[stop.roadNodeId]) {
        const proj = projectPointToRoadGraph(this.state.roadGraph, stop.x, stop.y, 60, false);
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
      recomputeLineGeometry(this.state, line);
      if (line.mode === 'tram') {
        for (const leg of [...line.legs, ...line.returnLegs]) {
          markTramTrackEdges(this.state, leg.edgeIds);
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

  dispatch(cmd: GameCommand): CommandResult {
    const company = this.state.companies[cmd.companyId];
    if (!company) return { ok: false, reason: 'Компания не найдена' };

    const ctx: CommandContext = {
      state: this.state,
      finance: this.finance,
      router: this.router,
      nextId: this.nextId,
      pendingTileUnlocks: this.pendingTileUnlocks,
    };

    switch (cmd.type) {
      case 'SET_SPEED':
        return handleSetSpeed(ctx, cmd);
      case 'BUILD_STOP':
        return handleBuildStop(ctx, company, cmd);
      case 'REMOVE_STOP':
        return handleRemoveStop(ctx, company, cmd);
      case 'CREATE_LINE':
        return handleCreateLine(ctx, company, cmd);
      case 'BUILD_PLANNED_LINE':
        return handleBuildPlannedLine(ctx, company, cmd);
      case 'APPEND_STOP_TO_LINE':
        return handleAppendStopToLine(ctx, company, cmd);
      case 'SET_LINE_STOPS':
        return handleSetLineStops(ctx, company, cmd);
      case 'INSERT_STOP_INTO_LINE':
        return handleInsertStopIntoLine(ctx, company, cmd);
      case 'TOGGLE_LINE_LOOP':
        return handleToggleLineLoop(ctx, company, cmd);
      case 'SET_LINE_FARE':
        return handleSetLineFare(ctx, company, cmd);
      case 'SET_LINE_COLOR':
        return handleSetLineColor(ctx, company, cmd);
      case 'SET_COMPANY_COLOR': {
        const normalized = normalizeHexColor(cmd.color);
        if (!normalized) {
          return { ok: false, reason: 'Некорректный HEX-цвет компании (ожидается #RRGGBB)' };
        }
        company.color = normalized;
        return { ok: true };
      }
      case 'SET_ALL_FARES':
        return handleSetAllFares(ctx, company, cmd);
      case 'TOGGLE_HEADWAY_HOLD':
        return handleToggleHeadwayHold(ctx, company, cmd);
      case 'SET_LINE_SCHEDULE': {
        const line = this.state.lines[cmd.lineId];
        if (!line) return { ok: false, reason: 'Линия не найдена' };
        if (line.companyId !== company.id) return { ok: false, reason: 'Нельзя изменять чужую линию' };
        const clamp = (n: number) => Math.max(0, Math.min(50, Math.round(Number.isFinite(n) ? n : 0)));
        line.schedule = {
          enabled: Boolean(cmd.schedule.enabled),
          nightCount: clamp(cmd.schedule.nightCount),
          dayCount: clamp(cmd.schedule.dayCount),
          peakCount: clamp(cmd.schedule.peakCount),
        };
        return { ok: true };
      }
      case 'BUILD_DEPOT': {
        if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) {
          return { ok: false, reason: 'Некорректные координаты депо' };
        }
        if (!this.state.depots) this.state.depots = {};
        const occupied = new Set<string>();
        for (const d of Object.values(this.state.depots)) {
          if (d.buildingId) occupied.add(d.buildingId);
        }
        const evalRes = evaluateBuildingForDepot(
          Object.values(this.state.tiles),
          this.state.roadGraph,
          occupied,
          cmd.x,
          cmd.y
        );
        if (!evalRes.ok) {
          return { ok: false, reason: evalRes.reason ?? 'Здание не подходит под депо' };
        }
        const ownedDepots = Object.values(this.state.depots).filter((d) => d.companyId === company.id);
        const baseCost =
          ownedDepots.length === 0
            ? DEPOT_CONFIG.firstDepotCostCents
            : DEPOT_CONFIG.extraDepotCostCents;
        const costCents = scaleCapexCents(baseCost, this.state.city.difficulty);
        const isSandbox = getDifficultyPreset(this.state.city.difficulty).infiniteCash;
        if (!isSandbox && company.cashCents < costCents) {
          return { ok: false, reason: `Недостаточно средств (нужно €${(costCents / 100).toFixed(0)})` };
        }
        if (costCents > 0 && !isSandbox) {
          company.cashCents -= costCents;
        }
        const id = this.nextId('depot');
        const sharedMaintLevel = ownedDepots.reduce(
          (max, d) => Math.max(max, d.maintenanceLevel),
          0
        );
        this.state.depots[id] = {
          id,
          companyId: company.id,
          name: cmd.name?.trim() || `Депо #${ownedDepots.length + 1}`,
          x: evalRes.centroidX ?? cmd.x,
          y: evalRes.centroidY ?? cmd.y,
          edgeId: evalRes.edgeId ?? cmd.edgeId,
          buildingId: evalRes.buildingId ?? cmd.buildingId,
          footprint: evalRes.footprint ?? cmd.footprint,
          heightMeters: evalRes.heightMeters ?? cmd.heightMeters,
          level: 1,
          maintenanceLevel: sharedMaintLevel,
          dispatchLevel: 0,
        };
        return { ok: true, createdId: id };
      }
      case 'UPGRADE_DEPOT': {
        const ownedDepots = Object.values(this.state.depots ?? {}).filter(
          (d) => d.companyId === company.id
        );
        const depot =
          this.state.depots?.[cmd.depotId] ??
          (cmd.upgrade === 'maintenance' ? ownedDepots[0] : undefined);
        if (!depot) return { ok: false, reason: 'Депо не найдено' };
        if (depot.companyId !== company.id) return { ok: false, reason: 'Нельзя улучшать чужое депо' };
        const isSandbox = getDifficultyPreset(this.state.city.difficulty).infiniteCash;
        let baseCost = 0;
        const companyMaintLevel = ownedDepots.reduce(
          (max, d) => Math.max(max, d.maintenanceLevel),
          0
        );
        if (cmd.upgrade === 'capacity') {
          if (depot.level >= DEPOT_CONFIG.capacityByLevel.length) {
            return { ok: false, reason: 'Максимальная вместимость депо уже достигнута' };
          }
          baseCost = DEPOT_CONFIG.capacityUpgradeCostsCents[depot.level - 1] ?? 0;
        } else if (cmd.upgrade === 'maintenance') {
          if (companyMaintLevel >= DEPOT_CONFIG.maintenanceDiscountByLevel.length - 1) {
            return { ok: false, reason: 'Общая мастерская парка уже на максимальном уровне' };
          }
          baseCost = DEPOT_CONFIG.maintenanceUpgradeCostsCents[companyMaintLevel] ?? 0;
        } else if (cmd.upgrade === 'dispatch') {
          if (depot.dispatchLevel >= DEPOT_CONFIG.dispatchSpeedMultByLevel.length - 1) {
            return { ok: false, reason: 'Выезд из депо уже на максимальном уровне' };
          }
          baseCost = DEPOT_CONFIG.dispatchUpgradeCostsCents[depot.dispatchLevel] ?? 0;
        } else {
          return { ok: false, reason: 'Неизвестный тип улучшения депо' };
        }
        const costCents = scaleCapexCents(baseCost, this.state.city.difficulty);
        if (!isSandbox && company.cashCents < costCents) {
          return { ok: false, reason: `Недостаточно средств (нужно €${(costCents / 100).toFixed(0)})` };
        }
        if (costCents > 0 && !isSandbox) {
          company.cashCents -= costCents;
        }
        if (cmd.upgrade === 'capacity') depot.level += 1;
        else if (cmd.upgrade === 'maintenance') {
          const nextMaint = companyMaintLevel + 1;
          for (const d of ownedDepots) d.maintenanceLevel = nextMaint;
        } else if (cmd.upgrade === 'dispatch') depot.dispatchLevel += 1;
        return { ok: true };
      }
      case 'DELETE_LINE':
        return handleDeleteLine(ctx, company, cmd);
      case 'BUY_BUS':
        return handleBuyBus(ctx, company, cmd);
      case 'ASSIGN_BUS':
        return handleAssignBus(ctx, company, cmd);
      case 'SET_BUS_DEPOT_STATE':
        return handleSetBusDepotState(ctx, company, cmd);
      case 'SELL_BUS':
        return handleSellBus(ctx, company, cmd);
      case 'UNLOCK_TILE':
        return handleUnlockTile(ctx, company, cmd);
      case 'TAKE_LOAN':
        return handleTakeLoan(ctx, company, cmd);
      case 'REPAY_LOAN':
        return handleRepayLoan(ctx, company, cmd);
      case 'BUILD_BUS_LANE':
        return handleBuildBusLane(ctx, company, cmd);
      case 'CLAIM_CRISIS_GRANT':
        return handleClaimCrisisGrant(ctx, company);
      case 'SET_HIDE_COMPETITOR_ANALYTICS':
        this.state.hideCompetitorAnalytics = Boolean(cmd.hidden);
        return { ok: true };
      default:
        return { ok: false, reason: 'Неизвестная команда' };
    }
  }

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
    const prevHourIndex = Math.floor(this.state.simTimeSec / 3600);
    const prevDayIndex = Math.floor(this.state.simTimeSec / 86400);
    this.state.simTimeSec += dtSimSec;
    const nextHourIndex = Math.floor(this.state.simTimeSec / 3600);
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
      const closingDay = this.state.day;
      this.state.day += 1;
      for (const company of Object.values(this.state.companies)) {
        processDailyLoanPayments(company, this.finance);
      }
      if (nextHourIndex > prevHourIndex) {
        const closingHourOfDay = ((prevHourIndex % 24) + 24) % 24;
        this.finance.recordHourlySnapshot(this.state, prevHourIndex, closingDay, closingHourOfDay);
      }
      for (const company of Object.values(this.state.companies)) {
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
    } else if (nextHourIndex > prevHourIndex) {
      const completedHourOfDay = ((prevHourIndex % 24) + 24) % 24;
      this.finance.recordHourlySnapshot(
        this.state,
        prevHourIndex,
        this.state.day,
        completedHourOfDay
      );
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
        const contractEvents = evaluateCompanyContracts(
          this.state,
          company,
          this.router,
          this.finance,
          this.rng,
          this.nextId
        );
        for (const ev of contractEvents) {
          this.emitVisualEvent(ev);
        }
      }
    }

    this.state.rngState = this.rng.getState();
  }

  getUnlockableNeighbors(companyId: string): UnlockableNeighborTile[] {
    return getUnlockableNeighbors(this.state, companyId);
  }

  getLiveBusPoses(): LiveBusPose[] {
    return getLiveBusPoses(this.state);
  }

  getLiveRuntimeSync(): LiveRuntimeSyncPayload {
    return buildLiveRuntimeSync(this.state);
  }

  applyLiveRuntimeSync(
    snapshot: GameHudSnapshot,
    busPoses: LiveBusPose[],
    liveRuntime?: LiveRuntimeSyncPayload
  ): void {
    applyLiveRuntimeSync(this.state, snapshot, busPoses, liveRuntime);
  }

  getHudSnapshot(companyId = 'player-1'): GameHudSnapshot {
    return buildHudSnapshot(this.state, companyId, this.getCachedStopCatchment);
  }

  serialize(): SerializedSaveData {
    return serializeWorld(this.state, this.rng, this.activeCompanyId);
  }

  loadSerialized(save: SerializedSaveData, loadedTiles: NormalizedTileData[]): void {
    this.pendingTileUnlocks.clear();
    this.stopCatchmentCache.clear();
    this.state = loadSerializedWorld(save, loadedTiles, this.rng, this.finance, this.router);
  }
}

export { parseTileKey };
