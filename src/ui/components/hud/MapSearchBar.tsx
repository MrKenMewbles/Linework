import { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Navigation, Search, Signpost, X } from 'lucide-react';
import type { MapSearchResult } from '../../../core';

interface MapSearchBarProps {
  searchMap: (query: string) => MapSearchResult[];
  onSelectResult: (result: MapSearchResult) => void;
  compact?: boolean;
}

export function MapSearchBar({ searchMap, onSelectResult, compact = false }: MapSearchBarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) return [];
    return searchMap(trimmed);
  }, [query, searchMap]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Global "/" shortcut to focus search (just like Google Maps)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setOpen(true);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Close dropdown on click outside
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const handlePick = (item: MapSearchResult) => {
    onSelectResult(item);
    setOpen(false);
    setQuery(item.name);
    inputRef.current?.blur();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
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
    if (kind === 'stop') return <Signpost className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    if (kind === 'poi') return <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    return <Navigation className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
  };

  if (compact) {
    return (
      <div ref={containerRef} className="relative pointer-events-auto">
        <button
          onClick={() => {
            setOpen((prev) => !prev);
            window.setTimeout(() => inputRef.current?.focus(), 0);
          }}
          className="h-9 w-9 flex items-center justify-center rounded-lg bg-[#0D1628]/95 border border-slate-700/80 text-slate-300 active:bg-slate-800 shadow-lg"
          title="Поиск улицы, POI или остановки"
          aria-label="Поиск на карте"
        >
          <Search className="w-4 h-4 text-sky-400" />
        </button>

        {open && (
          <div className="fixed left-3 right-3 top-[calc(env(safe-area-inset-top,0px)+54px)] z-50 bg-[#0D1628]/98 border border-slate-700/90 rounded-xl shadow-2xl overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-800">
              <Search className="w-4 h-4 text-sky-400 shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Улица, вокзал, парк, остановка..."
                className="w-full bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
              />
              {query && (
                <button
                  onClick={() => setQuery('')}
                  className="p-1 text-slate-400 hover:text-slate-200"
                  aria-label="Очистить"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={() => setOpen(false)}
                className="text-xs text-slate-400 px-1.5 py-1 hover:text-slate-200"
              >
                Закрыть
              </button>
            </div>
            {query.trim().length > 0 && (
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70">
                {results.length === 0 ? (
                  <div className="px-3 py-3 text-xs text-slate-400">
                    Ничего не найдено в открытых районах
                  </div>
                ) : (
                  results.map((item, idx) => (
                    <button
                      key={item.id}
                      onClick={() => handlePick(item)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-left transition ${
                        idx === activeIndex ? 'bg-sky-500/15' : 'hover:bg-slate-800/60'
                      }`}
                    >
                      {renderIcon(item.kind)}
                      <div className="min-w-0 flex-1">
                        <div className="text-sm text-slate-100 font-medium truncate">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{item.subtitle}</div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative pointer-events-auto">
      <div
        className={`flex items-center gap-1.5 h-8 px-2.5 rounded-lg border transition-all ${
          open
            ? 'w-64 bg-[#0D1628] border-sky-500/70 shadow-lg'
            : 'w-44 hover:w-52 bg-[#0D1628]/95 border-slate-700/80'
        }`}
      >
        <Search className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="Поиск улиц, POI..."
          className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
        />
        {query ? (
          <button
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className="text-slate-400 hover:text-slate-200 p-0.5"
            aria-label="Очистить поиск"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : (
          <span className="text-[10px] font-mono text-slate-500 border border-slate-700/80 rounded px-1 leading-4 shrink-0">
            /
          </span>
        )}
      </div>

      {open && query.trim().length > 0 && (
        <div className="absolute left-0 top-full mt-1.5 w-80 bg-[#0D1628]/98 border border-slate-700/90 rounded-xl shadow-2xl overflow-hidden z-50">
          {results.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-slate-400">
              Ничего не найдено в открытых районах
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70">
              {results.map((item, idx) => (
                <button
                  key={item.id}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => handlePick(item)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition ${
                    idx === activeIndex ? 'bg-sky-500/15' : 'hover:bg-slate-800/60'
                  }`}
                >
                  {renderIcon(item.kind)}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-slate-100 font-medium truncate">{item.name}</div>
                    <div className="text-[10px] text-slate-400 truncate">{item.subtitle}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
