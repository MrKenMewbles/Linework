import type {
  CompanyState,
  DailyLedger,
  LedgerCategory,
  LinePerformance,
  WorldState,
} from '../state';
import { BUS_MODELS } from '../state';
import { ECONOMY_CONFIG, TIME_CONFIG, scaleOpexCents } from '../config/balance';
import { integrateDemandCurveSec } from '../sim/demand';

export const MAX_LEDGER_DAYS = ECONOMY_CONFIG.maxLedgerDays;
export const STOP_DAILY_UPKEEP_CENTS = ECONOMY_CONFIG.stopDailyUpkeepCents;

export function createEmptyLedger(day: number): DailyLedger {
  return {
    day,
    fareRevenueCents: 0,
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
    todayCostCents: 0,
    todayBoardings: 0,
    todayAbandoned: 0,
    lastDayRevenueCents: 0,
    lastDayCostCents: 0,
    lastDayBoardings: 0,
    avgOccupancyPct: 0,
    headwayMin: 0,
  };
}

export function computeLedgerOperatingSurplusCents(ledger: DailyLedger): number {
  const revenue = ledger.fareRevenueCents + ledger.eventBonusCents;
  const opex =
    ledger.busUpkeepCents +
    ledger.busFuelCents +
    ledger.stopUpkeepCents +
    ledger.loanInterestCents;
  return revenue - opex;
}

export class FinanceManager {
  private fractionalAccum = new Map<string, number>();

  reset(): void {
    this.fractionalAccum.clear();
  }

  /**
   * Accumulates sub-cent costs (continuous upkeep, per-meter fuel) and flushes whole cents
   * so finances are 100% speed-independent across 1x, 2x, 5x, and 10x.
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
   * Charges smooth continuous operating upkeep (buses + stops) per sim step so cashflow stays realistic.
   */
  applyContinuousUpkeep(state: WorldState, dtSimSec: number): void {
    const dayFraction = dtSimSec / 86400;
    const difficulty = state.city.difficulty;

    for (const company of Object.values(state.companies)) {
      let stopCount = 0;
      for (const stop of Object.values(state.stops)) {
        if (stop.companyId === company.id) stopCount++;
      }
      if (stopCount > 0) {
        const stopCost =
          stopCount * scaleOpexCents(STOP_DAILY_UPKEEP_CENTS, difficulty) * dayFraction;
        this.recordFractionalTransaction(company, 'stopUpkeep', stopCost);
      }

      for (const bus of Object.values(state.buses)) {
        if (bus.companyId !== company.id) continue;
        const spec = BUS_MODELS[bus.modelId];
        if (!spec) continue;
        const upkeep = scaleOpexCents(spec.dailyUpkeepCents, difficulty) * dayFraction;
        bus.todayUpkeepCents += upkeep;
        this.recordFractionalTransaction(company, 'busUpkeep', upkeep, bus.lineId);
      }
    }
  }

  /**
   * Updates the smooth rolling operating surplus (cents/day and cents/hour).
   * Accurately reflects real per-passenger ticket revenue minus vehicle upkeep, fuel, stops, and loan interest.
   */
  updateRollingSurplus(state: WorldState, company: CompanyState): void {
    const START_OF_DAY1_SEC = TIME_CONFIG.startOfDaySec;
    const difficulty = state.city.difficulty;
    const dayStartSec =
      state.day === 1 ? START_OF_DAY1_SEC : Math.floor(state.simTimeSec / 86400) * 86400;
    const daySecElapsed = Math.max(60, state.simTimeSec - dayStartSec);

    // Steady fixed daily OPEX baseline
    let fixedDailyOpex = 0;
    for (const stop of Object.values(state.stops)) {
      if (stop.companyId === company.id) {
        fixedDailyOpex += scaleOpexCents(STOP_DAILY_UPKEEP_CENTS, difficulty);
      }
    }
    for (const bus of Object.values(state.buses)) {
      if (bus.companyId === company.id) {
        const spec = BUS_MODELS[bus.modelId];
        if (spec) {
          fixedDailyOpex += scaleOpexCents(spec.dailyUpkeepCents, difficulty);
        }
      }
    }
    for (const loan of company.loans) {
      fixedDailyOpex += Math.round(loan.remainingPrincipalCents * loan.dailyInterestRate);
    }

    const history = company.ledgerHistory;
    let targetDailySurplus = 0;
    const minProjectionWindowSec = 1800; // 30 in-game minutes soft minimum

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
        const todayRevenue =
          company.todayLedger.fareRevenueCents + company.todayLedger.eventBonusCents;
        const projectedDailyRev = (todayRevenue / demandWeightedSec) * 86400;
        const projectedDailyFuel = (company.todayLedger.busFuelCents / daySecElapsed) * 86400;
        todayProjected = projectedDailyRev - fixedDailyOpex - projectedDailyFuel;
      }
      targetDailySurplus = histAvg * (1 - todayWeight) + todayProjected * todayWeight;
    } else {
      // Day 1: integrate the normalized 24h demand curve over [startOfDaySec, simTimeSec]
      // (with a soft 30-min window floor) so revenue projections stay honest from the first hour.
      const windowEndSec = Math.max(state.simTimeSec, dayStartSec + minProjectionWindowSec);
      const demandWeightedSec = Math.max(
        minProjectionWindowSec,
        integrateDemandCurveSec(dayStartSec, windowEndSec)
      );
      const fuelDenomSec = Math.max(minProjectionWindowSec, daySecElapsed);
      const todayRevenue =
        company.todayLedger.fareRevenueCents + company.todayLedger.eventBonusCents;
      const projectedDailyRev = (todayRevenue / demandWeightedSec) * 86400;
      const projectedDailyFuel = (company.todayLedger.busFuelCents / fuelDenomSec) * 86400;
      targetDailySurplus = projectedDailyRev - fixedDailyOpex - projectedDailyFuel;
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

    for (const perf of Object.values(company.linePerformance)) {
      perf.lastDayRevenueCents = perf.todayRevenueCents;
      perf.lastDayCostCents = perf.todayCostCents;
      perf.lastDayBoardings = perf.todayBoardings;
      perf.todayRevenueCents = 0;
      perf.todayCostCents = 0;
      perf.todayBoardings = 0;
      perf.todayAbandoned = 0;
    }
  }
}
