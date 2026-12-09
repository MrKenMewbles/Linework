import React, { useState } from 'react';
import { Check } from 'lucide-react';
import {
  BUS_MODELS,
  ECONOMY_CONFIG,
  LOAN_OFFERS,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  STOP_DAILY_UPKEEP_CENTS,
  computeFareDemandFactor,
  computeLedgerOperatingSurplusCents,
  scaleOpexCents,
  type GameHudSnapshot,
  type LoanTierId,
} from '../../../core';
import { fmtEuro, fmtEuroExact } from '../../utils/format';
import { InfoTip } from '../InfoTip';

interface FinancePanelProps {
  snapshot: GameHudSnapshot;
  globalFareDraft: number;
  setGlobalFareDraft: (fareCents: number) => void;
  onSetAllFares: (fareCents: number) => void;
  onTakeLoan: (tierId: LoanTierId) => void;
  onRepayLoan: (loanId: string) => void;
}

const DAY1_START_SEC = 7.5 * 3600; // 07:30 start of Day 1

function formatElapsedDuration(elapsedSec: number): string {
  const totalMin = Math.max(0, Math.floor(elapsedSec / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} мин`;
  return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
}

export const FinancePanel: React.FC<FinancePanelProps> = ({
  snapshot,
  globalFareDraft,
  setGlobalFareDraft,
  onSetAllFares,
  onTakeLoan,
  onRepayLoan,
}) => {
  const [viewMode, setViewMode] = useState<'today' | 'yesterday'>('today');
  const lastCompletedLedger =
    snapshot.ledgerHistory.length > 0
      ? snapshot.ledgerHistory[snapshot.ledgerHistory.length - 1]
      : null;

  const showingYesterday = viewMode === 'yesterday' && lastCompletedLedger !== null;
  const activeLedger = showingYesterday ? lastCompletedLedger : snapshot.todayLedger;
  const ledgerNetCents = computeLedgerOperatingSurplusCents(activeLedger);

  // Full 24h fixed upkeep rates for the player's current fleet & stops (scaled by difficulty OPEX multiplier)
  let rawFleetUpkeepCents = 0;
  let myBusCount = 0;
  for (const b of snapshot.buses) {
    if (b.companyId !== snapshot.companyId) continue;
    myBusCount += 1;
    rawFleetUpkeepCents += BUS_MODELS[b.modelId]?.dailyUpkeepCents ?? 0;
  }
  const dailyFleetUpkeepCents = Math.round(scaleOpexCents(rawFleetUpkeepCents, snapshot.difficulty));
  let myStopCount = 0;
  let rawStopsUpkeepCents = 0;
  for (const s of snapshot.stops) {
    if (s.companyId === snapshot.companyId) {
      myStopCount += 1;
      rawStopsUpkeepCents +=
        s.stopKind === 'tram' ? ECONOMY_CONFIG.tramStopDailyUpkeepCents : STOP_DAILY_UPKEEP_CENTS;
    }
  }
  const scaledStopUpkeepCents = Math.round(
    scaleOpexCents(STOP_DAILY_UPKEEP_CENTS, snapshot.difficulty)
  );
  const dailyStopsUpkeepCents = Math.round(scaleOpexCents(rawStopsUpkeepCents, snapshot.difficulty));

  // Elapsed simulated time in the current day (Day 1 begins at 07:30)
  const daySec = ((snapshot.simTimeSec % 86400) + 86400) % 86400;
  const elapsedTodaySec =
    snapshot.day === 1 ? Math.max(0, daySec - DAY1_START_SEC) : daySec;
  const elapsedPct = Math.min(100, Math.round((elapsedTodaySec / 86400) * 100));

  // Real daily operational telemetry (with safe ?? 0 fallbacks for legacy saves)
  const drivenKm = activeLedger.totalDrivenKm ?? 0;
  const seatKmDelivered = activeLedger.seatKmDelivered ?? 0;
  const drivenPaxKm = activeLedger.drivenPaxKm ?? 0;
  const paidPaxKm = activeLedger.totalPaxKm ?? 0;
  const avgLoadPct =
    seatKmDelivered > 0 ? Math.min(100, Math.round((drivenPaxKm / seatKmDelivered) * 100)) : 0;
  const avgTripKm =
    activeLedger.passengersCarried > 0 ? paidPaxKm / activeLedger.passengersCarried : 0;

  return (
    <>
      {/* Clear Itemized Daily Report */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="font-semibold text-white flex items-center gap-1">
              {showingYesterday
                ? `Итог за день ${activeLedger.day}`
                : `День ${snapshot.day} · на ${snapshot.timeOfDayLabel}`}
              <InfoTip
                align="left"
                text="Фиксированное обслуживание транспорта и остановок списывается плавно в течение всех 24 игровых часов, а не разово в полночь. Поэтому утром первого дня начислена лишь небольшая доля от суточной ставки."
              />
            </span>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {showingYesterday
                ? 'Полные завершённые сутки (24 ч)'
                : `Накоплено за ${formatElapsedDuration(elapsedTodaySec)} (${elapsedPct}% суток)`}
            </div>
          </div>
          <span
            className={`font-mono tabular-nums font-bold shrink-0 ${
              ledgerNetCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {fmtEuro(ledgerNetCents, true)}
          </span>
        </div>

        {lastCompletedLedger && (
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-slate-950/80 border border-slate-800/80 text-[11px]">
            <button
              onClick={() => setViewMode('today')}
              className={`py-1 rounded-md font-medium transition cursor-pointer ${
                !showingYesterday
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Сегодня (Д{snapshot.day})
            </button>
            <button
              onClick={() => setViewMode('yesterday')}
              className={`py-1 rounded-md font-medium transition cursor-pointer ${
                showingYesterday
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Вчера (Д{lastCompletedLedger.day})
            </button>
          </div>
        )}

        <div className="space-y-1.5 pt-1.5 border-t border-slate-800/80 text-slate-300">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Выручка с билетов ({activeLedger.passengersCarried} пас.)
              <InfoTip
                align="left"
                text="Оплата пассажиров при высадке пропорционально кратчайшей дистанции по дорогам города по тарифу за км."
              />
            </span>
            <span className="font-mono tabular-nums text-emerald-400">
              {fmtEuroExact(activeLedger.fareRevenueCents, true)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Субсидия города ({(activeLedger.totalPaxKm ?? 0).toFixed(1)} пасс·км)
              <InfoTip
                align="left"
                text={`Муниципальная доплата €${(ECONOMY_CONFIG.subsidyPerKmCents / 100).toFixed(2)}/км за каждый пассажиро-километр по кратчайшей дороге.`}
              />
            </span>
            <span className="font-mono tabular-nums text-emerald-400">
              {fmtEuroExact(activeLedger.subsidyRevenueCents ?? 0, true)}
            </span>
          </div>

          {activeLedger.eventBonusCents > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span>Бонусы и контракты</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {fmtEuroExact(activeLedger.eventBonusCents, true)}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="flex items-center gap-1">
                Обслуживание ({myBusCount} ед.)
                <InfoTip
                  align="left"
                  text="Ежедневный техосмотр, зарплата водителей и амортизация автопарка. Списывается равномерно по минутам в течение 24 часов."
                />
              </span>
              {!showingYesterday && dailyFleetUpkeepCents > 0 && (
                <div className="text-[10px] text-slate-500 font-mono tabular-nums">
                  ставка {fmtEuro(dailyFleetUpkeepCents)}/сут
                </div>
              )}
            </div>
            <span className="font-mono tabular-nums text-rose-300 shrink-0">
              -{fmtEuroExact(activeLedger.busUpkeepCents)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Топливо / износ
              <InfoTip
                align="left"
                text="Расход топлива или энергии и пробеговый износ техники пропорционально пройденным километрам."
              />
            </span>
            <span className="font-mono tabular-nums text-rose-300 shrink-0">
              -{fmtEuroExact(activeLedger.busFuelCents)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="flex items-center gap-1">
                Содержание остановок ({myStopCount})
                <InfoTip
                  align="left"
                  text={`Уборка, освещение и обслуживание всех построенных остановок и станций (${fmtEuro(scaledStopUpkeepCents)}/сут за каждую).`}
                />
              </span>
              {!showingYesterday && dailyStopsUpkeepCents > 0 && (
                <div className="text-[10px] text-slate-500 font-mono tabular-nums">
                  ставка {fmtEuro(dailyStopsUpkeepCents)}/сут
                </div>
              )}
            </div>
            <span className="font-mono tabular-nums text-rose-300 shrink-0">
              -{fmtEuroExact(activeLedger.stopUpkeepCents)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Проценты по кредитам
              <InfoTip
                align="left"
                text="Ежедневные проценты банку по активным займам (списываются в конце суток)."
              />
            </span>
            <span className="font-mono tabular-nums text-rose-300 shrink-0">
              -{fmtEuroExact(activeLedger.loanInterestCents)}
            </span>
          </div>
        </div>

        {/* Compact daily fleet telemetry */}
        <div className="pt-1.5 border-t border-slate-800/80 text-[11px] text-slate-400 font-mono tabular-nums">
          Пробег: {drivenKm.toFixed(1)} км · Ср. загрузка: {avgLoadPct}% · Ср. поездка:{' '}
          {avgTripKm.toFixed(2)} км
        </div>

        {/* Full-day projected run-rate summary */}
        {!showingYesterday && (
          <div className="flex items-center justify-between pt-2 border-t border-slate-800/90 text-[11px]">
            <span className="text-slate-400 flex items-center gap-1">
              Прогноз за полные сутки
              <InfoTip
                align="left"
                text="Оценка суточного операционного баланса с учётом полных ставок обслуживания и текущего пассажиропотока (без разовых контрактов и бонусов)."
              />
            </span>
            <span
              className={`font-mono tabular-nums font-semibold ${
                snapshot.operatingSurplusCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {fmtEuro(snapshot.operatingSurplusCents, true)}/сут
            </span>
          </div>
        )}
      </div>

      {/* Global Ticket Tariff */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white flex items-center gap-1">
            Единый тариф (за км)
            <InfoTip
              align="left"
              text={`Устанавливает одинаковый тариф за км кратчайшей дороги на всех линиях. Базовая цена €${(ECONOMY_CONFIG.defaultFarePerKmCents / 100).toFixed(2)}/км (+€${(ECONOMY_CONFIG.subsidyPerKmCents / 100).toFixed(2)}/км субсидия города).`}
            />
          </span>
          <span className="font-mono tabular-nums text-sky-300 font-bold">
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
              computeFareDemandFactor(globalFareDraft) >= 0.95
                ? 'text-emerald-400'
                : computeFareDemandFactor(globalFareDraft) >= 0.55
                  ? 'text-amber-300'
                  : 'text-rose-400'
            }`}
          >
            Спрос: {Math.round(computeFareDemandFactor(globalFareDraft) * 100)}%
          </span>
          <button
            onClick={() => onSetAllFares(globalFareDraft)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            Применить
          </button>
        </div>
      </div>

      {/* Bank Loans */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white flex items-center gap-1">
            Кредиты ({snapshot.loans.length}/3)
            <InfoTip
              align="left"
              text="Позволяют быстро закупить транспорт или открыть новый район. Платёж списывается каждый игровой день автоматически."
            />
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(Object.keys(LOAN_OFFERS) as LoanTierId[]).map((tid) => {
            const offer = LOAN_OFFERS[tid];
            const locked = snapshot.starRating < offer.minStars;
            return (
              <button
                key={tid}
                disabled={locked || snapshot.loans.length >= 3}
                onClick={() => onTakeLoan(tid)}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-left transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <div className="font-semibold font-mono tabular-nums text-slate-100">
                  {fmtEuro(offer.principalCents)}
                </div>
                <div className="text-[11px] text-sky-400 mt-0.5">
                  {locked ? `${offer.minStars}★` : `${offer.termDays} дн.`}
                </div>
              </button>
            );
          })}
        </div>

        {snapshot.loans.length > 0 && (
          <div className="space-y-1 pt-1">
            {snapshot.loans.map((loan) => (
              <div
                key={loan.id}
                className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-800/75"
              >
                <span className="text-slate-200 font-mono tabular-nums">
                  {fmtEuro(loan.remainingPrincipalCents)} ({loan.daysRemaining} дн.)
                </span>
                <button
                  onClick={() => onRepayLoan(loan.id)}
                  className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                >
                  Погасить
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};
