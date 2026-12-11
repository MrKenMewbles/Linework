import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  Lock,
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
  companyId: string;
  competitors: GameHudSnapshot['competitors'];
  hideCompetitorAnalytics?: boolean;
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
  companyId,
  competitors,
  hideCompetitorAnalytics = false,
  selectedTargetLineId,
  onSelectTargetLineId,
  onOpenLineEditor,
  onOpenShopForLine,
}) => {
  if (!open || !analytics) return null;

  const isLine = analytics.scope === 'line' && Boolean(analytics.targetLineId);
  const accentColor = analytics.targetLineColor ?? '#10b981';
  const rivals = competitors.filter((c) => c.id !== companyId);
  const isMultiplayer = rivals.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-2.5 pt-safe pb-safe sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header — never wraps close button onto a new line */}
        <div className="flex items-center justify-between gap-2.5 px-4 sm:px-5 py-3 border-b border-slate-800 bg-[#0A1120] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Compass className="w-5 h-5 text-emerald-400 shrink-0" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm sm:text-base font-semibold text-white truncate">
                Доля транспорта vs авто
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-400 truncate">
                Почему пассажиры выбирают транспорт, авто или пешком
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 flex items-center justify-center rounded-xl sm:rounded-lg bg-slate-800/75 sm:bg-transparent text-slate-200 sm:text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="Закрыть окно выбора пассажиров"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Scope Selector Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-2 border-b border-slate-800/80 bg-[#0B1324] text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <label htmlFor="mode-split-scope" className="text-slate-400 shrink-0 hidden sm:inline">
              Область:
            </label>
            <select
              id="mode-split-scope"
              value={selectedTargetLineId ?? 'network'}
              onChange={(e) =>
                onSelectTargetLineId(e.target.value === 'network' ? null : e.target.value)
              }
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs font-medium cursor-pointer focus:outline-none focus:border-sky-400 max-w-full sm:max-w-xs truncate"
            >
              <option value="network">Моя компания ({myLines.length} маршр.)</option>
              {isMultiplayer && <option value="room">Вся комната (общая статистика)</option>}
              {isMultiplayer && !hideCompetitorAnalytics && (
                <optgroup label="Соперники">
                  {rivals.map((c) => (
                    <option key={c.id} value={`company:${c.id}`}>
                      {c.name} ({c.lineCount} маршр.)
                    </option>
                  ))}
                </optgroup>
              )}
              {myLines.length > 0 && (
                <optgroup label="Мои линии">
                  {myLines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} — {l.name} ({TRANSIT_MODE_LABELS[l.mode].name})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          {isMultiplayer && hideCompetitorAnalytics && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700 text-[10px] text-slate-400 shrink-0"
              title="Хост комнаты скрыл подробную аналитику компаний-соперников"
            >
              <Lock className="w-3 h-3 text-amber-400" />
              Соперники скрыты
            </span>
          )}

          {isLine && analytics.targetMode && (
            <div className="flex items-center gap-1.5 text-xs text-slate-300 shrink-0">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: accentColor }}
              />
              <ModeGlyph mode={analytics.targetMode} className="w-4 h-4 text-sky-300 shrink-0" />
              <span className="font-semibold text-white">{analytics.targetLineCode}</span>
              <span className="text-slate-400 font-mono tabular-nums">
                · {analytics.busCount} ТС
              </span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-3.5 text-xs">
          {/* Donut + 3 compact metrics */}
          <div className="p-3.5 sm:p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-3.5">
            <ModeSplitDonutChart
              chosenPct={analytics.chosenPct}
              carPct={analytics.carPct}
              walkPct={analytics.walkPct}
              otherOrLostPct={analytics.otherOrLostPct}
            />

            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-800/80">
              <div className="px-2.5 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-[10px] sm:text-[11px] text-slate-400 flex items-center gap-1">
                  Ожидание
                  <InfoTip
                    align="left"
                    text="Среднее время ожидания на остановке (≈ 45% интервала движения)."
                  />
                </div>
                <div className="font-mono tabular-nums text-xs sm:text-sm font-semibold text-white mt-0.5">
                  {analytics.hasActiveService ? `${analytics.avgWaitMin.toFixed(1)} мин` : '—'}
                </div>
              </div>

              <div className="px-2.5 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-[10px] sm:text-[11px] text-slate-400 truncate">Пробки</div>
                <div
                  className={`font-mono tabular-nums text-xs sm:text-sm font-semibold mt-0.5 ${
                    analytics.avgTrafficDelayMin >= 0.7 ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                >
                  {analytics.hasActiveService
                    ? `+${analytics.avgTrafficDelayMin.toFixed(1)} мин`
                    : '—'}
                </div>
              </div>

              <div className="px-2.5 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-[10px] sm:text-[11px] text-slate-400 truncate">Тариф</div>
                <div className="font-mono tabular-nums text-xs sm:text-sm font-semibold text-sky-300 mt-0.5">
                  €{(analytics.fareCents / 100).toFixed(2)}/км
                </div>
              </div>
            </div>
          </div>

          {/* Real Logit Factor Attribution ("Why did we get X%?") — works for Line, Company, Room & Rivals */}
          {analytics.attribution && analytics.hasActiveService && (
            <div className="p-3.5 sm:p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white">
                  Из чего сложились {analytics.attribution.finalPct}%
                </span>
                <InfoTip
                  align="right"
                  text="Базовый спрос зависит от длины маршрута (на коротких отрезках многие идут пешком, на длинных — чаще едут). Ниже показано, сколько % прибавил или отнял каждый фактор."
                />
              </div>

              <div className="divide-y divide-slate-800/70 text-[11px] sm:text-xs">
                <div className="flex items-center justify-between gap-2 py-1.5 text-slate-300">
                  <div className="min-w-0">
                    <span className="text-slate-200 font-medium">Базовый спрос коридора</span>
                    {analytics.attribution.baselineDetail && (
                      <span className="text-slate-400 ml-1.5 text-[11px]">
                        ({analytics.attribution.baselineDetail})
                      </span>
                    )}
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-slate-200 shrink-0">
                    {analytics.attribution.baselinePct}%
                  </span>
                </div>

                {analytics.attribution.steps.map((step) => {
                  const sign = step.deltaPct > 0 ? '+' : '';
                  const tone =
                    step.deltaPct > 0
                      ? 'text-emerald-400'
                      : step.deltaPct < 0
                        ? 'text-rose-400'
                        : 'text-slate-500';
                  return (
                    <div key={step.id} className="flex items-center justify-between gap-2 py-1.5">
                      <div className="min-w-0">
                        <span className="text-slate-200 font-medium">{step.label}</span>
                        <span className="text-slate-400 ml-1.5 text-[11px]">{step.valueLabel}</span>
                      </div>
                      <span className={`font-mono tabular-nums font-semibold shrink-0 ${tone}`}>
                        {step.deltaPct === 0 ? '0%' : `${sign}${step.deltaPct}%`}
                      </span>
                    </div>
                  );
                })}

                <div className="flex items-center justify-between pt-2 font-semibold text-white">
                  <span>Итого выбирают транспорт</span>
                  <span className="font-mono tabular-nums text-emerald-400 text-sm">
                    {analytics.attribution.finalPct}%
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Primary Diagnosis */}
          <div
            className={`px-3.5 py-2.5 rounded-xl border flex items-start gap-2.5 ${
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
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 min-w-0 leading-relaxed">{analytics.primaryDiagnosis}</div>
            {isLine && analytics.isBroken && onOpenLineEditor && analytics.targetLineId && (
              <button
                type="button"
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
                  type="button"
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

          {/* Concise Actionable Recommendations */}
          {analytics.lossFactors.length > 0 && (
            <div className="p-3.5 sm:p-4 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Как поднять долю транспорта</span>
              </div>
              <div className="space-y-2">
                {analytics.lossFactors.map((f) => {
                  const isOpportunity = f.kind === 'opportunity';
                  return (
                    <div
                      key={f.id}
                      className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white">{f.label}</span>
                        <span
                          className={`font-mono tabular-nums font-semibold shrink-0 ${
                            isOpportunity ? 'text-sky-300' : 'text-rose-400'
                          }`}
                        >
                          {isOpportunity ? `+${f.impactPct}%` : `−${f.impactPct}%`}
                        </span>
                      </div>
                      {f.actionHint ? (
                        <div className="flex items-start gap-1 text-[11px] text-sky-300/90 leading-snug">
                          <ArrowRight className="w-3 h-3 shrink-0 mt-0.5" />
                          <span>{f.actionHint}</span>
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 leading-snug">{f.detail}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
