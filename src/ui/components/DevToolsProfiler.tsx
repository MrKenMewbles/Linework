import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CornerDownLeft,
  Gauge,
  GitFork,
  GripHorizontal,
  Move,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  FpsMetricFlags,
  ProfilerTelemetrySnapshot,
  ScreenPosition,
} from '../settings';

interface DevToolsProfilerProps {
  open: boolean;
  fpsBadgeEnabled: boolean;
  fpsMetrics: FpsMetricFlags;
  fpsBadgePos: ScreenPosition | null;
  onChangeFpsMetrics: (next: FpsMetricFlags) => void;
  onChangeFpsBadgePos: (pos: ScreenPosition | null) => void;
  onCloseDevTools: () => void;
  getTelemetry: () => ProfilerTelemetrySnapshot | null;
  onCollectPerfReport: () => unknown | null;
  onRunBenchmark: (
    onStage?: (stage: string, index: number, total: number) => void
  ) => Promise<unknown | null>;
  onResetMinMax: () => void;
  debugGraphVisible: boolean;
  onToggleDebugGraph: () => void;
  onRebuildOverlay: () => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'fixed -left-[9999px] top-0 opacity-0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function fpsToneClass(fps: number): string {
  if (fps >= 50) return 'text-emerald-400';
  if (fps >= 30) return 'text-amber-300';
  return 'text-rose-400';
}

function clampToViewport(x: number, y: number, width: number, height: number): ScreenPosition {
  const maxX = Math.max(8, window.innerWidth - width - 8);
  const maxY = Math.max(8, window.innerHeight - height - 8);
  return {
    x: Math.round(Math.min(Math.max(8, x), maxX)),
    y: Math.round(Math.min(Math.max(8, y), maxY)),
  };
}

export const DevToolsProfiler: React.FC<DevToolsProfilerProps> = ({
  open,
  fpsBadgeEnabled,
  fpsMetrics,
  fpsBadgePos,
  onChangeFpsMetrics,
  onChangeFpsBadgePos,
  onCloseDevTools,
  getTelemetry,
  onCollectPerfReport,
  onRunBenchmark,
  onResetMinMax,
  debugGraphVisible,
  onToggleDebugGraph,
  onRebuildOverlay,
}) => {
  const [telemetry, setTelemetry] = useState<ProfilerTelemetrySnapshot | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [cpuBreakdownOpen, setCpuBreakdownOpen] = useState(false);
  const [benchStageLabel, setBenchStageLabel] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Floating DevTools window position (null = default top-right below HUD)
  const [windowPos, setWindowPos] = useState<ScreenPosition | null>(null);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const windowDragRef = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  // Compact FPS badge explicit drag mode (fixed by default; toggleable to move)
  const [badgeMoveMode, setBadgeMoveMode] = useState(false);
  const [liveBadgePos, setLiveBadgePos] = useState<ScreenPosition | null>(fpsBadgePos);
  const badgeRef = useRef<HTMLDivElement | null>(null);
  const badgeDragRef = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  useEffect(() => {
    setLiveBadgePos(fpsBadgePos);
  }, [fpsBadgePos]);

  useEffect(() => {
    if (!fpsBadgeEnabled) {
      setBadgeMoveMode(false);
    }
  }, [fpsBadgeEnabled]);

  // Poll telemetry only when either the Dev Tools window or the compact FPS badge is visible
  useEffect(() => {
    if (!open && !fpsBadgeEnabled) {
      setTelemetry(null);
      return;
    }
    const sample = () => {
      const next = getTelemetry();
      if (next) setTelemetry(next);
    };
    sample();
    const timer = window.setInterval(sample, 330);
    return () => window.clearInterval(timer);
  }, [open, fpsBadgeEnabled, getTelemetry]);

  // Keep custom positions inside viewport on window resize
  useEffect(() => {
    if (!open && !fpsBadgeEnabled) return;
    const onResize = () => {
      if (windowPos && windowRef.current) {
        const rect = windowRef.current.getBoundingClientRect();
        setWindowPos(clampToViewport(windowPos.x, windowPos.y, rect.width, rect.height));
      }
      if (liveBadgePos && badgeRef.current) {
        const rect = badgeRef.current.getBoundingClientRect();
        const clamped = clampToViewport(liveBadgePos.x, liveBadgePos.y, rect.width, rect.height);
        setLiveBadgePos(clamped);
        onChangeFpsBadgePos(clamped);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, fpsBadgeEnabled, windowPos, liveBadgePos, onChangeFpsBadgePos]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (!open && !fpsBadgeEnabled) return null;

  const triggerCopiedNotice = () => {
    setCopiedNotice(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedNotice(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleExportReport = async () => {
    const payload = onCollectPerfReport();
    if (!payload) return;
    const json = JSON.stringify(payload);
    console.log('[Linework Perf]', json);
    await copyTextToClipboard(json);
    triggerCopiedNotice();
  };

  const handleRunBenchmark = async () => {
    if (benchStageLabel !== null) return;
    setBenchStageLabel('Тест 1/6: baseline...');
    try {
      const payload = await onRunBenchmark((stage, index, total) => {
        setBenchStageLabel(`Тест ${index + 1}/${total}: ${stage}...`);
      });
      if (payload) {
        const json = JSON.stringify(payload);
        console.log('[Linework Perf]', json);
        await copyTextToClipboard(json);
        triggerCopiedNotice();
      }
    } catch {
      // Ignore concurrent or aborted benchmark errors
    } finally {
      setBenchStageLabel(null);
    }
  };

  const toggleMetric = (key: keyof FpsMetricFlags) => {
    const next: FpsMetricFlags = { ...fpsMetrics, [key]: !fpsMetrics[key] };
    // Keep at least one FPS metric selected so badge & header are never empty
    if (!next.current && !next.min && !next.max && !next.avg) {
      return;
    }
    onChangeFpsMetrics(next);
  };

  // DevTools window drag handlers (header only)
  const onWindowHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const el = windowRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    windowDragRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onWindowHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = windowDragRef.current;
    const el = windowRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !el) return;
    const rect = el.getBoundingClientRect();
    setWindowPos(
      clampToViewport(
        e.clientX - drag.offsetX,
        e.clientY - drag.offsetY,
        rect.width,
        rect.height
      )
    );
  };

  const onWindowHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (windowDragRef.current?.pointerId === e.pointerId) {
      windowDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture already released
      }
    }
  };

  // Compact FPS badge drag handlers (active ONLY when badgeMoveMode is enabled)
  const onBadgePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!badgeMoveMode) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const el = badgeRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    badgeDragRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onBadgePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = badgeDragRef.current;
    const el = badgeRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !el) return;
    const rect = el.getBoundingClientRect();
    setLiveBadgePos(
      clampToViewport(
        e.clientX - drag.offsetX,
        e.clientY - drag.offsetY,
        rect.width,
        rect.height
      )
    );
  };

  const onBadgePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (badgeDragRef.current?.pointerId === e.pointerId) {
      badgeDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      if (liveBadgePos) {
        onChangeFpsBadgePos(liveBadgePos);
      }
    }
  };

  const fpsVal = telemetry ? Math.round(telemetry.fps) : 0;
  const minVal = telemetry ? Math.round(telemetry.minFps10s) : 0;
  const maxVal = telemetry ? Math.round(telemetry.maxFps) : 0;
  const avgVal = telemetry ? Math.round(telemetry.avgFps) : 0;

  return (
    <>
      {/* 1. COMPACT FPS OVERLAY BADGE (independent from Dev Tools window) */}
      {fpsBadgeEnabled && (
        <div
          ref={badgeRef}
          onPointerDown={onBadgePointerDown}
          onPointerMove={onBadgePointerMove}
          onPointerUp={onBadgePointerUp}
          onPointerCancel={onBadgePointerUp}
          style={
            liveBadgePos
              ? { left: liveBadgePos.x, top: liveBadgePos.y, touchAction: badgeMoveMode ? 'none' : 'auto' }
              : { touchAction: badgeMoveMode ? 'none' : 'auto' }
          }
          className={`fixed z-30 select-none flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#0B1221]/95 border shadow-lg text-[11px] font-mono tabular-nums text-slate-200 ${
            liveBadgePos ? '' : 'top-[52px] left-2.5 md:top-auto md:bottom-3 md:left-3'
          } ${
            badgeMoveMode
              ? 'border-sky-400 ring-1 ring-sky-400/50 cursor-grab active:cursor-grabbing'
              : 'border-slate-700/85'
          }`}
        >
          <div className="flex items-center gap-1.5">
            {fpsMetrics.current && (
              <span className="flex items-center gap-1">
                <span className={`font-bold ${telemetry ? fpsToneClass(telemetry.fps) : 'text-slate-400'}`}>
                  {telemetry ? `${fpsVal} FPS` : '-- FPS'}
                </span>
                <span className="text-slate-400 text-[10px]">
                  {telemetry ? `${telemetry.frameMs.toFixed(1)}ms` : '--'}
                </span>
              </span>
            )}
            {fpsMetrics.min && (
              <span className="text-slate-400 text-[10px]">
                min <strong className="text-slate-200">{telemetry ? minVal : '--'}</strong>
              </span>
            )}
            {fpsMetrics.max && (
              <span className="text-slate-400 text-[10px]">
                max <strong className="text-slate-200">{telemetry ? maxVal : '--'}</strong>
              </span>
            )}
            {fpsMetrics.avg && (
              <span className="text-slate-400 text-[10px]">
                avg <strong className="text-slate-200">{telemetry ? avgVal : '--'}</strong>
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 pl-1 border-l border-slate-700/80">
            <button
              type="button"
              onClick={() => setBadgeMoveMode((v) => !v)}
              title={
                badgeMoveMode
                  ? 'Зафиксировать позицию счётчика FPS'
                  : 'Включить перетаскивание счётчика FPS'
              }
              aria-label="Переместить счётчик FPS"
              className={`p-0.5 rounded transition-colors cursor-pointer ${
                badgeMoveMode
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Move className="w-3 h-3" />
            </button>
            {liveBadgePos && (
              <button
                type="button"
                onClick={() => {
                  setLiveBadgePos(null);
                  onChangeFpsBadgePos(null);
                  setBadgeMoveMode(false);
                }}
                title="Вернуть счётчик FPS в угол экрана"
                aria-label="Вернуть в угол"
                className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <CornerDownLeft className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. FLOATING DEV TOOLS PROFILER MINI-WINDOW */}
      {open && (
        <div
          ref={windowRef}
          style={windowPos ? { left: windowPos.x, top: windowPos.y } : undefined}
          className={`fixed z-30 w-[308px] max-w-[calc(100vw-16px)] rounded-xl bg-[#0B1221]/95 border border-slate-700/90 shadow-2xl text-slate-100 select-none overflow-hidden ${
            windowPos ? '' : 'top-[96px] right-2.5 md:top-[64px] md:right-3'
          }`}
        >
          {/* Draggable header */}
          <div
            onPointerDown={onWindowHeaderPointerDown}
            onPointerMove={onWindowHeaderPointerMove}
            onPointerUp={onWindowHeaderPointerUp}
            onPointerCancel={onWindowHeaderPointerUp}
            style={{ touchAction: 'none' }}
            className="flex items-center justify-between gap-2 px-3 py-2 bg-[#080E1A] border-b border-slate-800 cursor-grab active:cursor-grabbing"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <GripHorizontal className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <Activity className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="text-xs font-semibold text-white truncate">
                Dev Tools · Профайлер
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {telemetry && (
                <span
                  className={`font-mono tabular-nums text-[11px] font-bold mr-1 ${fpsToneClass(
                    telemetry.fps
                  )}`}
                >
                  {fpsVal} FPS
                </span>
              )}
              <button
                type="button"
                onClick={() => setCollapsed((v) => !v)}
                aria-label={collapsed ? 'Развернуть' : 'Свернуть'}
                title={collapsed ? 'Развернуть' : 'Свернуть'}
                className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                {collapsed ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={onCloseDevTools}
                aria-label="Закрыть Dev Tools"
                title="Закрыть Dev Tools"
                className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!collapsed && (
            <div className="p-3 space-y-2.5 text-[11px] max-h-[calc(100dvh-160px)] overflow-y-auto">
              {/* FPS metrics & checkboxes */}
              <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/90 space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono tabular-nums">
                  {fpsMetrics.current && (
                    <div>
                      <span
                        className={`text-base font-bold ${
                          telemetry ? fpsToneClass(telemetry.fps) : 'text-slate-400'
                        }`}
                      >
                        {telemetry ? fpsVal : '--'}
                      </span>{' '}
                      <span className="text-[10px] text-slate-400">
                        FPS ({telemetry ? `${telemetry.frameMs.toFixed(1)} ms` : '--'})
                      </span>
                    </div>
                  )}
                  <div className="flex items-center gap-2 text-[10px] text-slate-400">
                    {fpsMetrics.min && (
                      <span>
                        Min <strong className="text-slate-200">{telemetry ? minVal : '--'}</strong>
                      </span>
                    )}
                    {fpsMetrics.max && (
                      <span>
                        Max <strong className="text-slate-200">{telemetry ? maxVal : '--'}</strong>
                      </span>
                    )}
                    {fpsMetrics.avg && (
                      <span>
                        Avg <strong className="text-slate-200">{telemetry ? avgVal : '--'}</strong>
                      </span>
                    )}
                  </div>
                </div>

                {/* Synchronized metric checkboxes (controls both window & compact badge) */}
                <div className="grid grid-cols-2 gap-x-2 gap-y-1 pt-1.5 border-t border-slate-800/80 text-[10px] text-slate-300">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fpsMetrics.current}
                      onChange={() => toggleMetric('current')}
                      className="w-3 h-3 rounded accent-sky-500 cursor-pointer"
                    />
                    <span>Текущий + ms</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fpsMetrics.min}
                      onChange={() => toggleMetric('min')}
                      className="w-3 h-3 rounded accent-sky-500 cursor-pointer"
                    />
                    <span>Min (10с)</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fpsMetrics.max}
                      onChange={() => toggleMetric('max')}
                      className="w-3 h-3 rounded accent-sky-500 cursor-pointer"
                    />
                    <span>Max</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fpsMetrics.avg}
                      onChange={() => toggleMetric('avg')}
                      className="w-3 h-3 rounded accent-sky-500 cursor-pointer"
                    />
                    <span>Avg</span>
                  </label>
                </div>
              </div>

              {/* CPU & GPU Timings */}
              <div className="grid grid-cols-4 gap-1">
                <MetricTile
                  label="Sim"
                  value={telemetry ? `${telemetry.simTickMs.toFixed(1)} ms` : '--'}
                />
                <MetricTile
                  label="Render"
                  value={telemetry ? `${telemetry.renderMs.toFixed(1)} ms` : '--'}
                />
                <MetricTile
                  label="GPU"
                  value={
                    telemetry
                      ? telemetry.gpuMs !== null
                        ? `${telemetry.gpuMs.toFixed(1)} ms`
                        : 'н/д'
                      : '--'
                  }
                />
                <MetricTile
                  label="Frame"
                  value={telemetry ? `${telemetry.frameMs.toFixed(1)} ms` : '--'}
                />
              </div>

              {/* Collapsible CPU stage breakdown */}
              <div className="rounded-lg bg-slate-900/80 border border-slate-800/90 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setCpuBreakdownOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[10px] text-slate-300 hover:bg-slate-800/60 transition-colors cursor-pointer"
                >
                  <span className="uppercase tracking-wider text-slate-400 font-semibold">
                    CPU этапы (ms)
                  </span>
                  <span className="flex items-center gap-1.5 font-mono tabular-nums text-slate-300">
                    <span>
                      P95 {telemetry ? `${telemetry.frameP95Ms.toFixed(1)}ms` : '--'}
                    </span>
                    {cpuBreakdownOpen ? (
                      <ChevronUp className="w-3 h-3 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-3 h-3 text-slate-400" />
                    )}
                  </span>
                </button>
                {cpuBreakdownOpen && (
                  <div className="px-2 pb-2 pt-1 border-t border-slate-800/80 grid grid-cols-2 gap-x-3 gap-y-1 font-mono tabular-nums text-[10px]">
                    <StatRow
                      label="LOD"
                      value={
                        telemetry
                          ? `${telemetry.cpuBreakdown.lodMs.avg.toFixed(2)}`
                          : '--'
                      }
                    />
                    <StatRow
                      label="Stops"
                      value={
                        telemetry
                          ? `${telemetry.cpuBreakdown.stopsMs.avg.toFixed(2)}`
                          : '--'
                      }
                    />
                    <StatRow
                      label="Buses"
                      value={
                        telemetry
                          ? `${telemetry.cpuBreakdown.busesMs.avg.toFixed(2)}`
                          : '--'
                      }
                    />
                    <StatRow
                      label="RenderCPU"
                      value={
                        telemetry
                          ? `${telemetry.cpuBreakdown.renderSubmitMs.avg.toFixed(2)}`
                          : '--'
                      }
                    />
                    <StatRow
                      label="P95 frame"
                      value={telemetry ? `${telemetry.frameP95Ms.toFixed(1)} ms` : '--'}
                    />
                    <StatRow
                      label="Spikes >33ms"
                      value={telemetry ? String(telemetry.spikesOver33ms) : '--'}
                    />
                    <StatRow
                      label="Overlays"
                      value={
                        telemetry
                          ? `${telemetry.cpuBreakdown.overlaysMs.avg.toFixed(2)}`
                          : '--'
                      }
                    />
                    <StatRow
                      label="Shadow/Cam"
                      value={
                        telemetry
                          ? `${(
                              telemetry.cpuBreakdown.shadowFrustumMs.avg +
                              telemetry.cpuBreakdown.cameraMs.avg
                            ).toFixed(2)}`
                          : '--'
                      }
                    />
                  </div>
                )}
              </div>

              {/* GPU & Memory */}
              <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/90 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                  GPU и память
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono tabular-nums">
                  <StatRow label="Draw calls" value={telemetry ? String(telemetry.drawCalls) : '--'} />
                  <StatRow
                    label="Triangles"
                    value={telemetry ? telemetry.triangles.toLocaleString('ru-RU') : '--'}
                  />
                  <StatRow
                    label="Geometries"
                    value={telemetry ? String(telemetry.geometries) : '--'}
                  />
                  <StatRow label="Textures" value={telemetry ? String(telemetry.textures) : '--'} />
                  <StatRow
                    label="DPR"
                    value={telemetry ? `${telemetry.pixelRatio.toFixed(2)}×` : '--'}
                  />
                  <StatRow
                    label="JS Heap"
                    value={
                      telemetry
                        ? telemetry.jsHeapMb !== null
                          ? `${telemetry.jsHeapMb.toFixed(1)} MB`
                          : 'н/д'
                        : '--'
                    }
                  />
                </div>
              </div>

              {/* World Summary */}
              <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/90 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                  Сводка мира
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono tabular-nums">
                  <StatRow label="Тайлы" value={telemetry ? String(telemetry.tilesCount) : '--'} />
                  <StatRow
                    label="Узлы / рёбра"
                    value={
                      telemetry
                        ? `${telemetry.roadNodesCount}/${telemetry.roadEdgesCount}`
                        : '--'
                    }
                  />
                  <StatRow
                    label="Остановки"
                    value={telemetry ? String(telemetry.stopsCount) : '--'}
                  />
                  <StatRow label="Линии" value={telemetry ? String(telemetry.linesCount) : '--'} />
                  <StatRow
                    label="Транспорт"
                    value={telemetry ? String(telemetry.vehiclesCount) : '--'}
                  />
                  <StatRow
                    label="Пассажиры"
                    value={
                      telemetry
                        ? `${telemetry.waitingPassengers}+${telemetry.inTransitPassengers}`
                        : '--'
                    }
                    title="Ожидают на остановках + едут в транспорте"
                  />
                </div>
              </div>

              {/* Quick actions */}
              <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={onResetMinMax}
                  className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-medium transition-colors cursor-pointer"
                  title="Сбросить статистику Min/Max/Avg FPS"
                >
                  <RotateCcw className="w-3 h-3 text-slate-400 shrink-0" />
                  <span className="truncate">Сброс Min</span>
                </button>
                <button
                  type="button"
                  onClick={onToggleDebugGraph}
                  className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-medium transition-colors cursor-pointer border ${
                    debugGraphVisible
                      ? 'bg-amber-500/20 border-amber-400/70 text-amber-200'
                      : 'bg-slate-800 hover:bg-slate-700 border-transparent text-slate-200'
                  }`}
                  title="Показать/скрыть отладку дорожного графа (G)"
                >
                  <GitFork className="w-3 h-3 shrink-0" />
                  <span className="truncate">Граф (G)</span>
                </button>
                <button
                  type="button"
                  onClick={onRebuildOverlay}
                  className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-medium transition-colors cursor-pointer"
                  title="Принудительно пересчитать активный оверлей карты"
                >
                  <RefreshCw className="w-3 h-3 text-sky-400 shrink-0" />
                  <span className="truncate">Оверлей</span>
                </button>
              </div>

              {/* Benchmark & JSON export */}
              <div className="space-y-1.5 pt-0.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={benchStageLabel !== null}
                    onClick={() => void handleRunBenchmark()}
                    className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-medium transition-colors cursor-pointer border ${
                      benchStageLabel !== null
                        ? 'bg-sky-500/20 border-sky-400/60 text-sky-200 cursor-wait'
                        : 'bg-slate-800 hover:bg-slate-700 border-slate-700/80 text-slate-100'
                    }`}
                    title="Запустить 6-секундный A/B авто-бенчмарк и скопировать JSON"
                  >
                    <Gauge className="w-3 h-3 text-amber-400 shrink-0" />
                    <span className="truncate">Бенчмарк (6с)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportReport()}
                    className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700/80 text-slate-100 text-[10px] font-medium transition-colors cursor-pointer"
                    title="Снять мгновенный Performance JSON и скопировать в буфер"
                  >
                    {copiedNotice ? (
                      <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                    ) : (
                      <Copy className="w-3 h-3 text-sky-400 shrink-0" />
                    )}
                    <span className="truncate">
                      {copiedNotice ? 'Скопировано ✓' : 'Отчёт JSON'}
                    </span>
                  </button>
                </div>
                {benchStageLabel && (
                  <div className="px-2 py-1 rounded bg-sky-950/60 border border-sky-500/40 text-[10px] font-mono text-sky-200 truncate">
                    {benchStageLabel}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};

const MetricTile: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="px-1.5 py-1.5 rounded-lg bg-slate-900/80 border border-slate-800/90 text-center">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="text-[10px] font-mono tabular-nums font-semibold text-slate-100 mt-0.5 truncate">
      {value}
    </div>
  </div>
);

const StatRow: React.FC<{ label: string; value: string; title?: string }> = ({
  label,
  value,
  title,
}) => (
  <div className="flex items-center justify-between gap-1.5" title={title}>
    <span className="text-slate-400 font-sans truncate">{label}</span>
    <span className="text-slate-100 font-semibold shrink-0">{value}</span>
  </div>
);
