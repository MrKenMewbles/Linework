import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Pipette } from 'lucide-react';
import { normalizeHexColor } from '../../core';

export const TRANSIT_COLOR_PRESETS: readonly string[] = [
  '#38bdf8', // Sky
  '#2563eb', // Metro Blue
  '#6366f1', // Indigo
  '#a855f7', // Violet
  '#ec4899', // Pink
  '#f43f5e', // Rose
  '#ef4444', // Transit Red
  '#f97316', // Orange
  '#f59e0b', // Amber
  '#eab308', // Yellow
  '#84cc16', // Lime
  '#10b981', // Emerald
  '#00a562', // Metro Green
  '#14b8a6', // Teal
  '#06b6d4', // Cyan
  '#94a3b8', // Slate Silver
] as const;

export const PLAYER_COLOR_STORAGE_KEY = 'linework_player_color';

export function loadStoredPlayerColor(fallback = '#38bdf8'): string {
  try {
    const raw = window.localStorage.getItem(PLAYER_COLOR_STORAGE_KEY);
    return normalizeHexColor(raw) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveStoredPlayerColor(color: string): void {
  const normalized = normalizeHexColor(color);
  if (!normalized) return;
  try {
    window.localStorage.setItem(PLAYER_COLOR_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface ColorPickerFieldProps {
  value: string;
  onChange: (hex: string) => void;
  label?: string;
  size?: 'xs' | 'sm' | 'md';
  placement?: 'top' | 'bottom';
  title?: string;
  disabled?: boolean;
  showHexText?: boolean;
  className?: string;
}

const POPOVER_WIDTH = 264;
const POPOVER_ESTIMATED_HEIGHT = 216;
const VIEWPORT_PAD = 12;

export const ColorPickerField: React.FC<ColorPickerFieldProps> = ({
  value,
  onChange,
  label,
  size = 'sm',
  placement = 'bottom',
  title = 'Выбрать цвет',
  disabled = false,
  showHexText = false,
  className = '',
}) => {
  const safeValue = normalizeHexColor(value) ?? '#38bdf8';
  const [open, setOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(safeValue.toUpperCase());
  const [hexInvalid, setHexInvalid] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHexDraft(safeValue.toUpperCase());
    setHexInvalid(false);
  }, [safeValue]);

  const updatePopoverPosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popW = Math.min(POPOVER_WIDTH, vw - VIEWPORT_PAD * 2);
    const popH = popoverRef.current?.offsetHeight || POPOVER_ESTIMATED_HEIGHT;

    let left = rect.left + rect.width / 2 - popW / 2;
    left = Math.max(VIEWPORT_PAD, Math.min(vw - popW - VIEWPORT_PAD, left));

    const spaceAbove = rect.top - VIEWPORT_PAD;
    const spaceBelow = vh - rect.bottom - VIEWPORT_PAD;
    const preferTop =
      placement === 'top' ? spaceAbove >= Math.min(popH, 160) || spaceAbove > spaceBelow : spaceBelow < popH && spaceAbove > spaceBelow;

    let top = preferTop ? rect.top - popH - 8 : rect.bottom + 8;
    top = Math.max(VIEWPORT_PAD, Math.min(vh - popH - VIEWPORT_PAD, top));

    setCoords({ top, left });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePopoverPosition();
    const raf = window.requestAnimationFrame(updatePopoverPosition);
    const onResizeOrScroll = () => updatePopoverPosition();
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, placement]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (ev: MouseEvent | TouchEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const commitColor = (raw: string) => {
    const normalized = normalizeHexColor(raw);
    if (!normalized) return;
    setHexDraft(normalized.toUpperCase());
    setHexInvalid(false);
    if (normalized !== safeValue) {
      onChange(normalized);
    }
  };

  const handleHexInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let next = e.target.value.replace(/[^#0-9a-fA-F]/g, '').toUpperCase();
    if (next.length > 0 && !next.startsWith('#')) {
      next = `#${next}`;
    }
    next = next.slice(0, 7);
    setHexDraft(next);

    const normalized = normalizeHexColor(next);
    if (normalized) {
      setHexInvalid(false);
      if (normalized !== safeValue) {
        onChange(normalized);
      }
    } else {
      setHexInvalid(next.length > 1);
    }
  };

  const handleHexBlur = () => {
    const normalized = normalizeHexColor(hexDraft);
    if (normalized) {
      setHexDraft(normalized.toUpperCase());
      setHexInvalid(false);
      if (normalized !== safeValue) {
        onChange(normalized);
      }
    } else {
      setHexDraft(safeValue.toUpperCase());
      setHexInvalid(false);
    }
  };

  const swatchDim =
    size === 'xs' ? 'w-4 h-4' : size === 'md' ? 'w-6 h-6' : 'w-5 h-5';

  return (
    <div className={`inline-flex items-center ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title={title}
        aria-label={label ? `${label}: ${safeValue}` : `${title}: ${safeValue}`}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={`inline-flex items-center gap-1.5 rounded-lg border transition-all cursor-pointer select-none ${
          disabled
            ? 'opacity-50 cursor-not-allowed border-slate-700/60 bg-slate-900/50'
            : open
            ? 'border-sky-400/70 bg-slate-800/95 ring-2 ring-sky-400/25'
            : 'border-slate-700/80 bg-slate-900/80 hover:border-slate-500/80 hover:bg-slate-800/80'
        } ${label || showHexText ? 'px-2 py-1' : 'p-1'}`}
      >
        <span
          className={`${swatchDim} rounded-full shrink-0 border border-white/30 shadow-inner`}
          style={{ backgroundColor: safeValue }}
        />
        {label && (
          <span className="text-[11px] font-medium text-slate-200 whitespace-nowrap">
            {label}
          </span>
        )}
        {showHexText && (
          <span className="text-[11px] font-mono font-semibold text-slate-300 uppercase tracking-tight">
            {safeValue}
          </span>
        )}
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            data-color-picker-popover="true"
            role="dialog"
            aria-label={title}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: `min(${POPOVER_WIDTH}px, calc(100vw - ${VIEWPORT_PAD * 2}px))`,
              zIndex: 90,
            }}
            className="rounded-xl border border-slate-700/90 bg-slate-950/96 backdrop-blur-xl shadow-2xl shadow-black/70 p-3 text-slate-100"
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[11px] font-semibold text-slate-300 truncate">
                {title}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-slate-400">
                <span
                  className="w-3 h-3 rounded-full border border-white/25"
                  style={{ backgroundColor: safeValue }}
                />
                {safeValue.toUpperCase()}
              </span>
            </div>

            <div className="grid grid-cols-8 gap-1.5 mb-2.5">
              {TRANSIT_COLOR_PRESETS.map((preset) => {
                const isSelected = preset.toLowerCase() === safeValue;
                return (
                  <button
                    key={preset}
                    type="button"
                    title={preset.toUpperCase()}
                    aria-label={`Цвет ${preset.toUpperCase()}`}
                    onClick={() => {
                      commitColor(preset);
                      setOpen(false);
                    }}
                    className={`relative w-6 h-6 sm:w-6 sm:h-6 rounded-full flex items-center justify-center transition-transform cursor-pointer border ${
                      isSelected
                        ? 'scale-110 border-white ring-2 ring-white/50 shadow-md'
                        : 'border-white/20 hover:scale-110 hover:border-white/70'
                    }`}
                    style={{ backgroundColor: preset }}
                  >
                    {isSelected && (
                      <Check
                        size={12}
                        strokeWidth={3}
                        className="text-slate-950 drop-shadow-[0_0_2px_rgba(255,255,255,0.85)]"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-slate-800/90">
              <label className="relative flex-1 flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800/90 hover:border-sky-400/50 text-[11px] font-medium text-slate-200 cursor-pointer transition-colors overflow-hidden">
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 border border-white/30"
                  style={{
                    background:
                      'conic-gradient(#ef4444, #f59e0b, #10b981, #38bdf8, #8b5cf6, #ec4899, #ef4444)',
                  }}
                />
                <Pipette size={12} className="text-slate-300 shrink-0" />
                <span className="truncate">Свой цвет</span>
                <input
                  type="color"
                  value={safeValue}
                  aria-label="Выбрать произвольный цвет"
                  onChange={(e) => commitColor(e.target.value)}
                  className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                />
              </label>

              <input
                type="text"
                inputMode="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={7}
                value={hexDraft}
                aria-label="HEX-код цвета"
                placeholder="#38BDF8"
                onChange={handleHexInputChange}
                onBlur={handleHexBlur}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    handleHexBlur();
                    if (normalizeHexColor(hexDraft)) setOpen(false);
                  }
                }}
                className={`w-[86px] h-8 px-2 rounded-lg bg-slate-900 border font-mono text-[11px] font-semibold uppercase tracking-wide text-center focus:outline-none transition-colors ${
                  hexInvalid
                    ? 'border-rose-500/80 text-rose-300 focus:border-rose-400'
                    : 'border-slate-700/80 text-slate-100 focus:border-sky-400'
                }`}
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
