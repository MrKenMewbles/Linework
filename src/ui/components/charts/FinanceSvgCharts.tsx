import React, { useId, useMemo, useState } from 'react';
import { fmtEuro } from '../../utils/format';

export type PipTone = 'sky' | 'emerald' | 'amber' | 'rose';

const PIP_TONE_BG: Record<PipTone, string> = {
  sky: 'bg-sky-400',
  emerald: 'bg-emerald-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
};

export const PipMeter: React.FC<{
  value: number;
  max?: number;
  tone?: PipTone;
  className?: string;
}> = ({ value, max = 5, tone = 'sky', className = '' }) => {
  const clamped = Math.max(0, Math.min(max, Math.round(value)));
  const activeCls = PIP_TONE_BG[tone];
  return (
    <div className={`flex items-center gap-1 ${className}`} aria-label={`${clamped} из ${max}`}>
      {Array.from({ length: max }).map((_, idx) => (
        <span
          key={idx}
          className={`h-1.5 w-3.5 rounded-[2px] transition-colors ${
            idx < clamped ? activeCls : 'bg-slate-800'
          }`}
        />
      ))}
    </div>
  );
};

interface XYPoint {
  x: number;
  y: number;
}

/**
 * Generates a smooth monotone-clamped cubic Bezier SVG path through XY points
 * so area charts never overshoot past extrema or look jagged.
 */
function buildSmoothCurvePath(pts: XYPoint[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;

  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i === 0 ? 0 : i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2 < pts.length ? i + 2 : pts.length - 1];

    const dx1 = p2.x - p0.x;
    const dx2 = p3.x - p1.x;
    const tension = 0.18;

    const cp1x = p1.x + (p2.x - p1.x) * 0.36;
    const cp2x = p2.x - (p2.x - p1.x) * 0.36;

    let cp1y = p1.y + (dx1 !== 0 ? ((p2.y - p0.y) * tension * (p2.x - p1.x)) / Math.abs(dx1) * 2 : 0);
    let cp2y = p2.y - (dx2 !== 0 ? ((p3.y - p1.y) * tension * (p2.x - p1.x)) / Math.abs(dx2) * 2 : 0);

    // Clamp control point Y within local segment neighborhood to avoid Bezier overshoot loops
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);
    if ((p2.y - p1.y) * (p1.y - p0.y) <= 0) cp1y = p1.y;
    if ((p3.y - p2.y) * (p2.y - p1.y) <= 0) cp2y = p2.y;
    cp1y = Math.max(minY - 6, Math.min(maxY + 6, cp1y));
    cp2y = Math.max(minY - 6, Math.min(maxY + 6, cp2y));

    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

export interface ProfitPoint {
  label: string;
  subLabel?: string;
  netCents: number;
  revenueCents?: number;
  costCents?: number;
  pax?: number;
}

export const MiniProfitSparkline: React.FC<{
  points: ProfitPoint[];
  height?: number;
}> = ({ points, height = 54 }) => {
  const uid = useId().replace(/:/g, '_');
  const w = 240;
  const h = height;
  const padX = 4;
  const padY = 6;

  const { minVal, maxVal, zeroY, xy, curvePath, posAreaPath, negAreaPath } = useMemo(() => {
    const vals = points.map((p) => p.netCents);
    const rawMin = vals.length > 0 ? Math.min(0, ...vals) : -100;
    const rawMax = vals.length > 0 ? Math.max(0, ...vals) : 100;
    const span = Math.max(200, rawMax - rawMin);
    const lo = rawMin - span * 0.08;
    const hi = rawMax + span * 0.08;
    const toY = (v: number) => padY + ((hi - v) / Math.max(1, hi - lo)) * (h - padY * 2);
    const zY = toY(0);

    const coords: XYPoint[] = points.map((p, idx) => ({
      x:
        points.length <= 1
          ? w / 2
          : padX + (idx / (points.length - 1)) * (w - padX * 2),
      y: toY(p.netCents),
    }));
    const curve = buildSmoothCurvePath(coords);
    const posArea =
      coords.length >= 2
        ? `${curve} L ${coords[coords.length - 1].x.toFixed(2)} ${zY.toFixed(2)} L ${coords[0].x.toFixed(2)} ${zY.toFixed(2)} Z`
        : '';
    return {
      minVal: lo,
      maxVal: hi,
      zeroY: zY,
      xy: coords,
      curvePath: curve,
      posAreaPath: posArea,
      negAreaPath: posArea,
    };
  }, [points, h]);

  if (points.length < 2) {
    return (
      <div
        className="w-full flex items-center justify-between px-2.5 rounded-lg bg-slate-950/60 border border-slate-800/80 text-[10px] text-slate-400"
        style={{ height }}
      >
        <span>График прибыли (24ч)</span>
        <span className="font-mono text-slate-500">
          {points.length === 1 ? fmtEuro(points[0].netCents, true) : '1-й час…'}
        </span>
      </div>
    );
  }

  void minVal;
  void maxVal;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="w-full rounded-lg bg-slate-950/55 border border-slate-800/80 select-none overflow-hidden"
      style={{ height }}
      aria-label="Мини-график чистой прибыли"
    >
      <defs>
        <clipPath id={`sp_above_${uid}`}>
          <rect x="0" y="0" width={w} height={Math.max(0, zeroY)} />
        </clipPath>
        <clipPath id={`sp_below_${uid}`}>
          <rect x="0" y={Math.max(0, zeroY)} width={w} height={Math.max(0, h - zeroY)} />
        </clipPath>
        <linearGradient id={`sp_pos_${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10b981" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#10b981" stopOpacity="0.04" />
        </linearGradient>
        <linearGradient id={`sp_neg_${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.05" />
          <stop offset="100%" stopColor="#f43f5e" stopOpacity="0.45" />
        </linearGradient>
      </defs>

      <line
        x1={padX}
        y1={zeroY}
        x2={w - padX}
        y2={zeroY}
        stroke="#475569"
        strokeWidth="1"
        strokeDasharray="3 3"
      />

      {posAreaPath && (
        <g clipPath={`url(#sp_above_${uid})`}>
          <path d={posAreaPath} fill={`url(#sp_pos_${uid})`} />
          <path d={curvePath} fill="none" stroke="#10b981" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}
      {negAreaPath && (
        <g clipPath={`url(#sp_below_${uid})`}>
          <path d={negAreaPath} fill={`url(#sp_neg_${uid})`} />
          <path d={curvePath} fill="none" stroke="#f43f5e" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}
      {xy.length > 0 && (
        <circle
          cx={xy[xy.length - 1].x}
          cy={xy[xy.length - 1].y}
          r="2.6"
          fill={points[points.length - 1].netCents >= 0 ? '#10b981' : '#f43f5e'}
        />
      )}
    </svg>
  );
};

export const SmoothProfitAreaChart: React.FC<{
  points: ProfitPoint[];
  height?: number;
  emptyMessage?: string;
}> = ({
  points,
  height = 210,
  emptyMessage = 'Почасовая история начнёт появляться после первого игрового часа.',
}) => {
  const uid = useId().replace(/:/g, '_');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 640;
  const h = height;
  const padL = 56;
  const padR = 14;
  const padT = 16;
  const padB = 26;

  const { zeroY, yTicks, xy, curvePath, areaPath, xIndices } = useMemo(() => {
    const vals = points.map((p) => p.netCents);
    const rawMin = vals.length > 0 ? Math.min(0, ...vals) : -500;
    const rawMax = vals.length > 0 ? Math.max(0, ...vals) : 500;
    const span = Math.max(400, rawMax - rawMin);
    const lo = rawMin - span * 0.12;
    const hi = rawMax + span * 0.12;

    const toY = (v: number) =>
      padT + ((hi - v) / Math.max(1, hi - lo)) * (h - padT - padB);
    const zY = toY(0);

    const coords: XYPoint[] = points.map((p, idx) => ({
      x:
        points.length <= 1
          ? (padL + (w - padR)) * 0.5
          : padL + (idx / (points.length - 1)) * (w - padL - padR),
      y: toY(p.netCents),
    }));

    const curve = buildSmoothCurvePath(coords);
    const area =
      coords.length >= 2
        ? `${curve} L ${coords[coords.length - 1].x.toFixed(2)} ${zY.toFixed(2)} L ${coords[0].x.toFixed(2)} ${zY.toFixed(2)} Z`
        : '';

    const ticks = [
      { value: hi - span * 0.08, y: toY(hi - span * 0.08) },
      { value: 0, y: zY },
      { value: lo + span * 0.08, y: toY(lo + span * 0.08) },
    ];

    const idxs: number[] = [];
    if (points.length > 0) {
      const step = Math.max(1, Math.ceil(points.length / 6));
      for (let i = 0; i < points.length; i += step) idxs.push(i);
      if (idxs[idxs.length - 1] !== points.length - 1) idxs.push(points.length - 1);
    }

    return { zeroY: zY, yTicks: ticks, xy: coords, curvePath: curve, areaPath: area, xIndices: idxs };
  }, [points, h]);

  if (points.length === 0) {
    return (
      <div
        className="w-full rounded-xl bg-slate-950/60 border border-slate-800/90 flex flex-col items-center justify-center text-center px-4"
        style={{ height }}
      >
        <div className="text-xs font-medium text-slate-300">Данные ещё собираются</div>
        <div className="text-[11px] text-slate-500 mt-1 max-w-sm">{emptyMessage}</div>
      </div>
    );
  }

  const activeIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length ? hoverIdx : null;
  const activePt = activeIdx !== null ? points[activeIdx] : null;
  const activeXY = activeIdx !== null ? xy[activeIdx] : null;

  const handlePointer = (clientX: number, rect: DOMRect) => {
    if (points.length === 0) return;
    if (points.length === 1) {
      setHoverIdx(0);
      return;
    }
    const relX = ((clientX - rect.left) / Math.max(1, rect.width)) * w;
    const t = Math.max(0, Math.min(1, (relX - padL) / Math.max(1, w - padL - padR)));
    setHoverIdx(Math.round(t * (points.length - 1)));
  };

  return (
    <div className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full rounded-xl bg-slate-950/60 border border-slate-800/90 overflow-visible cursor-crosshair"
        style={{ height }}
        onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setHoverIdx(null)}
        onTouchMove={(e) => {
          const touch = e.touches[0];
          if (touch) handlePointer(touch.clientX, e.currentTarget.getBoundingClientRect());
        }}
        onTouchEnd={() => setHoverIdx(null)}
        aria-label="Плавный график прибыли относительно нуля"
      >
        <defs>
          <clipPath id={`profit_above_${uid}`}>
            <rect x={padL} y="0" width={w - padL - padR} height={Math.max(0, zeroY)} />
          </clipPath>
          <clipPath id={`profit_below_${uid}`}>
            <rect
              x={padL}
              y={Math.max(0, zeroY)}
              width={w - padL - padR}
              height={Math.max(0, h - zeroY)}
            />
          </clipPath>
          <linearGradient id={`profit_pos_${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0.03" />
          </linearGradient>
          <linearGradient id={`profit_neg_${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.03" />
            <stop offset="100%" stopColor="#f43f5e" stopOpacity="0.44" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines + Y labels */}
        {yTicks.map((t, i) => {
          const isZero = t.value === 0;
          return (
            <g key={i}>
              <line
                x1={padL}
                y1={t.y}
                x2={w - padR}
                y2={t.y}
                stroke={isZero ? '#64748b' : '#1e293b'}
                strokeWidth={isZero ? '1.3' : '1'}
                strokeDasharray={isZero ? '4 4' : undefined}
              />
              <text
                x={padL - 8}
                y={t.y + 3.5}
                textAnchor="end"
                fontSize="10"
                className="font-mono fill-slate-400"
              >
                {isZero ? '€0' : fmtEuro(t.value, true)}
              </text>
            </g>
          );
        })}

        {/* Shaded areas & dual-colored stroke above/below €0 */}
        {areaPath && (
          <>
            <g clipPath={`url(#profit_above_${uid})`}>
              <path d={areaPath} fill={`url(#profit_pos_${uid})`} />
              <path
                d={curvePath}
                fill="none"
                stroke="#10b981"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </g>
            <g clipPath={`url(#profit_below_${uid})`}>
              <path d={areaPath} fill={`url(#profit_neg_${uid})`} />
              <path
                d={curvePath}
                fill="none"
                stroke="#f43f5e"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </g>
          </>
        )}

        {/* Single-point marker fallback */}
        {xy.length === 1 && (
          <circle
            cx={xy[0].x}
            cy={xy[0].y}
            r="5"
            fill={points[0].netCents >= 0 ? '#10b981' : '#f43f5e'}
            stroke="#0D1628"
            strokeWidth="2"
          />
        )}

        {/* X labels */}
        {xIndices.map((idx) => (
          <text
            key={idx}
            x={xy[idx].x}
            y={h - 7}
            textAnchor="middle"
            fontSize="10"
            className="font-mono fill-slate-500"
          >
            {points[idx].label}
          </text>
        ))}

        {/* Hover guide + active dot */}
        {activeXY && activePt && (
          <g>
            <line
              x1={activeXY.x}
              y1={padT}
              x2={activeXY.x}
              y2={h - padB}
              stroke="#38bdf8"
              strokeWidth="1"
              strokeDasharray="3 3"
              opacity="0.8"
            />
            <circle
              cx={activeXY.x}
              cy={activeXY.y}
              r="4.5"
              fill={activePt.netCents >= 0 ? '#10b981' : '#f43f5e'}
              stroke="#ffffff"
              strokeWidth="1.5"
            />
          </g>
        )}
      </svg>

      {/* Hover Tooltip */}
      {activePt && activeXY && (
        <div
          className="pointer-events-none absolute top-2 z-20 px-2.5 py-1.5 rounded-lg bg-[#0A1120]/95 border border-slate-700 shadow-xl text-[11px] font-mono tabular-nums"
          style={{
            left: `${Math.min(72, Math.max(8, (activeXY.x / w) * 100))}%`,
            transform: activeXY.x > w * 0.65 ? 'translateX(-100%)' : 'translateX(0%)',
          }}
        >
          <div className="font-sans font-semibold text-slate-200 mb-0.5">
            {activePt.subLabel ?? activePt.label}
          </div>
          <div className={activePt.netCents >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
            Прибыль: {fmtEuro(activePt.netCents, true)}
          </div>
          {activePt.revenueCents !== undefined && (
            <div className="text-slate-300">Выручка: {fmtEuro(activePt.revenueCents)}</div>
          )}
          {activePt.costCents !== undefined && (
            <div className="text-slate-400">Расходы: {fmtEuro(activePt.costCents)}</div>
          )}
          {activePt.pax !== undefined && (
            <div className="text-sky-300">Пассажиры: {activePt.pax}</div>
          )}
        </div>
      )}
    </div>
  );
};

export interface ComparisonPoint {
  label: string;
  subLabel?: string;
  revenueCents: number;
  opexCents: number;
  cashCents?: number;
  capexCents?: number;
}

export const DualComparisonChart: React.FC<{
  points: ComparisonPoint[];
  overlayMode: 'none' | 'cash' | 'capex';
  height?: number;
}> = ({ points, overlayMode, height = 195 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 640;
  const h = height;
  const padL = 56;
  const padR = 14;
  const padT = 16;
  const padB = 26;

  const { revPath, opexPath, cashPath, revXY, opexXY, cashXY, capexBars, yMax, xIndices } =
    useMemo(() => {
      let maxV = 400;
      for (const p of points) {
        maxV = Math.max(maxV, p.revenueCents, p.opexCents);
        if (overlayMode === 'capex' && p.capexCents) maxV = Math.max(maxV, p.capexCents);
      }
      const top = maxV * 1.15;
      const toY = (v: number) =>
        padT + ((top - Math.max(0, v)) / Math.max(1, top)) * (h - padT - padB);
      const toX = (idx: number) =>
        points.length <= 1
          ? (padL + (w - padR)) * 0.5
          : padL + (idx / (points.length - 1)) * (w - padL - padR);

      const rXY = points.map((p, i) => ({ x: toX(i), y: toY(p.revenueCents) }));
      const oXY = points.map((p, i) => ({ x: toX(i), y: toY(p.opexCents) }));

      let cXY: XYPoint[] = [];
      if (overlayMode === 'cash') {
        const cashVals = points.map((p) => p.cashCents ?? 0);
        const cMin = Math.min(...cashVals, 0);
        const cMax = Math.max(...cashVals, 1000);
        const cSpan = Math.max(500, cMax - cMin);
        cXY = points.map((p, i) => ({
          x: toX(i),
          y:
            padT +
            ((cMax + cSpan * 0.05 - (p.cashCents ?? 0)) / (cSpan * 1.15)) *
              (h - padT - padB),
        }));
      }

      const bars =
        overlayMode === 'capex'
          ? points.map((p, i) => {
              const barY = toY(p.capexCents ?? 0);
              return {
                x: toX(i) - 5,
                y: barY,
                h: Math.max(0, h - padB - barY),
                val: p.capexCents ?? 0,
              };
            })
          : [];

      const idxs: number[] = [];
      if (points.length > 0) {
        const step = Math.max(1, Math.ceil(points.length / 6));
        for (let i = 0; i < points.length; i += step) idxs.push(i);
        if (idxs[idxs.length - 1] !== points.length - 1) idxs.push(points.length - 1);
      }

      return {
        revPath: buildSmoothCurvePath(rXY),
        opexPath: buildSmoothCurvePath(oXY),
        cashPath: cXY.length > 0 ? buildSmoothCurvePath(cXY) : '',
        revXY: rXY,
        opexXY: oXY,
        cashXY: cXY,
        capexBars: bars,
        yMax: top,
        xIndices: idxs,
      };
    }, [points, overlayMode, h]);

  if (points.length === 0) {
    return (
      <div
        className="w-full rounded-xl bg-slate-950/60 border border-slate-800/90 flex items-center justify-center text-xs text-slate-500"
        style={{ height }}
      >
        Показатели доходов и расходов появятся после первого часа работы.
      </div>
    );
  }

  const activeIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length ? hoverIdx : null;
  const activePt = activeIdx !== null ? points[activeIdx] : null;
  const activeX = activeIdx !== null ? revXY[activeIdx]?.x : null;

  const handlePointer = (clientX: number, rect: DOMRect) => {
    if (points.length <= 1) {
      setHoverIdx(points.length === 1 ? 0 : null);
      return;
    }
    const relX = ((clientX - rect.left) / Math.max(1, rect.width)) * w;
    const t = Math.max(0, Math.min(1, (relX - padL) / Math.max(1, w - padL - padR)));
    setHoverIdx(Math.round(t * (points.length - 1)));
  };

  return (
    <div className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full rounded-xl bg-slate-950/60 border border-slate-800/90 cursor-crosshair"
        style={{ height }}
        onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setHoverIdx(null)}
        onTouchMove={(e) => {
          const t = e.touches[0];
          if (t) handlePointer(t.clientX, e.currentTarget.getBoundingClientRect());
        }}
        onTouchEnd={() => setHoverIdx(null)}
        aria-label="Сравнение выручки и расходов"
      >
        {[1, 0.5, 0].map((frac, idx) => {
          const val = Math.round(yMax * frac);
          const y = padT + (1 - frac) * (h - padT - padB);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1e293b" strokeWidth="1" />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                className="font-mono fill-slate-400"
              >
                {fmtEuro(val)}
              </text>
            </g>
          );
        })}

        {overlayMode === 'capex' &&
          capexBars.map((b, i) =>
            b.val > 0 ? (
              <rect
                key={i}
                x={b.x}
                y={b.y}
                width="10"
                height={b.h}
                rx="2"
                fill="#f59e0b"
                opacity="0.35"
              />
            ) : null
          )}

        {cashPath && (
          <path
            d={cashPath}
            fill="none"
            stroke="#38bdf8"
            strokeWidth="1.8"
            strokeDasharray="5 4"
            opacity="0.85"
          />
        )}

        <path d={opexPath} fill="none" stroke="#f43f5e" strokeWidth="2.2" strokeLinecap="round" />
        <path d={revPath} fill="none" stroke="#10b981" strokeWidth="2.4" strokeLinecap="round" />

        {points.length === 1 && (
          <>
            <circle cx={revXY[0].x} cy={revXY[0].y} r="4" fill="#10b981" />
            <circle cx={opexXY[0].x} cy={opexXY[0].y} r="4" fill="#f43f5e" />
          </>
        )}

        {xIndices.map((idx) => (
          <text
            key={idx}
            x={revXY[idx].x}
            y={h - 7}
            textAnchor="middle"
            fontSize="10"
            className="font-mono fill-slate-500"
          >
            {points[idx].label}
          </text>
        ))}

        {activeX !== null && activeIdx !== null && (
          <g>
            <line
              x1={activeX}
              y1={padT}
              x2={activeX}
              y2={h - padB}
              stroke="#38bdf8"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle cx={revXY[activeIdx].x} cy={revXY[activeIdx].y} r="4" fill="#10b981" stroke="#fff" strokeWidth="1.2" />
            <circle cx={opexXY[activeIdx].x} cy={opexXY[activeIdx].y} r="4" fill="#f43f5e" stroke="#fff" strokeWidth="1.2" />
            {overlayMode === 'cash' && cashXY[activeIdx] && (
              <circle cx={cashXY[activeIdx].x} cy={cashXY[activeIdx].y} r="3.5" fill="#38bdf8" />
            )}
          </g>
        )}
      </svg>

      {activePt && activeX !== null && (
        <div
          className="pointer-events-none absolute top-2 z-20 px-2.5 py-1.5 rounded-lg bg-[#0A1120]/95 border border-slate-700 shadow-xl text-[11px] font-mono tabular-nums"
          style={{
            left: `${Math.min(72, Math.max(8, (activeX / w) * 100))}%`,
            transform: activeX > w * 0.65 ? 'translateX(-100%)' : 'translateX(0%)',
          }}
        >
          <div className="font-sans font-semibold text-slate-200 mb-0.5">
            {activePt.subLabel ?? activePt.label}
          </div>
          <div className="text-emerald-400">Доход: {fmtEuro(activePt.revenueCents)}</div>
          <div className="text-rose-400">Затраты: {fmtEuro(activePt.opexCents)}</div>
          {overlayMode === 'cash' && activePt.cashCents !== undefined && (
            <div className="text-sky-300">Баланс: {fmtEuro(activePt.cashCents)}</div>
          )}
          {overlayMode === 'capex' && activePt.capexCents !== undefined && (
            <div className="text-amber-300">CAPEX: {fmtEuro(activePt.capexCents)}</div>
          )}
        </div>
      )}
    </div>
  );
};

export const ModeSplitDonutChart: React.FC<{
  chosenPct: number;
  carPct: number;
  walkPct: number;
  otherOrLostPct: number;
  accentColor?: string;
}> = ({ chosenPct, carPct, walkPct, otherOrLostPct }) => {
  const size = 148;
  const r = 54;
  const c = 2 * Math.PI * r;
  const transitColor = '#10b981'; // Emerald — always distinct from Walk (violet) & Car (amber)
  const carColor = '#f59e0b';
  const walkColor = '#a78bfa';
  const lostColor = '#f43f5e';

  const segments = [
    { key: 'chosen', label: 'Транспорт', pct: chosenPct, color: transitColor },
    { key: 'car', label: 'Личные авто', pct: carPct, color: carColor },
    { key: 'walk', label: 'Пешком', pct: walkPct, color: walkColor },
    { key: 'lost', label: 'Отказы', pct: otherOrLostPct, color: lostColor },
  ].filter((s) => s.pct > 0);

  let offset = 0;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-5">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full -rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="#1e293b"
            strokeWidth="16"
          />
          {segments.map((seg) => {
            const len = (seg.pct / 100) * c;
            const dash = `${len} ${Math.max(0, c - len)}`;
            const curOffset = -offset;
            offset += len;
            return (
              <circle
                key={seg.key}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={seg.color}
                strokeWidth="16"
                strokeDasharray={dash}
                strokeDashoffset={curOffset}
                strokeLinecap="butt"
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-3">
          <span className="font-mono tabular-nums text-2xl font-bold text-white leading-none">
            {chosenPct}%
          </span>
          <span className="text-[10px] text-emerald-300/90 mt-1 font-medium leading-tight">
            на транспорте
          </span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-2.5">
        {/* 100% stacked horizontal bar */}
        <div className="h-2.5 w-full rounded-full bg-slate-900 overflow-hidden flex border border-slate-800">
          {segments.map((seg) => (
            <div
              key={seg.key}
              style={{ width: `${seg.pct}%`, backgroundColor: seg.color }}
              title={`${seg.label}: ${seg.pct}%`}
            />
          ))}
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          {[
            { label: 'Транспорт', pct: chosenPct, color: transitColor },
            { label: 'Личные авто', pct: carPct, color: carColor },
            { label: 'Пешком', pct: walkPct, color: walkColor },
            { label: 'Отказы', pct: otherOrLostPct, color: lostColor },
          ].map((item) => (
            <div key={item.label} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-300 truncate">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: item.color }}
                />
                <span className="truncate">{item.label}</span>
              </span>
              <span className="font-mono tabular-nums font-semibold text-white shrink-0">
                {item.pct}%
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
