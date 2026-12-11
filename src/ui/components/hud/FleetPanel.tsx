import React, { useMemo, useState } from 'react';
import { ArrowRightLeft, ParkingSquare, Play, Trash2 } from 'lucide-react';
import { BUS_MODELS, type GameHudSnapshot } from '../../../core';
import { fmtEuro } from '../../utils/format';
import { ModeGlyph } from '../InfoTip';

type FleetSortMode = 'profit' | 'occupancy' | 'newest' | 'oldest';

interface FleetPanelProps {
  myBuses: GameHudSnapshot['buses'];
  lines?: GameHudSnapshot['lines'];
  selectedBusId: string | null;
  onSelectBus: (busId: string | null, follow?: boolean) => void;
  onAssignBus: (busId: string, lineId: string) => void;
  onSetBusDepotState: (busId: string, parked: boolean) => void;
  onSellBus: (busId: string) => void;
}

export const FleetPanel: React.FC<FleetPanelProps> = ({
  myBuses,
  lines = [],
  selectedBusId,
  onSelectBus,
  onAssignBus,
  onSetBusDepotState,
  onSellBus,
}) => {
  const [filterLineId, setFilterLineId] = useState<string>('all');
  const [sortMode, setSortMode] = useState<FleetSortMode>('profit');
  const [reassignBusId, setReassignBusId] = useState<string | null>(null);

  const lineNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of lines) map.set(l.id, l.name);
    return map;
  }, [lines]);

  const inDepotCount = useMemo(
    () =>
      myBuses.filter(
        (b) => b.shiftState === 'in_depot' || b.shiftState === 'returning_to_depot'
      ).length,
    [myBuses]
  );

  const visibleBuses = useMemo(() => {
    const filtered = myBuses.filter((b) => {
      if (filterLineId === 'all') return true;
      if (filterLineId === 'in_depot') {
        return b.shiftState === 'in_depot' || b.shiftState === 'returning_to_depot';
      }
      return b.lineId === filterLineId;
    });

    return filtered.slice().sort((a, b) => {
      if (sortMode === 'profit') {
        const netA = a.todayRevenueCents - a.todayCostCents;
        const netB = b.todayRevenueCents - b.todayCostCents;
        return netB - netA;
      }
      if (sortMode === 'occupancy') {
        const loadA = a.capacity > 0 ? a.occupancy / a.capacity : 0;
        const loadB = b.capacity > 0 ? b.occupancy / b.capacity : 0;
        return loadB - loadA || b.avgOccupancyPct - a.avgOccupancyPct;
      }
      const timeA = a.purchasedAtSimSec ?? 0;
      const timeB = b.purchasedAtSimSec ?? 0;
      if (sortMode === 'newest') {
        return timeB - timeA || b.id.localeCompare(a.id);
      }
      return timeA - timeB || a.id.localeCompare(b.id);
    });
  }, [myBuses, filterLineId, sortMode]);

  if (myBuses.length === 0) {
    return (
      <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 text-slate-400 leading-relaxed">
        В вашем парке пока нет машин. Нажмите иконку автосалона сверху или на боковой панели, чтобы
        выпустить транспорт на линию.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {/* Filter by line + Sort controls */}
      <div className="grid grid-cols-2 gap-1.5">
        <select
          value={filterLineId}
          onChange={(e) => setFilterLineId(e.target.value)}
          aria-label="Фильтр транспорта по линии"
          className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700/80 text-[11px] text-slate-100 cursor-pointer focus:outline-none focus:border-sky-400 truncate"
        >
          <option value="all">Все линии ({myBuses.length})</option>
          {inDepotCount > 0 && <option value="in_depot">В депо ({inDepotCount})</option>}
          {lines.map((l) => {
            const cnt = myBuses.filter((b) => b.lineId === l.id).length;
            return (
              <option key={l.id} value={l.id}>
                {l.code} · {l.name} ({cnt})
              </option>
            );
          })}
        </select>

        <select
          value={sortMode}
          onChange={(e) => setSortMode(e.target.value as FleetSortMode)}
          aria-label="Сортировка транспорта"
          className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700/80 text-[11px] text-slate-100 cursor-pointer focus:outline-none focus:border-sky-400 truncate"
        >
          <option value="profit">По прибыли</option>
          <option value="occupancy">По заполненности</option>
          <option value="newest">Сначала новые</option>
          <option value="oldest">Сначала старые</option>
        </select>
      </div>

      {visibleBuses.length === 0 ? (
        <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 text-[11px] text-slate-400 text-center">
          На выбранной линии нет транспорта.
        </div>
      ) : (
        <div className="space-y-1.5">
          {visibleBuses.map((b) => {
            const isSel = selectedBusId === b.id;
            const loadRatio = b.capacity > 0 ? Math.min(1, b.occupancy / b.capacity) : 0;
            const loadPct = Math.round(loadRatio * 100);
            const netCents = b.todayRevenueCents - b.todayCostCents;
            const lineName = lineNameById.get(b.lineId);
            const isParkedOrReturning =
              b.shiftState === 'in_depot' || b.shiftState === 'returning_to_depot';
            const statusText =
              b.shiftState === 'in_depot'
                ? 'В депо'
                : b.shiftState === 'returning_to_depot'
                  ? 'Едет в депо'
                  : b.shiftState === 'deploying_from_depot'
                    ? 'Выезжает на линию'
                    : b.holdingForHeadway
                      ? 'На конечной'
                      : b.dwelling
                        ? 'Посадка'
                        : `${Math.round(b.speedKmh)} км/ч`;

            const compatibleLines = lines.filter(
              (l) => l.mode === b.mode && !l.isBroken && l.stopIds.length >= 2
            );
            const isReassignOpen = reassignBusId === b.id;

            return (
              <div
                key={b.id}
                onClick={() => {
                  if (b.shiftState !== 'in_depot') onSelectBus(b.id, true);
                }}
                className={`p-2.5 rounded-xl border transition-colors cursor-pointer space-y-2 ${
                  isSel
                    ? 'bg-slate-800/95 border-sky-400 text-white'
                    : isParkedOrReturning
                      ? 'bg-slate-900/55 border-slate-800/90 text-slate-300 hover:border-slate-600'
                      : 'bg-slate-900/75 border-slate-800 text-slate-200 hover:border-slate-600'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0 mt-1"
                      style={{ backgroundColor: b.lineColor }}
                    />
                    <ModeGlyph mode={b.mode} className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-white truncate">
                          {BUS_MODELS[b.modelId].shortName}
                        </span>
                        <span className="font-mono font-bold text-sky-300 shrink-0">
                          {b.lineCode}
                        </span>
                        {lineName && (
                          <span className="text-[11px] text-slate-400 truncate">· {lineName}</span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                        <span
                          className={`font-mono tabular-nums ${
                            isParkedOrReturning ? 'text-amber-300' : ''
                          }`}
                        >
                          {statusText}
                        </span>
                        {!isParkedOrReturning && b.nextStopName ? ` · След.: ${b.nextStopName}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`font-mono tabular-nums text-[11px] font-semibold mr-0.5 ${
                        netCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtEuro(netCents, true)}
                    </span>

                    {/* Quick reassign to another line */}
                    {compatibleLines.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setReassignBusId((prev) => (prev === b.id ? null : b.id));
                        }}
                        title="Перевести на другую линию"
                        aria-label="Перевести на другую линию"
                        className={`p-1 rounded cursor-pointer ${
                          isReassignOpen
                            ? 'bg-sky-500/25 text-sky-300'
                            : 'hover:bg-slate-800 text-slate-400 hover:text-sky-300'
                        }`}
                      >
                        <ArrowRightLeft className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {/* Send to depot / Deploy to line */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetBusDepotState(b.id, !isParkedOrReturning);
                      }}
                      title={
                        isParkedOrReturning
                          ? 'Выпустить обратно на линию'
                          : 'Снять с линии (отправить в депо)'
                      }
                      aria-label={isParkedOrReturning ? 'Выпустить на линию' : 'Отправить в депо'}
                      className={`p-1 rounded cursor-pointer ${
                        isParkedOrReturning
                          ? 'hover:bg-emerald-950/80 text-emerald-400 hover:text-emerald-300'
                          : 'hover:bg-amber-950/80 text-slate-400 hover:text-amber-300'
                      }`}
                    >
                      {isParkedOrReturning ? (
                        <Play className="w-3.5 h-3.5" />
                      ) : (
                        <ParkingSquare className="w-3.5 h-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSellBus(b.id);
                      }}
                      title="Продать транспорт (возврат 65%)"
                      aria-label="Продать транспорт"
                      className="p-1 rounded hover:bg-rose-950/80 text-slate-400 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Inline quick line picker */}
                {isReassignOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="p-2 rounded-lg bg-slate-950/90 border border-sky-500/40 space-y-1"
                  >
                    <div className="text-[10px] font-medium text-sky-300">
                      Перевести на линию:
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {compatibleLines.map((l) => {
                        const isCurrent = l.id === b.lineId;
                        return (
                          <button
                            key={l.id}
                            type="button"
                            disabled={isCurrent}
                            onClick={() => {
                              onAssignBus(b.id, l.id);
                              setReassignBusId(null);
                            }}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold border transition-colors ${
                              isCurrent
                                ? 'bg-slate-800/70 border-slate-700 text-slate-500 cursor-default'
                                : 'bg-slate-900 hover:bg-sky-500/20 border-slate-700 hover:border-sky-400/60 text-slate-100 cursor-pointer'
                            }`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: l.color }}
                            />
                            <span className="font-mono">{l.code}</span>
                            <span className="truncate max-w-[110px] font-normal text-slate-300">
                              {l.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-slate-400">Загрузка салона</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-200">
                      {b.occupancy}/{b.capacity} ({loadPct}%)
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-950 border border-slate-700/80 overflow-hidden">
                    {loadPct > 0 && (
                      <div
                        className={`h-full rounded-full transition-all ${
                          loadRatio >= 0.85
                            ? 'bg-rose-500'
                            : loadRatio >= 0.45
                              ? 'bg-amber-400'
                              : 'bg-sky-400'
                        }`}
                        style={{ width: `${Math.max(4, loadPct)}%` }}
                      />
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
