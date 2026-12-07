import React from 'react';
import { Check } from 'lucide-react';
import {
  LOAN_OFFERS,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  computeFareDemandFactor,
  computeLedgerOperatingSurplusCents,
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

export const FinancePanel: React.FC<FinancePanelProps> = ({
  snapshot,
  globalFareDraft,
  setGlobalFareDraft,
  onSetAllFares,
  onTakeLoan,
  onRepayLoan,
}) => {
  const todayNetCents = computeLedgerOperatingSurplusCents(snapshot.todayLedger);

  return (
    <>
      {/* Clear Itemized Daily Report */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white flex items-center gap-1">
            Отчёт за день {snapshot.day}
            <InfoTip
              align="left"
              text="Все доходы и операционные расходы компании за текущие игровые сутки (без учёта разовой покупки машин и остановок)."
            />
          </span>
          <span
            className={`font-mono tabular-nums font-bold ${
              todayNetCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {fmtEuro(todayNetCents, true)}
          </span>
        </div>

        <div className="space-y-1.5 pt-1 border-t border-slate-800/80 text-slate-300">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Выручка с билетов ({snapshot.todayLedger.passengersCarried} пас.)
              <InfoTip
                align="left"
                text="Деньги, которые пассажиры заплатили при посадке на ваши маршруты сегодня."
              />
            </span>
            <span className="font-mono tabular-nums text-emerald-400">
              {fmtEuroExact(snapshot.todayLedger.fareRevenueCents, true)}
            </span>
          </div>

          {snapshot.todayLedger.eventBonusCents > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span>Бонусы городских событий</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {fmtEuroExact(snapshot.todayLedger.eventBonusCents, true)}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Обслуживание транспорта
              <InfoTip
                align="left"
                text="Ежедневный техосмотр, зарплата водителей и амортизация всего автопарка."
              />
            </span>
            <span className="font-mono tabular-nums text-rose-300">
              -{fmtEuroExact(snapshot.todayLedger.busUpkeepCents)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Топливо / энергия
              <InfoTip
                align="left"
                text="Расход дизеля или электричества пропорционально пройденным километрам."
              />
            </span>
            <span className="font-mono tabular-nums text-rose-300">
              -{fmtEuroExact(snapshot.todayLedger.busFuelCents)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Содержание остановок
              <InfoTip
                align="left"
                text="Уборка, освещение и обслуживание всех построенных остановок и станций."
              />
            </span>
            <span className="font-mono tabular-nums text-rose-300">
              -{fmtEuroExact(snapshot.todayLedger.stopUpkeepCents)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              Проценты по кредитам
              <InfoTip
                align="left"
                text="Ежедневные проценты банку по активным займам."
              />
            </span>
            <span className="font-mono tabular-nums text-rose-300">
              -{fmtEuroExact(snapshot.todayLedger.loanInterestCents)}
            </span>
          </div>
        </div>
      </div>

      {/* Global Ticket Tariff */}
      <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white flex items-center gap-1">
            Единый тариф билета
            <InfoTip
              align="left"
              text="Устанавливает одинаковую цену на всех линиях сразу. Чем выше цена выше €1.80, тем меньше горожан готовы ехать."
            />
          </span>
          <span className="font-mono tabular-nums text-sky-300 font-bold">
            €{(globalFareDraft / 100).toFixed(2)}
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
