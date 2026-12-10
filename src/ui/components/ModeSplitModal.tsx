import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  ShoppingBag,
  Wrench,
  X,
} from 'lucide-react';
import type { GameHudSnapshot, ModeSplitDetailedAnalytics } from '../../core';
import { TRANSIT_MODE_LABELS } from '../../core';
import { InfoTip, ModeGlyph } from './InfoTip';
import { ModeSplitDonutChart } from './charts/FinanceSvgCharts';

interface ModeSplitModalProps {
  open: boolean;
  onClose: () => void;
  analytics: ModeSplitDetailedAnalytics | null;
  myLines: GameHudSnapshot['lines'];
  selectedTargetLineId: string | null;
  onSelectTargetLineId: (lineId: string | null) => void;
  onOpenLineEditor?: (lineId: string) => void;
  onOpenShopForLine?: (lineId?: string) => void;
}

export const ModeSplitModal: React.FC<ModeSplitModalProps> = ({
  open,
  onClose,
  analytics,
  myLines,
  selectedTargetLineId,
  onSelectTargetLineId,
  onOpenLineEditor,
  onOpenShopForLine,
}) => {
  if (!open || !analytics) return null;

  const isLine = analytics.scope === 'line' && Boolean(analytics.targetLineId);
  const accentColor = analytics.targetLineColor ?? '#10b981';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-[#0A1120] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Compass className="w-5 h-5 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white truncate">
                Выбор пассажиров: транспорт vs авто
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Почему горожане садятся в ваш транспорт или выбирают другой способ поездки
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="Закрыть окно выбора пассажиров"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scope Selector Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 border-b border-slate-800/80 bg-[#0B1324] text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <label htmlFor="mode-split-scope" className="text-slate-400 shrink-0">
              Область анализа:
            </label>
            <select
              id="mode-split-scope"
              value={selectedTargetLineId ?? 'network'}
              onChange={(e) =>
                onSelectTargetLineId(e.target.value === 'network' ? null : e.target.value)
              }
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs font-medium cursor-pointer focus:outline-none focus:border-sky-400 max-w-xs truncate"
            >
              <option value="network">Вся сеть компании ({myLines.length} маршр.)</option>
              {myLines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} — {l.name} ({TRANSIT_MODE_LABELS[l.mode].name})
                </option>
              ))}
            </select>
          </div>

          {isLine && analytics.targetMode && (
            <div className="flex items-center gap-1.5 text-xs text-slate-300 shrink-0">
              <span
                className="w-2.5 h-2.5 rounded-full"
                style={{ backgroundColor: accentColor }}
              />
              <ModeGlyph mode={analytics.targetMode} className="w-4 h-4 text-sky-300" />
              <span className="font-semibold text-white">{analytics.targetLineCode}</span>
              <span className="text-slate-400 font-mono tabular-nums">
                · {analytics.busCount} ТС
              </span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Donut + Stacked Breakdown */}
          <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-4">
            <ModeSplitDonutChart
              chosenPct={analytics.chosenPct}
              carPct={analytics.carPct}
              walkPct={analytics.walkPct}
              otherOrLostPct={analytics.otherOrLostPct}
              accentColor={accentColor}
            />

            {/* Key Service Metrics Strip */}
            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-800/80">
              <div className="px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-[11px] text-slate-400 flex items-center gap-1">
                  Ожидание
                  <InfoTip
                    align="left"
                    text="Среднее время ожидания на остановке (≈ 45% интервала движения)."
                  />
                </div>
                <div className="font-mono tabular-nums text-sm font-semibold text-white mt-0.5">
                  {analytics.hasActiveService ? `${analytics.avgWaitMin.toFixed(1)} мин` : '—'}
                </div>
              </div>

              <div className="px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-[11px] text-slate-400">Потери в пробках</div>
                <div
                  className={`font-mono tabular-nums text-sm font-semibold mt-0.5 ${
                    analytics.avgTrafficDelayMin >= 0.7 ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                >
                  {analytics.hasActiveService
                    ? `+${analytics.avgTrafficDelayMin.toFixed(1)} мин`
                    : '—'}
                </div>
              </div>

              <div className="px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-[11px] text-slate-400">Тариф vs база</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-sky-300 mt-0.5">
                  €{(analytics.fareCents / 100).toFixed(2)}/км{' '}
                  <span className="text-[10px] text-slate-500">
                    (€{(analytics.baseFareCents / 100).toFixed(2)})
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Primary Diagnosis */}
          <div
            className={`px-4 py-3 rounded-xl border flex items-start gap-2.5 ${
              analytics.isBroken || !analytics.hasActiveService
                ? 'bg-rose-950/45 border-rose-500/60 text-rose-100'
                : analytics.chosenPct >= 52
                  ? 'bg-emerald-950/35 border-emerald-500/45 text-emerald-100'
                  : 'bg-sky-950/40 border-sky-500/45 text-sky-100'
            }`}
          >
            {analytics.isBroken || !analytics.hasActiveService ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <Compass className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 min-w-0 leading-relaxed">{analytics.primaryDiagnosis}</div>
            {isLine && analytics.isBroken && onOpenLineEditor && analytics.targetLineId && (
              <button
                onClick={() => {
                  onClose();
                  onOpenLineEditor(analytics.targetLineId!);
                }}
                className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-semibold text-[11px] cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1"
              >
                <Wrench className="w-3 h-3" />
                Исправить
              </button>
            )}
            {isLine &&
              !analytics.isBroken &&
              analytics.busCount === 0 &&
              onOpenShopForLine &&
              analytics.targetLineId && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenShopForLine(analytics.targetLineId);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-[11px] cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1"
                >
                  <ShoppingBag className="w-3 h-3" />
                  Выпустить ТС
                </button>
              )}
          </div>

          {/* Positive vs Loss Factors */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Positive */}
            <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Что притягивает пассажиров</span>
              </div>
              {analytics.positiveFactors.length === 0 ? (
                <div className="text-[11px] text-slate-500 py-2">
                  Пока нет активных преимуществ — запустите движение транспорта.
                </div>
              ) : (
                <div className="space-y-2">
                  {analytics.positiveFactors.map((f) => (
                    <div
                      key={f.id}
                      className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white">{f.label}</span>
                        <span className="font-mono tabular-nums text-emerald-400 font-semibold shrink-0">
                          +{f.impactPct}%
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-snug">{f.detail}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Loss Factors */}
            <div className="p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Почему теряется спрос</span>
              </div>
              {analytics.lossFactors.length === 0 ? (
                <div className="text-[11px] text-emerald-300/90 py-2">
                  Критичных потерь спроса не обнаружено — параметры близки к оптимальным.
                </div>
              ) : (
                <div className="space-y-2">
                  {analytics.lossFactors.map((f) => {
                    const isOpportunity = f.kind === 'opportunity';
                    return (
                      <div
                        key={f.id}
                        className={`p-2.5 rounded-lg border space-y-1 ${
                          isOpportunity
                            ? 'bg-amber-950/20 border-amber-500/35'
                            : 'bg-slate-950/70 border-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-white">{f.label}</span>
                          <span
                            className={`font-mono tabular-nums font-semibold shrink-0 ${
                              isOpportunity ? 'text-amber-300' : 'text-rose-400'
                            }`}
                          >
                            {isOpportunity ? `+${f.impactPct}% резерв` : `-${f.impactPct}%`}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 leading-snug">{f.detail}</p>
                        {f.actionHint && (
                          <div className="flex items-center gap-1 text-[11px] text-sky-300 pt-0.5">
                            <ArrowRight className="w-3 h-3 shrink-0" />
                            <span>{f.actionHint}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
