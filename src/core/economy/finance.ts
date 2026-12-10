import type {
  CompanyHourlyPoint,
  CompanyState,
  DailyLedger,
  LedgerCategory,
  LineHourlyPoint,
  LinePerformance,
  WorldState,
} from '../state';
import { BUS_MODELS } from '../state';
import { DEPOT_CONFIG, ECONOMY_CONFIG, TIME_CONFIG, scaleOpexCents } from '../config/balance';
import { integrateDemandCurveSec } from '../sim/demand';

export const MAX_LEDGER_DAYS = ECONOMY_CONFIG.maxLedgerDays;
export const MAX_HOURLY_POINTS = 48;
export const STOP_DAILY_UPKEEP_CENTS = ECONOMY_CONFIG.stopDailyUpkeepCents;
export const TRAM_STOP_DAILY_UPKEEP_CENTS = ECONOMY_CONFIG.tramStopDailyUpkeepCents;

export function createEmptyLedger(day: number): DailyLedger {
  return {
    day,
    fareRevenueCents: 0,
    subsidyRevenueCents: 0,
    totalPaxKm: 0,
    totalDrivenKm: 0,
    seatKmDelivered: 0,
    drivenPaxKm: 0,
    eventBonusCents: 0,
    busUpkeepCents: 0,
    busFuelCents: 0,
    stopUpkeepCents: 0,
    loanInterestCents: 0,
    loanPrincipalCents: 0,
    capexCents: 0,
    busSaleCents: 0,
    passengersCarried: 0,
    passengersAbandoned: 0,
  };
}

export function createEmptyLinePerformance(lineId: string): LinePerformance {
  return {
    lineId,
    todayRevenueCents: 0,
    todaySubsidyCents: 0,
    todayPaxKm: 0,
    todayCostCents: 0,
    todayBoardings: 0,
    todayAbandoned: 0,
    lastDayRevenueCents: 0,
    lastDayCostCents: 0,
    lastDayBoardings: 0,
    avgOccupancyPct: 0,
    headwayMin: 0,
    hourlyHistory: [],
  };
}

export function computeLedgerOperatingSurplusCents(ledger: DailyLedger): number {
  // Exclude one-time eventBonusCents (contracts, grants, concert bonuses) so operating surplus reflects recurring transit performance
  const revenue = ledger.fareRevenueCents + (ledger.subsidyRevenueCents ?? 0);
  const opex =
    ledger.busUpkeepCents +
    ledger.busFuelCents +
    ledger.stopUpkeepCents +
    ledger.loanInterestCents;
  return revenue - opex;
}

/**
 * Computes daily infrastructure upkeep (cents/day, scaled by difficulty opexMult) per company:
 * - Regular stops (`stopDailyUpkeepCents`) and tram platforms (`tramStopDailyUpkeepCents`)
 * - Player-built bus lanes (`busLaneDailyUpkeepPer100mCents`) and player-laid street tram tracks
 *   (`tramTrackDailyUpkeepPer100mCents`, excluding built-in OSM `roadClass === 'tram'` tracks),
 *   split across companies whose lines traverse those edges.
 */
function computeDailyInfraUpkeepByCompany(state: WorldState): Map<string, number> {
  const difficulty = state.city.difficulty;
  const totals = new Map<string, number>();
  const add = (companyId: string, cents: number) => {
    totals.set(companyId, (totals.get(companyId) ?? 0) + cents);
  };

  for (const stop of Object.values(state.stops)) {
    const baseDaily =
      stop.stopKind === 'tram'
        ? ECONOMY_CONFIG.tramStopDailyUpkeepCents
        : STOP_DAILY_UPKEEP_CENTS;
    add(stop.companyId, scaleOpexCents(baseDaily, difficulty));
  }

  // Attribute player-built busLane and non-OSM tramTrack upkeep to companies using those edges
  const busLaneUsersByEdge = new Map<string, Set<string>>();
  const tramTrackUsersByEdge = new Map<string, Set<string>>();

  for (const line of Object.values(state.lines)) {
    if (line.isBroken) continue;
    const allLegs = line.isLoop ? line.legs : [...line.legs, ...line.returnLegs];
    for (const leg of allLegs) {
      for (const eid of leg.edgeIds) {
        const edge = state.roadGraph.edges[eid];
        if (!edge) continue;
        if (edge.busLane) {
          let users = busLaneUsersByEdge.get(eid);
          if (!users) {
            users = new Set<string>();
            busLaneUsersByEdge.set(eid, users);
          }
          users.add(line.companyId);
        }
        if (edge.tramTrack && edge.roadClass !== 'tram' && line.mode === 'tram') {
          let users = tramTrackUsersByEdge.get(eid);
          if (!users) {
            users = new Set<string>();
            tramTrackUsersByEdge.set(eid, users);
          }
          users.add(line.companyId);
        }
      }
    }
  }

  const busLaneRatePer100m = scaleOpexCents(
    ECONOMY_CONFIG.busLaneDailyUpkeepPer100mCents,
    difficulty
  );
  for (const [eid, users] of busLaneUsersByEdge.entries()) {
    const edge = state.roadGraph.edges[eid];
    if (!edge || users.size === 0) continue;
    const share = ((edge.lengthMeters / 100) * busLaneRatePer100m) / users.size;
    for (const cid of users) add(cid, share);
  }

  const tramTrackRatePer100m = scaleOpexCents(
    ECONOMY_CONFIG.tramTrackDailyUpkeepPer100mCents,
    difficulty
  );
  for (const [eid, users] of tramTrackUsersByEdge.entries()) {
    const edge = state.roadGraph.edges[eid];
    if (!edge || users.size === 0) continue;
    const share = ((edge.lengthMeters / 100) * tramTrackRatePer100m) / users.size;
    for (const cid of users) add(cid, share);
  }

  return totals;
}

interface CompanyLedgerSnapshot {
  fareRevenueCents: number;
  subsidyRevenueCents: number;
  opexCents: number;
  capexCents: number;
  passengersCarried: number;
}

interface LinePerfSnapshot {
  revenueCents: number;
  costCents: number;
  boardings: number;
}

export class FinanceManager {
  private fractionalAccum = new Map<string, number>();
  private prevHourLedger = new Map<string, CompanyLedgerSnapshot>();
  private prevHourLinePerf = new Map<string, Map<string, LinePerfSnapshot>>();

  reset(): void {
    this.fractionalAccum.clear();
    this.prevHourLedger.clear();
    this.prevHourLinePerf.clear();
  }

  /**
   * Aligns hourly cumulative baselines after loading a serialized save so the first
   * recorded hour after load captures only the new delta rather than the whole day so far.
   */
  syncHourlyBaselines(state: WorldState): void {
    this.prevHourLedger.clear();
    this.prevHourLinePerf.clear();
    for (const company of Object.values(state.companies)) {
      const l = company.todayLedger;
      this.prevHourLedger.set(company.id, {
        fareRevenueCents: l.fareRevenueCents,
        subsidyRevenueCents: l.subsidyRevenueCents ?? 0,
        opexCents:
          l.busUpkeepCents + l.busFuelCents + l.stopUpkeepCents + l.loanInterestCents,
        capexCents: l.capexCents,
        passengersCarried: l.passengersCarried,
      });
      const lineMap = new Map<string, LinePerfSnapshot>();
      for (const [lineId, perf] of Object.entries(company.linePerformance)) {
        lineMap.set(lineId, {
          revenueCents: perf.todayRevenueCents,
          costCents: perf.todayCostCents,
          boardings: perf.todayBoardings,
        });
      }
      this.prevHourLinePerf.set(company.id, lineMap);
    }
  }

  /**
   * Passively records an in-game hourly telemetry snapshot into CompanyState.hourlyHistory
   * and each LinePerformance.hourlyHistory (capped at 48 hours). Never mutates finances.
   */
  recordHourlySnapshot(
    state: WorldState,
    simHourIndex: number,
    dayForPoint: number,
    hourOfDay: number
  ): void {
    for (const company of Object.values(state.companies)) {
      if (company.lastRecordedSimHour !== undefined && simHourIndex <= company.lastRecordedSimHour) {
        continue;
      }

      const l = company.todayLedger;
      const curFare = l.fareRevenueCents;
      const curSubsidy = l.subsidyRevenueCents ?? 0;
      const curOpex =
        l.busUpkeepCents + l.busFuelCents + l.stopUpkeepCents + l.loanInterestCents;
      const curCapex = l.capexCents;
      const curPax = l.passengersCarried;

      const prev = this.prevHourLedger.get(company.id) ?? {
        fareRevenueCents: 0,
        subsidyRevenueCents: 0,
        opexCents: 0,
        capexCents: 0,
        passengersCarried: 0,
      };

      const fareDelta = Math.max(0, curFare - prev.fareRevenueCents);
      const subsidyDelta = Math.max(0, curSubsidy - prev.subsidyRevenueCents);
      const opexDelta = Math.max(0, curOpex - prev.opexCents);
      const capexDelta = Math.max(0, curCapex - prev.capexCents);
      const paxDelta = Math.max(0, curPax - prev.passengersCarried);

      this.prevHourLedger.set(company.id, {
        fareRevenueCents: curFare,
        subsidyRevenueCents: curSubsidy,
        opexCents: curOpex,
        capexCents: curCapex,
        passengersCarried: curPax,
      });

      if (!Array.isArray(company.hourlyHistory)) {
        company.hourlyHistory = [];
      }
      const point: CompanyHourlyPoint = {
        simHourIndex,
        day: dayForPoint,
        hourOfDay,
        fareRevenueCents: fareDelta,
        subsidyRevenueCents: subsidyDelta,
        opexCents: opexDelta,
        netOperatingCents: fareDelta + subsidyDelta - opexDelta,
        capexCents: capexDelta,
        cashCents: company.cashCents,
        passengersCarried: paxDelta,
      };
      company.hourlyHistory.push(point);
      if (company.hourlyHistory.length > MAX_HOURLY_POINTS) {
        company.hourlyHistory.shift();
      }
      company.lastRecordedSimHour = simHourIndex;

      let prevLines = this.prevHourLinePerf.get(company.id);
      if (!prevLines) {
        prevLines = new Map<string, LinePerfSnapshot>();
        this.prevHourLinePerf.set(company.id, prevLines);
      }

      for (const [lineId, perf] of Object.entries(company.linePerformance)) {
        const prevLine = prevLines.get(lineId) ?? {
          revenueCents: 0,
          costCents: 0,
          boardings: 0,
        };
        const revDelta = Math.max(0, perf.todayRevenueCents - prevLine.revenueCents);
        const costDelta = Math.max(0, perf.todayCostCents - prevLine.costCents);
        const boardingsDelta = Math.max(0, perf.todayBoardings - prevLine.boardings);

        prevLines.set(lineId, {
          revenueCents: perf.todayRevenueCents,
          costCents: perf.todayCostCents,
          boardings: perf.todayBoardings,
        });

        if (!Array.isArray(perf.hourlyHistory)) {
          perf.hourlyHistory = [];
        }
        const linePoint: LineHourlyPoint = {
          simHourIndex,
          day: dayForPoint,
          hourOfDay,
          revenueCents: revDelta,
          costCents: costDelta,
          netCents: revDelta - costDelta,
          boardings: boardingsDelta,
        };
        perf.hourlyHistory.push(linePoint);
        if (perf.hourlyHistory.length > MAX_HOURLY_POINTS) {
          perf.hourlyHistory.shift();
        }
      }
    }
  }

  /**
   * Accumulates sub-cent costs (continuous upkeep, per-meter fuel) and flushes whole cents
   * so finances are 100% speed-independent across 1x, 2x, and 3x.
   */
  recordFractionalTransaction(
    company: CompanyState,
    category: LedgerCategory,
    amountCents: number,
    lineId?: string
  ): void {
    if (!Number.isFinite(amountCents) || amountCents <= 0) return;
    const key = `${company.id}:${category}:${lineId ?? ''}`;
    const total = (this.fractionalAccum.get(key) ?? 0) + amountCents;
    const whole = Math.floor(total);
    if (whole >= 1) {
      this.fractionalAccum.set(key, total - whole);
      this.recordTransaction(company, category, whole, lineId);
    } else {
      this.fractionalAccum.set(key, total);
    }
  }

  /**
   * Records municipal distance-based subsidy revenue and straight-line passenger-kilometers.
   */
  recordSubsidy(
    company: CompanyState,
    lineId: string,
    amountCents: number,
    paxKm: number
  ): void {
    const safeKm = Number.isFinite(paxKm) && paxKm > 0 ? paxKm : 0;
    if (safeKm > 0) {
      company.todayLedger.totalPaxKm = (company.todayLedger.totalPaxKm ?? 0) + safeKm;
      if (lineId) {
        const perf = this.ensureLinePerf(company, lineId);
        perf.todayPaxKm = (perf.todayPaxKm ?? 0) + safeKm;
      }
    }
    const cents = Math.round(amountCents);
    if (cents > 0) {
      this.recordTransaction(company, 'subsidyRevenue', cents, lineId);
    }
  }

  recordTransaction(
    company: CompanyState,
    category: LedgerCategory,
    amountCents: number,
    lineId?: string
  ): void {
    const cents = Math.round(amountCents);
    if (cents === 0) return;

    const ledger = company.todayLedger;

    switch (category) {
      case 'fareRevenue':
        company.cashCents += cents;
        ledger.fareRevenueCents += cents;
        if (lineId) this.ensureLinePerf(company, lineId).todayRevenueCents += cents;
        break;
      case 'subsidyRevenue':
        company.cashCents += cents;
        ledger.subsidyRevenueCents = (ledger.subsidyRevenueCents ?? 0) + cents;
        if (lineId) {
          const perf = this.ensureLinePerf(company, lineId);
          perf.todayRevenueCents += cents;
          perf.todaySubsidyCents = (perf.todaySubsidyCents ?? 0) + cents;
        }
        break;
      case 'eventBonus':
        company.cashCents += cents;
        ledger.eventBonusCents += cents;
        if (lineId) this.ensureLinePerf(company, lineId).todayRevenueCents += cents;
        break;
      case 'busSale':
        company.cashCents += cents;
        ledger.busSaleCents += cents;
        break;
      case 'busUpkeep':
        company.cashCents -= cents;
        ledger.busUpkeepCents += cents;
        if (lineId) this.ensureLinePerf(company, lineId).todayCostCents += cents;
        break;
      case 'busFuel':
        company.cashCents -= cents;
        ledger.busFuelCents += cents;
        if (lineId) this.ensureLinePerf(company, lineId).todayCostCents += cents;
        break;
      case 'stopUpkeep':
        company.cashCents -= cents;
        ledger.stopUpkeepCents += cents;
        break;
      case 'loanInterest':
        company.cashCents -= cents;
        ledger.loanInterestCents += cents;
        break;
      case 'loanPrincipal':
        company.cashCents -= cents;
        ledger.loanPrincipalCents += cents;
        break;
      case 'capexBus':
      case 'capexStop':
      case 'capexTile':
        company.cashCents -= cents;
        ledger.capexCents += cents;
        break;
    }
  }

  ensureLinePerf(company: CompanyState, lineId: string): LinePerformance {
    let perf = company.linePerformance[lineId];
    if (!perf) {
      perf = createEmptyLinePerformance(lineId);
      company.linePerformance[lineId] = perf;
    }
    return perf;
  }

  /**
   * Charges smooth continuous operating upkeep (buses + stops + bus lanes/tracks) per sim step
   * so cashflow stays realistic.
   */
  applyContinuousUpkeep(state: WorldState, dtSimSec: number): void {
    const dayFraction = dtSimSec / 86400;
    const difficulty = state.city.difficulty;
    const infraUpkeepByCompany = computeDailyInfraUpkeepByCompany(state);

    for (const company of Object.values(state.companies)) {
      const dailyInfra = infraUpkeepByCompany.get(company.id) ?? 0;
      if (dailyInfra > 0) {
        this.recordFractionalTransaction(company, 'stopUpkeep', dailyInfra * dayFraction);
      }

      let bestMaintenanceLevel = 0;
      if (state.depots) {
        for (const depot of Object.values(state.depots)) {
          if (depot.companyId === company.id && depot.maintenanceLevel > bestMaintenanceLevel) {
            bestMaintenanceLevel = depot.maintenanceLevel;
          }
        }
      }
      const maintenanceDiscount =
        DEPOT_CONFIG.maintenanceDiscountByLevel[
          Math.min(bestMaintenanceLevel, DEPOT_CONFIG.maintenanceDiscountByLevel.length - 1)
        ] ?? 0;

      for (const bus of Object.values(state.buses)) {
        if (bus.companyId !== company.id) continue;
        const spec = BUS_MODELS[bus.modelId];
        if (!spec) continue;
        const parkedFactor = bus.shiftState === 'in_depot' ? DEPOT_CONFIG.parkedUpkeepFactor : 1.0;
        const upkeep =
          scaleOpexCents(spec.dailyUpkeepCents, difficulty) *
          (1 - maintenanceDiscount) *
          parkedFactor *
          dayFraction;
        bus.todayUpkeepCents += upkeep;
        this.recordFractionalTransaction(company, 'busUpkeep', upkeep, bus.lineId);
      }
    }
  }

  /**
   * Updates the smooth rolling operating surplus (cents/day and cents/hour).
   * Accurately reflects real per-km ticket + city subsidy revenue minus vehicle upkeep,
   * fuel, stops/infrastructure, and loan interest.
   */
  updateRollingSurplus(state: WorldState, company: CompanyState): void {
    const START_OF_DAY1_SEC = TIME_CONFIG.startOfDaySec;
    const difficulty = state.city.difficulty;
    const dayStartSec =
      state.day === 1 ? START_OF_DAY1_SEC : Math.floor(state.simTimeSec / 86400) * 86400;
    const daySecElapsed = Math.max(60, state.simTimeSec - dayStartSec);

    // Steady fixed daily OPEX baseline (stops, tram platforms, bus lanes, street tracks, vehicles, loans)
    const infraUpkeepByCompany = computeDailyInfraUpkeepByCompany(state);
    let fixedDailyOpex = infraUpkeepByCompany.get(company.id) ?? 0;
    let bestMaintLevel = 0;
    if (state.depots) {
      for (const depot of Object.values(state.depots)) {
        if (depot.companyId === company.id && depot.maintenanceLevel > bestMaintLevel) {
          bestMaintLevel = depot.maintenanceLevel;
        }
      }
    }
    const maintDiscount =
      DEPOT_CONFIG.maintenanceDiscountByLevel[
        Math.min(bestMaintLevel, DEPOT_CONFIG.maintenanceDiscountByLevel.length - 1)
      ] ?? 0;
    for (const bus of Object.values(state.buses)) {
      if (bus.companyId === company.id) {
        const spec = BUS_MODELS[bus.modelId];
        if (spec) {
          const parkedFactor = bus.shiftState === 'in_depot' ? DEPOT_CONFIG.parkedUpkeepFactor : 1.0;
          fixedDailyOpex +=
            scaleOpexCents(spec.dailyUpkeepCents, difficulty) *
            (1 - maintDiscount) *
            parkedFactor;
        }
      }
    }
    for (const loan of company.loans) {
      fixedDailyOpex += Math.round(loan.remainingPrincipalCents * loan.dailyInterestRate);
    }

    const history = company.ledgerHistory;
    let targetDailySurplus = 0;
    const minProjectionWindowSec = 1800; // 30 in-game minutes soft minimum
    const todayRevenue =
      company.todayLedger.fareRevenueCents + (company.todayLedger.subsidyRevenueCents ?? 0);

    if (history.length > 0) {
      const recent = history.slice(-3);
      const histAvg =
        recent.reduce((sum, l) => sum + computeLedgerOperatingSurplusCents(l), 0) / recent.length;
      const todayWeight = Math.min(0.65, daySecElapsed / 86400);
      let todayProjected = histAvg;
      if (daySecElapsed >= 7200) {
        const demandWeightedSec = Math.max(
          minProjectionWindowSec,
          integrateDemandCurveSec(dayStartSec, state.simTimeSec)
        );
        const projectedDailyRev = (todayRevenue / demandWeightedSec) * 86400;
        const projectedDailyFuel = (company.todayLedger.busFuelCents / daySecElapsed) * 86400;
        todayProjected = projectedDailyRev - fixedDailyOpex - projectedDailyFuel;
      }
      targetDailySurplus = histAvg * (1 - todayWeight) + todayProjected * todayWeight;
    } else {
      // Day 1: smoothly transition over the first 2 in-game hours from linear actual pace
      // to full 24h demand-curve normalization so cold-start queue warmup never scares the player
      // with a false deep deficit while actual cashflow is positive.
      const warmupDurationSec = 7200; // 2 in-game hours
      const curveBlend = Math.max(0, Math.min(1, daySecElapsed / warmupDurationSec));
      const windowEndSec = Math.max(state.simTimeSec, dayStartSec + minProjectionWindowSec);
      const rawWindowSec = windowEndSec - dayStartSec;
      const demandIntegralSec = integrateDemandCurveSec(dayStartSec, windowEndSec);
      const effectiveRevDenomSec = Math.max(
        minProjectionWindowSec,
        rawWindowSec * (1 - curveBlend) + demandIntegralSec * curveBlend
      );
      const fuelDenomSec = Math.max(minProjectionWindowSec, daySecElapsed);
      const projectedDailyRev = (todayRevenue / effectiveRevDenomSec) * 86400;
      const projectedDailyFuel = (company.todayLedger.busFuelCents / fuelDenomSec) * 86400;
      let day1Projected = projectedDailyRev - fixedDailyOpex - projectedDailyFuel;

      const actualLedgerNet = computeLedgerOperatingSurplusCents(company.todayLedger);
      if (curveBlend < 1 && actualLedgerNet > 0 && day1Projected < 0) {
        const linearNetProjection =
          (actualLedgerNet / Math.max(minProjectionWindowSec, daySecElapsed)) * 86400;
        day1Projected = day1Projected * curveBlend + linearNetProjection * (1 - curveBlend);
        if (day1Projected < 0) {
          day1Projected = Math.round(day1Projected * curveBlend * 0.25);
        }
      }
      targetDailySurplus = day1Projected;
    }

    if (company.operatingSurplusCents === 0 && history.length === 0 && daySecElapsed < 600) {
      company.operatingSurplusCents = Math.round(targetDailySurplus);
    } else {
      company.operatingSurplusCents = Math.round(
        company.operatingSurplusCents * 0.86 + targetDailySurplus * 0.14
      );
    }
    company.operatingPerHourCents = Math.round(company.operatingSurplusCents / 24);
  }

  /**
   * Rolls over the daily ledger at midnight (keeps last 14 days) and rotates per-line daily stats.
   */
  rolloverDay(company: CompanyState, newDay: number): void {
    company.ledgerHistory.push({ ...company.todayLedger });
    if (company.ledgerHistory.length > MAX_LEDGER_DAYS) {
      company.ledgerHistory.shift();
    }
    company.todayLedger = createEmptyLedger(newDay);
    this.prevHourLedger.set(company.id, {
      fareRevenueCents: 0,
      subsidyRevenueCents: 0,
      opexCents: 0,
      capexCents: 0,
      passengersCarried: 0,
    });
    this.prevHourLinePerf.delete(company.id);

    for (const perf of Object.values(company.linePerformance)) {
      perf.lastDayRevenueCents = perf.todayRevenueCents;
      perf.lastDayCostCents = perf.todayCostCents;
      perf.lastDayBoardings = perf.todayBoardings;
      perf.todayRevenueCents = 0;
      perf.todaySubsidyCents = 0;
      perf.todayPaxKm = 0;
      perf.todayCostCents = 0;
      perf.todayBoardings = 0;
      perf.todayAbandoned = 0;
    }
  }
}
