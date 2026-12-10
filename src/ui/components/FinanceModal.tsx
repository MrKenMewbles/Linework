import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  Compass,
  Landmark,
  LifeBuoy,
  Lock,
  Receipt,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  BUS_MODELS,
  CRISIS_GRANT_CENTS,
  ECONOMY_CONFIG,
  LOAN_OFFERS,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  STOP_DAILY_UPKEEP_CENTS,
  TIME_CONFIG,
  computeFareDemandFactor,
  computeLedgerOperatingSurplusCents,
  getDifficultyPreset,
  scaleOpexCents,
  type DailyLedger,
  type GameHudSnapshot,
  type LoanTierId,
} from '../../core';
import { fmtEuro, fmtEuroExact } from '../utils/format';
import { InfoTip, ModeGlyph } from './InfoTip';
import {
  DualComparisonChart,
  SmoothProfitAreaChart,
  type ComparisonPoint,
  type ProfitPoint,
} from './charts/FinanceSvgCharts';

export type FinanceModalTab = 'overview' | 'charts' | 'ledger' | 'tariffs';

interface FinanceModalProps {
  open: boolean;
  onClose: () => void;
  snapshot: GameHudSnapshot;
  globalFareDraft: number;
  setGlobalFareDraft: (fareCents: number) => void;
  onSetAllFares: (fareCents: number) => void;
  onTakeLoan: (tierId: LoanTierId) => void;
  onRepayLoan: (loanId: string) => void;
  onClaimCrisisGrant: () => void;
  onOpenLineStats: (lineId: string) => void;
  onOpenModeSplit: (lineId: string | null) => void;
  initialTab?: FinanceModalTab;
}

function sumLedgers(ledgers: DailyLedger[]): DailyLedger {
  const acc: DailyLedger = {
    day: ledgers.length,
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
  for (const l of ledgers) {
    acc.fareRevenueCents += l.fareRevenueCents;
    acc.subsidyRevenueCents += l.subsidyRevenueCents ?? 0;
    acc.totalPaxKm += l.totalPaxKm ?? 0;
    acc.totalDrivenKm += l.totalDrivenKm ?? 0;
    acc.seatKmDelivered += l.seatKmDelivered ?? 0;
    acc.drivenPaxKm += l.drivenPaxKm ?? 0;
    acc.eventBonusCents += l.eventBonusCents;
    acc.busUpkeepCents += l.busUpkeepCents;
    acc.busFuelCents += l.busFuelCents;
    acc.stopUpkeepCents += l.stopUpkeepCents;
    acc.loanInterestCents += l.loanInterestCents;
    acc.loanPrincipalCents += l.loanPrincipalCents;
    acc.capexCents += l.capexCents;
    acc.busSaleCents += l.busSaleCents;
    acc.passengersCarried += l.passengersCarried;
    acc.passengersAbandoned += l.passengersAbandoned;
  }
  return acc;
}

export const FinanceModal: React.FC<FinanceModalProps> = ({
  open,
  onClose,
  snapshot,
  globalFareDraft,
  setGlobalFareDraft,
  onSetAllFares,
  onTakeLoan,
  onRepayLoan,
  onClaimCrisisGrant,
  onOpenLineStats,
  onOpenModeSplit,
  initialTab = 'overview',
}) => {
  const [tab, setTab] = useState<FinanceModalTab>(initialTab);
  const [chartScale, setChartScale] = useState<'hourly' | 'daily'>('hourly');
  const [overlayMode, setOverlayMode] = useState<'none' | 'cash' | 'capex'>('cash');
  const [ledgerPeriod, setLedgerPeriod] = useState<'today' | 'yesterday' | 'all'>('today');

  const preset = getDifficultyPreset(snapshot.difficulty);
  const isSandbox = preset.infiniteCash;
  const grantThresholdStr = Math.round(
    ECONOMY_CONFIG.crisisGrantMaxCashCents / 100
  ).toLocaleString('ru-RU');

  const myLines = useMemo(
    () => snapshot.lines.filter((l) => l.companyId === snapshot.companyId),
    [snapshot.lines, snapshot.companyId]
  );

  const myBusCount = useMemo(
    () => snapshot.buses.filter((b) => b.companyId === snapshot.companyId).length,
    [snapshot.buses, snapshot.companyId]
  );

  const myStopCount = useMemo(
    () => snapshot.stops.filter((s) => s.companyId === snapshot.companyId).length,
    [snapshot.stops, snapshot.companyId]
  );

  const lastCompletedLedger =
    snapshot.ledgerHistory.length > 0
      ? snapshot.ledgerHistory[snapshot.ledgerHistory.length - 1]
      : null;

  const activeLedger = useMemo(() => {
    if (ledgerPeriod === 'yesterday' && lastCompletedLedger) return lastCompletedLedger;
    if (ledgerPeriod === 'all') {
      return sumLedgers([...snapshot.ledgerHistory, snapshot.todayLedger]);
    }
    return snapshot.todayLedger;
  }, [ledgerPeriod, lastCompletedLedger, snapshot.ledgerHistory, snapshot.todayLedger]);

  const hourlyProfitPoints: ProfitPoint[] = useMemo(
    () =>
      (snapshot.hourlyHistory ?? []).map((pt) => ({
        label: `${String(pt.hourOfDay).padStart(2, '0')}:00`,
        subLabel: `День ${pt.day} · ${String(pt.hourOfDay).padStart(2, '0')}:00`,
        netCents: pt.netOperatingCents,
        revenueCents: pt.fareRevenueCents + pt.subsidyRevenueCents,
        costCents: pt.opexCents,
        pax: pt.passengersCarried,
      })),
    [snapshot.hourlyHistory]
  );

  const dailyLedgers = useMemo(
    () => [...snapshot.ledgerHistory, snapshot.todayLedger],
    [snapshot.ledgerHistory, snapshot.todayLedger]
  );

  const dailyProfitPoints: ProfitPoint[] = useMemo(
    () =>
      dailyLedgers.map((l, idx) => {
        const rev = l.fareRevenueCents + (l.subsidyRevenueCents ?? 0);
        const opex =
          l.busUpkeepCents + l.busFuelCents + l.stopUpkeepCents + l.loanInterestCents;
        const isCurrent = idx === dailyLedgers.length - 1;
        return {
          label: `Д${l.day}`,
          subLabel: isCurrent ? `День ${l.day} (идёт)` : `День ${l.day}`,
          netCents: rev - opex,
          revenueCents: rev,
          costCents: opex,
          pax: l.passengersCarried,
        };
      }),
    [dailyLedgers]
  );

  const hourlyComparisonPoints: ComparisonPoint[] = useMemo(
    () =>
      (snapshot.hourlyHistory ?? []).map((pt) => ({
        label: `${String(pt.hourOfDay).padStart(2, '0')}:00`,
        subLabel: `День ${pt.day} · ${String(pt.hourOfDay).padStart(2, '0')}:00`,
        revenueCents: pt.fareRevenueCents + pt.subsidyRevenueCents,
        opexCents: pt.opexCents,
        cashCents: pt.cashCents,
        capexCents: pt.capexCents,
      })),
    [snapshot.hourlyHistory]
  );

  const dailyComparisonPoints: ComparisonPoint[] = useMemo(
    () =>
      dailyLedgers.map((l, idx) => ({
        label: `Д${l.day}`,
        subLabel: idx === dailyLedgers.length - 1 ? `День ${l.day} (идёт)` : `День ${l.day}`,
        revenueCents: l.fareRevenueCents + (l.subsidyRevenueCents ?? 0),
        opexCents: l.busUpkeepCents + l.busFuelCents + l.stopUpkeepCents + l.loanInterestCents,
        capexCents: l.capexCents,
      })),
    [dailyLedgers]
  );

  const fareCurveSvg = useMemo(() => {
    const pts: Array<{ fare: number; demand: number }> = [];
    for (let f = MIN_FARE_CENTS; f <= MAX_FARE_CENTS; f += 20) {
      pts.push({
        fare: f,
        demand: computeFareDemandFactor(f, preset.fareSensitivityMult) * 100,
      });
    }
    return pts;
  }, [preset.fareSensitivityMult]);

  if (!open) return null;

  const todayL = snapshot.todayLedger;
  const todayOpRev = todayL.fareRevenueCents + (todayL.subsidyRevenueCents ?? 0);
  const todayTotalRev = todayOpRev + todayL.eventBonusCents;
  const todayOpex =
    todayL.busUpkeepCents +
    todayL.busFuelCents +
    todayL.stopUpkeepCents +
    todayL.loanInterestCents;
  const marginPct =
    todayOpRev > 0 ? Math.round(((todayOpRev - todayOpex) / todayOpRev) * 100) : 0;

  const daySec = ((snapshot.simTimeSec % 86400) + 86400) % 86400;
  const elapsedTodaySec =
    snapshot.day === 1 ? Math.max(0, daySec - TIME_CONFIG.startOfDaySec) : daySec;
  const elapsedPct = Math.min(100, Math.round((elapsedTodaySec / 86400) * 100));

  let rawFleetDaily = 0;
  for (const b of snapshot.buses) {
    if (b.companyId === snapshot.companyId) {
      rawFleetDaily += BUS_MODELS[b.modelId]?.dailyUpkeepCents ?? 0;
    }
  }
  const scaledFleetDaily = Math.round(scaleOpexCents(rawFleetDaily, snapshot.difficulty));
  const scaledStopDaily = Math.round(
    scaleOpexCents(STOP_DAILY_UPKEEP_CENTS, snapshot.difficulty)
  );

  const seatKmDelivered = todayL.seatKmDelivered ?? 0;
  const drivenPaxKm = todayL.drivenPaxKm ?? 0;
  const totalPaxKm = todayL.totalPaxKm ?? 0;
  const actualLoadRatio = seatKmDelivered > 0 ? drivenPaxKm / seatKmDelivered : 0;
  const actualLoadPct =
    seatKmDelivered > 0 ? Math.min(100, Math.round(actualLoadRatio * 100)) : 0;

  const baseDifficultyPct = Math.max(8, Math.min(85, Math.round(20 * preset.opexMult)));
  const elapsedTodayFrac = Math.max(0.01, elapsedTodaySec / 86400);
  const estimatedInfraDaily = Math.max(
    myStopCount * scaledStopDaily,
    elapsedTodaySec >= 300 ? todayL.stopUpkeepCents / elapsedTodayFrac : 0
  );
  const estimatedLoanInterestDaily = snapshot.loans.reduce(
    (s, loan) => s + loan.remainingPrincipalCents * loan.dailyInterestRate,
    0
  );

  let fareSum = 0;
  let fareWeight = 0;
  let unpairedNonLoopStops = 0;
  let totalRouteStops = 0;
  const stopById = new Map(snapshot.stops.map((s) => [s.id, s]));
  for (const line of myLines) {
    const w = Math.max(1, line.busCount);
    fareSum += line.fareCents * w;
    fareWeight += w;
    if (!line.isLoop) {
      const lineStopSet = new Set(line.stopIds);
      for (let i = 0; i < line.stopIds.length; i++) {
        const s = stopById.get(line.stopIds[i]);
        totalRouteStops += 1;
        if (s?.pairedStopId) {
          if (!lineStopSet.has(s.pairedStopId)) unpairedNonLoopStops += 1;
        } else if (i > 0 && i < line.stopIds.length - 1) {
          unpairedNonLoopStops += 1;
        }
      }
    }
  }
  const avgLineFare =
    fareWeight > 0 ? fareSum / fareWeight : ECONOMY_CONFIG.defaultFarePerKmCents;
  const defaultYieldPerKm =
    ECONOMY_CONFIG.defaultFarePerKmCents + ECONOMY_CONFIG.subsidyPerKmCents;
  const actualYieldPerKm = Math.max(40, avgLineFare + ECONOMY_CONFIG.subsidyPerKmCents);
  const yieldAdjust = defaultYieldPerKm / actualYieldPerKm;

  const liveDetourRatio =
    totalPaxKm >= 0.3 && drivenPaxKm >= totalPaxKm
      ? Math.min(2.2, Math.max(1.0, drivenPaxKm / totalPaxKm))
      : 1.0;
  const structuralUnpairedRatio =
    totalRouteStops > 0 ? unpairedNonLoopStops / totalRouteStops : 0;
  const effectiveDetourMult = Math.max(
    liveDetourRatio,
    1 + Math.min(0.25, structuralUnpairedRatio * 0.22)
  );
  const detourOverheadPct = Math.round((effectiveDetourMult - 1) * 100);

  const refVehicleBePct = 20 * 0.92 * preset.opexMult;
  const costMultiplierOverVehicle =
    scaledFleetDaily > 0
      ? 1 + (estimatedInfraDaily + estimatedLoanInterestDaily) / scaledFleetDaily
      : 1.08;
  const structuralBePct =
    refVehicleBePct * costMultiplierOverVehicle * yieldAdjust * effectiveDetourMult;

  const empiricalSampleWeight =
    seatKmDelivered >= 4 && drivenPaxKm >= 0.3 && todayOpRev >= 50
      ? Math.min(1, drivenPaxKm / 3.0)
      : 0;
  const empiricalBePct =
    empiricalSampleWeight > 0
      ? Math.min(98, Math.max(5, actualLoadRatio * (todayOpex / todayOpRev) * 100))
      : structuralBePct;

  let breakEvenTargetPct = Math.max(
    6,
    Math.min(
      96,
      Math.round(
        structuralBePct * (1 - empiricalSampleWeight) + empiricalBePct * empiricalSampleWeight
      )
    )
  );
  if (empiricalSampleWeight >= 0.85 && todayOpRev > 0) {
    if (todayOpRev < todayOpex && breakEvenTargetPct <= actualLoadPct) {
      breakEvenTargetPct = Math.min(96, actualLoadPct + 1);
    } else if (todayOpRev >= todayOpex && breakEvenTargetPct > actualLoadPct) {
      breakEvenTargetPct = Math.max(6, actualLoadPct);
    }
  }
  const isBreakEvenReached =
    empiricalSampleWeight >= 0.85 && todayOpRev > 0
      ? todayOpRev >= todayOpex
      : actualLoadPct >= breakEvenTargetPct;

  const revTotalForBar = Math.max(1, todayTotalRev);
  const opexTotalForBar = Math.max(1, todayOpex);

  const ledgerNetCents = computeLedgerOperatingSurplusCents(activeLedger);
  const sortedLinesByProfit = [...myLines].sort(
    (a, b) =>
      b.performance.todayRevenueCents -
      b.performance.todayCostCents -
      (a.performance.todayRevenueCents - a.performance.todayCostCents)
  );
  const maxAbsLineProfit = Math.max(
    100,
    ...sortedLinesByProfit.map((l) =>
      Math.abs(l.performance.todayRevenueCents - l.performance.todayCostCents)
    )
  );

  const demandPct = Math.round(
    computeFareDemandFactor(globalFareDraft, preset.fareSensitivityMult) * 100
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-[#0A1120] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <TrendingUp className="w-5 h-5 text-sky-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white truncate">Финансовый центр</h2>
              <p className="text-xs text-slate-400 font-mono tabular-nums truncate">
                День {snapshot.day} · {snapshot.timeOfDayLabel} · {preset.name}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="Закрыть финансовый центр"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1.5 px-5 py-2.5 border-b border-slate-800/80 bg-[#0B1324] overflow-x-auto shrink-0">
          {(
            [
              ['overview', 'Обзор', BarChart3],
              ['charts', 'Графики', TrendingUp],
              ['ledger', 'Отчёт и линии', Receipt],
              ['tariffs', 'Тарифы и кредиты', Landmark],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                tab === id
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* TAB 1: OVERVIEW */}
          {tab === 'overview' && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800">
                  <div className="text-[11px] text-slate-400">Текущий баланс</div>
                  <div className="mt-1 font-mono tabular-nums text-lg font-bold text-white">
                    {isSandbox ? '∞ (Песочница)' : fmtEuro(snapshot.cashCents)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                    Рейтинг: {snapshot.starRating}★
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800">
                  <div className="text-[11px] text-slate-400">Операционный прогноз</div>
                  <div
                    className={`mt-1 font-mono tabular-nums text-lg font-bold ${
                      snapshot.operatingSurplusCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {fmtEuro(snapshot.operatingSurplusCents, true)}/д
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                    {fmtEuro(snapshot.operatingPerHourCents, true)}/ч
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800">
                  <div className="text-[11px] text-slate-400">Перевезено сегодня</div>
                  <div className="mt-1 font-mono tabular-nums text-lg font-bold text-sky-300">
                    {todayL.passengersCarried.toLocaleString('ru-RU')} пас.
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                    Отказов: {todayL.passengersAbandoned}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/85 border border-slate-800">
                  <div className="text-[11px] text-slate-400">Операционная маржа</div>
                  <div
                    className={`mt-1 font-mono tabular-nums text-lg font-bold ${
                      marginPct >= 15
                        ? 'text-emerald-400'
                        : marginPct >= 0
                          ? 'text-amber-300'
                          : 'text-rose-400'
                    }`}
                  >
                    {todayOpRev > 0 ? `${marginPct}%` : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                    Пройдено суток: {elapsedPct}%
                  </div>
                </div>
              </div>

              {/* Dynamic Break-even Load Meter */}
              <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-white">
                    <span>Шкала безубыточности сети</span>
                    <InfoTip
                      align="left"
                      text={`Базовый ориентир сложности «${preset.name}» — ~${baseDifficultyPct}%, но реальный порог меняется от числа остановок, кредитов, тарифа и холостого пробега на разворотах без пассажиров.`}
                    />
                  </div>
                  <div className="font-mono tabular-nums text-xs">
                    <span
                      className={
                        isBreakEvenReached
                          ? 'text-emerald-400 font-bold'
                          : 'text-amber-300 font-bold'
                      }
                    >
                      {actualLoadPct}%
                    </span>{' '}
                    <span className="text-slate-400">
                      / факт. порог ~{breakEvenTargetPct}% (база {baseDifficultyPct}%)
                    </span>
                  </div>
                </div>

                <div className="relative h-3.5 rounded-full bg-slate-950 border border-slate-700/80 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      isBreakEvenReached ? 'bg-emerald-500' : 'bg-amber-400'
                    }`}
                    style={{ width: `${Math.max(2, actualLoadPct)}%` }}
                  />
                  <div
                    className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_6px_#ffffff]"
                    style={{ left: `${Math.min(98, Math.max(2, breakEvenTargetPct))}%` }}
                    title={`Фактическая точка безубыточности: ~${breakEvenTargetPct}%`}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                  <span>
                    {isBreakEvenReached
                      ? 'Загрузка перекрывает реальные расходы — сеть работает в плюс.'
                      : `При текущих расходах и трассах для выхода в ноль нужно ~${breakEvenTargetPct}% загрузки.`}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">
                    {(todayL.totalDrivenKm ?? 0).toFixed(1)} км пробега
                  </span>
                </div>

                <div className="text-[11px] text-slate-400 leading-relaxed pt-1 border-t border-slate-800/70">
                  {detourOverheadPct >= 6 || unpairedNonLoopStops > 0
                    ? `Холостой пробег и развороты на конечных без пассажиров (перепробег +${detourOverheadPct}%${
                        unpairedNonLoopStops > 0
                          ? `, односторонних остановок: ${unpairedNonLoopStops}`
                          : ''
                      }) поднимают порог — ставьте парные остановки на встречной стороне улицы.`
                    : snapshot.loans.length > 0
                      ? 'Активные кредиты и содержание остановок/полос сдвигают планку безубыточности выше базовой.'
                      : 'Порог учитывает сложность, содержание инфраструктуры, проценты по займам и холостые развороты на конечных без пассажиров.'}
                </div>
              </div>

              {/* Two 100% Stacked Breakdown Bars */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Revenue Mix */}
                <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">Структура доходов сегодня</span>
                    <span className="font-mono tabular-nums font-bold text-emerald-400">
                      {fmtEuro(todayTotalRev, true)}
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-950 overflow-hidden flex border border-slate-800">
                    {todayTotalRev > 0 && (
                      <>
                        <div
                          className="bg-emerald-500"
                          style={{ width: `${(todayL.fareRevenueCents / revTotalForBar) * 100}%` }}
                          title="Билеты"
                        />
                        <div
                          className="bg-sky-400"
                          style={{
                            width: `${((todayL.subsidyRevenueCents ?? 0) / revTotalForBar) * 100}%`,
                          }}
                          title="Субсидия города"
                        />
                        <div
                          className="bg-amber-400"
                          style={{ width: `${(todayL.eventBonusCents / revTotalForBar) * 100}%` }}
                          title="Контракты и гранты"
                        />
                      </>
                    )}
                  </div>
                  <div className="space-y-1 text-[11px]">
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-sm bg-emerald-500" />
                        Билеты
                      </span>
                      <span className="font-mono tabular-nums">
                        {fmtEuroExact(todayL.fareRevenueCents)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-sm bg-sky-400" />
                        Субсидия города ({(todayL.totalPaxKm ?? 0).toFixed(1)} пасс·км)
                      </span>
                      <span className="font-mono tabular-nums">
                        {fmtEuroExact(todayL.subsidyRevenueCents ?? 0)}
                      </span>
                    </div>
                    {todayL.eventBonusCents > 0 && (
                      <div className="flex items-center justify-between text-slate-300">
                        <span className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-sm bg-amber-400" />
                          Контракты и бонусы
                        </span>
                        <span className="font-mono tabular-nums">
                          {fmtEuroExact(todayL.eventBonusCents)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Expenses Mix */}
                <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">Структура затрат</span>
                    <span className="font-mono tabular-nums font-bold text-rose-400">
                      -{fmtEuro(todayOpex)}
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-950 overflow-hidden flex border border-slate-800">
                    {todayOpex > 0 && (
                      <>
                        <div
                          className="bg-sky-400"
                          style={{ width: `${(todayL.busUpkeepCents / opexTotalForBar) * 100}%` }}
                          title="Обслуживание парка"
                        />
                        <div
                          className="bg-amber-400"
                          style={{ width: `${(todayL.busFuelCents / opexTotalForBar) * 100}%` }}
                          title="Топливо / износ"
                        />
                        <div
                          className="bg-violet-400"
                          style={{ width: `${(todayL.stopUpkeepCents / opexTotalForBar) * 100}%` }}
                          title="Инфраструктура"
                        />
                        <div
                          className="bg-rose-500"
                          style={{ width: `${(todayL.loanInterestCents / opexTotalForBar) * 100}%` }}
                          title="Проценты по кредитам"
                        />
                      </>
                    )}
                  </div>
                  <div className="space-y-1 text-[11px]">
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-sm bg-sky-400" />
                        Обслуживание парка ({myBusCount} ед.)
                      </span>
                      <span className="font-mono tabular-nums">
                        {fmtEuroExact(todayL.busUpkeepCents)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-sm bg-amber-400" />
                        Топливо / пробег
                      </span>
                      <span className="font-mono tabular-nums">
                        {fmtEuroExact(todayL.busFuelCents)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-sm bg-violet-400" />
                        Инфраструктура ({myStopCount} ост.)
                        <InfoTip
                          align="left"
                          text="Содержание остановок, трамвайных платформ, выделенных автобусных полос и уличных трамвайных путей."
                        />
                      </span>
                      <span className="font-mono tabular-nums">
                        {fmtEuroExact(todayL.stopUpkeepCents)}
                      </span>
                    </div>
                    {todayL.loanInterestCents > 0 && (
                      <div className="flex items-center justify-between text-slate-300">
                        <span className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-sm bg-rose-500" />
                          Проценты по кредитам
                        </span>
                        <span className="font-mono tabular-nums">
                          {fmtEuroExact(todayL.loanInterestCents)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Bottom CTA + Loans Quick Status */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-900/75 border border-slate-800">
                <div className="text-xs text-slate-300">
                  {snapshot.loans.length > 0 ? (
                    <span>
                      Активные кредиты:{' '}
                      <strong className="text-amber-300 font-mono tabular-nums">
                        {snapshot.loans.length}/{ECONOMY_CONFIG.maxActiveLoans}
                      </strong>{' '}
                      · Остаток долга{' '}
                      <strong className="text-white font-mono tabular-nums">
                        {fmtEuro(
                          snapshot.loans.reduce((s, l) => s + l.remainingPrincipalCents, 0)
                        )}
                      </strong>
                    </span>
                  ) : (
                    <span>Кредитная нагрузка отсутствует.</span>
                  )}
                </div>

                <button
                  onClick={() => onOpenModeSplit(null)}
                  className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Compass className="w-4 h-4 text-emerald-300" />
                  Выбор пассажиров (ОТ vs Авто)
                </button>
              </div>
            </>
          )}

          {/* TAB 2: CHARTS */}
          {tab === 'charts' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-900 border border-slate-800">
                  <button
                    onClick={() => setChartScale('hourly')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap ${
                      chartScale === 'hourly'
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    По часам (48ч)
                  </button>
                  <button
                    onClick={() => setChartScale('daily')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap ${
                      chartScale === 'daily'
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    По дням ({dailyLedgers.length})
                  </button>
                </div>

                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                    Выше нуля (прибыль)
                  </span>
                  <span className="inline-flex items-center gap-1 ml-2">
                    <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                    Ниже нуля (убыток)
                  </span>
                </div>
              </div>

              {/* Chart 1: Smooth Profit Curve above/below zero */}
              <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">
                    Динамика чистой операционной прибыли
                  </span>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    Наведите на график для деталей
                  </span>
                </div>
                <SmoothProfitAreaChart
                  points={chartScale === 'hourly' ? hourlyProfitPoints : dailyProfitPoints}
                  height={220}
                  emptyMessage="График заполнится после завершения первого игрового часа (сейчас идёт 1-й час)."
                />
              </div>

              {/* Chart 2: Revenue vs Costs + Optional Cash/CAPEX overlay */}
              <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    Доходы и затраты
                  </span>
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        ['cash', '+ Баланс'],
                        ['capex', '+ Стройка'],
                        ['none', 'Только доходы и затраты'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        onClick={() => setOverlayMode(mode)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                          overlayMode === mode
                            ? 'bg-sky-500/20 border border-sky-400/60 text-sky-200'
                            : 'bg-slate-800 border border-slate-700 text-slate-400 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <DualComparisonChart
                  points={
                    chartScale === 'hourly' ? hourlyComparisonPoints : dailyComparisonPoints
                  }
                  overlayMode={
                    chartScale === 'daily' && overlayMode === 'cash' ? 'none' : overlayMode
                  }
                  height={200}
                />

                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-0.5 bg-emerald-500" />
                    Доход (билеты + субсидии)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-0.5 bg-rose-500" />
                    Операционные затраты
                  </span>
                  {chartScale === 'hourly' && overlayMode === 'cash' && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-3 h-0.5 bg-sky-400" />
                      Баланс счёта
                    </span>
                  )}
                  {overlayMode === 'capex' && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-amber-400/60" />
                      Разовые стройки / покупка (CAPEX)
                    </span>
                  )}
                </div>
              </div>
            </>
          )}

          {/* TAB 3: LEDGER & LINES */}
          {tab === 'ledger' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Itemized P&L Ledger */}
              <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">Детальный отчёт (P&L)</span>
                  <span
                    className={`font-mono tabular-nums text-sm font-bold ${
                      ledgerNetCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {fmtEuro(ledgerNetCents, true)}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px]">
                  <button
                    onClick={() => setLedgerPeriod('today')}
                    className={`py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                      ledgerPeriod === 'today'
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Сегодня (Д{snapshot.day})
                  </button>
                  <button
                    disabled={!lastCompletedLedger}
                    onClick={() => setLedgerPeriod('yesterday')}
                    className={`py-1 rounded-md font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
                      ledgerPeriod === 'yesterday'
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Вчера {lastCompletedLedger ? `(Д${lastCompletedLedger.day})` : ''}
                  </button>
                  <button
                    onClick={() => setLedgerPeriod('all')}
                    className={`py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                      ledgerPeriod === 'all'
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Всего ({snapshot.ledgerHistory.length + 1} дн.)
                  </button>
                </div>

                <div className="space-y-1.5 pt-1 border-t border-slate-800/80 text-slate-300">
                  <div className="flex items-center justify-between">
                    <span>Выручка с билетов ({activeLedger.passengersCarried} пас.)</span>
                    <span className="font-mono tabular-nums text-emerald-400">
                      {fmtEuroExact(activeLedger.fareRevenueCents, true)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>
                      Субсидия города ({(activeLedger.totalPaxKm ?? 0).toFixed(1)} пасс·км)
                    </span>
                    <span className="font-mono tabular-nums text-emerald-400">
                      {fmtEuroExact(activeLedger.subsidyRevenueCents ?? 0, true)}
                    </span>
                  </div>
                  {activeLedger.eventBonusCents > 0 && (
                    <div className="flex items-center justify-between">
                      <span>Контракты и гранты</span>
                      <span className="font-mono tabular-nums text-emerald-400">
                        {fmtEuroExact(activeLedger.eventBonusCents, true)}
                      </span>
                    </div>
                  )}

                  <div className="border-t border-slate-800/70 my-1.5" />

                  <div className="flex items-center justify-between">
                    <span>
                      Обслуживание парка ({myBusCount} ед.)
                      {ledgerPeriod === 'today' && scaledFleetDaily > 0 && (
                        <span className="text-[10px] text-slate-500 ml-1">
                          · {fmtEuro(scaledFleetDaily)}/сут
                        </span>
                      )}
                    </span>
                    <span className="font-mono tabular-nums text-rose-300">
                      -{fmtEuroExact(activeLedger.busUpkeepCents)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Топливо и пробег ({(activeLedger.totalDrivenKm ?? 0).toFixed(1)} км)</span>
                    <span className="font-mono tabular-nums text-rose-300">
                      -{fmtEuroExact(activeLedger.busFuelCents)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      Инфраструктура ({myStopCount} ост.)
                      <InfoTip
                        align="left"
                        text={`Остановки (${fmtEuro(scaledStopDaily)}/сут), трамвайные платформы, выделенные полосы и уличные трамвайные пути.`}
                      />
                    </span>
                    <span className="font-mono tabular-nums text-rose-300">
                      -{fmtEuroExact(activeLedger.stopUpkeepCents)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Проценты по кредитам</span>
                    <span className="font-mono tabular-nums text-rose-300">
                      -{fmtEuroExact(activeLedger.loanInterestCents)}
                    </span>
                  </div>

                  {(activeLedger.capexCents > 0 || activeLedger.busSaleCents > 0) && (
                    <>
                      <div className="border-t border-slate-800/70 my-1.5" />
                      {activeLedger.capexCents > 0 && (
                        <div className="flex items-center justify-between text-slate-400">
                          <span>Капитальные вложения (CAPEX)</span>
                          <span className="font-mono tabular-nums text-amber-300">
                            -{fmtEuro(activeLedger.capexCents)}
                          </span>
                        </div>
                      )}
                      {activeLedger.busSaleCents > 0 && (
                        <div className="flex items-center justify-between text-slate-400">
                          <span>Продажа транспорта</span>
                          <span className="font-mono tabular-nums text-sky-300">
                            +{fmtEuro(activeLedger.busSaleCents)}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Line Profitability Ranking */}
              <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">
                    Рейтинг прибыльности линий ({myLines.length})
                  </span>
                  <span className="text-[11px] text-slate-400">Сегодня · нажмите для деталей</span>
                </div>

                {sortedLinesByProfit.length === 0 ? (
                  <div className="py-8 text-center text-slate-500">
                    У компании пока нет маршрутов.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                    {sortedLinesByProfit.map((line) => {
                      const profit =
                        line.performance.todayRevenueCents - line.performance.todayCostCents;
                      const barPct = Math.min(
                        100,
                        Math.round((Math.abs(profit) / maxAbsLineProfit) * 100)
                      );
                      return (
                        <button
                          key={line.id}
                          onClick={() => {
                            onClose();
                            onOpenLineStats(line.id);
                          }}
                          className="w-full p-2.5 rounded-xl bg-slate-950/75 hover:bg-slate-800/80 border border-slate-800 hover:border-sky-500/50 text-left transition-colors cursor-pointer space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: line.color }}
                              />
                              <ModeGlyph
                                mode={line.mode}
                                className="w-3.5 h-3.5 text-slate-300 shrink-0"
                              />
                              <span className="font-semibold text-white truncate">
                                {line.code} · {line.name}
                              </span>
                            </div>
                            <span
                              className={`font-mono tabular-nums font-bold shrink-0 ${
                                profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {fmtEuro(profit, true)}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 text-[10px] text-slate-400 font-mono tabular-nums">
                            <span>{line.performance.todayBoardings} пас.</span>
                            <span>· Загр. {Math.round(line.performance.avgOccupancyPct)}%</span>
                            <div className="flex-1 h-1.5 rounded-full bg-slate-900 overflow-hidden flex items-center">
                              <div className="w-1/2 flex justify-end">
                                {profit < 0 && (
                                  <div
                                    className="h-1.5 rounded-l-full bg-rose-500"
                                    style={{ width: `${barPct}%` }}
                                  />
                                )}
                              </div>
                              <div className="w-px h-2 bg-slate-600" />
                              <div className="w-1/2">
                                {profit >= 0 && (
                                  <div
                                    className="h-1.5 rounded-r-full bg-emerald-500"
                                    style={{ width: `${barPct}%` }}
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: TARIFFS, LOANS & GRANT */}
          {tab === 'tariffs' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Fare Policy & Elasticity Curve */}
              <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-white">Единая тарифная политика</h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Доход перевозчика: €{(globalFareDraft / 100).toFixed(2)}/км + €
                      {(ECONOMY_CONFIG.subsidyPerKmCents / 100).toFixed(2)}/км субсидия города
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-base font-bold text-sky-300 shrink-0">
                    €{(globalFareDraft / 100).toFixed(2)}/км
                  </span>
                </div>

                <input
                  type="range"
                  min={MIN_FARE_CENTS}
                  max={MAX_FARE_CENTS}
                  step={10}
                  value={globalFareDraft}
                  onChange={(e) => setGlobalFareDraft(Number(e.target.value))}
                  className="w-full accent-sky-400 cursor-pointer"
                />

                {/* Demand elasticity mini SVG */}
                <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">
                      Кривая спроса ({preset.name})
                    </span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        demandPct >= 95
                          ? 'text-emerald-400'
                          : demandPct >= 55
                            ? 'text-amber-300'
                            : 'text-rose-400'
                      }`}
                    >
                      Отклик: {demandPct}%
                    </span>
                  </div>
                  <svg viewBox="0 0 280 72" className="w-full h-18 select-none">
                    <line x1="12" y1="60" x2="268" y2="60" stroke="#1e293b" strokeWidth="1" />
                    <path
                      d={fareCurveSvg
                        .map((pt, idx) => {
                          const x =
                            12 +
                            ((pt.fare - MIN_FARE_CENTS) / (MAX_FARE_CENTS - MIN_FARE_CENTS)) * 256;
                          const y = 60 - Math.min(100, pt.demand / 1.45) * 0.48;
                          return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
                        })
                        .join(' ')}
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                    {(() => {
                      const cx =
                        12 +
                        ((globalFareDraft - MIN_FARE_CENTS) /
                          (MAX_FARE_CENTS - MIN_FARE_CENTS)) *
                          256;
                      const cy = 60 - Math.min(100, demandPct / 1.45) * 0.48;
                      return (
                        <circle
                          cx={cx}
                          cy={cy}
                          r="4.5"
                          fill="#10b981"
                          stroke="#ffffff"
                          strokeWidth="1.5"
                        />
                      );
                    })()}
                  </svg>
                </div>

                <button
                  onClick={() => onSetAllFares(globalFareDraft)}
                  className="w-full min-h-[40px] flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold cursor-pointer whitespace-nowrap"
                >
                  <Check className="w-4 h-4" />
                  Применить €{(globalFareDraft / 100).toFixed(2)}/км ко всем линиям
                </button>
              </div>

              {/* Bank Loans & Crisis Grant */}
              <div className="space-y-3">
                <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">
                      Банковские кредиты ({snapshot.loans.length}/{ECONOMY_CONFIG.maxActiveLoans})
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-400">
                      Профицит: {fmtEuro(snapshot.operatingSurplusCents, true)}/д
                    </span>
                  </div>

                  <div className="space-y-2">
                    {(Object.keys(LOAN_OFFERS) as LoanTierId[]).map((tid) => {
                      const offer = LOAN_OFFERS[tid];
                      const starsOk = snapshot.starRating >= offer.minStars;
                      const surplusOk =
                        snapshot.operatingSurplusCents >= offer.minOperatingSurplusCents;
                      const slotsOk = snapshot.loans.length < ECONOMY_CONFIG.maxActiveLoans;
                      const canTake = !isSandbox && starsOk && surplusOk && slotsOk;

                      let lockReason = '';
                      if (isSandbox) lockReason = 'Не нужен в песочнице';
                      else if (!slotsOk) lockReason = `Лимит ${ECONOMY_CONFIG.maxActiveLoans} кредита`;
                      else if (!starsOk) lockReason = `Нужно ${offer.minStars}★`;
                      else if (!surplusOk) {
                        lockReason = `Нужна прибыль ≥ ${fmtEuro(offer.minOperatingSurplusCents)}/д`;
                      }

                      return (
                        <div
                          key={tid}
                          className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-slate-950/75 border border-slate-800"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-white flex items-center gap-2">
                              <span>{offer.name}</span>
                              <span className="font-mono tabular-nums text-sky-300">
                                {fmtEuro(offer.principalCents)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                              {offer.termDays} дн. · {(offer.dailyInterestRate * 100).toFixed(1)}%/д
                            </div>
                          </div>

                          <button
                            disabled={!canTake}
                            onClick={() => onTakeLoan(tid)}
                            className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0 flex items-center gap-1"
                          >
                            {!canTake && <Lock className="w-3 h-3" />}
                            <span>{canTake ? 'Взять' : lockReason}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {snapshot.loans.length > 0 && (
                    <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                      <div className="text-[11px] text-slate-400 font-medium">Активные займы</div>
                      {snapshot.loans.map((loan) => (
                        <div
                          key={loan.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-800/75"
                        >
                          <div className="font-mono tabular-nums text-slate-200">
                            {loan.name} ·{' '}
                            <strong className="text-white">
                              {fmtEuro(loan.remainingPrincipalCents)}
                            </strong>{' '}
                            <span className="text-slate-400">({loan.daysRemaining} дн.)</span>
                          </div>
                          <button
                            disabled={
                              !isSandbox && snapshot.cashCents < loan.remainingPrincipalCents
                            }
                            onClick={() => onRepayLoan(loan.id)}
                            className="px-2.5 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 text-emerald-300 font-semibold cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                          >
                            Погасить
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {snapshot.crisisGrantAvailable && (
                  <div className="p-4 rounded-xl bg-amber-950/50 border border-amber-500/60 space-y-2">
                    <div className="flex items-center gap-2 text-amber-200 font-semibold">
                      <LifeBuoy className="w-4 h-4 text-amber-400 shrink-0" />
                      <span>Муниципальный антикризисный грант</span>
                    </div>
                    <p className="text-[11px] text-amber-100/85 leading-relaxed">
                      Баланс ниже €{grantThresholdStr} при операционном убытке и исчерпанных
                      кредитных лимитах. Город может разово выделить средства на спасение сети.
                    </p>
                    <button
                      onClick={onClaimCrisisGrant}
                      className="w-full min-h-[38px] px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Получить грант +{fmtEuro(CRISIS_GRANT_CENTS)}
                    </button>
                  </div>
                )}

                {!snapshot.crisisGrantAvailable && !preset.crisisGrantEnabled && !isSandbox && (
                  <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 flex items-center gap-2 text-[11px] text-slate-400">
                    <AlertTriangle className="w-4 h-4 text-slate-500 shrink-0" />
                    <span>На текущей сложности антикризисный грант отключён.</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
