import React from 'react';
import { Building2, Crosshair, Gauge, Plus, Wrench } from 'lucide-react';
import { DEPOT_CONFIG, scaleCapexCents, type DepotHudInfo, type DifficultyId } from '../../../core';
import { fmtEuro } from '../../utils/format';

interface DepotSectionProps {
  depots: DepotHudInfo[];
  cashCents: number;
  difficulty?: DifficultyId;
  isSandbox?: boolean;
  isPlacingDepot: boolean;
  onStartPlaceDepot: () => void;
  onUpgradeDepot: (depotId: string, upgrade: 'capacity' | 'maintenance' | 'dispatch') => void;
  onFocusDepot: (x: number, y: number) => void;
}

export const DepotSection: React.FC<DepotSectionProps> = ({
  depots,
  cashCents,
  difficulty,
  isSandbox = false,
  isPlacingDepot,
  onStartPlaceDepot,
  onUpgradeDepot,
  onFocusDepot,
}) => {
  const nextDepotCost =
    depots.length === 0
      ? DEPOT_CONFIG.firstDepotCostCents
      : scaleCapexCents(DEPOT_CONFIG.extraDepotCostCents, difficulty);
  const canAffordNew = isSandbox || cashCents >= nextDepotCost;

  return (
    <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
          <Building2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>Депо ({depots.length})</span>
        </div>
        <button
          type="button"
          disabled={!canAffordNew}
          onClick={onStartPlaceDepot}
          className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
            isPlacingDepot
              ? 'bg-amber-400 text-slate-950 border-amber-300'
              : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/50 text-amber-200'
          }`}
        >
          <Plus className="w-3 h-3" />
          <span>
            {isPlacingDepot
              ? 'Выберите здание'
              : depots.length === 0
                ? 'Выбрать здание (бесплатно)'
                : `Новое (${isSandbox ? '∞' : fmtEuro(nextDepotCost)})`}
          </span>
        </button>
      </div>

      {depots.length === 0 ? (
        <p className="text-[11px] text-slate-400 leading-snug">
          Выберите подходящее невысокое здание (≤ 18 м) рядом с дорогой и переоборудуйте его в
          стартовое депо бесплатно: автобусы вне смены будут заезжать сюда, экономя 70%
          техобслуживания и 100% топлива.
        </p>
      ) : (
        <div className="space-y-2">
          {/* Single shared company-wide Workshop (Maintenance) upgrade */}
          {(() => {
            const bestDepot = depots.reduce((best, d) =>
              d.maintenanceLevel > best.maintenanceLevel ? d : best
            );
            const maxLevel = DEPOT_CONFIG.maintenanceDiscountByLevel.length - 1;
            const nextCost = bestDepot.nextMaintenanceCostCents;
            const canAffordMaint =
              nextCost !== null && (isSandbox || cashCents >= nextCost);
            return (
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-emerald-950/35 border border-emerald-500/35">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-emerald-200 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>Общая мастерская парка</span>
                    <span className="font-mono text-[10px] text-emerald-300/90">
                      Ур. {bestDepot.maintenanceLevel}/{maxLevel}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Скидка на суточное ТО всего парка:{' '}
                    <strong className="text-emerald-300 font-mono">
                      −{bestDepot.maintenanceDiscountPct}%
                    </strong>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!canAffordMaint}
                  onClick={() => onUpgradeDepot(bestDepot.id, 'maintenance')}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-45 border border-emerald-400/50 text-[10px] font-semibold text-emerald-200 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                  title="Общее улучшение на всю компанию: снижает суточное ТО всех машин (−10% / −20%)"
                >
                  {nextCost === null
                    ? 'МАКС'
                    : isSandbox
                      ? 'Улучшить (∞)'
                      : `Улучшить (${fmtEuro(nextCost)})`}
                </button>
              </div>
            );
          })()}

          {depots.map((d) => (
            <div
              key={d.id}
              className="p-2.5 rounded-lg bg-slate-950/75 border border-slate-800 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">
                    {d.name}{' '}
                    <span className="text-[10px] font-mono text-amber-300">L{d.level}</span>
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                    В депо: {d.parkedCount}/{d.capacity} · Выезд ×{d.dispatchSpeedMult.toFixed(2)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onFocusDepot(d.x, d.y)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 cursor-pointer shrink-0"
                  title="Показать депо на карте"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={
                    d.nextCapacityCostCents === null ||
                    (!isSandbox && cashCents < d.nextCapacityCostCents)
                  }
                  onClick={() => onUpgradeDepot(d.id, 'capacity')}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-700/80 text-[10px] text-center cursor-pointer disabled:cursor-not-allowed"
                  title="Увеличить вместимость этого депо (8 → 16 → 28 мест для стоянки)"
                >
                  <div className="font-semibold text-slate-200 flex items-center justify-center gap-1">
                    <Building2 className="w-2.5 h-2.5 text-sky-400" />
                    Места ({d.capacity})
                  </div>
                  <div className="font-mono text-[9px] text-sky-300 mt-0.5">
                    {d.nextCapacityCostCents === null
                      ? 'МАКС'
                      : isSandbox
                        ? '∞'
                        : fmtEuro(d.nextCapacityCostCents)}
                  </div>
                </button>

                <button
                  type="button"
                  disabled={
                    d.nextDispatchCostCents === null ||
                    (!isSandbox && cashCents < d.nextDispatchCostCents)
                  }
                  onClick={() => onUpgradeDepot(d.id, 'dispatch')}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-700/80 text-[10px] text-center cursor-pointer disabled:cursor-not-allowed"
                  title="Ускоряет выезд и возврат автобусов этого депо (+35% / +75%)"
                >
                  <div className="font-semibold text-slate-200 flex items-center justify-center gap-1">
                    <Gauge className="w-2.5 h-2.5 text-amber-400" />
                    Выезд (×{d.dispatchSpeedMult.toFixed(2)})
                  </div>
                  <div className="font-mono text-[9px] text-amber-300 mt-0.5">
                    {d.nextDispatchCostCents === null
                      ? 'МАКС'
                      : isSandbox
                        ? '∞'
                        : fmtEuro(d.nextDispatchCostCents)}
                  </div>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
