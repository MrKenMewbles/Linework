import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Crosshair,
  GripVertical,
  MapPin,
  Plus,
  Repeat,
  X,
} from 'lucide-react';
import {
  TRANSIT_MODE_LABELS,
  type LineEditDemandOverlay,
  type LineHudInfo,
  type StopHudInfo,
} from '../../core';
import { ModeGlyph } from './InfoTip';

interface LineEditorPanelProps {
  line: LineHudInfo;
  stopsById: Record<string, StopHudInfo>;
  insertIndex: number | null;
  demandOverlay: LineEditDemandOverlay | null;
  onArmInsert: (index: number | null) => void;
  onSetStops: (lineId: string, stopIds: string[], isLoop?: boolean) => void;
  onToggleLoop: (lineId: string) => void;
  onFocusStop: (x: number, y: number) => void;
  onFocusLine?: () => void;
  onClose: () => void;
}

export const LineEditorPanel: React.FC<LineEditorPanelProps> = ({
  line,
  stopsById,
  insertIndex,
  demandOverlay,
  onArmInsert,
  onSetStops,
  onToggleLoop,
  onFocusStop,
  onFocusLine,
  onClose,
}) => {
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const issueIndices = new Set<number>();
  for (const iss of line.issues) {
    if (iss.stopIndex !== undefined) issueIndices.add(iss.stopIndex);
    if (iss.secondStopIndex !== undefined) issueIndices.add(iss.secondStopIndex);
  }

  const moveStop = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= line.stopIds.length || to >= line.stopIds.length) {
      return;
    }
    const next = [...line.stopIds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onSetStops(line.id, next);
  };

  const removeStopAt = (index: number) => {
    const next = line.stopIds.filter((_, i) => i !== index);
    onSetStops(line.id, next);
    if (insertIndex !== null && insertIndex > next.length) {
      onArmInsert(next.length);
    }
  };

  const renderInsertSlot = (slotIdx: number, label: string) => {
    const isArmed = insertIndex === slotIdx;
    return (
      <div key={`slot-${slotIdx}`} className="py-0.5">
        {isArmed ? (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-400 text-sky-200 text-[11px]">
            <div className="min-w-0 leading-snug">
              <div className="font-semibold text-sky-100">
                Вставка на позицию #{slotIdx + 1}
              </div>
              <div className="text-[10px] text-sky-300/90">
                Кликните остановку или дорогу на карте · Esc — отмена
              </div>
            </div>
            <button
              type="button"
              onClick={() => onArmInsert(null)}
              className="p-1 rounded hover:bg-sky-500/30 text-sky-200 cursor-pointer shrink-0"
              title="Отменить вставку"
              aria-label="Отменить вставку"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onArmInsert(slotIdx)}
            className="w-full flex items-center justify-center gap-1 py-1 rounded-md border border-dashed border-slate-700/80 hover:border-sky-400/80 hover:bg-sky-500/10 text-[11px] text-slate-400 hover:text-sky-300 transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{label}</span>
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="p-3 rounded-xl bg-slate-900/95 border border-sky-500/50 space-y-2.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: line.color }}
          />
          <ModeGlyph mode={line.mode} className="w-4 h-4 text-sky-300 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-white truncate">
              Редактор {line.code}
            </div>
            <div className="text-[10px] text-slate-400 truncate">
              {TRANSIT_MODE_LABELS[line.mode].name} · перетаскивайте или вставляйте станции
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onFocusLine && (
            <button
              type="button"
              onClick={onFocusLine}
              title="Показать всю линию на 3D-карте"
              aria-label="Показать линию на карте"
              className="p-1.5 rounded-lg bg-slate-800 border border-slate-700 hover:border-sky-400/70 text-sky-300 transition-colors cursor-pointer"
            >
              <Crosshair className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleLoop(line.id)}
            title={line.isLoop ? 'Кольцевой маршрут (включено)' : 'Сделать маршрут кольцевым'}
            aria-label="Кольцевой маршрут"
            className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
              line.isLoop
                ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer whitespace-nowrap"
          >
            <Check className="w-3.5 h-3.5" />
            Готово
          </button>
        </div>
      </div>

      {/* Conflict alert banner */}
      {line.isBroken && line.issues.length > 0 && (
        <div className="p-2.5 rounded-lg bg-rose-950/75 border border-rose-500/70 space-y-1">
          <div className="flex items-center gap-1.5 text-rose-300 font-semibold text-[11px]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Линия остановлена из-за конфликта</span>
          </div>
          <ul className="space-y-1 text-[11px] text-rose-200/90">
            {line.issues.map((iss, idx) => {
              const targetStopId =
                iss.stopId ??
                (iss.stopIndex !== undefined ? line.stopIds[iss.stopIndex] : undefined);
              const targetStop = targetStopId ? stopsById[targetStopId] : undefined;
              return (
                <li key={`${iss.code}-${idx}`} className="flex items-start justify-between gap-1.5">
                  <span className="leading-snug">• {iss.message}</span>
                  {targetStop && (
                    <button
                      type="button"
                      onClick={() => onFocusStop(targetStop.x, targetStop.y)}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/60 text-rose-100 text-[10px] font-medium shrink-0 cursor-pointer"
                      title={`Показать «${targetStop.name}» на карте`}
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

      {/* Transfer-aware destination demand legend */}
      {demandOverlay && (
        <div className="px-2.5 py-2 rounded-lg bg-slate-950/80 border border-slate-800 space-y-1 text-[11px]">
          <div className="flex items-center justify-between gap-2 text-slate-300 font-medium">
            <span>Спрос от станций этой линии</span>
            <span className="font-mono tabular-nums text-[10px] text-slate-400">
              прямо {demandOverlay.coveredDirectPct}% · перес. +{demandOverlay.coveredTransferPct}%
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              Зона линии
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-sky-400" />
              С пересадкой
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              Хотят уехать (нет связи)
            </span>
          </div>
        </div>
      )}

      {/* Ordered station list with insert-anywhere slots */}
      <div className="space-y-0.5 max-h-[340px] overflow-y-auto pr-0.5">
        {renderInsertSlot(0, 'Добавить станцию в начало')}

        {line.stopIds.length === 0 ? (
          <div className="py-3 text-center text-[11px] text-slate-500">
            На линии нет остановок. Нажмите кнопку выше и кликните по карте.
          </div>
        ) : (
          line.stopIds.map((stopId, idx) => {
            const st = stopsById[stopId];
            const hasConflict = issueIndices.has(idx);
            const isDragging = dragFromIdx === idx;
            const isDropTarget = dragOverIdx === idx && dragFromIdx !== null && dragFromIdx !== idx;

            return (
              <React.Fragment key={`${stopId}-${idx}`}>
                <div
                  draggable
                  onDragStart={(e) => {
                    setDragFromIdx(idx);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(idx));
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverIdx !== idx) setDragOverIdx(idx);
                  }}
                  onDragLeave={() => {
                    if (dragOverIdx === idx) setDragOverIdx(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = dragFromIdx;
                    setDragFromIdx(null);
                    setDragOverIdx(null);
                    if (from !== null && from !== idx) {
                      moveStop(from, idx);
                    }
                  }}
                  onDragEnd={() => {
                    setDragFromIdx(null);
                    setDragOverIdx(null);
                  }}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border transition-colors ${
                    isDragging
                      ? 'opacity-45 border-sky-400 bg-slate-800/80'
                      : isDropTarget
                        ? 'border-sky-400 bg-sky-500/15'
                        : hasConflict
                          ? 'border-rose-500/80 bg-rose-950/40'
                          : 'border-slate-800 bg-slate-950/75 hover:border-slate-700'
                  }`}
                >
                  <span
                    className="text-slate-500 hover:text-slate-300 cursor-grab active:cursor-grabbing shrink-0"
                    title="Перетащите, чтобы изменить порядок"
                  >
                    <GripVertical className="w-3.5 h-3.5" />
                  </span>

                  <span
                    className={`w-5 h-5 rounded text-[10px] font-mono font-bold flex items-center justify-center shrink-0 ${
                      hasConflict
                        ? 'bg-rose-500/30 text-rose-200'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {idx + 1}
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      if (st) onFocusStop(st.x, st.y);
                    }}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                    title="Навести камеру на остановку"
                  >
                    <div className="flex items-center gap-1 min-w-0">
                      {hasConflict && (
                        <AlertTriangle className="w-3 h-3 text-rose-400 shrink-0" />
                      )}
                      <span className="font-medium text-slate-100 truncate">
                        {st?.name ?? stopId}
                      </span>
                    </div>
                    {st && (
                      <div className="text-[10px] text-slate-400 font-mono tabular-nums truncate">
                        ~{st.estimatedResidents} жит. · {st.poiCount} POI · оч. {st.waitingCount}
                      </div>
                    )}
                  </button>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {st && (
                      <button
                        type="button"
                        onClick={() => onFocusStop(st.x, st.y)}
                        title="Перейти к этой станции на 3D-карте"
                        aria-label="Показать на карте"
                        className="p-1 rounded text-sky-300 hover:text-white hover:bg-sky-500/25 cursor-pointer"
                      >
                        <Crosshair className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveStop(idx, idx - 1)}
                      title="Переместить выше"
                      aria-label="Переместить выше"
                      className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === line.stopIds.length - 1}
                      onClick={() => moveStop(idx, idx + 1)}
                      title="Переместить ниже"
                      aria-label="Переместить ниже"
                      className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeStopAt(idx)}
                      title="Убрать остановку с маршрута"
                      aria-label="Убрать остановку с маршрута"
                      className="p-1 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-950/70 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {renderInsertSlot(
                  idx + 1,
                  idx === line.stopIds.length - 1
                    ? 'Добавить станцию в конец'
                    : `Добавить после #${idx + 1}`
                )}
              </React.Fragment>
            );
          })
        )}
      </div>

      {/* Footer note */}
      <div className="flex items-center gap-1.5 text-[10px] text-slate-400 pt-1 border-t border-slate-800/80">
        <MapPin className="w-3 h-3 text-sky-400 shrink-0" />
        <span>
          Можно кликать по существующим остановкам или прямо по дороге (авто-постройка).
        </span>
      </div>
    </div>
  );
};
