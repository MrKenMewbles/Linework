import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Clock,
  Compass,
  Crosshair,
  Gauge,
  MapPin,
  Repeat,
  Route,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  TRANSIT_MODE_LABELS,
  type LineDetailedAnalytics,
} from '../../core';
import { InfoTip, ModeGlyph } from './InfoTip';
import { SmoothProfitAreaChart } from './charts/FinanceSvgCharts';
import { fmtDist, fmtEuro, fmtEuroExact, POI_KIND_LABELS } from '../utils/format';

interface LineAnalyticsModalProps {
  open: boolean;
  analytics: LineDetailedAnalytics | null;
  cashCents?: number;
  isSandbox?: boolean;
  isLoadMapActive: boolean;
  onClose: () => void;
  onToggleLoadMap: (lineId: string) => void;
  onBuildBusLane?: (lineId: string) => void;
  onOpenModeSplit?: (lineId: string) => void;
  onSelectStop: (stopId: string) => void;
  onFocusLine?: (lineId: string) => void;
  onFocusStop?: (stopId: string) => void;
}

function loadBarColor(pct: number): string {
  if (pct >= 85) return 'bg-rose-500';
  if (pct >= 60) return 'bg-amber-400';
  if (pct >= 28) return 'bg-emerald-400';
  return 'bg-sky-400';
}

function loadTextColor(pct: number): string {
  if (pct >= 85) return 'text-rose-400';
  if (pct >= 60) return 'text-amber-300';
  if (pct >= 28) return 'text-emerald-400';
  return 'text-sky-300';
}

export const LineAnalyticsModal: React.FC<LineAnalyticsModalProps> = ({
  open,
  analytics,
  cashCents = 0,
  isSandbox = false,
  isLoadMapActive,
  onClose,
  onToggleLoadMap,
  onBuildBusLane,
  onOpenModeSplit,
  onSelectStop,
  onFocusLine,
  onFocusStop,
}) => {
  if (!open || !analytics) return null;

  const netCents = analytics.todayRevenueCents - analytics.todayCostCents;
  const modeMeta = TRANSIT_MODE_LABELS[analytics.mode];
  const peakLeg =
    analytics.bottleneckLegIndex !== null ? analytics.legs[analytics.bottleneckLegIndex] : null;
  const trafficLeg =
    analytics.trafficBottleneckLegIndex !== null
      ? analytics.legs[analytics.trafficBottleneckLegIndex]
      : null;
  const hourlyProfitPoints = (analytics.hourlyHistory ?? []).map((pt) => ({
    label: `${String(pt.hourOfDay).padStart(2, '0')}:00`,
    subLabel: `День ${pt.day} · ${String(pt.hourOfDay).padStart(2, '0')}:00`,
    netCents: pt.netCents,
    revenueCents: pt.revenueCents,
    costCents: pt.costCents,
    pax: pt.boardings,
  }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 pt-safe pb-safe sm:p-4 bg-slate-950/75"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90dvh] sm:max-h-[88dvh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 text-slate-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 px-3.5 sm:px-5 py-2.5 sm:py-3.5 landscape:py-2.5 border-b border-slate-800 bg-slate-900/80 shrink-0">
          <div className="flex items-center justify-between gap-2 min-w-0 sm:flex-1">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
              <span
                className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center text-slate-950 font-mono font-bold text-xs sm:text-sm shrink-0"
                style={{ backgroundColor: analytics.color }}
              >
                {analytics.code}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <ModeGlyph mode={analytics.mode} className="w-4 h-4 text-sky-300 shrink-0" />
                  <h2 className="text-sm sm:text-base font-bold text-white truncate">
                    {analytics.name}
                  </h2>
                  {analytics.isLoop && (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/50 text-[10px] font-medium text-sky-300 shrink-0"
                      title="Замкнутый / кольцевой оборот"
                    >
                      <Repeat className="w-3 h-3" />
                      Круг
                    </span>
                  )}
                </div>
                <p className="text-[11px] sm:text-xs text-slate-400 truncate">
                  {modeMeta.name} · Тариф €{(analytics.fareCents / 100).toFixed(2)}/км ·{' '}
                  {analytics.busCount} ед. на линии
                </p>
              </div>
            </div>

            {/* Mobile pinned top-right close button */}
            <button
              type="button"
              onClick={onClose}
              className="sm:hidden min-w-[40px] min-h-[40px] -mr-1 flex items-center justify-center rounded-xl bg-slate-800/80 text-slate-200 hover:text-white active:bg-slate-700 shrink-0 cursor-pointer"
              aria-label="Закрыть статистику линии"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-3 sm:flex sm:items-center gap-1.5 sm:gap-2 shrink-0">
            {onOpenModeSplit && (
              <button
                type="button"
                onClick={() => onOpenModeSplit(analytics.lineId)}
                className="flex items-center justify-center gap-1.5 px-2 sm:px-2.5 py-2 sm:py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/60 text-emerald-200 text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap min-w-0"
                title="Почему пассажиры выбирают эту линию, личные авто или пешком"
              >
                <Compass className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                <span className="hidden sm:inline">Доля ОТ vs авто</span>
                <span className="sm:hidden truncate">Доля ОТ</span>
              </button>
            )}
            {onFocusLine && (
              <button
                type="button"
                onClick={() => onFocusLine(analytics.lineId)}
                className="flex items-center justify-center gap-1.5 px-2 sm:px-2.5 py-2 sm:py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/60 text-sky-200 text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap min-w-0"
                title="Перейти к этой линии на 3D-карте"
              >
                <Crosshair className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                <span className="truncate">На карте</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onToggleLoadMap(analytics.lineId);
                if (!isLoadMapActive) onClose();
              }}
              className={`flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2 sm:py-1.5 rounded-xl border text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap min-w-0 ${
                isLoadMapActive
                  ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
              }`}
              title="Показать пассажиропоток (пас/ч) по каждому участку этой линии на 3D-карте"
            >
              <Activity className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">
                {isLoadMapActive ? 'Нагрузка на карте: ВКЛ' : 'Поток на карте (пас/ч)'}
              </span>
              <span className="sm:hidden truncate">
                {isLoadMapActive ? 'Поток: ВКЛ' : 'Поток'}
              </span>
            </button>
            {/* Desktop top-right close button */}
            <button
              type="button"
              onClick={onClose}
              className="hidden sm:flex p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Закрыть статистику линии"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 landscape:p-3.5 space-y-3.5 sm:space-y-4">
          {/* Broken line conflict alert */}
          {analytics.isBroken && analytics.issues.length > 0 && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-500/70 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Линия приостановлена из-за конфликта маршрута
              </div>
              <ul className="space-y-1 text-xs text-rose-200/90 pl-5 list-disc">
                {analytics.issues.map((iss, idx) => {
                  const targetStopId =
                    iss.stopId ??
                    (iss.stopIndex !== undefined
                      ? analytics.stops[iss.stopIndex]?.stopId
                      : undefined);
                  return (
                    <li
                      key={`${iss.code}-${idx}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <span>{iss.message}</span>
                      {targetStopId && onFocusStop && (
                        <button
                          type="button"
                          onClick={() => onFocusStop(targetStopId)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/60 text-rose-100 text-[11px] font-medium shrink-0 cursor-pointer"
                          title="Показать проблемную остановку на карте"
                        >
                          <Crosshair className="w-3 h-3" />
                          На карте
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Top KPI Strip: 2x2 in portrait phone, 4-in-a-row in landscape phone & tablet/PC */}
          <div className="grid grid-cols-2 landscape:grid-cols-4 sm:grid-cols-4 gap-2 sm:gap-2.5">
            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Route className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span className="truncate">Длина / круг</span>
              </div>
              <div className="mt-1 font-mono tabular-nums text-sm sm:text-base font-bold text-white">
                {fmtDist(analytics.totalLengthMeters)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                ~{analytics.roundTripMinutes.toFixed(1)} мин оборот
              </div>
            </div>

            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">Интервал / места</span>
              </div>
              <div className="mt-1 font-mono tabular-nums text-sm sm:text-base font-bold text-white">
                {analytics.headwayMin > 0 ? `${analytics.headwayMin.toFixed(1)} мин` : 'Нет машин'}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {analytics.hourlySeatSupply} мест/ч · {analytics.busCount} ед.
              </div>
            </div>

            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Users className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">Поток линии</span>
              </div>
              <div className="mt-1 font-mono tabular-nums text-sm sm:text-base font-bold text-sky-300">
                {analytics.totalPaxPerHour} пас/ч
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums truncate">
                Пик: {analytics.peakLegPaxPerHour} п/ч · {analytics.avgOccupancyPct}% салон
              </div>
            </div>

            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <BarChart3 className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                <span className="truncate">Сегодня</span>
              </div>
              <div
                className={`mt-1 font-mono tabular-nums text-sm sm:text-base font-bold ${
                  netCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {fmtEuroExact(netCents, true)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums truncate">
                {analytics.todayBoardings} пос. · выр. {fmtEuroExact(analytics.todayRevenueCents)}
              </div>
            </div>
          </div>

          {/* Bottleneck & Traffic Diagnosis Card */}
          {(analytics.bottleneckTip ||
            (analytics.mode !== 'tram' && analytics.busLaneCostCents > 0) ||
            analytics.hasBusLaneCoveragePct > 0) && (
            <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-white">
                  <Gauge className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Узкое горлышко линии</span>
                  {analytics.mode === 'tram' ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-medium">
                      Иммунитет к пробкам
                    </span>
                  ) : analytics.hasBusLaneCoveragePct > 0 ? (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[10px] font-mono">
                      Выделенка {analytics.hasBusLaneCoveragePct}%
                    </span>
                  ) : null}
                </div>
                {analytics.bottleneckTip && (
                  <p className="text-xs text-slate-300 leading-snug">{analytics.bottleneckTip}</p>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-400 font-mono tabular-nums">
                  {peakLeg && (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <span>
                        Пик: {peakLeg.fromStopName} → {peakLeg.toStopName} ({peakLeg.loadFactorPct}%)
                      </span>
                      {onFocusStop && (
                        <button
                          type="button"
                          onClick={() => onFocusStop(peakLeg.fromStopId)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 font-sans text-[10px] cursor-pointer"
                          title="Показать этот перегон на карте"
                        >
                          <Crosshair className="w-2.5 h-2.5" />
                          На карте
                        </button>
                      )}
                    </span>
                  )}
                  {trafficLeg && trafficLeg.trafficDelayMin >= 0.3 && (
                    <span className="inline-flex flex-wrap items-center gap-1.5 text-amber-300">
                      <span>
                        Пробки: +{trafficLeg.trafficDelayMin.toFixed(1)} мин на {trafficLeg.fromStopName} →{' '}
                        {trafficLeg.toStopName}
                      </span>
                      {onFocusStop && (
                        <button
                          type="button"
                          onClick={() => onFocusStop(trafficLeg.fromStopId)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-200 font-sans text-[10px] cursor-pointer"
                          title="Показать участок с пробкой на карте"
                        >
                          <Crosshair className="w-2.5 h-2.5" />
                          На карте
                        </button>
                      )}
                    </span>
                  )}
                </div>
              </div>

              {onBuildBusLane && analytics.mode !== 'tram' && analytics.busLaneCostCents > 0 && (
                <button
                  onClick={() => onBuildBusLane(analytics.lineId)}
                  disabled={!isSandbox && cashCents < analytics.busLaneCostCents}
                  className="shrink-0 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:cursor-not-allowed"
                  title={`Оснастить ${analytics.busLaneUpgradeMeters} м маршрута выделенной полосой (-80% потерь в пробках)`}
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    Построить выделенку ({isSandbox ? '∞' : fmtEuro(analytics.busLaneCostCents)})
                  </span>
                </button>
              )}
            </div>
          )}

          {/* TF3 Line Profit Curve (48h) */}
          <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3 sm:p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <BarChart3 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Динамика прибыли линии (48ч)</span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-400">
                Доход {fmtEuroExact(analytics.todayRevenueCents)} · Расход{' '}
                {fmtEuroExact(analytics.todayCostCents)}
              </div>
            </div>
            <SmoothProfitAreaChart
              points={hourlyProfitPoints}
              height={165}
              emptyMessage="График прибыли линии появится после завершения первого игрового часа."
            />
          </div>

          {/* Main content: 1 column in portrait phone, 2 columns (3/5 + 2/5) in landscape phone & desktop */}
          <div className="grid grid-cols-1 landscape:grid-cols-5 lg:grid-cols-5 gap-3.5 sm:gap-4">
            {/* Left 3 columns: Route legs & stops */}
            <div className="landscape:col-span-3 lg:col-span-3 space-y-3.5 sm:space-y-4">
              {/* Segment-by-segment timeline */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3 sm:p-3.5">
                <div className="flex items-center justify-between gap-2 mb-2.5 sm:mb-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Route className="w-4 h-4 text-sky-400 shrink-0" />
                    <span>Перегоны, время в пути и нагрузка</span>
                    <InfoTip text="Время между остановками с учётом средней скорости, светофоров и посадки. Полоса показывает загрузку перегона относительно провозной способности линии (мест/ч)." />
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                    {analytics.legs.length} уч.
                  </span>
                </div>

                {analytics.legs.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">
                    Добавьте минимум 2 остановки для расчёта перегонов.
                  </div>
                ) : (
                  <div className="space-y-2 lg:max-h-[300px] lg:overflow-y-auto lg:pr-1">
                    {analytics.legs.map((leg) => (
                      <div
                        key={`${leg.direction}-${leg.legIndex}`}
                        className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/90 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                                analytics.isLoop
                                  ? 'bg-sky-500/20 text-sky-300'
                                  : leg.direction === 'outbound'
                                    ? 'bg-sky-500/20 text-sky-300'
                                    : 'bg-amber-500/20 text-amber-300'
                              }`}
                            >
                              {analytics.isLoop
                                ? `Круг #${leg.legIndex + 1}`
                                : leg.direction === 'outbound'
                                  ? `Туда #${leg.legIndex + 1}`
                                  : `Обр #${leg.legIndex + 1}`}
                            </span>
                            <button
                              onClick={() => onSelectStop(leg.fromStopId)}
                              className="text-slate-200 hover:text-sky-300 font-medium truncate cursor-pointer text-left"
                              title="Открыть статистику остановки"
                            >
                              {leg.fromStopName}
                            </button>
                            <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />
                            <button
                              onClick={() => onSelectStop(leg.toStopId)}
                              className="text-slate-200 hover:text-sky-300 font-medium truncate cursor-pointer text-left"
                              title="Открыть статистику остановки"
                            >
                              {leg.toStopName}
                            </button>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`font-mono tabular-nums font-bold text-xs ${loadTextColor(
                                leg.loadFactorPct
                              )}`}
                            >
                              {leg.paxPerHour} пас/ч
                            </span>
                            {onFocusStop && (
                              <button
                                type="button"
                                onClick={() => onFocusStop(leg.fromStopId)}
                                title="Показать начало перегона на 3D-карте"
                                aria-label="Показать перегон на карте"
                                className="p-1 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 transition-colors cursor-pointer"
                              >
                                <Crosshair className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${loadBarColor(leg.loadFactorPct)}`}
                              style={{ width: `${Math.min(100, Math.max(4, leg.loadFactorPct))}%` }}
                            />
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                            {leg.hasBusLane && analytics.mode !== 'tram' && (
                              <span className="px-1 py-0.5 rounded bg-cyan-500/20 text-cyan-300 text-[10px]">
                                ВП
                              </span>
                            )}
                            {leg.trafficDelayMin >= 0.3 && (
                              <span className="px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                                +{leg.trafficDelayMin.toFixed(1)}м
                              </span>
                            )}
                            <span>
                              {leg.travelTimeMin.toFixed(1)} мин · {fmtDist(leg.lengthMeters)} ·{' '}
                              {leg.loadFactorPct}%
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Per-stop table: 2 rows per stop in portrait phone, 1 wide row in landscape phone & tablet/PC */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3 sm:p-3.5">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Остановки маршрута (клик — статистика остановки)</span>
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                    {analytics.stops.length} ост.
                  </span>
                </div>

                <div className="space-y-2 lg:max-h-[260px] lg:overflow-y-auto lg:pr-1">
                  {analytics.stops.map((st) => (
                    <div
                      key={`${st.orderIndex}-${st.stopId}`}
                      onClick={() => onSelectStop(st.stopId)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectStop(st.stopId);
                        }
                      }}
                      className="w-full flex flex-col landscape:flex-row md:flex-row landscape:items-center md:items-center justify-between gap-1.5 landscape:gap-3 md:gap-3 px-2.5 py-2 rounded-lg bg-slate-950/70 hover:bg-slate-800/80 border border-slate-800/90 hover:border-sky-500/60 text-xs transition-colors cursor-pointer text-left"
                    >
                      {/* Top row in portrait / Left block in landscape & desktop */}
                      <div className="flex items-center justify-between landscape:justify-start md:justify-start gap-2 min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="w-5 h-5 rounded-md bg-slate-800 text-slate-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                            {st.orderIndex + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-medium text-white truncate">{st.stopName}</span>
                              {st.isPaired && (
                                <span
                                  className="px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono text-[10px] shrink-0"
                                  title="Парная двусторонняя остановка"
                                >
                                  ⇄
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* In portrait mode: show pax/h & 'На карте' button on the right of Row 1 */}
                        <div className="flex items-center gap-1.5 shrink-0 landscape:hidden md:hidden">
                          <span className="font-mono tabular-nums text-slate-200 font-semibold text-[11px]">
                            {st.paxPerHour} п/ч
                          </span>
                          {onFocusStop && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onFocusStop(st.stopId);
                              }}
                              title="Показать остановку на карте"
                              aria-label="Показать на карте"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 font-sans text-[10px] font-medium transition-colors cursor-pointer"
                            >
                              <Crosshair className="w-3 h-3" />
                              <span>На карте</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Bottom row in portrait / Right block in landscape & desktop */}
                      <div className="flex items-center justify-end gap-2 pl-7 landscape:pl-0 md:pl-0 font-mono tabular-nums text-[11px] shrink-0">
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span
                            className="text-slate-400"
                            title="Ждут на остановке (из них на эту линию)"
                          >
                            Очер: <strong className="text-sky-300">{st.waitingForLine}</strong>
                            {st.waitingCount > st.waitingForLine ? `/${st.waitingCount}` : ''}
                          </span>
                          <span
                            className="text-emerald-400 inline-flex items-center"
                            title="Посадок сегодня"
                          >
                            <ArrowUpRight className="w-3 h-3" />
                            {st.todayBoardings}
                          </span>
                          <span
                            className="text-amber-300 inline-flex items-center"
                            title="Высадок сегодня"
                          >
                            <ArrowDownLeft className="w-3 h-3" />
                            {st.todayAlightings}
                          </span>
                          <span className="hidden landscape:inline-block md:inline-block text-slate-200 font-semibold w-14 text-right">
                            {st.paxPerHour} п/ч
                          </span>
                          {onFocusStop && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onFocusStop(st.stopId);
                              }}
                              title="Показать остановку на карте"
                              aria-label="Показать на карте"
                              className="hidden landscape:inline-flex md:inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 font-sans text-[10px] font-medium transition-colors cursor-pointer"
                            >
                              <Crosshair className="w-3 h-3" />
                              <span>На карте</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right 2 columns: City Accessibility & Nearby Named POIs */}
            <div className="landscape:col-span-2 lg:col-span-2 space-y-3.5 sm:space-y-4">
              {/* Network Reach & Catchment Card */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Compass className="w-4 h-4 text-sky-400 shrink-0" />
                    Охват сети с этой линии
                    <InfoTip
                      align="right"
                      text="Показывает сетевой потенциал (0–100%), который напрямую влияет на генерацию пассажиров этой линии, и абсолютный охват жителей и рабочих мест пешком (280 м) и через пересадки (150 м). Значение не падает при открытии новых тайлов."
                    />
                  </div>
                  {analytics.networkReachMultiplier > 1 && (
                    <span
                      className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-400/40 font-mono text-[11px] font-bold text-sky-300 shrink-0"
                      title="Во сколько раз пересадки расширяют доступный спрос этой линии"
                    >
                      ×{analytics.networkReachMultiplier.toFixed(1)} сеть
                    </span>
                  )}
                </div>

                {/* Stacked progress bar */}
                <div>
                  <div className="flex items-baseline justify-between mb-1.5">
                    <span className="text-xs text-slate-400">Потенциал охвата сети</span>
                    <span className="font-mono tabular-nums text-lg font-bold text-white">
                      {analytics.totalAccessPct}%
                    </span>
                  </div>
                  <div className="h-3 rounded-full bg-slate-800 overflow-hidden flex">
                    <div
                      className="h-full bg-emerald-400"
                      style={{ width: `${Math.min(100, analytics.directAccessPct)}%` }}
                      title={`Прямой пеший охват: ${analytics.directAccessPct}%`}
                    />
                    <div
                      className="h-full bg-sky-400"
                      style={{
                        width: `${Math.min(
                          100 - Math.min(100, analytics.directAccessPct),
                          analytics.transferAccessPct
                        )}%`,
                      }}
                      title={`Бонус от пересадок: +${analytics.transferAccessPct}%`}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded-lg bg-slate-950/75 border border-slate-800 space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
                      Пешком (280 м)
                    </div>
                    <div className="font-mono tabular-nums font-bold text-emerald-400 text-sm">
                      {analytics.directAccessPct}%
                    </div>
                    <div className="text-[10px] text-slate-400 leading-snug">
                      {(analytics.totalCatchmentResidents + analytics.totalCatchmentJobs).toLocaleString('ru-RU')} жит./раб.
                      {analytics.totalCatchmentPois > 0 && ` · ${analytics.totalCatchmentPois} POI`}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-950/75 border border-slate-800 space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="w-2.5 h-2.5 rounded-full bg-sky-400 shrink-0" />
                      С пересадками
                    </div>
                    <div className="font-mono tabular-nums font-bold text-sky-300 text-sm">
                      +{analytics.transferAccessPct}%
                    </div>
                    <div className="text-[10px] text-slate-400 leading-snug">
                      {analytics.transferCatchmentResidents + analytics.transferCatchmentJobs > 0
                        ? `+${(
                            analytics.transferCatchmentResidents + analytics.transferCatchmentJobs
                          ).toLocaleString('ru-RU')} жит./раб.`
                        : 'Нет доп. охвата'}
                    </div>
                  </div>
                </div>

                <div className="text-xs">
                  <div className="text-[11px] text-slate-400 mb-1.5">Связанные линии пересадок</div>
                  {analytics.transferLineCodes.length === 0 ? (
                    <div className="text-[11px] text-slate-500">
                      Пока нет пересадок на другие линии (поставьте остановку в пределах 150 м от другой линии).
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {analytics.transferLineCodes.map((code) => (
                        <span
                          key={code}
                          className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 font-mono text-[11px] text-sky-300 font-semibold"
                        >
                          {code}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Top Nearby Named POIs */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3.5">
                <div className="text-xs font-semibold text-white mb-2.5">
                  Объекты и места притяжения у линии
                </div>
                {analytics.topNearbyPois.length === 0 ? (
                  <div className="text-xs text-slate-500">
                    В радиусе 280 м от остановок не найдено именованных объектов.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-[245px] overflow-y-auto pr-1">
                    {analytics.topNearbyPois.map((poi, idx) => (
                      <div
                        key={`${poi.name}-${idx}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="text-slate-100 font-medium truncate">{poi.name}</div>
                          <div className="text-[10px] text-slate-400">
                            {POI_KIND_LABELS[poi.kind] ?? poi.kind}
                          </div>
                        </div>
                        <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                          {Math.round(poi.distMeters)} м
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
