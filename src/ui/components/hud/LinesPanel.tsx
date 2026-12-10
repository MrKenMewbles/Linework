import React from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Clock,
  Crosshair,
  Eye,
  EyeOff,
  GitCommitHorizontal,
  Minus,
  Pencil,
  Plus,
  Repeat,
  ShieldCheck,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import {
  ECONOMY_CONFIG,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  TRANSIT_MODE_LABELS,
  computeFareDemandFactor,
  getDifficultyPreset,
  getSchedulePeriod,
  type DifficultyId,
  type GameHudSnapshot,
  type LineEditDemandOverlay,
  type LineFleetSchedule,
  type StopHudInfo,
  type TransitMode,
} from '../../../core';
import type { InteractionTool } from '../../../scene';
import { fmtEuro } from '../../utils/format';
import { InfoTip, ModeGlyph } from '../InfoTip';
import { LineEditorPanel } from '../LineEditorPanel';
import { ColorPickerField } from '../ColorPickerField';

interface LinesPanelProps {
  cashCents: number;
  simTimeSec?: number;
  difficulty?: DifficultyId;
  isSandbox?: boolean;
  myLines: GameHudSnapshot['lines'];
  competitorLines: GameHudSnapshot['lines'];
  selectedLine: GameHudSnapshot['lines'][number] | null;
  isSelectedLineMine: boolean;
  editingLine: GameHudSnapshot['lines'][number] | null;
  editingLineId: string | null;
  editInsertIndex: number | null;
  editDemandOverlay: LineEditDemandOverlay | null;
  stopsById: Record<string, StopHudInfo>;
  lineLoadMapLineId: string | null;
  hiddenLineIds: ReadonlySet<string>;
  tool: InteractionTool;
  selectLine: (id: string | null) => void;
  onToggleLineVisibility: (lineId: string) => void;
  onSetLinesVisibility: (lineIds: string[], visible: boolean) => void;
  onStartBlueprintPlan: (mode: TransitMode) => void;
  onOpenLineEditor: (lineId: string, initialInsertIndex?: number | null) => void;
  onCloseLineEditor: () => void;
  onArmLineInsertAt: (index: number | null) => void;
  onSetLineStops: (lineId: string, stopIds: string[], isLoop?: boolean) => void;
  onToggleLineLoop: (lineId: string) => void;
  onFocusPoint: (x: number, y: number, dist?: number) => void;
  onSetLineFare: (lineId: string, fareCents: number) => void;
  onSetLineColor: (lineId: string, color: string) => void;
  onOpenLineStats: (lineId: string) => void;
  onSetLineLoadMap: (lineId: string) => void;
  onToggleHeadwayHold: (lineId: string) => void;
  onSetLineSchedule?: (lineId: string, schedule: LineFleetSchedule) => void;
  onBuildBusLane: (lineId: string) => void;
  onDeleteLine: (lineId: string) => void;
  onOpenShop: () => void;
}

export const LinesPanel: React.FC<LinesPanelProps> = ({
  cashCents,
  simTimeSec = 27000,
  difficulty,
  isSandbox = false,
  myLines,
  competitorLines,
  selectedLine,
  isSelectedLineMine,
  editingLine,
  editingLineId,
  editInsertIndex,
  editDemandOverlay,
  stopsById,
  lineLoadMapLineId,
  hiddenLineIds,
  tool,
  selectLine,
  onToggleLineVisibility,
  onSetLinesVisibility,
  onStartBlueprintPlan,
  onOpenLineEditor,
  onCloseLineEditor,
  onArmLineInsertAt,
  onSetLineStops,
  onToggleLineLoop,
  onFocusPoint,
  onSetLineFare,
  onSetLineColor,
  onOpenLineStats,
  onSetLineLoadMap,
  onToggleHeadwayHold,
  onSetLineSchedule,
  onBuildBusLane,
  onDeleteLine,
  onOpenShop,
}) => {
  const fareSensitivityMult = getDifficultyPreset(difficulty).fareSensitivityMult;
  const myLineIds = myLines.map((l) => l.id);
  const compLineIds = competitorLines.map((l) => l.id);
  const anyMyVisible = myLines.some((l) => !hiddenLineIds.has(l.id));
  const anyCompVisible = competitorLines.some((l) => !hiddenLineIds.has(l.id));

  const focusLineOnMap = (line: GameHudSnapshot['lines'][number]) => {
    selectLine(line.id);
    const stops = line.stopIds
      .map((sid) => stopsById[sid])
      .filter((s): s is StopHudInfo => Boolean(s));
    if (stops.length === 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const st of stops) {
      if (st.x < minX) minX = st.x;
      if (st.x > maxX) maxX = st.x;
      if (st.y < minY) minY = st.y;
      if (st.y > maxY) maxY = st.y;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const span = Math.hypot(maxX - minX, maxY - minY);
    const dist = Math.max(280, Math.min(1350, span * 0.95));
    onFocusPoint(cx, cy, dist);
  };

  return (
    <>
      {/* Quick Blueprint Launch Icons */}
      <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-slate-900/80 border border-slate-800">
        <span className="text-slate-300 flex items-center gap-1">
          Новая линия
          <InfoTip
            align="left"
            text="Запускает режим планирования: ставьте черновые остановки на карте без списания денег, смотрите спрос и прогноз пассажиропотока, а затем подтвердите постройку."
          />
        </span>
        <div className="flex items-center gap-1">
          {(['bus', 'trolleybus', 'tram'] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => onStartBlueprintPlan(mode)}
              title={`Спланировать маршрут: ${TRANSIT_MODE_LABELS[mode].name}`}
              aria-label={`Спланировать ${TRANSIT_MODE_LABELS[mode].name}`}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-sky-500 hover:text-slate-950 text-sky-300 border border-slate-700 hover:border-sky-400 transition-colors cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <ModeGlyph mode={mode} className="w-4 h-4" />
            </button>
          ))}
        </div>
      </div>

      {/* Quick Line Visibility Filter */}
      {(myLines.length > 0 || competitorLines.length > 0) && (
        <div className="flex items-center gap-1.5">
          {myLines.length > 0 && (
            <button
              onClick={() => onSetLinesVisibility(myLineIds, !anyMyVisible)}
              title={
                anyMyVisible
                  ? 'Скрыть все свои линии на 3D-карте'
                  : 'Показать все свои линии на 3D-карте'
              }
              className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                anyMyVisible
                  ? 'bg-sky-500/15 border-sky-500/45 text-sky-200 hover:bg-sky-500/25'
                  : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {anyMyVisible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span>Свои линии</span>
            </button>
          )}
          {competitorLines.length > 0 && (
            <button
              onClick={() => onSetLinesVisibility(compLineIds, !anyCompVisible)}
              title={
                anyCompVisible
                  ? 'Скрыть линии соперников на 3D-карте'
                  : 'Показать линии соперников на 3D-карте'
              }
              className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                anyCompVisible
                  ? 'bg-amber-500/15 border-amber-500/45 text-amber-200 hover:bg-amber-500/25'
                  : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {anyCompVisible ? (
                <Eye className="w-3.5 h-3.5" />
              ) : (
                <EyeOff className="w-3.5 h-3.5" />
              )}
              <span>Линии соперников</span>
            </button>
          )}
        </div>
      )}

      {/* Own Line List */}
      {myLines.length === 0 ? (
        <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 text-slate-400 leading-relaxed">
          У вашей компании пока нет маршрутов. Нажмите иконку транспорта выше, чтобы спланировать линию по карте спроса.
        </div>
      ) : (
        <div className="space-y-1.5">
          {myLines.map((line) => {
            const active = selectedLine?.id === line.id;
            const isHidden = hiddenLineIds.has(line.id);
            const profit =
              line.performance.todayRevenueCents - line.performance.todayCostCents;
            const occPct = Math.max(
              0,
              Math.min(100, Math.round(line.performance.avgOccupancyPct))
            );
            return (
              <div
                key={line.id}
                onClick={() => {
                  selectLine(line.id);
                  if (editingLineId && editingLineId !== line.id) {
                    onOpenLineEditor(line.id, null);
                  }
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectLine(line.id);
                    if (editingLineId && editingLineId !== line.id) {
                      onOpenLineEditor(line.id, null);
                    }
                  }
                }}
                className={`w-full p-2.5 rounded-xl border text-left transition-colors cursor-pointer space-y-2 ${
                  isHidden ? 'opacity-55' : ''
                } ${
                  line.isBroken
                    ? active
                      ? 'bg-rose-950/60 border-rose-400 text-white'
                      : 'bg-rose-950/35 border-rose-500/60 text-rose-100 hover:border-rose-400'
                    : active
                      ? 'bg-slate-800/95 border-sky-400/90 text-white'
                      : 'bg-slate-900/75 border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0 mt-1"
                      style={{ backgroundColor: line.color }}
                    />
                    <ModeGlyph mode={line.mode} className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono font-bold text-white shrink-0">
                          {line.code}
                        </span>
                        <span className="text-slate-200 font-medium truncate">
                          {line.name}
                        </span>
                        {line.isBroken && (
                          <AlertTriangle
                            className="w-3.5 h-3.5 text-rose-400 shrink-0"
                            aria-label="Конфликт маршрута"
                          />
                        )}
                      </div>
                      {line.isBroken ? (
                        <div className="text-[11px] text-rose-300 mt-0.5 truncate">
                          Конфликт трассы · проверьте остановки
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                          {line.busCount} ТС · {line.stopIds.length} ост.
                          {line.performance.headwayMin > 0
                            ? ` · ~${
                                line.performance.headwayMin < 10
                                  ? line.performance.headwayMin.toFixed(1)
                                  : Math.round(line.performance.headwayMin)
                              } мин`
                            : ''}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`font-mono tabular-nums text-xs font-semibold mr-0.5 ${
                        profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtEuro(profit, true)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        focusLineOnMap(line);
                      }}
                      title="Перейти к этой линии на 3D-карте"
                      aria-label="Показать линию на карте"
                      className="p-1 rounded-lg text-sky-300 hover:text-white hover:bg-sky-500/25 transition-colors cursor-pointer"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLineVisibility(line.id);
                      }}
                      title={isHidden ? 'Показать линию на карте' : 'Скрыть линию на карте'}
                      aria-label={isHidden ? 'Показать линию' : 'Скрыть линию'}
                      className={`p-1 rounded-lg transition-colors cursor-pointer ${
                        isHidden
                          ? 'text-slate-500 hover:text-slate-200 hover:bg-slate-800'
                          : 'text-slate-300 hover:text-white hover:bg-slate-700/80'
                      }`}
                    >
                      {isHidden ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {!line.isBroken && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-slate-400">Загрузка салона</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-200">
                        {occPct}%
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-950 border border-slate-700/80 overflow-hidden">
                      {occPct > 0 && (
                        <div
                          className={`h-full rounded-full transition-all ${
                            occPct >= 85
                              ? 'bg-rose-500'
                              : occPct >= 45
                                ? 'bg-amber-400'
                                : 'bg-sky-400'
                          }`}
                          style={{ width: `${Math.max(4, occPct)}%` }}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Competitor Lines (read-only) */}
      {competitorLines.length > 0 && (
        <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
          <div className="text-[11px] font-medium text-slate-400">
            Линии соперников ({competitorLines.length})
          </div>
          {competitorLines.map((line) => {
            const active = selectedLine?.id === line.id;
            const isHidden = hiddenLineIds.has(line.id);
            return (
              <div
                key={line.id}
                onClick={() => selectLine(line.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectLine(line.id);
                  }
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  isHidden ? 'opacity-55' : ''
                } ${
                  active
                    ? 'bg-slate-800/90 border-amber-400/70 text-white'
                    : 'bg-slate-900/50 border-slate-800/80 text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: line.color }}
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-200 truncate">
                      {line.code}{' '}
                      <span className="font-normal text-slate-400">
                        · {line.ownerCompanyName ?? 'Соперник'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                      €{(line.fareCents / 100).toFixed(2)}/км · {line.busCount} ТС ·{' '}
                      {line.performance.todayBoardings} пас/д
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      focusLineOnMap(line);
                    }}
                    title="Перейти к этой линии на 3D-карте"
                    aria-label="Показать линию на карте"
                    className="p-1 rounded-lg text-sky-300 hover:text-white hover:bg-sky-500/25 transition-colors cursor-pointer"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleLineVisibility(line.id);
                    }}
                    title={isHidden ? 'Показать линию на карте' : 'Скрыть линию на карте'}
                    aria-label={isHidden ? 'Показать линию' : 'Скрыть линию'}
                    className={`p-1 rounded-lg transition-colors cursor-pointer ${
                      isHidden
                        ? 'text-slate-500 hover:text-slate-200 hover:bg-slate-800'
                        : 'text-slate-300 hover:text-white hover:bg-slate-700/80'
                    }`}
                  >
                    {isHidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Interactive Line Editor OR Selected Line Details */}
      {editingLine ? (
        <LineEditorPanel
          line={editingLine}
          stopsById={stopsById}
          insertIndex={editInsertIndex}
          demandOverlay={editDemandOverlay}
          onArmInsert={onArmLineInsertAt}
          onSetStops={onSetLineStops}
          onToggleLoop={onToggleLineLoop}
          onFocusStop={(x, y) => onFocusPoint(x, y, 260)}
          onFocusLine={() => focusLineOnMap(editingLine)}
          onClose={onCloseLineEditor}
        />
      ) : (
        selectedLine && (
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-700/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {isSelectedLineMine ? (
                  <ColorPickerField
                    value={selectedLine.color}
                    onChange={(hex) => onSetLineColor(selectedLine.id, hex)}
                    size="xs"
                    title={`Цвет линии ${selectedLine.code}`}
                  />
                ) : (
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: selectedLine.color }}
                  />
                )}
                <ModeGlyph mode={selectedLine.mode} className="w-4 h-4 text-sky-300 shrink-0" />
                <span className="font-semibold text-white truncate">{selectedLine.name}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono tabular-nums text-[11px] text-slate-400">
                  {selectedLine.busCount} ТС · {(selectedLine.totalLengthMeters / 1000).toFixed(1)} км
                </span>
                <button
                  type="button"
                  onClick={() => focusLineOnMap(selectedLine)}
                  title="Перейти к этой линии на 3D-карте"
                  aria-label="Перейти к линии на карте"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/50 text-sky-200 text-[10px] font-semibold transition-colors cursor-pointer"
                >
                  <Crosshair className="w-3 h-3 text-sky-300" />
                  <span>На карте</span>
                </button>
              </div>
            </div>

            {selectedLine.isBroken && selectedLine.issues.length > 0 && (
              <div className="p-2 rounded-lg bg-rose-950/70 border border-rose-500/70 space-y-1.5 text-[11px]">
                <div className="flex items-center gap-1.5 text-rose-300 font-semibold">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Линия приостановлена ({selectedLine.issues.length})
                </div>
                <div className="text-rose-200/90">{selectedLine.issues[0].message}</div>
                <button
                  onClick={() => onOpenLineEditor(selectedLine.id, null)}
                  className="w-full py-1 rounded bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/60 text-rose-100 font-semibold cursor-pointer"
                >
                  Исправить порядок станций
                </button>
              </div>
            )}

            {/* Stats Grid */}
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-slate-400 flex items-center gap-1">
                  Загрузка
                  <InfoTip
                    align="left"
                    text="Средняя заполненность салонов на этой линии. Выше 85% — стоит добавить транспорт."
                  />
                </div>
                <div className="font-mono tabular-nums text-sm font-semibold text-sky-300">
                  {Math.round(selectedLine.performance.avgOccupancyPct)}%
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-slate-400 flex items-center gap-1">
                  Интервал
                  <InfoTip
                    align="right"
                    text="Среднее время ожидания между прибытиями машин на линии."
                  />
                </div>
                <div className="font-mono tabular-nums text-sm font-semibold text-white">
                  {selectedLine.performance.headwayMin > 0
                    ? `${
                        selectedLine.performance.headwayMin < 10
                          ? selectedLine.performance.headwayMin.toFixed(1)
                          : Math.round(selectedLine.performance.headwayMin)
                      } мин`
                    : '—'}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-slate-400">Посадок сегодня</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-white">
                  {selectedLine.performance.todayBoardings}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                <div className="text-slate-400">Прибыль сегодня</div>
                <div
                  className={`font-mono tabular-nums text-sm font-semibold ${
                    selectedLine.performance.todayRevenueCents -
                      selectedLine.performance.todayCostCents >=
                    0
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                  }`}
                >
                  {fmtEuro(
                    selectedLine.performance.todayRevenueCents -
                      selectedLine.performance.todayCostCents,
                    true
                  )}
                </div>
              </div>
            </div>

            {!isSelectedLineMine && (
              <div className="px-2.5 py-1.5 rounded-lg bg-slate-800/70 border border-slate-700/80 text-[11px] text-slate-300 flex items-center justify-between gap-2">
                <span>
                  Оператор:{' '}
                  <strong className="text-white">
                    {selectedLine.ownerCompanyName ?? 'Соперник'}
                  </strong>
                </span>
                <span className="font-mono tabular-nums text-sky-300">
                  €{(selectedLine.fareCents / 100).toFixed(2)}/км
                </span>
              </div>
            )}

            {/* Ticket Price Control (own lines only) */}
            {isSelectedLineMine && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/70">
                <span className="text-slate-300 flex items-center gap-1">
                  Тариф
                  <InfoTip
                    align="left"
                    text={`Базовый справедливый тариф €${(ECONOMY_CONFIG.defaultFarePerKmCents / 100).toFixed(2)}/км = 100% спроса (+€${(ECONOMY_CONFIG.subsidyPerKmCents / 100).toFixed(2)}/км субсидия города). Дешевле — едет больше людей, дороже — пассажиры отказываются от поездок.`}
                  />
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() =>
                      onSetLineFare(
                        selectedLine.id,
                        Math.max(MIN_FARE_CENTS, selectedLine.fareCents - 10)
                      )
                    }
                    disabled={selectedLine.fareCents <= MIN_FARE_CENTS}
                    className="w-6 h-6 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center cursor-pointer"
                    title="Дешевле (-€0.10/км)"
                    aria-label="Снизить тариф за км"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="font-mono tabular-nums text-white font-semibold w-16 text-center">
                    €{(selectedLine.fareCents / 100).toFixed(2)}/км
                  </span>
                  <button
                    onClick={() =>
                      onSetLineFare(
                        selectedLine.id,
                        Math.min(MAX_FARE_CENTS, selectedLine.fareCents + 10)
                      )
                    }
                    disabled={selectedLine.fareCents >= MAX_FARE_CENTS}
                    className="w-6 h-6 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center cursor-pointer"
                    title="Дороже (+€0.10/км)"
                    aria-label="Повысить тариф за км"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <span
                    className={`text-[10px] font-mono tabular-nums pl-1.5 border-l border-slate-600 ${
                      computeFareDemandFactor(selectedLine.fareCents, fareSensitivityMult) >= 0.95
                        ? 'text-emerald-400'
                        : computeFareDemandFactor(selectedLine.fareCents, fareSensitivityMult) >= 0.55
                          ? 'text-amber-300'
                          : 'text-rose-400'
                    }`}
                    title="Отклик пассажиропотока на текущий тариф"
                  >
                    {Math.round(computeFareDemandFactor(selectedLine.fareCents, fareSensitivityMult) * 100)}%
                  </span>
                </div>
              </div>
            )}

            {/* Time-of-Day Fleet Schedule (Night / Day / Peak) */}
            {isSelectedLineMine && onSetLineSchedule && selectedLine.busCount > 0 && (() => {
              const total = selectedLine.busCount;
              const sched: LineFleetSchedule = selectedLine.schedule ?? {
                enabled: false,
                nightCount: Math.max(1, Math.floor(total * 0.4)),
                dayCount: Math.max(1, Math.ceil(total * 0.7)),
                peakCount: total,
              };
              const curPeriod = getSchedulePeriod(simTimeSec);
              const activeCount = selectedLine.activeBusCount ?? total;
              const inDepotCount = selectedLine.inDepotBusCount ?? 0;

              const updateSched = (patch: Partial<LineFleetSchedule>) => {
                onSetLineSchedule(selectedLine.id, { ...sched, ...patch });
              };

              const rows: Array<{
                key: 'nightCount' | 'dayCount' | 'peakCount';
                period: 'night' | 'day' | 'peak';
                label: string;
                hours: string;
                value: number;
              }> = [
                { key: 'nightCount', period: 'night', label: 'Ночь', hours: '22–06', value: Math.min(total, sched.nightCount) },
                { key: 'dayCount', period: 'day', label: 'День', hours: '10–16', value: Math.min(total, sched.dayCount) },
                { key: 'peakCount', period: 'peak', label: 'Пик', hours: '06–10/16–20', value: Math.min(total, sched.peakCount) },
              ];

              return (
                <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                      <Clock className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span>График выпуска</span>
                      <InfoTip text="Задайте число машин для ночи, дня и часов пик. Лишний транспорт сам уезжает в депо (экономия 70% обслуживания и 100% топлива)." />
                    </div>
                    <button
                      type="button"
                      onClick={() => updateSched({ enabled: !sched.enabled })}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                        sched.enabled
                          ? 'bg-sky-500 text-slate-950 border-sky-400'
                          : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-white'
                      }`}
                    >
                      {sched.enabled ? 'ВКЛ' : 'ВЫКЛ'}
                    </button>
                  </div>

                  {sched.enabled && (
                    <>
                      <div className="grid grid-cols-3 gap-1.5">
                        {rows.map((r) => {
                          const isCurrent = curPeriod === r.period;
                          return (
                            <div
                              key={r.key}
                              className={`p-1.5 rounded-lg border text-center space-y-1 ${
                                isCurrent
                                  ? 'bg-sky-500/15 border-sky-400/50'
                                  : 'bg-slate-950/70 border-slate-800'
                              }`}
                            >
                              <div className="text-[10px] font-semibold text-white leading-none">
                                {r.label}
                              </div>
                              <div className="text-[9px] text-slate-400 leading-none">{r.hours}</div>
                              <div className="flex items-center justify-center gap-1 pt-0.5">
                                <button
                                  type="button"
                                  disabled={r.value <= 0}
                                  onClick={() => updateSched({ [r.key]: Math.max(0, r.value - 1) })}
                                  className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                                  aria-label={`Меньше машин: ${r.label}`}
                                >
                                  <Minus className="w-2.5 h-2.5" />
                                </button>
                                <span className="font-mono tabular-nums text-xs font-bold text-white w-4 text-center">
                                  {r.value}
                                </span>
                                <button
                                  type="button"
                                  disabled={r.value >= total}
                                  onClick={() => updateSched({ [r.key]: Math.min(total, r.value + 1) })}
                                  className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                                  aria-label={`Больше машин: ${r.label}`}
                                >
                                  <Plus className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono tabular-nums">
                        <span>На линии: {activeCount}/{total}</span>
                        {inDepotCount > 0 && (
                          <span className="text-amber-300">В депо: {inDepotCount} (−70% OPEX)</span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })()}

            {/* Analytics & Map Load Row */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => onOpenLineStats(selectedLine.id)}
                className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 hover:border-sky-400/70 text-sky-200 text-xs font-medium transition-colors cursor-pointer"
                title="Подробная статистика линии: время между станциями, пас/ч, доступность города"
              >
                <BarChart3 className="w-3.5 h-3.5 text-sky-400" />
                Статистика
              </button>

              <button
                onClick={() => onSetLineLoadMap(selectedLine.id)}
                className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  lineLoadMapLineId === selectedLine.id
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-semibold'
                    : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                }`}
                title="Показать пассажиропоток (пас/ч) по участкам этой линии на карте"
              >
                <Activity className="w-3.5 h-3.5" />
                Поток (пас/ч)
              </button>
            </div>

            {/* Own-line editing, bus lane & deletion controls */}
            {isSelectedLineMine && (
              <>
                {selectedLine.mode !== 'tram' && (selectedLine.busLaneCostCents ?? 0) > 0 && (
                  <button
                    onClick={() => onBuildBusLane(selectedLine.id)}
                    disabled={!isSandbox && cashCents < (selectedLine.busLaneCostCents ?? 0)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 disabled:bg-slate-900 disabled:text-slate-500 border border-emerald-500/50 disabled:border-slate-800 text-emerald-200 text-xs font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
                    title="Построить выделенную полосу по маршруту (-80% задержек в пробках)"
                  >
                    <span className="flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      Выделенка (-80% пробок)
                    </span>
                    <span className="font-mono tabular-nums">
                      {isSandbox ? '∞' : fmtEuro(selectedLine.busLaneCostCents ?? 0)}
                    </span>
                  </button>
                )}

                <button
                  onClick={() => onOpenLineEditor(selectedLine.id, null)}
                  className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/60 text-sky-200 text-xs font-semibold transition-colors cursor-pointer"
                  title="Изменить порядок станций, вставить станцию в любое место и увидеть карту спроса с учётом пересадок"
                >
                  <Pencil className="w-3.5 h-3.5 text-sky-400" />
                  Редактировать станции ({selectedLine.stopIds.length})
                </button>

                <div className="flex items-center justify-between gap-1.5 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => onToggleLineLoop(selectedLine.id)}
                      title={
                        selectedLine.isLoop
                          ? 'Кольцевой маршрут (включено)'
                          : 'Сделать маршрут кольцевым'
                      }
                      aria-label="Кольцевой маршрут"
                      className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                        selectedLine.isLoop
                          ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                          : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <Repeat className="w-4 h-4" />
                    </button>

                    <button
                      onClick={() => onToggleHeadwayHold(selectedLine.id)}
                      title={
                        selectedLine.headwayHoldEnabled
                          ? 'Выравнивание интервалов включено (машины не сбиваются в пачку)'
                          : 'Включить выравнивание интервалов'
                      }
                      aria-label="Выравнивание интервалов"
                      className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                        selectedLine.headwayHoldEnabled
                          ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                          : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <Clock className="w-4 h-4" />
                    </button>

                    <button
                      onClick={() =>
                        onOpenLineEditor(selectedLine.id, selectedLine.stopIds.length)
                      }
                      title="Добавить станцию в конец этой линии с картой спроса"
                      aria-label="Добавить станцию"
                      className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                        tool === 'edit_line'
                          ? 'bg-sky-500 text-slate-950 border-sky-400'
                          : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <GitCommitHorizontal className="w-4 h-4" />
                    </button>

                    <button
                      onClick={onOpenShop}
                      title="Купить транспорт на эту линию"
                      aria-label="Купить транспорт"
                      className="p-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                    >
                      <ShoppingBag className="w-4 h-4" />
                    </button>
                  </div>

                  <button
                    onClick={() => onDeleteLine(selectedLine.id)}
                    title="Удалить линию"
                    aria-label="Удалить линию"
                    className="p-2 rounded-lg bg-rose-950/70 hover:bg-rose-900 border border-rose-800/60 text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </>
            )}
          </div>
        )
      )}
    </>
  );
};
