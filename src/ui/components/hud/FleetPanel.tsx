import React from 'react';
import { Trash2 } from 'lucide-react';
import { BUS_MODELS, type GameHudSnapshot } from '../../../core';
import { fmtEuro } from '../../utils/format';
import { ModeGlyph } from '../InfoTip';

interface FleetPanelProps {
  myBuses: GameHudSnapshot['buses'];
  lines?: GameHudSnapshot['lines'];
  selectedBusId: string | null;
  onSelectBus: (busId: string | null, follow?: boolean) => void;
  onSellBus: (busId: string) => void;
}

export const FleetPanel: React.FC<FleetPanelProps> = ({
  myBuses,
  lines,
  selectedBusId,
  onSelectBus,
  onSellBus,
}) => {
  if (myBuses.length === 0) {
    return (
      <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 text-slate-400 leading-relaxed">
        В вашем парке пока нет машин. Нажмите иконку автосалона сверху или на боковой панели, чтобы выпустить транспорт на линию.
      </div>
    );
  }

  const lineNameById = new Map<string, string>();
  if (lines) {
    for (const l of lines) {
      lineNameById.set(l.id, l.name);
    }
  }

  return (
    <div className="space-y-1.5">
      {myBuses.map((b) => {
        const isSel = selectedBusId === b.id;
        const loadRatio = b.capacity > 0 ? Math.min(1, b.occupancy / b.capacity) : 0;
        const loadPct = Math.round(loadRatio * 100);
        const netCents = b.todayRevenueCents - b.todayCostCents;
        const lineName = lineNameById.get(b.lineId);
        const statusText = b.holdingForHeadway
          ? 'На конечной'
          : b.dwelling
            ? 'Посадка'
            : `${Math.round(b.speedKmh)} км/ч`;

        return (
          <div
            key={b.id}
            onClick={() => onSelectBus(b.id, true)}
            className={`p-2.5 rounded-xl border transition-colors cursor-pointer space-y-2 ${
              isSel
                ? 'bg-slate-800/95 border-sky-400 text-white'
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
                      <span className="text-[11px] text-slate-400 truncate">
                        · {lineName}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                    <span className="font-mono tabular-nums">{statusText}</span>
                    {b.nextStopName ? ` · След.: ${b.nextStopName}` : ''}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`font-mono tabular-nums text-[11px] font-semibold ${
                    netCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtEuro(netCents, true)}
                </span>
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
  );
};
