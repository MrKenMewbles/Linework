import React from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Car,
  Compass,
  Crosshair,
  Footprints,
  MapPin,
  Route,
  Users,
  X,
} from 'lucide-react';
import {
  STOP_KIND_LABELS,
  type StopDetailedAnalytics,
} from '../../core';
import { InfoTip, ModeGlyph } from './InfoTip';
import { POI_KIND_LABELS } from '../utils/format';

interface StopAnalyticsModalProps {
  open: boolean;
  analytics: StopDetailedAnalytics | null;
  onClose: () => void;
  onSelectLine: (lineId: string) => void;
  onSelectStop: (stopId: string) => void;
  onFocusStop?: (stopId: string) => void;
  onFocusLine?: (lineId: string) => void;
}

export const StopAnalyticsModal: React.FC<StopAnalyticsModalProps> = ({
  open,
  analytics,
  onClose,
  onSelectLine,
  onSelectStop,
  onFocusStop,
  onFocusLine,
}) => {
  if (!open || !analytics) return null;

  const isTram = analytics.stopKind === 'tram';
  const maxQueueGroup = Math.max(
    1,
    ...analytics.waitingByDest.map((g) => g.waitingCount)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/75"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[92dvh] sm:max-h-[88dvh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 text-slate-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 sm:px-5 py-2.5 sm:py-3.5 landscape:py-2.5 border-b border-slate-800 bg-slate-900/80 shrink-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <span
              className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center border shrink-0 ${
                isTram
                  ? 'bg-amber-500/20 border-amber-400/70 text-amber-300'
                  : 'bg-sky-500/20 border-sky-400/70 text-sky-300'
              }`}
            >
              <ModeGlyph mode={isTram ? 'tram' : 'bus'} className="w-4 h-4 sm:w-5 sm:h-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white truncate">{analytics.name}</h2>
              <p className="text-[11px] sm:text-xs text-slate-400 truncate">
                {STOP_KIND_LABELS[analytics.stopKind].name} · Всего посадок: {analytics.totalBoardings}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
            {onFocusStop && (
              <button
                type="button"
                onClick={() => onFocusStop(analytics.stopId)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/60 text-sky-200 text-xs font-semibold transition-colors cursor-pointer"
                title="Перейти к этой остановке на 3D-карте"
              >
                <Crosshair className="w-3.5 h-3.5 text-sky-300" />
                <span>На карте</span>
              </button>
            )}
            {analytics.pairedStopId && (
              <button
                onClick={() => onSelectStop(analytics.pairedStopId!)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/50 text-emerald-300 text-xs font-medium cursor-pointer"
                title="Перейти к парной остановке на противоположной стороне улицы"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span className="max-w-[120px] sm:max-w-[140px] truncate">
                  {analytics.pairedStopName ?? 'Напротив'}
                </span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Закрыть статистику остановки"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 landscape:p-3.5 space-y-3.5 sm:space-y-4">
          {/* Top KPI Strip */}
          <div className="grid grid-cols-2 landscape:grid-cols-4 sm:grid-cols-4 gap-2 sm:gap-2.5">
            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Users className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span className="truncate">Сейчас ждут</span>
              </div>
              <div
                className={`mt-1 font-mono tabular-nums text-sm sm:text-base font-bold ${
                  analytics.waitingCount > 35 ? 'text-rose-400' : 'text-white'
                }`}
              >
                {analytics.waitingCount} / {analytics.capacity}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {analytics.paxPerHour} пас/ч оборот
              </div>
            </div>

            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">Посадки / высадки</span>
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono tabular-nums text-sm sm:text-base font-bold">
                <span className="text-emerald-400">↑{analytics.todayBoardings}</span>
                <span className="text-slate-600">/</span>
                <span className="text-amber-300">↓{analytics.todayAlightings}</span>
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                За текущий игровой день
              </div>
            </div>

            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span className="truncate">Ушли не дождавшись</span>
              </div>
              <div
                className={`mt-1 font-mono tabular-nums text-sm sm:text-base font-bold ${
                  analytics.totalAbandoned > 0 ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {analytics.totalAbandoned}
              </div>
              <div className="text-[11px] text-slate-400">
                За всё время
              </div>
            </div>

            <div className="p-2.5 sm:p-3 rounded-xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Compass className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">Охват района</span>
              </div>
              <div className="mt-1 font-mono tabular-nums text-sm sm:text-base font-bold text-emerald-400">
                {analytics.catchmentCityPct}%
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                Спроса города в 280 м
              </div>
            </div>
          </div>

          {/* Catchment Demographics & Why People Travel Here */}
          <div className="rounded-xl bg-slate-900/85 border border-slate-800 px-3.5 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <span>Район пешей доступности (280 м)</span>
                <InfoTip text="Оценка числа жителей (по площади жилых зданий), рабочих мест (офисы и коммерция) и точек притяжения OSM в радиусе 280 м — именно они формируют спрос на поездки." />
              </div>
              <div className="font-mono tabular-nums text-xs text-slate-200">
                ~{analytics.estimatedResidents.toLocaleString('ru-RU')}{' '}
                <span className="text-slate-400">жит.</span>
                <span className="text-slate-600 mx-1.5">·</span>
                ~{analytics.estimatedJobs.toLocaleString('ru-RU')}{' '}
                <span className="text-slate-400">раб. мест</span>
                <span className="text-slate-600 mx-1.5">·</span>
                {analytics.poiCount}{' '}
                <span className="text-slate-400">объектов OSM</span>
              </div>
            </div>

            {analytics.poiCountsByKind.length > 0 && (
              <div className="text-[11px] text-slate-400 leading-relaxed">
                {analytics.poiCountsByKind.slice(0, 7).map((cat, i) => (
                  <React.Fragment key={cat.kind}>
                    {i > 0 && <span className="text-slate-600 mx-1.5">·</span>}
                    <span>{POI_KIND_LABELS[cat.kind] ?? cat.kind}:</span>{' '}
                    <span className="font-mono tabular-nums text-slate-200 font-semibold">
                      {cat.count}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>

          {/* Explainable Logit X-Ray: Mode Split (Transit vs Car vs Walk) */}
          {analytics.modeSplit && (
            <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-white">
                  <span>Выбор транспорта в районе</span>
                  <InfoTip text="Логит-модель выбора способа поездки жителями в радиусе 280 м. Чтобы пересадить водителей из авто на ваш транспорт, уменьшайте интервал, стройте выделенки или снижайте тариф." />
                </div>
                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 font-mono tabular-nums text-[11px]">
                  <span className="text-emerald-400 font-semibold">
                    Ваш транспорт {analytics.modeSplit.transitPct}%
                  </span>
                  <span className="inline-flex items-center gap-1 text-rose-300">
                    <Car className="w-3 h-3" />
                    Авто {analytics.modeSplit.carPct}%
                  </span>
                  <span className="inline-flex items-center gap-1 text-sky-300">
                    <Footprints className="w-3 h-3" />
                    Пешком {analytics.modeSplit.walkPct}%
                  </span>
                </div>
              </div>

              <div className="h-3 rounded-full bg-slate-800 overflow-hidden flex">
                {analytics.modeSplit.transitPct > 0 && (
                  <div
                    className="h-full bg-emerald-400 transition-all"
                    style={{ width: `${analytics.modeSplit.transitPct}%` }}
                    title={`Общественный транспорт: ${analytics.modeSplit.transitPct}%`}
                  />
                )}
                {analytics.modeSplit.carPct > 0 && (
                  <div
                    className="h-full bg-rose-500 transition-all"
                    style={{ width: `${analytics.modeSplit.carPct}%` }}
                    title={`Личные автомобили: ${analytics.modeSplit.carPct}%`}
                  />
                )}
                {analytics.modeSplit.walkPct > 0 && (
                  <div
                    className="h-full bg-sky-400 transition-all"
                    style={{ width: `${analytics.modeSplit.walkPct}%` }}
                    title={`Пешком: ${analytics.modeSplit.walkPct}%`}
                  />
                )}
              </div>

              {analytics.modeSplitDiagnosis && (
                <p className="text-[11px] text-slate-300 leading-snug">
                  {analytics.modeSplitDiagnosis}
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 landscape:grid-cols-2 md:grid-cols-2 gap-3.5 sm:gap-4">
            {/* Left column: Queue by destination + Serving lines */}
            <div className="space-y-3.5 sm:space-y-4">
              {/* Queue by destination */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3 sm:p-3.5">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Users className="w-4 h-4 text-sky-400" />
                    Куда ждут пассажиры
                    <InfoTip text="Группировка текущей очереди на остановке по нужной линии и станции назначения." />
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-slate-400">
                    {analytics.waitingCount} чел.
                  </span>
                </div>

                {analytics.waitingByDest.length === 0 ? (
                  <div className="text-xs text-slate-500 py-3">
                    Сейчас на остановке никого нет.
                  </div>
                ) : (
                  <div className="space-y-2 md:max-h-[195px] md:overflow-y-auto md:pr-1">
                    {analytics.waitingByDest.map((grp) => (
                      <div key={`${grp.lineCode}-${grp.destStopId}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold text-slate-950 shrink-0"
                              style={{ backgroundColor: grp.lineColor }}
                            >
                              {grp.lineCode}
                            </span>
                            <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />
                            <button
                              onClick={() => onSelectStop(grp.destStopId)}
                              className="text-slate-200 hover:text-sky-300 truncate cursor-pointer text-left"
                              title="Открыть статистику станции назначения"
                            >
                              {grp.destStopName}
                            </button>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-mono tabular-nums font-semibold text-white">
                              {grp.waitingCount} чел.
                            </span>
                            {onFocusStop && (
                              <button
                                type="button"
                                onClick={() => onFocusStop(grp.destStopId)}
                                title="Показать станцию назначения на карте"
                                aria-label="Показать на карте"
                                className="p-1 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 transition-colors cursor-pointer"
                              >
                                <Crosshair className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(8, Math.round((grp.waitingCount / maxQueueGroup) * 100))}%`,
                              backgroundColor: grp.lineColor,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Serving Lines */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3 sm:p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white mb-2.5">
                  <Route className="w-4 h-4 text-amber-400" />
                  Обслуживающие маршруты
                </div>
                {analytics.servingLines.length === 0 ? (
                  <div className="text-xs text-slate-500 py-2">
                    Через эту остановку пока не проходит ни одна линия.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {analytics.servingLines.map((ln) => (
                      <div
                        key={ln.lineId}
                        onClick={() => onSelectLine(ln.lineId)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectLine(ln.lineId);
                          }
                        }}
                        className="w-full flex items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-950/75 hover:bg-slate-800/80 border border-slate-800 hover:border-sky-500/60 text-xs transition-colors cursor-pointer text-left"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="px-1.5 py-0.5 rounded font-mono font-bold text-[11px] text-slate-950 shrink-0"
                            style={{ backgroundColor: ln.color }}
                          >
                            {ln.code}
                          </span>
                          <div className="min-w-0">
                            <div className="text-white font-medium truncate flex items-center gap-1.5">
                              <ModeGlyph mode={ln.mode} className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                              <span className="truncate">{ln.name}</span>
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">
                              След.: {ln.nextStopName}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right font-mono tabular-nums text-[11px]">
                            <div className="text-sky-300 font-semibold">
                              {ln.headwayMin > 0 ? `${ln.headwayMin.toFixed(1)} мин` : 'Нет машин'}
                            </div>
                            <div className="text-slate-400">{ln.busCount} ед.</div>
                          </div>
                          {onFocusLine && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onFocusLine(ln.lineId);
                              }}
                              title="Перейти к этой линии на 3D-карте"
                              aria-label="Показать линию на карте"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 font-sans text-[10px] font-medium transition-colors cursor-pointer"
                            >
                              <Crosshair className="w-3 h-3" />
                              <span>На карте</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right column: Nearby Transfers + Nearby Named POIs */}
            <div className="space-y-3.5 sm:space-y-4">
              {/* Nearby Transfers */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3 sm:p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white mb-2.5">
                  <ArrowLeftRight className="w-4 h-4 text-emerald-400" />
                  Пересадки пешком (≤ 150 м)
                </div>
                {analytics.nearbyTransfers.length === 0 ? (
                  <div className="text-xs text-slate-500 py-2">
                    Рядом нет других остановок для пешей пересадки.
                  </div>
                ) : (
                  <div className="space-y-1.5 md:max-h-[165px] md:overflow-y-auto md:pr-1">
                    {analytics.nearbyTransfers.map((tr) => (
                      <div
                        key={tr.stopId}
                        onClick={() => onSelectStop(tr.stopId)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectStop(tr.stopId);
                          }
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-950/75 hover:bg-slate-800/80 border border-slate-800 hover:border-emerald-500/60 text-xs transition-colors cursor-pointer text-left"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {tr.isPairedOpposite && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold shrink-0">
                                ⇄ Напротив
                              </span>
                            )}
                            <span className="text-slate-100 font-medium truncate">{tr.stopName}</span>
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {tr.lineCodes.length > 0
                              ? `Линии: ${tr.lineCodes.join(', ')}`
                              : 'Без маршрутов'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono tabular-nums text-[11px] text-slate-400">
                            {Math.round(tr.distMeters)} м
                          </span>
                          {onFocusStop && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onFocusStop(tr.stopId);
                              }}
                              title="Показать пересадочную остановку на карте"
                              aria-label="Показать на карте"
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 font-sans text-[10px] font-medium transition-colors cursor-pointer"
                            >
                              <Crosshair className="w-3 h-3" />
                              <span className="hidden sm:inline">На карте</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Nearby Named POIs */}
              <div className="rounded-xl bg-slate-900/85 border border-slate-800 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white mb-2.5">
                  <MapPin className="w-4 h-4 text-rose-400" />
                  Магазины, вузы и места рядом (≤ 280 м)
                </div>
                {analytics.nearbyPois.length === 0 ? (
                  <div className="text-xs text-slate-500 py-2">
                    Поблизости не найдено именованных объектов OpenStreetMap.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-[215px] overflow-y-auto pr-1">
                    {analytics.nearbyPois.map((poi, idx) => (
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
