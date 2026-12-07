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
  MapPin,
  Repeat,
  Route,
  Users,
  X,
} from 'lucide-react';
import {
  TRANSIT_MODE_LABELS,
  type LineDetailedAnalytics,
} from '../../core';
import { InfoTip, ModeGlyph } from './InfoTip';

interface LineAnalyticsModalProps {
  open: boolean;
  analytics: LineDetailedAnalytics | null;
  isLoadMapActive: boolean;
  onClose: () => void;
  onToggleLoadMap: (lineId: string) => void;
  onSelectStop: (stopId: string) => void;
}

const POI_KIND_LABELS: Record<string, string> = {
  supermarket: 'Супермаркет',
  shop: 'Магазин',
  mall: 'ТЦ',
  university: 'Университет',
  school: 'Школа',
  hospital: 'Больница',
  station: 'Вокзал / Метро',
  office: 'Офисы',
  hotel: 'Отель',
  cafe: 'Кафе',
  food: 'Кафе / Еда',
  museum: 'Музей',
  park: 'Парк',
  landmark: 'Достопримечательность',
  culture: 'Культура',
  generic: 'Объект',
};

function fmtEuroExact(cents: number, signed = false): string {
  const val = cents / 100;
  const absStr = Math.abs(val).toFixed(2);
  if (signed) return val >= 0 ? `+€${absStr}` : `-€${absStr}`;
  return val < 0 ? `-€${absStr}` : `€${absStr}`;
}

function fmtDist(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} км` : `${Math.round(meters)} м`;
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
  isLoadMapActive,
  onClose,
  onToggleLoadMap,
  onSelectStop,
}) => {
  if (!open || !analytics) return null;

  const netCents = analytics.todayRevenueCents - analytics.todayCostCents;
  const modeMeta = TRANSIT_MODE_LABELS[analytics.mode];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 text-slate-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-900/80 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-950 font-mono font-bold text-sm shrink-0"
              style={{ backgroundColor: analytics.color }}
            >
              {analytics.code}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <ModeGlyph mode={analytics.mode} className="w-4 h-4 text-sky-300 shrink-0" />
                <h2 className="text-base font-bold text-white truncate">{analytics.name}</h2>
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
              <p className="text-xs text-slate-400">
                {modeMeta.name} · Тариф €{(analytics.fareCents / 100).toFixed(2)} ·{' '}
                {analytics.busCount} ед. на линии
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => {
                onToggleLoadMap(analytics.lineId);
                if (!isLoadMapActive) onClose();
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                isLoadMapActive
                  ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
              }`}
              title="Показать пассажиропоток (пас/ч) по каждому участку этой линии на 3D-карте"
            >
              <Activity className="w-3.5 h-3.5" />
              {isLoadMapActive ? 'Нагрузка на карте: ВКЛ' : 'Показать на карте (пас/ч)'}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Закрыть статистику линии"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Broken line conflict alert */}
          {analytics.isBroken && analytics.issues.length > 0 && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-500/70 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Линия приостановлена из-за конфликта маршрута
              </div>
              <ul className="space-y-0.5 text-xs text-rose-200/90 pl-5 list-disc">
                {analytics.issues.map((iss, idx) => (
                  <li key={`${iss.code}-${idx}`}>{iss.message}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Top KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Route className="w-3.5 h-3.5 text-sky-400" />
                Длина / полный круг
              </div>
              <div className="mt-1 font-mono tabular-nums text-base font-bold text-white">
                {fmtDist(analytics.totalLengthMeters)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                ~{analytics.roundTripMinutes.toFixed(1)} мин оборот
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Clock className="w-3.5 h-3.5 text-amber-400" />
                Интервал / провозная
              </div>
              <div className="mt-1 font-mono tabular-nums text-base font-bold text-white">
                {analytics.headwayMin > 0 ? `${analytics.headwayMin.toFixed(1)} мин` : 'Нет машин'}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {analytics.hourlySeatSupply} мест/ч · {analytics.busCount} ед.
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Users className="w-3.5 h-3.5 text-emerald-400" />
                Поток линии
              </div>
              <div className="mt-1 font-mono tabular-nums text-base font-bold text-sky-300">
                {analytics.totalPaxPerHour} пас/ч
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                Пик перегона: {analytics.peakLegPaxPerHour} пас/ч · {analytics.avgOccupancyPct}% салон
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <BarChart3 className="w-3.5 h-3.5 text-violet-400" />
                Сегодня
              </div>
              <div
                className={`mt-1 font-mono tabular-nums text-base font-bold ${
                  netCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {fmtEuroExact(netCents, true)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {analytics.todayBoardings} посадок · выр. {fmtEuroExact(analytics.todayRevenueCents)}
              </div>
            </div>
          </div>

          {/* Main 2-column content */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
            {/* Left 3 columns: Route legs & stops */}
            <div className="lg:col-span-3 space-y-4">
              {/* Segment-by-segment timeline */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3.5">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Route className="w-4 h-4 text-sky-400" />
                    Перегоны, время в пути и нагрузка (пас/ч)
                    <InfoTip text="Время между остановками с учётом средней скорости, светофоров и посадки. Полоса показывает загрузку перегона относительно провозной способности линии (мест/ч)." />
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {analytics.legs.length} уч.
                  </span>
                </div>

                {analytics.legs.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">
                    Добавьте минимум 2 остановки для расчёта перегонов.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                    {analytics.legs.map((leg) => (
                      <div
                        key={`${leg.direction}-${leg.legIndex}`}
                        className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/90 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 min-w-0">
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

                          <span
                            className={`font-mono tabular-nums font-bold text-xs shrink-0 ${loadTextColor(
                              leg.loadFactorPct
                            )}`}
                          >
                            {leg.paxPerHour} пас/ч
                          </span>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${loadBarColor(leg.loadFactorPct)}`}
                              style={{ width: `${Math.min(100, Math.max(4, leg.loadFactorPct))}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                            {leg.travelTimeMin.toFixed(1)} мин · {fmtDist(leg.lengthMeters)} ·{' '}
                            {leg.loadFactorPct}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Per-stop table */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3.5">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <MapPin className="w-4 h-4 text-emerald-400" />
                    Остановки маршрута (клик — статистика остановки)
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {analytics.stops.length} ост.
                  </span>
                </div>

                <div className="space-y-1.5 max-h-[210px] overflow-y-auto pr-1">
                  {analytics.stops.map((st) => (
                    <button
                      key={`${st.orderIndex}-${st.stopId}`}
                      onClick={() => onSelectStop(st.stopId)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-950/70 hover:bg-slate-800/80 border border-slate-800/90 hover:border-sky-500/60 text-xs transition-colors cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-5 h-5 rounded-md bg-slate-800 text-slate-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                          {st.orderIndex + 1}
                        </span>
                        <div className="min-w-0">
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
                          <div className="text-[10px] text-slate-400 font-mono tabular-nums truncate">
                            ~{st.estimatedResidents} жит. · ~{st.estimatedJobs} раб. · {st.poiCount} POI
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] shrink-0">
                        <span className="text-slate-400" title="Ждут на остановке (из них на эту линию)">
                          Очер:{' '}
                          <strong className="text-sky-300">{st.waitingForLine}</strong>
                          {st.waitingCount > st.waitingForLine ? `/${st.waitingCount}` : ''}
                        </span>
                        <span className="text-emerald-400 inline-flex items-center" title="Посадок сегодня">
                          <ArrowUpRight className="w-3 h-3" />
                          {st.todayBoardings}
                        </span>
                        <span className="text-amber-300 inline-flex items-center" title="Высадок сегодня">
                          <ArrowDownLeft className="w-3 h-3" />
                          {st.todayAlightings}
                        </span>
                        <span className="text-slate-200 font-semibold w-16 text-right">
                          {st.paxPerHour} п/ч
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right 2 columns: City Accessibility & Nearby Named POIs */}
            <div className="lg:col-span-2 space-y-4">
              {/* City Access Card */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3.5 space-y-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <Compass className="w-4 h-4 text-sky-400" />
                  Доступность города с этой линии
                  <InfoTip
                    align="right"
                    text="Показывает долю всего городского спроса, до которой пассажиры могут добраться пешком от остановок этой линии (280 м) и дополнительно через пересадки на другие ваши маршруты."
                  />
                </div>

                {/* Stacked progress bar */}
                <div>
                  <div className="flex items-baseline justify-between mb-1.5">
                    <span className="text-xs text-slate-400">Итого доступно города</span>
                    <span className="font-mono tabular-nums text-lg font-bold text-white">
                      {analytics.totalAccessPct}%
                    </span>
                  </div>
                  <div className="h-3 rounded-full bg-slate-800 overflow-hidden flex">
                    <div
                      className="h-full bg-emerald-400"
                      style={{ width: `${Math.min(100, analytics.directAccessPct)}%` }}
                      title={`Прямой пеший доступ: ${analytics.directAccessPct}%`}
                    />
                    <div
                      className="h-full bg-sky-400"
                      style={{
                        width: `${Math.min(
                          100 - Math.min(100, analytics.directAccessPct),
                          analytics.transferAccessPct
                        )}%`,
                      }}
                      title={`Через пересадки: +${analytics.transferAccessPct}%`}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded-lg bg-slate-950/75 border border-slate-800">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                      Пешком (280 м)
                    </div>
                    <div className="mt-1 font-mono tabular-nums font-bold text-emerald-400 text-sm">
                      {analytics.directAccessPct}%
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-950/75 border border-slate-800">
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="w-2.5 h-2.5 rounded-full bg-sky-400" />
                      С пересадками
                    </div>
                    <div className="mt-1 font-mono tabular-nums font-bold text-sky-300 text-sm">
                      +{analytics.transferAccessPct}%
                    </div>
                  </div>
                </div>

                <div className="pt-1 border-t border-slate-800/80 text-[11px] font-mono tabular-nums text-slate-300">
                  В зоне линии: ~{analytics.totalCatchmentResidents.toLocaleString('ru-RU')} жит. · ~
                  {analytics.totalCatchmentJobs.toLocaleString('ru-RU')} раб. ·{' '}
                  {analytics.totalCatchmentPois} POI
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
