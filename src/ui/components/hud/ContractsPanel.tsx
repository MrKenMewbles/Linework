import React from 'react';
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  LifeBuoy,
  MapPin,
  Star,
  Zap,
} from 'lucide-react';
import {
  CRISIS_GRANT_CENTS,
  ECONOMY_CONFIG,
  getDifficultyPreset,
  type CityContract,
  type GameHudSnapshot,
  type TileKey,
} from '../../../core';
import { fmtEuro } from '../../utils/format';

interface ContractsPanelProps {
  snapshot: GameHudSnapshot;
  onFocusPoint: (x: number, y: number, dist?: number) => void;
  onClaimCrisisGrant: () => void;
  onUnlockTile: (tileKey: TileKey) => void;
  showExpansion?: boolean;
}

const CONTRACT_TYPE_BADGE: Record<CityContract['type'], { label: string; cls: string }> = {
  poi_link: { label: 'Маршрут OSM', cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  rush_hour: { label: 'Час пик', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  beat_traffic: {
    label: 'Пробки',
    cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  expansion: { label: 'Сеть', cls: 'bg-violet-500/20 text-violet-300 border-violet-500/40' },
};

export const ContractsPanel: React.FC<ContractsPanelProps> = ({
  snapshot,
  onFocusPoint,
  onClaimCrisisGrant,
  onUnlockTile,
  showExpansion = true,
}) => {
  const contracts = snapshot.contracts ?? [];
  const isSandbox = getDifficultyPreset(snapshot.difficulty).infiniteCash;
  const grantThresholdStr = Math.round(
    ECONOMY_CONFIG.crisisGrantMaxCashCents / 100
  ).toLocaleString('ru-RU');

  return (
    <div className="space-y-3">
      {/* Municipal Anti-Softlock Crisis Grant */}
      {snapshot.crisisGrantAvailable && (
        <div className="p-3 rounded-xl bg-amber-950/55 border border-amber-400/75 space-y-2">
          <div className="flex items-center gap-2 text-amber-200 font-semibold text-xs">
            <LifeBuoy className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Муниципальная субсидия доступна</span>
          </div>
          <p className="text-[11px] text-amber-100/85 leading-relaxed">
            Бюджет ниже €{grantThresholdStr} при убыточной работе и отсутствии кредитов. Город
            готов выделить разовый антикризисный грант на перезапуск маршрутов.
          </p>
          <button
            onClick={onClaimCrisisGrant}
            className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
          >
            Получить антикризисный грант +{fmtEuro(CRISIS_GRANT_CENTS)}
          </button>
        </div>
      )}

      {/* Active Municipal Contracts */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-slate-200 font-semibold text-xs">
            <ClipboardCheck className="w-4 h-4 text-sky-400" />
            <span>Муниципальные контракты ({contracts.length})</span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-300 font-mono">
            <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
            {snapshot.starRating}
          </span>
        </div>

        {contracts.length === 0 ? (
          <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-slate-400 text-xs">
            Новые задания мэрии появятся в начале следующего периода.
          </div>
        ) : (
          contracts.map((c) => {
            const pct = Math.min(100, Math.round((c.progressCurrent / Math.max(1, c.progressTarget)) * 100));
            const daysLeft = Math.max(0, c.expiresDay - snapshot.day);
            const badge = CONTRACT_TYPE_BADGE[c.type];
            return (
              <div
                key={c.id}
                className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-400 font-mono">
                        <Clock className="w-3 h-3" />
                        {daysLeft > 0 ? `${daysLeft} дн.` : 'до конца дня'}
                      </span>
                    </div>
                    <div className="mt-1 font-semibold text-white text-xs leading-snug">
                      {c.title}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono tabular-nums text-xs font-bold text-emerald-400">
                      +{fmtEuro(c.rewardCashCents)}
                    </div>
                    {c.rewardStars > 0 && (
                      <div className="inline-flex items-center gap-0.5 text-[10px] text-amber-300 font-semibold">
                        +{c.rewardStars}
                        <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-[11px] text-slate-400 leading-snug">{c.description}</p>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-slate-400">Прогресс</span>
                    <span className="text-sky-300 font-semibold">
                      {c.progressCurrent} / {c.progressTarget} {c.unitLabel}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-sky-400 transition-all"
                      style={{ width: `${Math.max(4, pct)}%` }}
                    />
                  </div>
                </div>

                {c.focusX !== undefined && c.focusY !== undefined && (
                  <button
                    onClick={() => onFocusPoint(c.focusX!, c.focusY!, 320)}
                    className="w-full min-h-[34px] flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-200 text-xs font-medium cursor-pointer transition-colors"
                  >
                    <MapPin className="w-3.5 h-3.5 text-sky-400" />
                    Показать на карте
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* City Milestones */}
      <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
        <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-xs">
          <Award className="w-3.5 h-3.5 text-amber-400" />
          <span>Этапы развития компании</span>
        </div>
        {snapshot.milestones.map((m) => (
          <div
            key={m.id}
            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-xs ${
              m.completed
                ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-200'
                : 'bg-slate-900/70 border-slate-800 text-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {m.completed ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              <span className="font-medium truncate">{m.title}</span>
            </div>
            <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-300 shrink-0">
              {m.progressText}
            </span>
          </div>
        ))}
      </div>

      {/* Neighboring City Districts (Tile Expansion) */}
      {showExpansion && snapshot.unlockableNeighbors.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
          <div className="text-slate-300 font-semibold text-xs">
            Новые районы города ({snapshot.unlockedTileKeys.length} откр.)
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            {snapshot.unlockableNeighbors.slice(0, 6).map((n) => {
              const cx = (n.boundsMeters.minX + n.boundsMeters.maxX) * 0.5;
              const cy = (n.boundsMeters.minY + n.boundsMeters.maxY) * 0.5;
              const affordable = isSandbox || snapshot.cashCents >= n.costCents;
              return (
                <div
                  key={n.tileKey}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-900/80 border border-slate-800 text-xs"
                >
                  <button
                    onClick={() => onFocusPoint(cx, cy, 520)}
                    className="flex items-center gap-1.5 text-slate-200 hover:text-sky-300 cursor-pointer truncate"
                  >
                    <MapPin className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span className="truncate">Сектор {n.tileKey}</span>
                  </button>
                  <button
                    onClick={() => onUnlockTile(n.tileKey)}
                    disabled={!affordable}
                    className="px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-mono font-semibold text-[11px] cursor-pointer disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
                  >
                    {isSandbox ? 'Бесплатно' : fmtEuro(n.costCents)}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
