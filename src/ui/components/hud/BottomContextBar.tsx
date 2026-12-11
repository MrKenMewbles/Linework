import React from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  Check,
  Crosshair,
  Eye,
  EyeOff,
  Redo2,
  Repeat,
  Trash2,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import {
  BUS_MODELS,
  STOP_KIND_LABELS,
  TRANSIT_MODE_LABELS,
  type GameHudSnapshot,
  type TransitMode,
} from '../../../core';
import type { BlueprintPlanState, ToastNotice } from '../../hooks/useGameController';
import { fmtEuro, fmtEuroExact } from '../../utils/format';
import { InfoTip, ModeGlyph } from '../InfoTip';
import { ColorPickerField } from '../ColorPickerField';

interface BottomContextBarProps {
  hoverHint: string | null;
  toasts: ToastNotice[];
  plan: BlueprintPlanState;
  canAffordPlan: boolean;
  isSandbox?: boolean;
  selectedBus: GameHudSnapshot['buses'][number] | null;
  isSelectedBusMine: boolean;
  followBus: boolean;
  cabinView: boolean;
  myLines: GameHudSnapshot['lines'];
  competitorLines: GameHudSnapshot['lines'];
  hiddenLineIds: ReadonlySet<string>;
  editingLine: GameHudSnapshot['lines'][number] | null;
  editInsertIndex: number | null;
  selectedStop: GameHudSnapshot['stops'][number] | null;
  isSelectedStopMine: boolean;
  desireArcsVisible: boolean;
  onToggleDesireArcs: () => void;
  onSetLinesVisibility: (lineIds: string[], visible: boolean) => void;
  selectStop: (id: string | null) => void;
  onSetPlanMode: (mode: TransitMode) => void;
  onSetPlanColor: (color: string) => void;
  onTogglePlanLoop: () => void;
  onUndoPlanStop: () => void;
  onRedoPlanStop: () => void;
  onConfirmBlueprintPlan: () => Promise<string | null | void>;
  onCancelBlueprintPlan: () => void;
  onAssignBus: (busId: string, lineId: string) => void;
  onToggleFollowBus: () => void;
  onToggleCabinView: () => void;
  onSellBus: (busId: string) => void;
  onSelectBus: (busId: string | null, follow?: boolean) => void;
  onArmLineInsertAt: (index: number | null) => void;
  onOpenStopStats: (stopId: string | null) => void;
  onRemoveStop: (stopId: string) => void;
  onFocusPoint?: (x: number, y: number, dist?: number) => void;
}

export const BottomContextBar: React.FC<BottomContextBarProps> = ({
  hoverHint,
  toasts,
  plan,
  canAffordPlan,
  isSandbox = false,
  selectedBus,
  isSelectedBusMine,
  followBus,
  cabinView,
  myLines,
  competitorLines,
  hiddenLineIds,
  editingLine,
  editInsertIndex,
  selectedStop,
  isSelectedStopMine,
  desireArcsVisible,
  onToggleDesireArcs,
  onSetLinesVisibility,
  selectStop,
  onSetPlanMode,
  onSetPlanColor,
  onTogglePlanLoop,
  onUndoPlanStop,
  onRedoPlanStop,
  onConfirmBlueprintPlan,
  onCancelBlueprintPlan,
  onAssignBus,
  onToggleFollowBus,
  onToggleCabinView,
  onSellBus,
  onSelectBus,
  onArmLineInsertAt,
  onOpenStopStats,
  onRemoveStop,
  onFocusPoint,
}) => {
  const myLineIds = myLines.map((l) => l.id);
  const compLineIds = competitorLines.map((l) => l.id);
  const anyMyVisible = myLines.some((l) => !hiddenLineIds.has(l.id));
  const anyCompVisible = competitorLines.some((l) => !hiddenLineIds.has(l.id));

  return (
    <div className="absolute bottom-[74px] md:bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 w-[calc(100vw-20px)] md:w-auto max-w-[calc(100vw-20px)] md:max-w-[calc(100vw-140px)]">
      {hoverHint && (
        <div className="hidden md:block px-3 py-1 rounded-lg bg-[#0D1628]/95 border border-sky-500/50 text-xs text-sky-200 shadow-md whitespace-nowrap">
          {hoverHint}
        </div>
      )}

      {toasts.length > 0 && (
        <div className="flex flex-col gap-1 items-center">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border shadow-md ${
                t.tone === 'warn'
                  ? 'bg-rose-950/95 border-rose-500/70 text-rose-100'
                  : t.tone === 'success'
                    ? 'bg-emerald-950/95 border-emerald-500/70 text-emerald-100'
                    : 'bg-[#0D1628]/95 border-sky-500/60 text-sky-100'
              }`}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}

      {/* 1. INTERACTIVE BLUEPRINT LINE PLANNING BAR */}
      {plan.active && (
        <div className="pointer-events-auto flex flex-col items-center gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 rounded-lg bg-[#0D1628]/95 border border-slate-700/80 text-[11px] text-slate-300 shadow-lg">
            {plan.stops.length === 0 ? (
              <span>
                <strong className="text-rose-300">Потенциал улиц:</strong> кликните на ровный
                участок дороги для старта линии · повторный клик по точке ={' '}
                <strong className="text-emerald-300">⇄ в обе стороны</strong>
              </span>
            ) : (
              <>
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                  Охвачено планом
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 -ml-1" />
                  Куда хотят ехать пассажиры
                </span>
                <span className="text-emerald-300">
                  · Повторный клик по точке = <strong>⇄ туда/обратно</strong>
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-[#0D1628]/96 border border-emerald-500/60 text-xs shadow-2xl">
            <div className="flex items-center gap-1 p-0.5 rounded-xl bg-slate-900 border border-slate-700/80">
              {(['bus', 'trolleybus', 'tram'] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => onSetPlanMode(mode)}
                  title={TRANSIT_MODE_LABELS[mode].name}
                  aria-label={TRANSIT_MODE_LABELS[mode].name}
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    plan.mode === mode
                      ? mode === 'tram'
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-sky-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <ModeGlyph mode={mode} className="w-4 h-4" />
                </button>
              ))}
            </div>

            <ColorPickerField
              value={plan.color}
              onChange={onSetPlanColor}
              size="sm"
              placement="top"
              title="Цвет новой линии"
            />

            <div className="flex items-center gap-3">
              <div>
                <div className="text-[10px] text-slate-400 uppercase tracking-wide">План</div>
                <div className="font-mono tabular-nums font-semibold text-white">
                  {plan.stops.length} ост
                  {plan.forecast && plan.forecast.totalLengthMeters > 0
                    ? ` · ${(plan.forecast.totalLengthMeters / 1000).toFixed(2)} км`
                    : ''}
                </div>
              </div>

              <div className="h-6 w-px bg-slate-700/80" />

              <div>
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  Прогноз потока
                  <InfoTip text="Суммарный прогноз поездок между спланированными остановками без дублирования пассажиров из пересекающихся зон. На каждом участке на карте указан его личный поток." />
                </div>
                <div className="font-mono tabular-nums font-semibold text-sky-300">
                  {plan.forecast && plan.stops.length >= 2 ? (
                    <>
                      ~{plan.forecast.totalEstimatedDailyRiders} пас/д
                      <span className="text-slate-400 font-normal">
                        {' '}
                        (~{Math.round(plan.forecast.totalEstimatedDailyRiders / 24)} пас/ч)
                      </span>
                    </>
                  ) : (
                    '—'
                  )}
                </div>
              </div>

              <div>
                <div className="text-[10px] text-slate-400">Ожидаемая выручка</div>
                <div className="font-mono tabular-nums font-semibold text-emerald-400">
                  {plan.forecast && plan.stops.length >= 2
                    ? `~${fmtEuro(plan.forecast.estimatedDailyRevenueCents)}/д`
                    : '—'}
                </div>
              </div>

              <div>
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  Постройка
                  <InfoTip text="Стоимость новых остановок и трамвайных рельсов. Существующие совместимые остановки подключаются бесплатно (€0)." />
                </div>
                <div
                  className={`font-mono tabular-nums font-semibold ${
                    canAffordPlan ? 'text-white' : 'text-rose-400'
                  }`}
                >
                  {isSandbox
                    ? 'Бесплатно'
                    : plan.forecast
                      ? fmtEuro(plan.forecast.totalBuildCostCents)
                      : '€0'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 pl-1 border-l border-slate-700/80">
              {myLines.length > 0 && (
                <button
                  onClick={() => onSetLinesVisibility(myLineIds, !anyMyVisible)}
                  title={anyMyVisible ? 'Скрыть свои линии на карте' : 'Показать свои линии на карте'}
                  aria-label="Переключить видимость своих линий"
                  className={`flex items-center gap-1 px-2 py-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                    anyMyVisible
                      ? 'bg-sky-500/15 border-sky-400/60 text-sky-200 hover:bg-sky-500/25'
                      : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {anyMyVisible ? (
                    <Eye className="w-3.5 h-3.5 text-sky-300" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span className="hidden sm:inline">Свои</span>
                </button>
              )}

              {competitorLines.length > 0 && (
                <button
                  onClick={() => onSetLinesVisibility(compLineIds, !anyCompVisible)}
                  title={
                    anyCompVisible
                      ? 'Скрыть линии соперников на карте'
                      : 'Показать линии соперников на карте'
                  }
                  aria-label="Переключить видимость линий соперников"
                  className={`flex items-center gap-1 px-2 py-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                    anyCompVisible
                      ? 'bg-amber-500/15 border-amber-400/60 text-amber-200 hover:bg-amber-500/25'
                      : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {anyCompVisible ? (
                    <Eye className="w-3.5 h-3.5 text-amber-300" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span className="hidden sm:inline">Соперники</span>
                </button>
              )}

              <button
                onClick={onToggleDesireArcs}
                title={
                  desireArcsVisible
                    ? 'Скрыть 3D-дуги направлений пассажиров'
                    : 'Показать 3D-дуги направлений пассажиров'
                }
                aria-label="Переключить 3D-дуги спроса"
                className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                  desireArcsVisible
                    ? 'bg-amber-500/20 border-amber-400/70 text-amber-200 hover:bg-amber-500/30'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-500'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Дуги</span>
                {desireArcsVisible ? (
                  <Eye className="w-3.5 h-3.5 text-amber-300" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                )}
              </button>

              <button
                onClick={onTogglePlanLoop}
                title={plan.isLoop ? 'Кольцевой маршрут (включено)' : 'Замкнуть маршрут в кольцо'}
                aria-label="Замкнуть в кольцо"
                className={`p-2 rounded-xl border transition-colors cursor-pointer ${
                  plan.isLoop
                    ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                }`}
              >
                <Repeat className="w-4 h-4" />
              </button>

              <button
                onClick={onUndoPlanStop}
                disabled={plan.stops.length === 0}
                title="Отменить последнюю станцию (Ctrl+Z)"
                aria-label="Отменить станцию"
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 cursor-pointer disabled:cursor-not-allowed"
              >
                <Undo2 className="w-4 h-4" />
              </button>

              <button
                onClick={onRedoPlanStop}
                disabled={plan.redoStack.length === 0}
                title="Вернуть отменённую станцию (Ctrl+Y)"
                aria-label="Вернуть станцию"
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 cursor-pointer disabled:cursor-not-allowed"
              >
                <Redo2 className="w-4 h-4" />
              </button>

              <button
                onClick={() => void onConfirmBlueprintPlan()}
                disabled={plan.stops.length < 2 || !canAffordPlan}
                title={
                  plan.stops.length < 2
                    ? 'Поставьте минимум 2 остановки'
                    : !canAffordPlan
                      ? 'Недостаточно средств'
                      : 'Построить станции и создать линию'
                }
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <Check className="w-4 h-4" />
                <span className="font-mono tabular-nums">
                  {isSandbox
                    ? 'Построить'
                    : plan.forecast
                      ? fmtEuro(plan.forecast.totalBuildCostCents)
                      : '€0'}
                </span>
              </button>

              <button
                onClick={onCancelBlueprintPlan}
                title="Отменить планирование (Esc)"
                aria-label="Отменить планирование"
                className="p-2 rounded-xl bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-600 text-slate-300 hover:text-rose-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. BOTTOM VEHICLE INSPECTOR + CAMERA FOLLOW BAR */}
      {!plan.active && selectedBus && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#0D1628]/96 border border-sky-500/60 text-xs shadow-2xl">
          <div className="flex items-center gap-2">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center border border-slate-700"
              style={{
                backgroundColor: `${selectedBus.lineColor}26`,
                color: selectedBus.lineColor,
              }}
            >
              <ModeGlyph mode={selectedBus.mode} className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <span>{BUS_MODELS[selectedBus.modelId].shortName}</span>
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono text-slate-950 font-bold"
                  style={{ backgroundColor: selectedBus.lineColor }}
                >
                  {selectedBus.lineCode}
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                {selectedBus.holdingForHeadway
                  ? 'Выдержка интервала'
                  : selectedBus.dwelling
                    ? 'Посадка / высадка'
                    : `${selectedBus.speedKmh} км/ч`}{' '}
                · → <span className="text-slate-200">{selectedBus.nextStopName}</span>
              </div>
            </div>
          </div>

          <div className="h-7 w-px bg-slate-700/80 hidden sm:block" />

          <div className="min-w-[105px]">
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-slate-400">Салон</span>
              <span className="font-mono tabular-nums font-semibold text-white">
                {selectedBus.occupancy}/{selectedBus.capacity}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full ${
                  selectedBus.occupancy / Math.max(1, selectedBus.capacity) >= 0.85
                    ? 'bg-rose-500'
                    : selectedBus.occupancy / Math.max(1, selectedBus.capacity) >= 0.45
                      ? 'bg-amber-400'
                      : 'bg-sky-400'
                }`}
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((selectedBus.occupancy / Math.max(1, selectedBus.capacity)) * 100)
                  )}%`,
                }}
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div>
              <div className="text-[10px] text-slate-400">Перевёз сегодня</div>
              <div className="font-mono tabular-nums font-semibold text-white">
                {selectedBus.todayBoardings} пас.
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400 flex items-center gap-1">
                Прибыль сегодня
                <InfoTip text="Выручка с билетов конкретно этой машины за сегодня минус её обслуживание и расход топлива/энергии." />
              </div>
              <div
                className={`font-mono tabular-nums font-semibold ${
                  selectedBus.todayRevenueCents - selectedBus.todayCostCents >= 0
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {fmtEuroExact(selectedBus.todayRevenueCents - selectedBus.todayCostCents, true)}
              </div>
            </div>
          </div>

          {isSelectedBusMine && myLines.filter((l) => l.mode === selectedBus.mode).length > 1 && (
            <select
              value={selectedBus.lineId}
              onChange={(e) => onAssignBus(selectedBus.id, e.target.value)}
              title="Перевести транспорт на другую линию"
              className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 text-xs cursor-pointer focus:outline-none focus:border-sky-400"
            >
              {myLines
                .filter((l) => l.mode === selectedBus.mode)
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    Линия {l.code}
                  </option>
                ))}
            </select>
          )}

          <div className="flex items-center gap-1.5 pl-1 border-l border-slate-700/80">
            <button
              onClick={onToggleCabinView}
              title={
                cabinView
                  ? 'Выйти из вида кабины (C / Esc)'
                  : 'Вид из кабины водителя (C · тяните экран, чтобы осмотреться)'
              }
              aria-label="Вид из кабины"
              className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                cabinView
                  ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-md shadow-emerald-500/20'
                  : 'bg-slate-800 border-slate-700 text-slate-200 hover:border-emerald-400/60 hover:text-white'
              }`}
            >
              <Eye className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">{cabinView ? 'Выйти из кабины' : 'Кабина'}</span>
            </button>

            <button
              onClick={onToggleFollowBus}
              title={
                followBus
                  ? 'Камера следует за транспортом (нажмите, чтобы открепить)'
                  : 'Следовать камерой за транспортом'
              }
              aria-label="Следовать камерой"
              className={`p-2 rounded-xl border transition-colors cursor-pointer ${
                followBus && !cabinView
                  ? 'bg-sky-500 text-slate-950 border-sky-400'
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
              }`}
            >
              <Crosshair className="w-4 h-4" />
            </button>

            {isSelectedBusMine && (
              <button
                onClick={() => onSellBus(selectedBus.id)}
                title="Продать транспорт (возврат 65%)"
                aria-label="Продать транспорт"
                className="p-2 rounded-xl bg-rose-950/75 hover:bg-rose-900 border border-rose-800/70 text-rose-300 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}

            <button
              onClick={() => onSelectBus(null, false)}
              title="Закрыть (Esc)"
              aria-label="Закрыть панель транспорта"
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* 2.5. ARMED LINE STATION INSERTION HINT BAR */}
      {!plan.active && editingLine && editInsertIndex !== null && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-3 px-4 py-2 rounded-2xl bg-[#0D1628]/96 border border-sky-400/80 text-xs shadow-2xl">
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: editingLine.color }}
          />
          <span className="font-semibold text-white">
            Вставка в {editingLine.code} на позицию #{editInsertIndex + 1}
          </span>
          <span className="text-slate-300">
            Кликните существующую остановку или любую дорогу · зелёный = охват, голубой =
            пересадки, оранжевый = спрос
          </span>
          <button
            onClick={onToggleDesireArcs}
            title={
              desireArcsVisible
                ? 'Скрыть 3D-дуги направлений пассажиров'
                : 'Показать 3D-дуги направлений пассажиров'
            }
            aria-label="Переключить 3D-дуги спроса"
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              desireArcsVisible
                ? 'bg-amber-500/20 border-amber-400/70 text-amber-200 hover:bg-amber-500/30'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Дуги {desireArcsVisible ? 'вкл' : 'выкл'}</span>
          </button>
          <button
            onClick={() => onArmLineInsertAt(null)}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            Отмена (Esc)
          </button>
        </div>
      )}

      {/* 3. COMPACT SELECTED STOP INSPECTOR */}
      {!plan.active && !selectedBus && selectedStop && editInsertIndex === null && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-3 px-4 py-2 rounded-2xl bg-[#0D1628]/96 border border-slate-700 text-xs shadow-2xl">
          <span
            className={`p-1.5 rounded-lg border ${
              selectedStop.stopKind === 'tram'
                ? 'bg-amber-500/20 border-amber-400/70 text-amber-300'
                : 'bg-sky-500/20 border-sky-400/70 text-sky-300'
            }`}
            title={STOP_KIND_LABELS[selectedStop.stopKind].name}
          >
            <ModeGlyph
              mode={selectedStop.stopKind === 'tram' ? 'tram' : 'bus'}
              className="w-4 h-4"
            />
          </span>
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-white text-sm">{selectedStop.name}</span>
            {selectedStop.pairedStopId && (
              <button
                onClick={() => selectStop(selectedStop.pairedStopId!)}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/50 text-emerald-300 text-[10px] font-semibold cursor-pointer"
                title="Переключиться на парную остановку напротив"
              >
                <ArrowLeftRight className="w-3 h-3" />
              </button>
            )}
          </div>
          <span className="text-slate-400 flex items-center gap-1">
            Очередь
            <strong
              className={`font-mono tabular-nums ${
                selectedStop.waitingCount > 35 ? 'text-rose-400' : 'text-sky-300'
              }`}
            >
              {selectedStop.waitingCount}/{selectedStop.capacity}
            </strong>
            <InfoTip text="Дуги на карте от выбранной остановки показывают основные направления, куда хотят добраться пассажиры из этого квартала." />
          </span>
          <span className="text-slate-400 hidden sm:inline font-mono tabular-nums">
            <span className="text-emerald-400">↑{selectedStop.todayBoardings}</span>
            {' / '}
            <span className="text-amber-300">↓{selectedStop.todayAlightings}</span>
          </span>
          <span className="text-slate-400 hidden md:inline">
            Линии:{' '}
            <strong className="text-slate-200">
              {selectedStop.servedLineCodes.length > 0
                ? selectedStop.servedLineCodes.join(', ')
                : 'нет'}
            </strong>
          </span>
          <button
            onClick={onToggleDesireArcs}
            title={
              desireArcsVisible
                ? 'Скрыть 3D-дуги направлений пассажиров от остановки'
                : 'Показать 3D-дуги направлений пассажиров от остановки'
            }
            aria-label="Переключить 3D-дуги спроса"
            className={`flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 rounded-lg border font-medium transition-colors cursor-pointer ${
              desireArcsVisible
                ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/70 text-amber-200'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Дуги</span>
            {desireArcsVisible ? (
              <Eye className="w-3.5 h-3.5 text-amber-300" />
            ) : (
              <EyeOff className="w-3.5 h-3.5 text-slate-500" />
            )}
          </button>
          {onFocusPoint && (
            <button
              onClick={() => onFocusPoint(selectedStop.x, selectedStop.y, 240)}
              title="Центрировать камеру на этой остановке"
              aria-label="Показать остановку на карте"
              className="flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-sky-500/25 border border-slate-700 hover:border-sky-400/70 text-sky-300 font-medium transition-colors cursor-pointer"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">На карте</span>
            </button>
          )}
          <button
            onClick={() => onOpenStopStats(selectedStop.id)}
            title="Подробная статистика остановки и выбор транспорта"
            aria-label="Подробнее об остановке"
            className="flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/70 text-sky-200 font-semibold cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-sky-300" />
            <span>Подробнее</span>
          </button>
          {!isSelectedStopMine && selectedStop.ownerCompanyName && (
            <span className="text-[11px] text-slate-400">· {selectedStop.ownerCompanyName}</span>
          )}
          {isSelectedStopMine && (
            <button
              onClick={() => onRemoveStop(selectedStop.id)}
              title="Снести остановку (возврат 50%)"
              aria-label="Снести остановку"
              className="p-2 rounded-lg bg-rose-950/75 hover:bg-rose-900 border border-rose-800/60 text-rose-300 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={() => selectStop(null)}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
