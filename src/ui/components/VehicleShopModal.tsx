import React, { useEffect, useRef, useState } from 'react';
import { Check, LayoutGrid, Lock, Plus, ShoppingBag, Star, X } from 'lucide-react';
import {
  BUS_MODELS,
  TRANSIT_MODE_LABELS,
  getDifficultyPreset,
  scaleCapexCents,
  scaleOpexCents,
  type BusModelId,
  type DifficultyId,
  type LineHudInfo,
  type TransitMode,
} from '../../core';
import { InfoTip, ModeGlyph } from './InfoTip';
import { PipMeter, type PipTone } from './charts/FinanceSvgCharts';
import { fmtEuro } from '../utils/format';

interface VehicleShopModalProps {
  open: boolean;
  onClose: () => void;
  cashCents: number;
  starRating: number;
  difficulty?: DifficultyId;
  lines: LineHudInfo[];
  selectedLineId: string | null;
  onSelectLine: (id: string) => void;
  onCreateLine: (mode: TransitMode) => Promise<void>;
  onBuyVehicle: (modelId: BusModelId, lineId: string) => void;
}

type RoleBadgeTone = 'emerald' | 'sky' | 'amber' | 'rose';

const VEHICLE_ROLE_BADGES: Record<BusModelId, Array<{ label: string; tone: RoleBadgeTone }>> = {
  minibus: [
    { label: 'Без рельсов', tone: 'sky' },
    { label: 'Быстрый старт', tone: 'emerald' },
  ],
  diesel: [
    { label: 'Без рельсов', tone: 'sky' },
    { label: 'Универсал', tone: 'emerald' },
  ],
  articulated: [
    { label: 'Без рельсов (€0 инфра)', tone: 'sky' },
    { label: 'Стоит в пробках', tone: 'rose' },
  ],
  electric: [
    { label: 'Без проводов', tone: 'sky' },
    { label: 'Эко · дёшево/км', tone: 'emerald' },
  ],
  trolleybus: [
    { label: 'Эко · тихий', tone: 'emerald' },
    { label: 'Контактная сеть', tone: 'amber' },
  ],
  trolleybus_artic: [
    { label: 'Высокая вмест.', tone: 'emerald' },
    { label: 'Стоит в пробках', tone: 'rose' },
  ],
  tram_classic: [
    { label: '100% без пробок', tone: 'emerald' },
    { label: 'Нужны рельсы', tone: 'amber' },
  ],
  tram_modern: [
    { label: '100% без пробок', tone: 'emerald' },
    { label: 'Макс. вместимость', tone: 'sky' },
  ],
};

interface VehicleRatings {
  agility: number;
  trafficResilience: number;
  ecoComfort: number;
}

const VEHICLE_RATINGS: Record<BusModelId, VehicleRatings> = {
  minibus: { agility: 5, trafficResilience: 3, ecoComfort: 2 },
  diesel: { agility: 3, trafficResilience: 2, ecoComfort: 3 },
  articulated: { agility: 2, trafficResilience: 2, ecoComfort: 3 },
  electric: { agility: 4, trafficResilience: 3, ecoComfort: 5 },
  trolleybus: { agility: 4, trafficResilience: 3, ecoComfort: 4 },
  trolleybus_artic: { agility: 2, trafficResilience: 2, ecoComfort: 4 },
  tram_classic: { agility: 2, trafficResilience: 5, ecoComfort: 3 },
  tram_modern: { agility: 3, trafficResilience: 5, ecoComfort: 5 },
};

function getPipTone(val: number): PipTone {
  if (val >= 4) return 'emerald';
  if (val >= 3) return 'sky';
  return 'amber';
}

const ROLE_BADGE_TONE_CLASSES: Record<RoleBadgeTone, string> = {
  emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  sky: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  amber: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  rose: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
};

/**
 * Crisp live-colored architectural side-profile SVG illustration for each vehicle model.
 */
const VehiclePreviewSvg: React.FC<{ modelId: BusModelId; color: string }> = ({
  modelId,
  color,
}) => {
  const isTram = modelId === 'tram_classic' || modelId === 'tram_modern';
  const isTrolley = modelId === 'trolleybus' || modelId === 'trolleybus_artic';
  const isArtic = modelId === 'articulated' || modelId === 'trolleybus_artic';
  const isModernTram = modelId === 'tram_modern';
  const isMini = modelId === 'minibus';
  const isElectric = modelId === 'electric';

  return (
    <svg
      viewBox="0 0 280 112"
      className="w-full h-28 select-none"
      aria-hidden="true"
    >
      {/* Subtle studio floor grid & shadow */}
      <defs>
        <linearGradient id={`bg_${modelId}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#162338" />
          <stop offset="100%" stopColor="#0B1323" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="280" height="112" rx="10" fill={`url(#bg_${modelId})`} />

      {/* Ground line or steel tram rails */}
      {isTram ? (
        <g>
          <line x1="12" y1="95" x2="268" y2="95" stroke="#94a3b8" strokeWidth="2.5" />
          <line x1="12" y1="99" x2="268" y2="99" stroke="#334155" strokeWidth="1.5" strokeDasharray="8 6" />
          {/* Overhead tram catenary wire */}
          <line x1="12" y1="13" x2="268" y2="13" stroke="#64748b" strokeWidth="1.2" />
        </g>
      ) : (
        <g>
          <ellipse cx="140" cy="96" rx={isArtic ? 112 : isMini ? 68 : 88} ry="5" fill="#020617" opacity="0.7" />
          {isTrolley && (
            <>
              <line x1="12" y1="12" x2="268" y2="12" stroke="#60a5fa" strokeWidth="1.1" opacity="0.65" />
              <line x1="12" y1="16" x2="268" y2="16" stroke="#60a5fa" strokeWidth="1.1" opacity="0.45" />
            </>
          )}
        </g>
      )}

      {/* Trolleybus rooftop poles */}
      {isTrolley && (
        <g stroke="#cbd5e1" strokeWidth="2.4" strokeLinecap="round">
          <line x1={isArtic ? 98 : 114} y1="42" x2={isArtic ? 46 : 64} y2="12" />
          <line x1={isArtic ? 105 : 121} y1="42" x2={isArtic ? 54 : 72} y2="16" opacity="0.75" />
          <circle cx={isArtic ? 46 : 64} cy="12" r="2.6" fill="#fbbf24" stroke="none" />
          <circle cx={isArtic ? 54 : 72} cy="16" r="2.2" fill="#fbbf24" stroke="none" />
        </g>
      )}

      {/* Tram rooftop diamond pantograph */}
      {isTram && (
        <g stroke="#cbd5e1" strokeWidth="2" fill="none" strokeLinejoin="round">
          <rect x="128" y="37" width="24" height="4" rx="1.5" fill="#334155" stroke="none" />
          <polyline points="134,37 126,25 140,14 154,25 146,37" />
          <line x1="126" y1="13" x2="154" y2="13" stroke="#fbbf24" strokeWidth="2.6" />
        </g>
      )}

      {/* Main Vehicle Hull */}
      {isModernTram ? (
        <g>
          {/* 3-section articulated modern tram */}
          <path d="M24,44 L86,44 L86,88 L22,88 L20,56 Z" fill={color} stroke="#0f172a" strokeWidth="1.2" />
          <rect x="86" y="45" width="12" height="42" fill="#1e293b" />
          <rect x="98" y="44" width="84" height="44" fill={color} stroke="#0f172a" strokeWidth="1.2" />
          <rect x="182" y="45" width="12" height="42" fill="#1e293b" />
          <path d="M194,44 L246,44 L261,60 L262,88 L194,88 Z" fill={color} stroke="#0f172a" strokeWidth="1.2" />
          {/* Roof crown & cream stripe */}
          <rect x="26" y="41" width="220" height="4" rx="2" fill="#e2e8f0" />
          <rect x="22" y="70" width="239" height="4.5" fill="#f8fafc" opacity="0.9" />
          {/* Panoramic windows */}
          <rect x="28" y="50" width="52" height="17" rx="2.5" fill="#0f172a" />
          <rect x="104" y="50" width="72" height="17" rx="2.5" fill="#0f172a" />
          <path d="M200,50 L243,50 L255,63 L255,67 L200,67 Z" fill="#0f172a" />
          {/* Steel rail bogies */}
          {[54, 140, 224].map((cx) => (
            <g key={cx}>
              <rect x={cx - 14} y="85" width="28" height="8" rx="3" fill="#1e293b" />
              <circle cx={cx - 7} cy="91" r="4" fill="#64748b" />
              <circle cx={cx + 7} cy="91" r="4" fill="#64748b" />
            </g>
          ))}
          <rect x="256" y="76" width="6" height="5" rx="1.5" fill="#fef08a" />
          <rect x="19" y="76" width="4" height="7" rx="1" fill="#ef4444" />
        </g>
      ) : modelId === 'tram_classic' ? (
        <g>
          {/* Classic Tatra T3 streetcar */}
          <path
            d="M46,45 Q50,41 64,41 L216,41 Q230,41 236,54 L238,87 L44,87 Z"
            fill={color}
            stroke="#0f172a"
            strokeWidth="1.2"
          />
          <rect x="52" y="38" width="176" height="5" rx="2.5" fill="#f1f5f9" />
          <rect x="45" y="45" width="191" height="24" rx="2" fill="#f8fafc" opacity="0.92" />
          {/* Rounded retro windows */}
          {[56, 86, 116, 146, 176].map((wx) => (
            <rect key={wx} x={wx} y="49" width="24" height="16" rx="3" fill="#0f172a" />
          ))}
          <path d="M206,49 L228,49 L234,65 L206,65 Z" fill="#0f172a" />
          {/* Bogies */}
          {[82, 198].map((cx) => (
            <g key={cx}>
              <rect x={cx - 16} y="84" width="32" height="9" rx="3" fill="#1e293b" />
              <circle cx={cx - 8} cy="91" r="4.2" fill="#94a3b8" />
              <circle cx={cx + 8} cy="91" r="4.2" fill="#94a3b8" />
            </g>
          ))}
          <circle cx="236" cy="78" r="3.4" fill="#fef08a" />
          <rect x="42" y="74" width="4" height="7" rx="1" fill="#ef4444" />
        </g>
      ) : isArtic ? (
        <g>
          {/* Articulated 18m Bus or Trolleybus */}
          <rect x="26" y="43" width="96" height="44" rx="4" fill={color} stroke="#0f172a" strokeWidth="1.2" />
          <rect x="122" y="45" width="16" height="41" fill="#1e293b" />
          <line x1="126" y1="45" x2="126" y2="86" stroke="#334155" strokeWidth="2" />
          <line x1="134" y1="45" x2="134" y2="86" stroke="#334155" strokeWidth="2" />
          <path
            d="M138,43 L242,43 L254,58 L255,87 L138,87 Z"
            fill={color}
            stroke="#0f172a"
            strokeWidth="1.2"
          />
          <rect x="30" y="40" width="212" height="4" rx="2" fill="#e2e8f0" />
          {isTrolley && <rect x="164" y="34" width="48" height="6" rx="2" fill="#34d399" />}
          {/* Windows */}
          <rect x="36" y="49" width="78" height="18" rx="2.5" fill="#0f172a" />
          <path d="M144,49 L238,49 L248,62 L248,67 L144,67 Z" fill="#0f172a" />
          {/* 3 Axles */}
          {[62, 166, 228].map((cx) => (
            <g key={cx}>
              <circle cx={cx} cy="88" r="9.5" fill="#0f172a" />
              <circle cx={cx} cy="88" r="5" fill="#cbd5e1" />
            </g>
          ))}
          <rect x="249" y="75" width="6" height="5" rx="1.5" fill="#fef08a" />
          <rect x="24" y="72" width="4" height="10" rx="1" fill="#ef4444" />
        </g>
      ) : isMini ? (
        <g>
          {/* Compact Minibus */}
          <path
            d="M78,48 L184,48 L204,63 L206,87 L78,87 Z"
            fill={color}
            stroke="#0f172a"
            strokeWidth="1.2"
          />
          <rect x="82" y="45" width="102" height="4" rx="2" fill="#e2e8f0" />
          <rect x="88" y="53" width="84" height="16" rx="2.5" fill="#0f172a" />
          <path d="M178,53 L194,53 L201,64 L201,69 L178,69 Z" fill="#0f172a" />
          {[104, 178].map((cx) => (
            <g key={cx}>
              <circle cx={cx} cy="88" r="8.5" fill="#0f172a" />
              <circle cx={cx} cy="88" r="4.3" fill="#cbd5e1" />
            </g>
          ))}
          <rect x="200" y="75" width="6" height="5" rx="1.5" fill="#fef08a" />
          <rect x="76" y="72" width="4" height="9" rx="1" fill="#ef4444" />
        </g>
      ) : (
        <g>
          {/* Standard 12m Bus, Electric Bus, or Trolleybus */}
          <path
            d="M54,43 L210,43 L226,59 L227,87 L54,87 Z"
            fill={color}
            stroke="#0f172a"
            strokeWidth="1.2"
          />
          <rect x="58" y="40" width="152" height="4" rx="2" fill="#e2e8f0" />
          {isElectric && (
            <g>
              <rect x="96" y="32" width="76" height="8" rx="3" fill="#cbd5e1" />
              <rect x="104" y="35" width="60" height="2.6" rx="1" fill="#10b981" />
            </g>
          )}
          {!isElectric && !isTrolley && (
            <rect x="104" y="34" width="46" height="6" rx="2" fill="#cbd5e1" />
          )}
          {isTrolley && (
            <rect x="148" y="34" width="44" height="6" rx="2" fill="#34d399" />
          )}
          <rect x="66" y="49" width="128" height="18" rx="2.5" fill="#0f172a" />
          <path d="M198,49 L212,49 L221,62 L221,67 L198,67 Z" fill="#0f172a" />
          {[92, 192].map((cx) => (
            <g key={cx}>
              <circle cx={cx} cy="88" r="9.5" fill="#0f172a" />
              <circle cx={cx} cy="88" r="5" fill="#cbd5e1" />
            </g>
          ))}
          <rect x="221" y="75" width="6" height="5" rx="1.5" fill="#fef08a" />
          <rect x="52" y="72" width="4" height="10" rx="1" fill="#ef4444" />
        </g>
      )}
    </svg>
  );
};

export const VehicleShopModal: React.FC<VehicleShopModalProps> = ({
  open,
  onClose,
  cashCents,
  starRating,
  difficulty,
  lines,
  selectedLineId,
  onSelectLine,
  onCreateLine,
  onBuyVehicle,
}) => {
  const selectedLine = lines.find((l) => l.id === selectedLineId) ?? lines[0] ?? null;
  const [filterMode, setFilterMode] = useState<'all' | TransitMode>('all');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      // Only initialize filter when modal transitions closed -> open so user tab clicks are NEVER overwritten!
      setFilterMode('all');
    }
    wasOpenRef.current = open;
  }, [open]);

  if (!open) return null;

  const preset = getDifficultyPreset(difficulty);
  const allModels = Object.values(BUS_MODELS);
  const visibleModels =
    filterMode === 'all' ? allModels : allModels.filter((m) => m.mode === filterMode);

  const previewColor = selectedLine?.color ?? '#38bdf8';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
      <div className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-800 bg-[#0A1120]">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-base font-semibold text-white">Автосалон и трамвайное депо</h2>
              <p className="text-xs text-slate-400">
                Бюджет:{' '}
                <strong className="text-white font-mono tabular-nums">
                  {preset.infiniteCash ? '∞ (Песочница)' : fmtEuro(cashCents)}
                </strong>{' '}
                · Рейтинг: <strong className="text-amber-400">{starRating}★</strong>
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Закрыть автосалон"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Filter + Target Line Selector */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-slate-800/80 bg-[#0B1324] text-xs">
          <div className="flex items-center gap-1.5">
            {(
              [
                ['all', 'Весь транспорт'],
                ['bus', 'Автобусы'],
                ['trolleybus', 'Троллейбусы'],
                ['tram', 'Трамваи'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setFilterMode(id)}
                title={label}
                aria-label={label}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  filterMode === id
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                }`}
              >
                {id === 'all' ? (
                  <LayoutGrid className="w-4 h-4" />
                ) : (
                  <ModeGlyph mode={id} className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">{id === 'all' ? 'Все' : label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-slate-400">Линия:</span>
            {lines.map((line) => {
              const active = selectedLine?.id === line.id;
              return (
                <button
                  key={line.id}
                  onClick={() => {
                    onSelectLine(line.id);
                    setFilterMode(line.mode);
                  }}
                  title={`${line.name} (${TRANSIT_MODE_LABELS[line.mode].name})`}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-800 border-sky-400 text-white'
                      : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: line.color }}
                  />
                  <ModeGlyph mode={line.mode} className="w-3.5 h-3.5 text-slate-300" />
                  <span className="font-semibold">{line.code}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Vehicle Cards Grid */}
        <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleModels.map((m) => {
            const locked = !preset.unlockAllVehicles && starRating < m.unlockStars;
            const purchaseCostCents = scaleCapexCents(m.purchaseCostCents, difficulty);
            const dailyUpkeepCents = Math.round(scaleOpexCents(m.dailyUpkeepCents, difficulty));
            const perKmCostCents = Math.round(scaleOpexCents(m.perKmCostCents, difficulty));
            const canAfford = preset.infiniteCash || cashCents >= purchaseCostCents;
            const matchingLine =
              selectedLine && selectedLine.mode === m.mode
                ? selectedLine
                : lines.find((l) => l.mode === m.mode && l.stopIds.length >= 2 && !l.isBroken) ??
                  lines.find((l) => l.mode === m.mode && l.stopIds.length >= 2) ??
                  lines.find((l) => l.mode === m.mode) ??
                  null;
            const lineReady = Boolean(
              matchingLine && matchingLine.stopIds.length >= 2 && !matchingLine.isBroken
            );
            const cardColor = matchingLine?.color ?? previewColor;

            return (
              <div
                key={m.id}
                className={`flex flex-col rounded-xl border p-3.5 transition-colors ${
                  locked
                    ? 'bg-slate-900/40 border-slate-800/80 opacity-65'
                    : 'bg-slate-900/85 border-slate-700/80 hover:border-sky-500/50'
                }`}
              >
                {/* Visual Preview Studio */}
                <div className="relative mb-3 rounded-lg overflow-hidden border border-slate-800">
                  <VehiclePreviewSvg modelId={m.id} color={cardColor} />
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-slate-950/85 border border-slate-700 text-[10px] font-semibold text-sky-300 uppercase tracking-wide">
                    {TRANSIT_MODE_LABELS[m.mode].name}
                  </span>
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-slate-950/85 border border-slate-700 text-[11px] font-mono tabular-nums font-bold text-white">
                    {preset.infiniteCash ? 'Бесплатно' : fmtEuro(purchaseCostCents)}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-2 mb-1.5">
                  <h3 className="text-sm font-semibold text-white">{m.name}</h3>
                  {locked && (
                    <span className="flex items-center gap-0.5 text-[11px] text-amber-400 font-semibold shrink-0">
                      <Lock className="w-3 h-3" />
                      {m.unlockStars}★
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 mb-2">
                  {VEHICLE_ROLE_BADGES[m.id].map((badge) => (
                    <span
                      key={badge.label}
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${ROLE_BADGE_TONE_CLASSES[badge.tone]}`}
                    >
                      {badge.label}
                    </span>
                  ))}
                </div>

                <p className="text-xs text-slate-400 mb-3 leading-relaxed">{m.description}</p>

                {/* Compact Specs & TF3 PipMeters */}
                <div className="space-y-2 text-[11px] mb-3.5">
                  <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800/80">
                    <span className="text-slate-400">
                      Вмест. <strong className="text-white font-mono tabular-nums">{m.capacity} чел</strong>
                    </span>
                    <span className="flex items-center gap-1 text-slate-300 font-mono tabular-nums">
                      {preset.infiniteCash ? '€0/д' : `${fmtEuro(dailyUpkeepCents)}/д`}
                      <InfoTip
                        align="right"
                        text={`Фиксированное содержание ${fmtEuro(dailyUpkeepCents)}/день плюс переменный расход €${(perKmCostCents / 100).toFixed(2)} за 1 км пробега (с учётом сложности).`}
                      />
                    </span>
                  </div>

                  {(() => {
                    const ratings = VEHICLE_RATINGS[m.id];
                    return (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-400">Манёвренность</span>
                          <PipMeter value={ratings.agility} tone={getPipTone(ratings.agility)} />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-400">Устойчивость к пробкам</span>
                          <PipMeter
                            value={ratings.trafficResilience}
                            tone={getPipTone(ratings.trafficResilience)}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-400">Комфорт и эко</span>
                          <PipMeter value={ratings.ecoComfort} tone={getPipTone(ratings.ecoComfort)} />
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Action Button */}
                <div className="mt-auto">
                  {locked ? (
                    <div className="w-full py-2 rounded-lg bg-slate-800/80 text-slate-400 text-xs font-medium flex items-center justify-center gap-1.5">
                      <Star className="w-3.5 h-3.5 text-amber-400" />
                      Откроется на уровне {m.unlockStars}★
                    </div>
                  ) : !matchingLine ? (
                    <button
                      onClick={() => {
                        void onCreateLine(m.mode).then(() => onClose());
                      }}
                      className="w-full py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-sky-500/50 text-sky-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Создать линию ({TRANSIT_MODE_LABELS[m.mode].name})
                    </button>
                  ) : !lineReady ? (
                    <div className="w-full py-2 px-2 rounded-lg bg-slate-800/80 text-amber-300 text-xs text-center font-medium">
                      {matchingLine.isBroken
                        ? `Исправьте ошибки маршрута ${matchingLine.code}`
                        : `Добавьте мин. 2 остановки на ${matchingLine.code}`}
                    </div>
                  ) : (
                    <button
                      disabled={!canAfford}
                      onClick={() => onBuyVehicle(m.id, matchingLine.id)}
                      className="w-full py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {preset.infiniteCash
                        ? `Выпустить на ${matchingLine.code}`
                        : `Купить на ${matchingLine.code} · ${fmtEuro(purchaseCostCents)}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
