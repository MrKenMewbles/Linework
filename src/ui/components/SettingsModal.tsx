import React, { useEffect } from 'react';
import {
  Activity,
  Gauge,
  Monitor,
  RotateCcw,
  Settings,
  Sliders,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import type {
  GraphicsSettings,
  LabelsDetailMode,
  RenderScaleOption,
  ShadowQuality,
} from '../../scene';
import {
  GRAPHICS_PRESETS,
  RENDER_SCALE_OPTIONS,
  detectPresetFromGraphics,
  type AppSettings,
  type GraphicsPresetId,
} from '../settings';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  onResetDefaults: () => void;
  onClose: () => void;
}

const PRESET_CARDS: Array<{
  id: Exclude<GraphicsPresetId, 'custom'>;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'eco',
    title: 'Эконом (телефоны / встройка)',
    subtitle: '1.0× · без теней · основные подписи · без 3D-дуг',
  },
  {
    id: 'balanced',
    title: 'Сбалансированный',
    subtitle: '1.0× · тени 1024 PCF · все подписи и эффекты',
  },
  {
    id: 'high',
    title: 'Высокий',
    subtitle: 'Макс DPR · тени 2048 PCF · полная детализация',
  },
];

const LABELS_OPTIONS: Array<{ id: LabelsDetailMode; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'major', label: 'Основные' },
  { id: 'hidden', label: 'Скрыть' },
];

const SHADOW_OPTIONS: Array<{ id: ShadowQuality; label: string }> = [
  { id: 'off', label: 'Выкл' },
  { id: 'medium', label: 'Средние (1024)' },
  { id: 'high', label: 'Высокие (2048)' },
];

function formatRenderScale(opt: RenderScaleOption): string {
  return opt === 'max' ? 'Макс' : `${opt.toFixed(opt === 1 ? 1 : opt === 1.5 ? 1 : 2)}×`;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  onChange,
  onResetDefaults,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const updateGraphics = (patch: Partial<GraphicsSettings>) => {
    const nextGraphics: GraphicsSettings = { ...settings.graphics, ...patch };
    onChange({
      ...settings,
      graphics: nextGraphics,
      graphicsPreset: detectPresetFromGraphics(nextGraphics),
    });
  };

  const applyPreset = (presetId: Exclude<GraphicsPresetId, 'custom'>) => {
    onChange({
      ...settings,
      graphicsPreset: presetId,
      graphics: { ...GRAPHICS_PRESETS[presetId] },
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl max-h-[90dvh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl text-slate-100 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 bg-[#0A1120] border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <Settings className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-white leading-tight">
                Настройки
              </h2>
              <p className="text-[11px] text-slate-400">
                Изменения применяются сразу без перезагрузки города
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть настройки"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-5 text-xs">
          {/* Section 1: Graphics & Performance */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-slate-100 font-semibold text-sm">
                <Monitor className="w-4 h-4 text-sky-400" />
                <span>Графика и производительность</span>
              </div>
              {settings.graphicsPreset === 'custom' && (
                <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-300 text-[10px] font-semibold">
                  Свой пресет
                </span>
              )}
            </div>

            {/* Preset cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {PRESET_CARDS.map((card) => {
                const active = settings.graphicsPreset === card.id;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => applyPreset(card.id)}
                    className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-500/15 border-sky-400 text-white'
                        : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="font-semibold text-xs leading-snug">{card.title}</div>
                    <div className="text-[10px] text-slate-400 mt-1 leading-snug">
                      {card.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Render Scale */}
            <div className="p-3 rounded-xl bg-slate-900/75 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-200">Масштаб рендера (DPR)</div>
                  <div className="text-[11px] text-slate-400">
                    Ниже масштаб — выше FPS на телефонах и Retina-экранах
                  </div>
                </div>
                <span className="font-mono text-sky-300 font-semibold shrink-0">
                  {formatRenderScale(settings.graphics.renderScale)}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {RENDER_SCALE_OPTIONS.map((opt) => {
                  const active = settings.graphics.renderScale === opt;
                  return (
                    <button
                      key={String(opt)}
                      type="button"
                      onClick={() => updateGraphics({ renderScale: opt })}
                      className={`py-1.5 rounded-lg font-mono text-[11px] font-semibold transition-colors cursor-pointer border ${
                        active
                          ? 'bg-sky-500 border-sky-400 text-slate-950'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {formatRenderScale(opt)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Labels & POI detail */}
            <div className="p-3 rounded-xl bg-slate-900/75 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-200">Подписи улиц и иконки POI</div>
                  <div className="text-[11px] text-slate-400">
                    «Основные» оставляет главные улицы и ключевые ориентиры
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {LABELS_OPTIONS.map((opt) => {
                  const active = settings.graphics.labelsDetail === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => updateGraphics({ labelsDetail: opt.id })}
                      className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer border ${
                        active
                          ? 'bg-sky-500 border-sky-400 text-slate-950 font-semibold'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Shadow quality (3-tier) */}
            <div className="p-3 rounded-xl bg-slate-900/75 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 font-medium text-slate-200">
                    <Sliders className="w-3.5 h-3.5 text-sky-400" />
                    <span>Качество теней</span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    «Средние» (1024 PCF, 512 Basic на мобильных) оптимальны для iGPU; «Выкл» убирает проход теней
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {SHADOW_OPTIONS.map((opt) => {
                  const active = settings.graphics.shadows === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => updateGraphics({ shadows: opt.id })}
                      className={`py-1.5 px-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer border ${
                        active
                          ? 'bg-sky-500 border-sky-400 text-slate-950 font-semibold'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Toggle switches */}
            <div className="divide-y divide-slate-800/80 rounded-xl bg-slate-900/75 border border-slate-800">
              <ToggleRow
                icon={<Sparkles className="w-3.5 h-3.5 text-amber-400" />}
                title="3D-дуги спроса и плавные эффекты"
                description="Анимированные дуги притяжения пассажиров и световые пульсации"
                checked={settings.graphics.desireArcsAndEffects}
                onChange={(desireArcsAndEffects) => updateGraphics({ desireArcsAndEffects })}
              />
            </div>
          </section>

          {/* Section 2: Game & Interface */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-2 text-slate-100 font-semibold text-sm">
              <Volume2 className="w-4 h-4 text-emerald-400" />
              <span>Игра и интерфейс</span>
            </div>
            <div className="divide-y divide-slate-800/80 rounded-xl bg-slate-900/75 border border-slate-800">
              <ToggleRow
                title="Звуковые эффекты"
                description="Звуки постройки остановок, запуска линий и городских событий"
                checked={settings.soundEnabled}
                onChange={(soundEnabled) => onChange({ ...settings, soundEnabled })}
              />
              <ToggleRow
                title="Подсказки при наведении"
                description="Полоса контекстных подсказок при наведении на дороги, остановки и транспорт"
                checked={settings.hoverHintsEnabled}
                onChange={(hoverHintsEnabled) => onChange({ ...settings, hoverHintsEnabled })}
              />
              <ToggleRow
                title="3D-дуги спроса"
                description="Показывает дуги направлений спроса при выборе остановок (выключено по умолчанию)"
                checked={settings.desireArcsEnabled}
                onChange={(desireArcsEnabled) => onChange({ ...settings, desireArcsEnabled })}
              />
              <ToggleRow
                title="Автосохранение в браузере"
                description="Периодически сохраняет одиночную игру в локальное хранилище (каждые 60 сек)"
                checked={settings.autosaveEnabled}
                onChange={(autosaveEnabled) => onChange({ ...settings, autosaveEnabled })}
              />
            </div>
          </section>

          {/* Section 3: Debug & Profiler */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-2 text-slate-100 font-semibold text-sm">
              <Activity className="w-4 h-4 text-amber-400" />
              <span>Отладка и профайлер</span>
            </div>
            <div className="divide-y divide-slate-800/80 rounded-xl bg-slate-900/75 border border-slate-800">
              <ToggleRow
                icon={<Gauge className="w-3.5 h-3.5 text-amber-400" />}
                title="Dev Tools профайлер"
                description="Плавающее окно с FPS, временем кадра, Sim/Render, Draw Calls, памятью и сводкой мира"
                checked={settings.devToolsOpen}
                onChange={(devToolsOpen) => onChange({ ...settings, devToolsOpen })}
              />
              <ToggleRow
                icon={<Activity className="w-3.5 h-3.5 text-emerald-400" />}
                title="Компактный счётчик FPS поверх экрана"
                description="Фиксированный бейдж в углу экрана с отдельной кнопкой перетаскивания (работает и без окна Dev Tools)"
                checked={settings.fpsOverlayEnabled}
                onChange={(fpsOverlayEnabled) => onChange({ ...settings, fpsOverlayEnabled })}
              />
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-3 bg-[#0A1120] border-t border-slate-800 shrink-0">
          <button
            type="button"
            onClick={onResetDefaults}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            Сбросить по умолчанию
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
          >
            Готово
          </button>
        </div>
      </div>
    </div>
  );
};

interface ToggleRowProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ icon, title, description, checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
  >
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 font-medium text-slate-200">
        {icon}
        <span>{title}</span>
      </div>
      <div className="text-[11px] text-slate-400 leading-snug mt-0.5">{description}</div>
    </div>
    <span
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        checked ? 'bg-sky-500' : 'bg-slate-700'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
          checked ? 'translate-x-4.5' : 'translate-x-1'
        }`}
      />
    </span>
  </button>
);
