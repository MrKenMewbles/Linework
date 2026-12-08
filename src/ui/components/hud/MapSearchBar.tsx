import { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Navigation, Search, Signpost, X } from 'lucide-react';
import type { MapSearchResult } from '../../../core';

interface MapSearchBarProps {
  open: boolean;
  onClose: () => void;
  searchMap: (query: string) => MapSearchResult[];
  onSelectResult: (result: MapSearchResult) => void;
}

export function MapSearchBar({ open, onClose, searchMap, onSelectResult }: MapSearchBarProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) return [];
    return searchMap(trimmed);
  }, [query, searchMap]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const handlePick = (item: MapSearchResult) => {
    onSelectResult(item);
    setQuery(item.name);
    onClose();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = results[activeIndex] ?? results[0];
      if (chosen) handlePick(chosen);
    }
  };

  const renderIcon = (kind: MapSearchResult['kind']) => {
    if (kind === 'stop') return <Signpost className="w-4 h-4 text-emerald-400 shrink-0" />;
    if (kind === 'poi') return <MapPin className="w-4 h-4 text-amber-400 shrink-0" />;
    return <Navigation className="w-4 h-4 text-sky-400 shrink-0" />;
  };

  const renderKindBadge = (kind: MapSearchResult['kind']) => {
    if (kind === 'stop') {
      return (
        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-medium shrink-0">
          Остановка
        </span>
      );
    }
    if (kind === 'poi') {
      return (
        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-medium shrink-0">
          POI
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-medium shrink-0">
        Улица
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-20 px-3 bg-slate-950/55 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-[#0D1628]/98 border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100">
        <div className="flex items-center justify-between px-4 py-2.5 bg-[#0A1120] border-b border-slate-800">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Search className="w-4 h-4 text-sky-400" />
            <span>Поиск по карте</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden sm:inline text-[10px] font-mono text-slate-500 border border-slate-700/80 rounded px-1.5 py-0.5">
              Esc
            </span>
            <button
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Закрыть поиск"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-800/80 bg-[#0B1324]">
          <Search className="w-4 h-4 text-sky-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Улица, вокзал, парк, магазин, остановка..."
            className="w-full bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          {query && (
            <button
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="p-1 rounded-md text-slate-400 hover:text-slate-200 hover:bg-slate-800 cursor-pointer"
              aria-label="Очистить запрос"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {query.trim().length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-slate-400">
            Введите название улицы, достопримечательности или остановки в открытых районах.
          </div>
        ) : results.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-slate-400">
            Ничего не найдено в открытых районах
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-800/70">
            {results.map((item, idx) => (
              <button
                key={item.id}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => handlePick(item)}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition cursor-pointer ${
                  idx === activeIndex ? 'bg-sky-500/15' : 'hover:bg-slate-800/60'
                }`}
              >
                {renderIcon(item.kind)}
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-slate-100 font-medium truncate">{item.name}</div>
                  <div className="text-[11px] text-slate-400 truncate">{item.subtitle}</div>
                </div>
                {renderKindBadge(item.kind)}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
