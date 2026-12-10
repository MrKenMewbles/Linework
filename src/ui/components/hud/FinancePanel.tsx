import React from 'react';
import { BarChart3, Check, Compass, TrendingUp } from 'lucide-react';
import {
  ECONOMY_CONFIG,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  TIME_CONFIG,
  computeFareDemandFactor,
  computeLedgerOperatingSurplusCents,
  getDifficultyPreset,
  type GameHudSnapshot,
} from '../../../core';
import { fmtEuro } from '../../utils/format';
import { InfoTip } from '../InfoTip';
import { MiniProfitSparkline } from '../charts/FinanceSvgCharts';

interface FinancePanelProps {
  snapshot: GameHudSnapshot;
  globalFareDraft: number;
  setGlobalFareDraft: (fareCents: number) => void;
  onSetAllFares: (fareCents: number) => void;
  onOpenFinanceModal: () => void;
  onOpenModeSplit: () => void;
}

export const FinancePanel: React.FC<FinancePanelProps> = ({
  snapshot,
  globalFareDraft,
  setGlobalFareDraft,
  onSetAllFares,
  onOpenFinanceModal,
  onOpenModeSplit,
}) => {
  const preset = getDifficultyPreset(snapshot.difficulty);
  const isSandbox = preset.infiniteCash;
  const ledger = snapshot.todayLedger;
  const todayRevenue =
    ledger.fareRevenueCents + (ledger.subsidyRevenueCents ?? 0);
  const todayOpex =
    ledger.busUpkeepCents +
    ledger.busFuelCents +
    ledger.stopUpkeepCents +
    ledger.loanInterestCents;
  const todayActualNet = computeLedgerOperatingSurplusCents(ledger);

  const daySec = ((snapshot.simTimeSec % 86400) + 86400) % 86400;
  const elapsedTodaySec =
    snapshot.day === 1 ? Math.max(0, daySec - TIME_CONFIG.startOfDaySec) : daySec;
  const elapsedHours = Math.floor(elapsedTodaySec / 3600);
  const elapsedMin = Math.floor((elapsedTodaySec % 3600) / 60);

  const sparkPoints = (snapshot.hourlyHistory ?? []).slice(-24).map((pt) => ({
    label: `${String(pt.hourOfDay).padStart(2, '0')}:00`,
    netCents: pt.netOperatingCents,
  }));

  const demandPct = Math.round(
    computeFareDemandFactor(globalFareDraft, preset.fareSensitivityMult) * 100
  );

  return (
    <>
      {/* Balance + Operating Forecast */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] text-slate-400">Баланс компании</div>
            <div className="font-mono tabular-nums text-lg font-bold text-white leading-tight mt-0.5">
              {isSandbox ? '∞ (Песочница)' : fmtEuro(snapshot.cashCents)}
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] text-slate-400 flex items-center justify-end gap-1">
              Прогноз / сут
              <InfoTip
                align="right"
                text="Ожидаемый операционный баланс за 24 часа (билеты + субсидии минус содержание транспорта, топливо, инфраструктура и проценты)."
              />
            </div>
            <div
              className={`font-mono tabular-nums text-sm font-bold leading-tight mt-0.5 ${
                snapshot.operatingSurplusCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {fmtEuro(snapshot.operatingSurplusCents, true)}/д
            </div>
          </div>
        </div>

        {/* Mini TF3 Sparkline */}
        <MiniProfitSparkline points={sparkPoints} height={52} />

        {/* Compact Today Income, Expenses & Net */}
        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800/80 text-[11px]">
          <div className="min-w-0">
            <div className="text-[10px] text-slate-400 truncate">
              Доход · {elapsedHours}ч {elapsedMin}м
            </div>
            <div className="font-mono tabular-nums text-emerald-400 font-semibold mt-0.5">
              {fmtEuro(todayRevenue, true)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[10px] text-slate-400">Затраты</div>
            <div className="font-mono tabular-nums text-rose-300 font-semibold mt-0.5">
              -{fmtEuro(todayOpex)}
            </div>
          </div>
          <div className="min-w-0 text-right">
            <div className="text-[10px] text-slate-400 truncate">Накоплено</div>
            <div
              className={`font-mono tabular-nums font-semibold mt-0.5 ${
                todayActualNet >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {fmtEuro(todayActualNet, true)}
            </div>
          </div>
        </div>
      </div>

      {/* Global Fare Quick Slider */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white text-xs flex items-center gap-1">
            Единый тариф
            <InfoTip
              align="left"
              text={`Базовый тариф €${(ECONOMY_CONFIG.defaultFarePerKmCents / 100).toFixed(2)}/км + €${(ECONOMY_CONFIG.subsidyPerKmCents / 100).toFixed(2)}/км субсидия города за каждый пасс·км.`}
            />
          </span>
          <span className="font-mono tabular-nums text-sky-300 font-bold text-xs">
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
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span
            className={`font-mono tabular-nums ${
              demandPct >= 95
                ? 'text-emerald-400'
                : demandPct >= 55
                  ? 'text-amber-300'
                  : 'text-rose-400'
            }`}
          >
            Спрос: {demandPct}%
          </span>
          <button
            onClick={() => onSetAllFares(globalFareDraft)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Check className="w-3.5 h-3.5" />
            Применить
          </button>
        </div>
      </div>

      {/* Primary CTAs to TF3 Analytics Modals */}
      <div className="space-y-1.5">
        <button
          onClick={onOpenFinanceModal}
          className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/60 text-sky-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
        >
          <TrendingUp className="w-4 h-4 text-sky-300 shrink-0" />
          Финансовый центр и графики
        </button>

        <button
          onClick={onOpenModeSplit}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
        >
          <Compass className="w-4 h-4 text-emerald-400 shrink-0" />
          Выбор пассажиров (ОТ vs Авто)
        </button>
      </div>

      {snapshot.loans.length > 0 && (
        <button
          onClick={onOpenFinanceModal}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900/75 border border-slate-800 hover:border-slate-600 text-[11px] text-slate-300 cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-amber-400" />
            Активных кредитов: {snapshot.loans.length}/{ECONOMY_CONFIG.maxActiveLoans}
          </span>
          <span className="font-mono tabular-nums text-amber-300 font-semibold">
            {fmtEuro(
              snapshot.loans.reduce((s, l) => s + l.remainingPrincipalCents, 0)
            )}
          </span>
        </button>
      )}
    </>
  );
};
