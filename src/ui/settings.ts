import type {
  GraphicsSettings,
  LabelsDetailMode,
  RenderScaleOption,
  SceneCpuBreakdown,
  ShadowQuality,
} from '../scene';

export type GraphicsPresetId = 'eco' | 'balanced' | 'high' | 'custom';

export interface FpsMetricFlags {
  current: boolean;
  min: boolean;
  max: boolean;
  avg: boolean;
}

export interface ScreenPosition {
  x: number;
  y: number;
}

export interface AppSettings {
  graphicsPreset: GraphicsPresetId;
  graphics: GraphicsSettings;
  soundEnabled: boolean;
  hoverHintsEnabled: boolean;
  desireArcsEnabled: boolean;
  autosaveEnabled: boolean;
  devToolsOpen: boolean;
  fpsOverlayEnabled: boolean;
  fpsMetrics: FpsMetricFlags;
  fpsBadgePos: ScreenPosition | null;
}

export interface ProfilerTelemetrySnapshot {
  fps: number;
  minFps10s: number;
  maxFps: number;
  avgFps: number;
  frameMs: number;
  renderMs: number;
  gpuMs: number | null;
  frameP50Ms: number;
  frameP95Ms: number;
  frameP99Ms: number;
  spikesOver33ms: number;
  cpuBreakdown: SceneCpuBreakdown;
  simTickMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  pixelRatio: number;
  jsHeapMb: number | null;
  tilesCount: number;
  roadNodesCount: number;
  roadEdgesCount: number;
  stopsCount: number;
  linesCount: number;
  vehiclesCount: number;
  waitingPassengers: number;
  inTransitPassengers: number;
}

export const SETTINGS_STORAGE_KEY = 'linework_settings_v1';

export function isLikelyMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const narrowScreen = window.innerWidth < 768;
  const uaMobile =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  return coarsePointer || narrowScreen || uaMobile;
}

export const GRAPHICS_PRESETS: Record<Exclude<GraphicsPresetId, 'custom'>, GraphicsSettings> = {
  eco: {
    renderScale: 1,
    shadows: 'off',
    labelsDetail: 'major',
    desireArcsAndEffects: false,
  },
  balanced: {
    renderScale: isLikelyMobileDevice() ? 1 : 1.5,
    shadows: 'medium',
    labelsDetail: 'all',
    desireArcsAndEffects: true,
  },
  high: {
    renderScale: 'max',
    shadows: 'high',
    labelsDetail: 'all',
    desireArcsAndEffects: true,
  },
};

export const RENDER_SCALE_OPTIONS: readonly RenderScaleOption[] = [0.75, 1, 1.25, 1.5, 'max'];

export function detectPresetFromGraphics(g: GraphicsSettings): GraphicsPresetId {
  for (const id of ['eco', 'balanced', 'high'] as const) {
    const p = GRAPHICS_PRESETS[id];
    if (
      p.renderScale === g.renderScale &&
      p.shadows === g.shadows &&
      p.labelsDetail === g.labelsDetail &&
      p.desireArcsAndEffects === g.desireArcsAndEffects
    ) {
      return id;
    }
  }
  return 'custom';
}

export function getDefaultAppSettings(): AppSettings {
  const defaultPreset: Exclude<GraphicsPresetId, 'custom'> = isLikelyMobileDevice()
    ? 'eco'
    : 'balanced';
  return {
    graphicsPreset: defaultPreset,
    graphics: { ...GRAPHICS_PRESETS[defaultPreset] },
    soundEnabled: true,
    hoverHintsEnabled: true,
    desireArcsEnabled: false,
    autosaveEnabled: true,
    devToolsOpen: false,
    fpsOverlayEnabled: false,
    fpsMetrics: {
      current: true,
      min: true,
      max: false,
      avg: true,
    },
    fpsBadgePos: null,
  };
}

function isValidRenderScale(val: unknown): val is RenderScaleOption {
  return val === 0.75 || val === 1 || val === 1.25 || val === 1.5 || val === 'max';
}

function isValidLabelsDetail(val: unknown): val is LabelsDetailMode {
  return val === 'all' || val === 'major' || val === 'hidden';
}

function parseShadowQuality(val: unknown, fallback: ShadowQuality): ShadowQuality {
  if (val === 'off' || val === 'medium' || val === 'high') return val;
  if (typeof val === 'boolean') return val ? 'medium' : 'off';
  return fallback;
}

export function loadAppSettings(): AppSettings {
  const fallback = getDefaultAppSettings();
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const rawG = (parsed.graphics ?? {}) as Partial<Record<keyof GraphicsSettings, unknown>>;
    const wasDefaultBalanced =
      parsed.graphicsPreset === 'balanced' &&
      (rawG.renderScale === 1 || rawG.renderScale === 1.25 || rawG.renderScale === 1.5);
    const graphics: GraphicsSettings = {
      renderScale: wasDefaultBalanced
        ? GRAPHICS_PRESETS.balanced.renderScale
        : isValidRenderScale(rawG.renderScale)
          ? rawG.renderScale
          : fallback.graphics.renderScale,
      shadows: parseShadowQuality(rawG.shadows, fallback.graphics.shadows),
      labelsDetail: isValidLabelsDetail(rawG.labelsDetail)
        ? rawG.labelsDetail
        : fallback.graphics.labelsDetail,
      desireArcsAndEffects:
        typeof rawG.desireArcsAndEffects === 'boolean'
          ? rawG.desireArcsAndEffects
          : fallback.graphics.desireArcsAndEffects,
    };
    const rawFps = (parsed.fpsMetrics ?? {}) as Partial<FpsMetricFlags>;
    const fpsMetrics: FpsMetricFlags = {
      current: typeof rawFps.current === 'boolean' ? rawFps.current : fallback.fpsMetrics.current,
      min: typeof rawFps.min === 'boolean' ? rawFps.min : fallback.fpsMetrics.min,
      max: typeof rawFps.max === 'boolean' ? rawFps.max : fallback.fpsMetrics.max,
      avg: typeof rawFps.avg === 'boolean' ? rawFps.avg : fallback.fpsMetrics.avg,
    };
    // Ensure at least one FPS metric stays enabled
    if (!fpsMetrics.current && !fpsMetrics.min && !fpsMetrics.max && !fpsMetrics.avg) {
      fpsMetrics.current = true;
    }
    const rawPos = parsed.fpsBadgePos;
    const fpsBadgePos =
      rawPos &&
      typeof rawPos === 'object' &&
      typeof rawPos.x === 'number' &&
      Number.isFinite(rawPos.x) &&
      typeof rawPos.y === 'number' &&
      Number.isFinite(rawPos.y)
        ? { x: rawPos.x, y: rawPos.y }
        : null;

    return {
      graphicsPreset: detectPresetFromGraphics(graphics),
      graphics,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : fallback.soundEnabled,
      hoverHintsEnabled:
        typeof parsed.hoverHintsEnabled === 'boolean'
          ? parsed.hoverHintsEnabled
          : fallback.hoverHintsEnabled,
      desireArcsEnabled:
        typeof parsed.desireArcsEnabled === 'boolean'
          ? parsed.desireArcsEnabled
          : fallback.desireArcsEnabled,
      autosaveEnabled:
        typeof parsed.autosaveEnabled === 'boolean'
          ? parsed.autosaveEnabled
          : fallback.autosaveEnabled,
      devToolsOpen:
        typeof parsed.devToolsOpen === 'boolean' ? parsed.devToolsOpen : fallback.devToolsOpen,
      fpsOverlayEnabled:
        typeof parsed.fpsOverlayEnabled === 'boolean'
          ? parsed.fpsOverlayEnabled
          : fallback.fpsOverlayEnabled,
      fpsMetrics,
      fpsBadgePos,
    };
  } catch {
    return fallback;
  }
}

export function saveAppSettings(settings: AppSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}
