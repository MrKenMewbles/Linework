import { useEffect, useRef, useState } from 'react';
import type { BusModelId } from '../../core/commands';
import {
  SHOWROOM_MODELS,
  VehicleShowroom,
  type ShowroomState,
} from '../../scene/VehicleShowroom';

const INITIAL_STATE: ShowroomState = {
  doorsOpen: false,
  leftBlinker: false,
  rightBlinker: false,
  brakeLights: false,
  showInterior: true,
  cabinModelId: null,
  flyMode: false,
};

export function VehicleShowroomView() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const showroomRef = useRef<VehicleShowroom | null>(null);

  const [state, setState] = useState<ShowroomState>(INITIAL_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const sr = new VehicleShowroom(el, {
      onStateChange: (next) => setState(next),
    });
    showroomRef.current = sr;
    return () => {
      sr.dispose();
      showroomRef.current = null;
    };
  }, []);

  const update = (patch: Partial<ShowroomState>) => {
    const next = { ...stateRef.current, ...patch };
    setState(next);
    // If the scene enforces its own rules (e.g. cabin while flying), onStateChange syncs us back
    showroomRef.current?.setState(next);
  };

  return (
    <div className="relative w-screen h-[100dvh] overflow-hidden bg-slate-950 text-slate-100 select-none">
      <div ref={hostRef} className="w-full h-full" />

      <div className="fixed top-4 left-4 z-20 w-72 rounded-xl border border-slate-700/80 bg-slate-900/90 backdrop-blur-md p-4 shadow-2xl space-y-3">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <div>
            <h1 className="text-sm font-bold tracking-tight text-white">Витрина транспорта</h1>
            <p className="text-[11px] text-slate-400">8 моделей · масштаб 1:1</p>
          </div>
          <div className="flex items-center gap-1.5">
            {state.cabinModelId && (
              <button
                type="button"
                onClick={() => update({ cabinModelId: null })}
                className="rounded-md bg-sky-600 hover:bg-sky-500 px-2.5 py-1 text-xs font-semibold text-white cursor-pointer"
              >
                Выйти
              </button>
            )}
            <button
              type="button"
              onClick={() => update({ flyMode: !state.flyMode })}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                state.flyMode
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  : 'bg-slate-700 hover:bg-slate-600 text-white'
              }`}
              title="Свободный полёт от первого лица (F)"
            >
              {state.flyMode ? 'В полёте' : 'Полёт (F)'}
            </button>
          </div>
        </div>

        <div className="space-y-1.5 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={state.doorsOpen}
              onChange={(e) => update({ doorsOpen: e.target.checked })}
              className="accent-sky-400"
            />
            <span>Открыть двери</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={state.leftBlinker}
              onChange={(e) => update({ leftBlinker: e.target.checked })}
              className="accent-amber-400"
            />
            <span>Левый поворотник</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={state.rightBlinker}
              onChange={(e) => update({ rightBlinker: e.target.checked })}
              className="accent-amber-400"
            />
            <span>Правый поворотник</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={state.brakeLights}
              onChange={(e) => update({ brakeLights: e.target.checked })}
              className="accent-rose-500"
            />
            <span>Тормоз</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={state.showInterior}
              onChange={(e) => update({ showInterior: e.target.checked })}
              className="accent-emerald-400"
            />
            <span>Показать салон (LOD close/far)</span>
          </label>
        </div>

        <div className="border-t border-slate-800 pt-2.5 space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Модели и вид из кабины
          </div>
          <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
            {SHOWROOM_MODELS.map((m) => {
              const inCabin = state.cabinModelId === m.id;
              return (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-1.5 rounded-lg bg-slate-800/70 px-2 py-1.5"
                >
                  <button
                    type="button"
                    onClick={() => showroomRef.current?.focusModel(m.id)}
                    className="flex items-center gap-2 text-left text-xs text-slate-200 hover:text-white truncate cursor-pointer"
                    title="Навести камеру"
                  >
                    <span
                      className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: m.color }}
                    />
                    <span className="truncate">{m.label}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      update({ cabinModelId: inCabin ? null : (m.id as BusModelId) })
                    }
                    className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                      inCabin
                        ? 'bg-sky-500 text-slate-950'
                        : 'bg-slate-700 hover:bg-slate-600 text-slate-200'
                    }`}
                  >
                    {inCabin ? 'В кабине' : 'Кабина'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <p className="text-[10px] text-slate-500 leading-snug">
          {state.flyMode
            ? 'WASD — полёт · Пробел / C — вверх / вниз · Shift — ускорение · ЛКМ — обзор · F — выход'
            : state.cabinModelId
              ? 'Зажмите ЛКМ, чтобы оглядеться из кабины.'
              : 'ЛКМ — вращение · ПКМ — панорама · Колесо — зум · F — свободный полёт.'}
        </p>
      </div>
    </div>
  );
}
