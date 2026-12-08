import React, { useState } from 'react';
import { Info } from 'lucide-react';
import type { TransitMode } from '../../core';

interface InfoTipProps {
  text: string;
  align?: 'left' | 'right' | 'center';
  side?: 'top' | 'bottom';
}

/**
 * Compact "(i)" inline tooltip that explains non-obvious game parameters on hover or click,
 * keeping the UI clean and immediately understandable even without reading a tutorial.
 */
export const InfoTip: React.FC<InfoTipProps> = ({ text, align = 'center', side = 'top' }) => {
  const [open, setOpen] = useState(false);

  const posClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  const verticalClass = side === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5';

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onBlur={() => setOpen(false)}
        aria-label={text}
        className="inline-flex items-center justify-center w-4 h-4 rounded-full text-slate-400 hover:text-sky-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 cursor-pointer"
      >
        <Info className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className={`pointer-events-none absolute ${verticalClass} z-50 w-56 px-2.5 py-2 rounded-lg bg-[#080F1E] border border-slate-600/90 text-[11px] font-normal leading-snug text-slate-200 shadow-2xl whitespace-normal text-left ${posClass}`}
        >
          {text}
        </span>
      )}
    </span>
  );
};

interface ModeGlyphProps {
  mode: TransitMode;
  className?: string;
}

/**
 * Crisp domain-native vector icons clearly distinguishing Bus, Trolleybus (overhead poles),
 * and Tram (pantograph + rails) at a single glance without text bloat.
 */
export const ModeGlyph: React.FC<ModeGlyphProps> = ({ mode, className = 'w-4 h-4' }) => {
  if (mode === 'tram') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M9 3h6" />
        <path d="M12 3v3" />
        <rect x="5" y="6" width="14" height="12" rx="2.5" />
        <path d="M5 12h14" />
        <circle cx="8.5" cy="15" r="0.8" fill="currentColor" />
        <circle cx="15.5" cy="15" r="0.8" fill="currentColor" />
        <path d="M8 18l-2 3" />
        <path d="M16 18l2 3" />
      </svg>
    );
  }
  if (mode === 'trolleybus') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M9 7L13 3" />
        <path d="M13 7L17 3" />
        <rect x="4" y="7" width="16" height="11" rx="2.5" />
        <path d="M4 12.5h16" />
        <circle cx="8" cy="18.5" r="1.4" />
        <circle cx="16" cy="18.5" r="1.4" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="4" y="5" width="16" height="13" rx="2.5" />
      <path d="M4 12h16" />
      <circle cx="8" cy="18.5" r="1.4" />
      <circle cx="16" cy="18.5" r="1.4" />
      <circle cx="8.5" cy="15" r="0.75" fill="currentColor" />
      <circle cx="15.5" cy="15" r="0.75" fill="currentColor" />
    </svg>
  );
};
