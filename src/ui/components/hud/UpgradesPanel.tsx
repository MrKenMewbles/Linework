import React from 'react';
import { LockOpen } from 'lucide-react';
import type { GameHudSnapshot, TileKey } from '../../../core';
import { fmtEuro } from '../../utils/format';
import { InfoTip } from '../InfoTip';

interface UpgradesPanelProps {
  snapshot: GameHudSnapshot;
  onFocusPoint: (x: number, y: number, dist?: number) => void;
  onUnlockTile: (tileKey: TileKey) => void;
}

export const UpgradesPanel: React.FC<UpgradesPanelProps> = ({
  snapshot,
  onFocusPoint,
  onUnlockTile,
}) => {
  return (
    <>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-white font-semibold">
          <span className="flex items-center gap-1">
            Цели компании ({snapshot.starRating}★ / 5★)
            <InfoTip
              align="left"
              text="Выполнение целей повышает рейтинг компании в звёздах и открывает доступ к более вместительному транспорту и крупным кредитам."
            />
          </span>
        </div>
        {snapshot.milestones.map((m) => (
          <div
            key={m.id}
            className={`flex items-center justify-between px-2.5 py-2 rounded-xl border ${
              m.completed
                ? 'bg-emerald-950/45 border-emerald-700/55 text-emerald-200'
                : 'bg-slate-900/80 border-slate-800 text-slate-300'
            }`}
          >
            <span className="font-medium truncate">{m.title}</span>
            <span className="font-mono tabular-nums text-[11px] shrink-0 ml-2">
              {m.progressText}
            </span>
          </div>
        ))}
      </div>

      <div className="space-y-1.5 pt-1">
        <div className="flex items-center gap-1 text-white font-semibold">
          <span>Расширение города</span>
          <InfoTip
            align="left"
            text="Открытие соседнего сектора загружает реальные улицы и здания OSM, добавляя новых пассажиров и точки притяжения."
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {snapshot.unlockableNeighbors.slice(0, 6).map((n) => {
            const cx = (n.boundsMeters.minX + n.boundsMeters.maxX) * 0.5;
            const cy = (n.boundsMeters.minY + n.boundsMeters.maxY) * 0.5;
            const dirLabel =
              Math.abs(cx) > Math.abs(cy)
                ? cx > 0
                  ? 'Восток'
                  : 'Запад'
                : cy > 0
                  ? 'Юг'
                  : 'Север';
            const canAfford = snapshot.cashCents >= n.costCents;
            return (
              <div
                key={n.tileKey}
                className="p-2 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-2"
              >
                <button
                  onClick={() => onFocusPoint(cx, cy, 620)}
                  className="text-left hover:text-sky-300 cursor-pointer min-w-0"
                  title="Показать сектор на карте"
                >
                  <div className="font-medium text-slate-200 truncate">{dirLabel}</div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-400">
                    {fmtEuro(n.costCents)}
                  </div>
                </button>
                <button
                  disabled={!canAfford}
                  onClick={() => onUnlockTile(n.tileKey)}
                  title={
                    canAfford ? `Открыть сектор за ${fmtEuro(n.costCents)}` : 'Недостаточно средств'
                  }
                  aria-label={`Открыть сектор ${dirLabel}`}
                  className="p-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 cursor-pointer disabled:cursor-not-allowed shrink-0"
                >
                  <LockOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
};
