import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Award,
  BarChart3,
  Bus,
  Check,
  Clock,
  Coins,
  Compass,
  Copy,
  Crosshair,
  Download,
  Flame,
  GitCommitHorizontal,
  GitFork,
  HelpCircle,
  Home,
  Layers,
  LockOpen,
  Minus,
  MoreHorizontal,
  MousePointer2,
  Pause,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Repeat,
  Route,
  Save,
  ShoppingBag,
  Smile,
  Star,
  Trash2,
  Trophy,
  Undo2,
  Users,
  Volume2,
  VolumeX,
  Waypoints,
  X,
} from 'lucide-react';
import {
  BUS_MODELS,
  DEFAULT_FARE_CENTS,
  LOAN_OFFERS,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  STOP_BUILD_COST_CENTS,
  STOP_KIND_LABELS,
  TRAM_STOP_BUILD_COST_CENTS,
  TRANSIT_MODE_LABELS,
  computeFareDemandFactor,
  computeLedgerOperatingSurplusCents,
  type BusModelId,
  type GameHudSnapshot,
  type LineEditDemandOverlay,
  type LoanTierId,
  type OverlayMapMode,
  type SimSpeed,
  type StopHudInfo,
  type TileKey,
  type TransitMode,
} from '../../core';
import type { MultiplayerSessionInfo } from '../../net/protocol';
import type { DebugProbeSummary, InteractionTool } from '../../scene';
import type { BlueprintPlanState, ToastNotice } from '../hooks/useGameController';
import { InfoTip, ModeGlyph } from './InfoTip';
import { LineEditorPanel } from './LineEditorPanel';
import { VehicleShopModal } from './VehicleShopModal';

type SidePanelId = 'lines' | 'fleet' | 'finance' | 'upgrades' | 'multiplayer';

interface GameHUDProps {
  snapshot: GameHudSnapshot;
  multiplayer: MultiplayerSessionInfo | null;
  tool: InteractionTool;
  setTool: (t: InteractionTool) => void;
  selectedLineId: string | null;
  selectLine: (id: string | null) => void;
  selectedStopId: string | null;
  selectStop: (id: string | null) => void;
  selectedBusId: string | null;
  followBus: boolean;
  plan: BlueprintPlanState;
  editingLineId: string | null;
  editInsertIndex: number | null;
  editDemandOverlay: LineEditDemandOverlay | null;
  overlayMode: OverlayMapMode;
  setOverlayMode: (mode: OverlayMapMode) => void;
  lineLoadMapLineId: string | null;
  openLinesPanelSeq: number;
  debugGraphVisible: boolean;
  toggleDebugGraph: () => void;
  debugProbe: DebugProbeSummary | null;
  clearDebugProbe: () => void;
  hoverHint: string | null;
  muted: boolean;
  toggleMute: () => void;
  toasts: ToastNotice[];
  onOpenArchitecture: () => void;
  onOpenTutorial: () => void;
  actions: {
    setSpeed: (s: SimSpeed) => void;
    createLine: (mode?: TransitMode) => Promise<void>;
    startBlueprintPlan: (mode?: TransitMode) => void;
    setPlanMode: (mode: TransitMode) => void;
    togglePlanLoop: () => void;
    undoPlanStop: () => void;
    cancelBlueprintPlan: () => void;
    confirmBlueprintPlan: () => Promise<string | null | void>;
    toggleLineLoop: (lineId: string) => void;
    setLineFare: (lineId: string, fareCents: number) => void;
    setAllFares: (fareCents: number) => void;
    toggleHeadwayHold: (lineId: string) => void;
    deleteLine: (lineId: string) => void;
    removeStop: (stopId: string) => void;
    buyBus: (modelId: BusModelId, lineId: string) => void;
    assignBus: (busId: string, lineId: string) => void;
    sellBus: (busId: string) => void;
    selectBus: (busId: string | null, follow?: boolean) => void;
    toggleFollowBus: () => void;
    unlockTile: (tileKey: TileKey) => void;
    takeLoan: (tierId: LoanTierId) => void;
    repayLoan: (loanId: string) => void;
    zoomIn: () => void;
    zoomOut: () => void;
    resetCamera: () => void;
    focusPoint: (x: number, y: number, dist?: number) => void;
    returnToMenu: () => void;
    copyInviteLink: () => void;
    saveGame: (download?: boolean) => void;
    openLineStats: (lineId: string | null) => void;
    openStopStats: (stopId: string | null) => void;
    setLineLoadMap: (lineId: string | null) => void;
    openLineEditor: (lineId: string, initialInsertIndex?: number | null) => void;
    closeLineEditor: () => void;
    armLineInsertAt: (index: number | null) => void;
    setLineStops: (lineId: string, stopIds: string[], isLoop?: boolean) => void;
  };
}

function fmtEuro(cents: number, signed = false): string {
  const val = Math.round(cents / 100);
  const absStr = Math.abs(val).toLocaleString('ru-RU');
  if (signed) {
    return val >= 0 ? `+€${absStr}` : `-€${absStr}`;
  }
  return val < 0 ? `-€${absStr}` : `€${absStr}`;
}

function fmtEuroExact(cents: number, signed = false): string {
  const val = cents / 100;
  const absStr = Math.abs(val).toFixed(2);
  if (signed) {
    return val >= 0 ? `+€${absStr}` : `-€${absStr}`;
  }
  return val < 0 ? `-€${absStr}` : `€${absStr}`;
}

const OVERLAY_META: Record<
  Exclude<OverlayMapMode, 'none'>,
  { label: string; tip: string; legend: Array<{ color: string; text: string }> }
> = {
  potential: {
    label: 'Потенциал спроса',
    tip: 'Плавная тепловая карта улиц и кварталов, где больше всего пассажиров, чьи направления ещё не покрыты маршрутами или перегружены.',
    legend: [
      { color: 'bg-rose-500', text: 'Высокий спрос без маршрутов' },
      { color: 'bg-amber-400', text: 'Средний потенциал' },
      { color: 'bg-sky-400', text: 'Умеренный спрос' },
    ],
  },
  coverage: {
    label: 'Покрытие сетью',
    tip: 'Показывает зоны в пешей доступности (280 м) от остановок с действующим транспортом.',
    legend: [
      { color: 'bg-emerald-500', text: 'Есть транспорт (280 м)' },
      { color: 'bg-amber-400', text: 'Остановка без машин' },
      { color: 'bg-rose-500', text: 'Нет остановок' },
    ],
  },
  accessibility: {
    label: 'Доступность города',
    tip: 'До какой доли городских точек притяжения можно доехать из каждого района (включая пересадки).',
    legend: [
      { color: 'bg-emerald-500', text: '70–100%' },
      { color: 'bg-sky-400', text: '42–69%' },
      { color: 'bg-amber-400', text: '15–41%' },
      { color: 'bg-rose-600', text: '< 15%' },
    ],
  },
};

export const GameHUD: React.FC<GameHUDProps> = ({
  snapshot,
  multiplayer,
  tool,
  setTool,
  selectedLineId,
  selectLine,
  selectedStopId,
  selectStop,
  selectedBusId,
  followBus,
  plan,
  editingLineId,
  editInsertIndex,
  editDemandOverlay,
  overlayMode,
  setOverlayMode,
  lineLoadMapLineId,
  openLinesPanelSeq,
  debugGraphVisible,
  toggleDebugGraph,
  debugProbe,
  clearDebugProbe,
  hoverHint,
  muted,
  toggleMute,
  toasts,
  onOpenArchitecture,
  onOpenTutorial,
  actions,
}) => {
  const [openPanel, setOpenPanel] = useState<SidePanelId | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [shopOpen, setShopOpen] = useState(false);
  const [globalFareDraft, setGlobalFareDraft] = useState<number>(DEFAULT_FARE_CENTS);
  const [dismissedEventIds, setDismissedEventIds] = useState<string[]>([]);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openLinesPanelSeq > 0) {
      setOpenPanel('lines');
    }
  }, [openLinesPanelSeq]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'KeyG') {
        toggleDebugGraph();
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (!multiplayer || multiplayer.isHost) {
          actions.setSpeed(snapshot.speed === 0 ? 1 : 0);
        }
      } else if (e.code === 'Escape') {
        if (plan.active) {
          actions.cancelBlueprintPlan();
        } else if (editInsertIndex !== null) {
          actions.armLineInsertAt(null);
        } else if (editingLineId) {
          actions.closeLineEditor();
        } else if (lineLoadMapLineId) {
          actions.setLineLoadMap(null);
        } else if (selectedBusId) {
          actions.selectBus(null, false);
        } else if (selectedStopId) {
          selectStop(null);
        } else if (tool !== 'inspect') {
          setTool('inspect');
        } else if (openPanel) {
          setOpenPanel(null);
        }
        clearDebugProbe();
        setMenuOpen(false);
        setShopOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    actions,
    clearDebugProbe,
    editInsertIndex,
    editingLineId,
    lineLoadMapLineId,
    multiplayer,
    openPanel,
    plan.active,
    selectStop,
    selectedBusId,
    selectedStopId,
    setTool,
    snapshot.speed,
    toggleDebugGraph,
    tool,
  ]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [menuOpen]);

  const dismissEvent = (id: string) => {
    setDismissedEventIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const togglePanel = (id: SidePanelId) => {
    setOpenPanel((prev) => (prev === id ? null : id));
  };

  const toggleOverlay = (mode: Exclude<OverlayMapMode, 'none'>) => {
    setOverlayMode(overlayMode === mode ? 'none' : mode);
  };

  const visibleEvents = snapshot.activeEvents.filter((ev) => !dismissedEventIds.includes(ev.id));
  const myLines = snapshot.lines.filter((l) => l.companyId === snapshot.companyId);
  const competitorLines = snapshot.lines.filter((l) => l.companyId !== snapshot.companyId);
  const myBuses = snapshot.buses.filter((b) => b.companyId === snapshot.companyId);
  const selectedLine =
    snapshot.lines.find((l) => l.id === selectedLineId) ?? myLines[0] ?? snapshot.lines[0] ?? null;
  const isSelectedLineMine = selectedLine ? selectedLine.companyId === snapshot.companyId : false;
  const editingLine = editingLineId
    ? snapshot.lines.find((l) => l.id === editingLineId && l.companyId === snapshot.companyId) ?? null
    : null;
  const stopsById: Record<string, StopHudInfo> = {};
  for (const s of snapshot.stops) stopsById[s.id] = s;
  const loadMapLine = lineLoadMapLineId
    ? snapshot.lines.find((l) => l.id === lineLoadMapLineId) ?? null
    : null;
  const selectedStop = selectedStopId
    ? snapshot.stops.find((s) => s.id === selectedStopId) ?? null
    : null;
  const isSelectedStopMine = selectedStop ? selectedStop.companyId === snapshot.companyId : false;
  const selectedBus = selectedBusId
    ? snapshot.buses.find((b) => b.id === selectedBusId) ?? null
    : null;
  const isSelectedBusMine = selectedBus ? selectedBus.companyId === snapshot.companyId : false;
  const onlineCount = multiplayer ? multiplayer.players.filter((p) => p.online).length : 0;

  const speeds: SimSpeed[] = [0, 1, 2, 5];
  const surplusPositive = snapshot.operatingSurplusCents >= 0;
  const todayNetCents = computeLedgerOperatingSurplusCents(snapshot.todayLedger);
  const canAffordPlan = plan.forecast ? snapshot.cashCents >= plan.forecast.totalBuildCostCents : true;

  return (
    <>
      <div className="pointer-events-none fixed inset-0 z-20 select-none text-slate-100">
        {/* TOP BAR */}
        <div className="absolute top-3 left-3 right-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            {/* Left: Compact Telemetry Strip */}
            <div className="pointer-events-auto flex items-center gap-3 px-3.5 py-2 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-xs shadow-lg whitespace-nowrap">
              <span className="font-semibold text-white text-sm">{snapshot.cityName}</span>
              <span className="text-slate-700">|</span>
              <span className="font-mono tabular-nums font-semibold text-white text-sm">
                {fmtEuro(snapshot.cashCents)}
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  className={`font-mono tabular-nums ${
                    surplusPositive ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtEuro(snapshot.operatingSurplusCents, true)}/д
                </span>
                <InfoTip
                  side="bottom"
                  align="left"
                  text="Операционная прибыль за текущий день: выручка с билетов минус обслуживание транспорта, топливо/энергия, остановки и проценты по кредитам."
                />
              </span>
              <span className="text-slate-700 hidden sm:inline">|</span>
              <span
                className="hidden sm:inline-flex items-center gap-1 text-slate-200 font-mono tabular-nums"
                title="Перевезено пассажиров за всё время"
              >
                <Users className="w-3.5 h-3.5 text-sky-400" />
                {snapshot.totalPassengersCarried}
              </span>
              <span className="hidden md:inline-flex items-center gap-1">
                <Smile
                  className={`w-3.5 h-3.5 ${
                    snapshot.satisfaction >= 70 ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                />
                <strong
                  className={`font-mono tabular-nums ${
                    snapshot.satisfaction >= 70 ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {snapshot.satisfaction}%
                </strong>
                <InfoTip
                  side="bottom"
                  text="Уровень сервиса: падает, если пассажиры слишком долго ждут на остановках и уходят, и растёт при регулярных рейсах."
                />
              </span>
              <span
                className="hidden md:inline-flex items-center gap-0.5 text-amber-400 font-semibold"
                title="Рейтинг компании в звёздах — открывает новый транспорт и кредиты"
              >
                <Star className="w-3.5 h-3.5 fill-amber-400" />
                {snapshot.starRating}
              </span>
            </div>

            {/* Right: Multiplayer Room Strip, Clock, Speed, Icon-first Analytical Maps, Tutorial, Menu */}
            <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
              {multiplayer && (
                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#0D1628]/95 border border-emerald-500/45 text-xs shadow-lg whitespace-nowrap">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      multiplayer.connectionStatus === 'connected'
                        ? 'bg-emerald-400'
                        : multiplayer.connectionStatus === 'reconnecting'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-rose-500'
                    }`}
                    title={
                      multiplayer.connectionStatus === 'connected'
                        ? 'Подключено к серверу'
                        : multiplayer.connectionStatus === 'reconnecting'
                          ? 'Переподключение…'
                          : 'Отключено'
                    }
                  />
                  <button
                    onClick={() => togglePanel('multiplayer')}
                    className="font-mono font-semibold text-white hover:text-emerald-300 cursor-pointer"
                    title="Открыть рейтинг компаний и список игроков"
                  >
                    {multiplayer.roomCode}
                  </button>
                  <span className="text-slate-400 font-mono tabular-nums hidden sm:inline">
                    · {onlineCount} онлайн
                  </span>
                  <button
                    onClick={actions.copyInviteLink}
                    title="Скопировать ссылку-приглашение для друзей"
                    aria-label="Скопировать ссылку"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 transition-colors cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span className="hidden md:inline text-[11px] font-medium">Ссылка</span>
                  </button>
                </div>
              )}

              <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-xs shadow-lg">
                <span className="font-mono tabular-nums text-slate-300 whitespace-nowrap">
                  Д{snapshot.day} · <strong className="text-white">{snapshot.timeOfDayLabel}</strong>
                </span>
                <div className="h-3.5 w-px bg-slate-700/80" />
                <div className="flex items-center gap-0.5">
                  {speeds.map((sp) => {
                    const lockedByHost = Boolean(multiplayer && !multiplayer.isHost);
                    return (
                      <button
                        key={sp}
                        onClick={() => actions.setSpeed(sp)}
                        disabled={lockedByHost}
                        className={`px-2 py-1 rounded-lg text-xs font-mono transition-colors whitespace-nowrap ${
                          snapshot.speed === sp
                            ? 'bg-sky-500 text-slate-950 font-semibold'
                            : lockedByHost
                              ? 'text-slate-500 cursor-not-allowed'
                              : 'text-slate-300 hover:bg-slate-800 cursor-pointer'
                        }`}
                        title={
                          lockedByHost
                            ? 'Скорость времени регулирует хост комнаты'
                            : sp === 0
                              ? 'Пауза (Пробел)'
                              : `Скорость ${sp}×`
                        }
                        aria-label={sp === 0 ? 'Пауза' : `Скорость ${sp}x`}
                      >
                        {sp === 0 ? <Pause className="w-3.5 h-3.5" /> : `${sp}×`}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Icon-first Analytical Map Switcher */}
              <div className="flex items-center gap-0.5 p-1 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 shadow-lg">
                <button
                  onClick={() => toggleOverlay('potential')}
                  title="Карта потенциала (непокрытый спрос по улицам)"
                  aria-label="Карта потенциала"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    overlayMode === 'potential'
                      ? 'bg-rose-500 text-white'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-rose-300'
                  }`}
                >
                  <Flame className="w-4 h-4" />
                </button>
                <button
                  onClick={() => toggleOverlay('coverage')}
                  title="Карта покрытия сетью (зоны 280 м вокруг остановок)"
                  aria-label="Карта покрытия"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    overlayMode === 'coverage'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-emerald-300'
                  }`}
                >
                  <Radio className="w-4 h-4" />
                </button>
                <button
                  onClick={() => toggleOverlay('accessibility')}
                  title="Карта доступности всего города"
                  aria-label="Карта доступности"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    overlayMode === 'accessibility'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-sky-300'
                  }`}
                >
                  <Compass className="w-4 h-4" />
                </button>
              </div>

              {debugGraphVisible && (
                <button
                  onClick={toggleDebugGraph}
                  title="Выключить отладку графа (G)"
                  aria-label="Выключить отладку графа"
                  className="flex items-center gap-1 px-2 py-2 rounded-xl bg-amber-500/20 border border-amber-400/80 text-amber-200 text-xs font-medium cursor-pointer"
                >
                  <GitFork className="w-4 h-4" />
                  <X className="w-3 h-3" />
                </button>
              )}

              <button
                onClick={onOpenTutorial}
                title="Обучение и справка"
                aria-label="Обучение"
                className="p-2 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-slate-300 hover:text-sky-300 hover:border-slate-500 shadow-lg cursor-pointer"
              >
                <HelpCircle className="w-4 h-4" />
              </button>

              <div className="relative" ref={menuRef}>
                <button
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-label="Меню"
                  title="Меню и настройки"
                  className={`p-2 rounded-xl border transition-colors cursor-pointer shadow-lg ${
                    menuOpen
                      ? 'bg-slate-800 border-sky-400 text-white'
                      : 'bg-[#0D1628]/95 border-slate-700/75 text-slate-200 hover:border-slate-500'
                  }`}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-1.5 w-56 rounded-xl bg-[#0D1628] border border-slate-700/90 shadow-2xl py-1.5 text-xs z-40">
                    <button
                      onClick={() => {
                        toggleDebugGraph();
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <GitFork className="w-3.5 h-3.5 text-amber-400" />
                        Отладка графа (G)
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {debugGraphVisible ? 'Вкл' : 'Выкл'}
                      </span>
                    </button>

                    <button
                      onClick={() => {
                        actions.resetCamera();
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
                      Центрировать камеру
                    </button>

                    <div className="my-1 border-t border-slate-800" />

                    <button
                      onClick={() => {
                        actions.saveGame(false);
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5 text-slate-400" />
                      Сохранить в браузере
                    </button>

                    <button
                      onClick={() => {
                        actions.saveGame(true);
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-slate-400" />
                      Скачать сохранение (JSON)
                    </button>

                    <button
                      onClick={() => {
                        toggleMute();
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        {muted ? (
                          <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        Звук
                      </span>
                      <span className="text-[11px] text-slate-400">{muted ? 'Выкл' : 'Вкл'}</span>
                    </button>

                    <button
                      onClick={() => {
                        onOpenArchitecture();
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5 text-slate-400" />
                      О проекте
                    </button>

                    <div className="my-1 border-t border-slate-800" />

                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        actions.returnToMenu();
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-rose-300 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <Home className="w-3.5 h-3.5" />
                      Сменить город
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Active Line Load Map (pax/h) Legend Strip */}
          {loadMapLine && !plan.active && (
            <div className="flex justify-end">
              <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 rounded-lg bg-[#0D1628]/95 border border-emerald-500/60 text-[11px] shadow-lg">
                <span className="flex items-center gap-1.5 font-semibold text-white">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: loadMapLine.color }}
                  />
                  Нагрузка линии {loadMapLine.code} (пас/ч)
                </span>
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-sky-400" />
                  Свободно (&lt;28%)
                </span>
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                  Норма (28–59%)
                </span>
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                  Плотно (60–84%)
                </span>
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
                  Перегруз (≥85%)
                </span>
                <button
                  onClick={() => actions.openLineStats(loadMapLine.id)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-300 font-medium cursor-pointer"
                >
                  Статистика
                </button>
                <button
                  onClick={() => actions.setLineLoadMap(null)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                  title="Скрыть карту нагрузки линии (Esc)"
                  aria-label="Скрыть карту нагрузки"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Active Analytical Overlay Legend Strip (hidden when blueprint plan or line editor has its own legend) */}
          {overlayMode !== 'none' && !plan.active && !editingLine && (
            <div className="flex justify-end">
              <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 rounded-lg bg-[#0D1628]/95 border border-slate-700/80 text-[11px] shadow-lg">
                <span className="flex items-center gap-1 font-semibold text-white">
                  {OVERLAY_META[overlayMode].label}
                  <InfoTip side="bottom" align="right" text={OVERLAY_META[overlayMode].tip} />
                </span>
                {OVERLAY_META[overlayMode].legend.map((item) => (
                  <span key={item.text} className="flex items-center gap-1.5 text-slate-300">
                    <span className={`w-2.5 h-2.5 rounded-full ${item.color}`} />
                    {item.text}
                  </span>
                ))}
                <button
                  onClick={() => setOverlayMode('none')}
                  className="ml-1 text-slate-400 hover:text-white cursor-pointer"
                  title="Скрыть слой"
                  aria-label="Скрыть слой"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Dismissible Corner Event Strip (shifted right of left rail) */}
          {visibleEvents.length > 0 && (
            <div className="flex flex-col items-end gap-1.5">
              {visibleEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="pointer-events-auto flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-lg bg-[#0D1628]/95 border border-amber-500/55 text-xs shadow-lg max-w-md"
                >
                  <button
                    onClick={() => ev.type !== 'rain' && actions.focusPoint(ev.x, ev.y, 380)}
                    className="flex items-center gap-2 text-left cursor-pointer hover:text-amber-100 truncate"
                    title="Перейти к событию на карте"
                  >
                    <Activity className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="font-medium text-amber-200 truncate">{ev.title}</span>
                  </button>
                  <button
                    onClick={() => dismissEvent(ev.id)}
                    className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
                    title="Скрыть уведомление"
                    aria-label="Скрыть уведомление"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Graph Debugger Legend & A->B Probe */}
          {debugGraphVisible && (
            <div className="flex flex-col items-center gap-1.5">
              <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-1.5 rounded-lg bg-[#0D1628]/95 border border-amber-500/55 text-[11px] text-slate-200 shadow-lg">
                <span className="text-emerald-400">━ Двусторонняя</span>
                <span className="text-amber-400">━▶ Односторонняя</span>
                <span className="text-purple-400">━ Трамвайные пути</span>
                <span className="text-cyan-300 font-semibold">━ Путь A→B</span>
                <span className="text-fuchsia-300">━ Без одностор.</span>
                <span className="text-slate-400">· Кликните 2 точки на дороге</span>
              </div>

              {debugProbe && (
                <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-1.5 rounded-lg bg-[#0D1628]/96 border border-cyan-400/65 text-xs text-slate-100 shadow-xl">
                  {!debugProbe.goalLabel ? (
                    <span>
                      Точка <strong className="text-emerald-400">A</strong>: {debugProbe.startLabel} — кликните точку{' '}
                      <strong className="text-rose-400">B</strong>
                    </span>
                  ) : (
                    <>
                      <span className="font-semibold text-white">
                        {debugProbe.startLabel} → {debugProbe.goalLabel}
                      </span>
                      <span className="text-cyan-300 font-mono tabular-nums font-semibold">
                        A*: {debugProbe.directedMeters !== null ? `${debugProbe.directedMeters} м` : 'НЕТ ПУТИ'}
                      </span>
                      <span className="text-fuchsia-300 font-mono tabular-nums">
                        Без одностор.: {debugProbe.undirectedMeters !== null ? `${debugProbe.undirectedMeters} м` : '—'}
                      </span>
                      {debugProbe.usedFallback ? (
                        <span className="text-rose-400 font-semibold">Fallback против шерсти</span>
                      ) : debugProbe.onewayDetourMeters > 25 ? (
                        <span className="text-amber-300">Объезд +{debugProbe.onewayDetourMeters} м</span>
                      ) : (
                        <span className="text-emerald-400">Прямой путь</span>
                      )}
                      <button
                        onClick={clearDebugProbe}
                        className="text-slate-400 hover:text-white cursor-pointer"
                        title="Сбросить замер"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* LEFT VERTICAL ICON RAIL + MODULAR FLOATING SIDE PANEL */}
        <div className="absolute left-3 top-[68px] bottom-3 flex items-start gap-2.5 pointer-events-none">
          {/* Compact Icon-Only Rail */}
          <div className="pointer-events-auto flex flex-col items-center gap-1 p-1.5 rounded-2xl bg-[#0D1628]/95 border border-slate-700/80 shadow-2xl">
            {/* Map Tools */}
            <button
              onClick={() => {
                if (plan.active) actions.cancelBlueprintPlan();
                setTool('inspect');
              }}
              title="Осмотр карты, выбор транспорта и остановок (Esc)"
              aria-label="Осмотр"
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                tool === 'inspect' && !plan.active
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <MousePointer2 className="w-4 h-4" />
            </button>

            <button
              onClick={() => {
                if (plan.active) {
                  actions.cancelBlueprintPlan();
                } else {
                  actions.startBlueprintPlan(selectedLine?.mode ?? 'bus');
                }
              }}
              title="Спланировать новую линию с прогнозом спроса (деньги списываются только после подтверждения)"
              aria-label="Спланировать линию"
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                plan.active
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-emerald-300 hover:bg-slate-800 border border-emerald-500/35'
              }`}
            >
              <Waypoints className="w-4 h-4" />
            </button>

            <button
              onClick={() => {
                if (plan.active) actions.cancelBlueprintPlan();
                setTool(tool === 'place_bus_stop' ? 'inspect' : 'place_bus_stop');
              }}
              title={`Поставить автобусную / троллейбусную остановку (${fmtEuro(STOP_BUILD_COST_CENTS)})`}
              aria-label="Поставить автобусную остановку"
              className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                tool === 'place_bus_stop'
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-sky-300 hover:bg-slate-800'
              }`}
            >
              <ModeGlyph mode="bus" className="w-4 h-4" />
              <Plus className="w-2.5 h-2.5 absolute top-1 right-1" />
            </button>

            <button
              onClick={() => {
                if (plan.active) actions.cancelBlueprintPlan();
                setTool(tool === 'place_tram_stop' ? 'inspect' : 'place_tram_stop');
              }}
              title={`Поставить трамвайную станцию (${fmtEuro(TRAM_STOP_BUILD_COST_CENTS)})`}
              aria-label="Поставить трамвайную станцию"
              className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                tool === 'place_tram_stop'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-amber-300 hover:bg-slate-800'
              }`}
            >
              <ModeGlyph mode="tram" className="w-4 h-4" />
              <Plus className="w-2.5 h-2.5 absolute top-1 right-1" />
            </button>

            <button
              onClick={() => {
                if (plan.active) actions.cancelBlueprintPlan();
                setTool(tool === 'edit_line' ? 'inspect' : 'edit_line');
              }}
              title="Добавить остановку в выбранную существующую линию"
              aria-label="Редактировать линию"
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                tool === 'edit_line'
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <GitCommitHorizontal className="w-4 h-4" />
            </button>

            <div className="w-6 h-px bg-slate-700/80 my-1" />

            {/* Dedicated Side Panels */}
            <button
              onClick={() => togglePanel('lines')}
              title={`Ваши линии и маршруты (${myLines.length})`}
              aria-label="Панель линий"
              className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                openPanel === 'lines'
                  ? 'bg-slate-700 text-sky-300 ring-1 ring-sky-400/70'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Route className="w-4 h-4" />
              {myLines.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-sky-500 text-slate-950 text-[9px] font-bold font-mono flex items-center justify-center">
                  {myLines.length}
                </span>
              )}
            </button>

            <button
              onClick={() => togglePanel('fleet')}
              title={`Ваш транспортный парк (${myBuses.length})`}
              aria-label="Панель парка"
              className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                openPanel === 'fleet'
                  ? 'bg-slate-700 text-sky-300 ring-1 ring-sky-400/70'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Bus className="w-4 h-4" />
              {myBuses.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-slate-200 text-slate-950 text-[9px] font-bold font-mono flex items-center justify-center">
                  {myBuses.length}
                </span>
              )}
            </button>

            <button
              onClick={() => togglePanel('finance')}
              title="Финансы, тарифы и кредиты"
              aria-label="Панель финансов"
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                openPanel === 'finance'
                  ? 'bg-slate-700 text-emerald-300 ring-1 ring-emerald-400/70'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Coins className="w-4 h-4" />
            </button>

            <button
              onClick={() => togglePanel('upgrades')}
              title="Цели, звёзды и расширение районов"
              aria-label="Панель целей и районов"
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                openPanel === 'upgrades'
                  ? 'bg-slate-700 text-amber-300 ring-1 ring-amber-400/70'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Award className="w-4 h-4" />
            </button>

            {(multiplayer || snapshot.competitors.length > 1) && (
              <button
                onClick={() => togglePanel('multiplayer')}
                title="Рейтинг компаний и игроки в комнате"
                aria-label="Рейтинг компаний"
                className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                  openPanel === 'multiplayer'
                    ? 'bg-slate-700 text-emerald-300 ring-1 ring-emerald-400/70'
                    : 'text-emerald-300 hover:bg-slate-800'
                }`}
              >
                <Trophy className="w-4 h-4" />
                {snapshot.competitors.length > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-emerald-500 text-slate-950 text-[9px] font-bold font-mono flex items-center justify-center">
                    {snapshot.competitors.length}
                  </span>
                )}
              </button>
            )}

            <div className="w-6 h-px bg-slate-700/80 my-1" />

            {/* Direct Vehicle Shop Icon */}
            <button
              onClick={() => setShopOpen(true)}
              title="Автосалон и депо — купить автобус, троллейбус или трамвай"
              aria-label="Открыть автосалон"
              className="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-600/25 border border-emerald-500/60 text-emerald-300 hover:bg-emerald-500 hover:text-slate-950 transition-colors cursor-pointer"
            >
              <ShoppingBag className="w-4 h-4" />
            </button>
          </div>

          {/* Dedicated Modular Side Drawer */}
          {openPanel && (
            <div className="pointer-events-auto w-80 sm:w-[360px] max-h-[calc(100vh-145px)] flex flex-col rounded-2xl bg-[#0D1628]/96 border border-slate-700/85 shadow-2xl overflow-hidden text-xs">
              {/* Drawer Header */}
              <div className="flex items-center justify-between px-3.5 py-2.5 bg-[#0A1120] border-b border-slate-800 shrink-0">
                <div className="flex items-center gap-2 font-semibold text-white text-sm">
                  {openPanel === 'lines' && (
                    <>
                      <Route className="w-4 h-4 text-sky-400" />
                      <span>Линии и маршруты</span>
                    </>
                  )}
                  {openPanel === 'fleet' && (
                    <>
                      <Bus className="w-4 h-4 text-sky-400" />
                      <span>Ваш парк ({myBuses.length})</span>
                    </>
                  )}
                  {openPanel === 'finance' && (
                    <>
                      <Coins className="w-4 h-4 text-emerald-400" />
                      <span>Финансы и тарифы</span>
                    </>
                  )}
                  {openPanel === 'upgrades' && (
                    <>
                      <Award className="w-4 h-4 text-amber-400" />
                      <span>Цели и районы</span>
                    </>
                  )}
                  {openPanel === 'multiplayer' && (
                    <>
                      <Trophy className="w-4 h-4 text-emerald-400" />
                      <span>Рейтинг компаний</span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  {openPanel === 'fleet' && (
                    <button
                      onClick={() => setShopOpen(true)}
                      title="Купить новый транспорт в автосалоне"
                      aria-label="Автосалон"
                      className="flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer"
                    >
                      <ShoppingBag className="w-3.5 h-3.5" />
                      <Plus className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    onClick={() => setOpenPanel(null)}
                    className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                    title="Закрыть панель"
                    aria-label="Закрыть панель"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Drawer Scrollable Body */}
              <div className="p-3 overflow-y-auto space-y-3">
                {/* 1. LINES PANEL */}
                {openPanel === 'lines' && (
                  <>
                    {/* Quick Blueprint Launch Icons */}
                    <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-slate-900/80 border border-slate-800">
                      <span className="text-slate-300 flex items-center gap-1">
                        Новая линия
                        <InfoTip
                          align="left"
                          text="Запускает режим планирования: ставьте черновые остановки на карте без списания денег, смотрите спрос и прогноз пассажиропотока, а затем подтвердите постройку."
                        />
                      </span>
                      <div className="flex items-center gap-1">
                        {(['bus', 'trolleybus', 'tram'] as const).map((mode) => (
                          <button
                            key={mode}
                            onClick={() => actions.startBlueprintPlan(mode)}
                            title={`Спланировать маршрут: ${TRANSIT_MODE_LABELS[mode].name}`}
                            aria-label={`Спланировать ${TRANSIT_MODE_LABELS[mode].name}`}
                            className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-sky-500 hover:text-slate-950 text-sky-300 border border-slate-700 hover:border-sky-400 transition-colors cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <ModeGlyph mode={mode} className="w-4 h-4" />
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Own Line List */}
                    {myLines.length === 0 ? (
                      <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 text-slate-400 leading-relaxed">
                        У вашей компании пока нет маршрутов. Нажмите иконку транспорта выше, чтобы спланировать линию по карте спроса.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {myLines.map((line) => {
                          const active = selectedLine?.id === line.id;
                          const profit =
                            line.performance.todayRevenueCents - line.performance.todayCostCents;
                          return (
                            <button
                              key={line.id}
                              onClick={() => {
                                selectLine(line.id);
                                if (editingLineId && editingLineId !== line.id) {
                                  actions.openLineEditor(line.id, null);
                                }
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                                line.isBroken
                                  ? active
                                    ? 'bg-rose-950/60 border-rose-400 text-white'
                                    : 'bg-rose-950/35 border-rose-500/60 text-rose-100 hover:border-rose-400'
                                  : active
                                    ? 'bg-slate-800/95 border-sky-400/90 text-white'
                                    : 'bg-slate-900/75 border-slate-800 text-slate-300 hover:border-slate-600'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: line.color }}
                                />
                                <ModeGlyph mode={line.mode} className="w-4 h-4 text-slate-300 shrink-0" />
                                <div className="min-w-0">
                                  <div className="font-semibold text-white truncate flex items-center gap-1.5">
                                    <span>{line.code}</span>
                                    {line.isBroken && (
                                      <AlertTriangle
                                        className="w-3.5 h-3.5 text-rose-400 shrink-0"
                                        aria-label="Конфликт маршрута"
                                      />
                                    )}
                                    <span className="font-normal text-slate-400">
                                      · {line.stopIds.length} ост · {line.busCount} ТС
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-400 font-mono tabular-nums truncate">
                                    {line.isBroken ? (
                                      <span className="text-rose-300 font-sans">
                                        Остановлена: конфликт маршрута
                                      </span>
                                    ) : (
                                      <>
                                        Загр. {line.performance.avgOccupancyPct}% ·{' '}
                                        {line.performance.todayBoardings} пас/д
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <span
                                className={`font-mono tabular-nums font-semibold shrink-0 ${
                                  profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {fmtEuro(profit, true)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Competitor Lines (read-only) */}
                    {competitorLines.length > 0 && (
                      <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
                        <div className="text-[11px] font-medium text-slate-400">
                          Линии соперников ({competitorLines.length})
                        </div>
                        {competitorLines.map((line) => {
                          const active = selectedLine?.id === line.id;
                          return (
                            <button
                              key={line.id}
                              onClick={() => selectLine(line.id)}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-left transition-colors cursor-pointer ${
                                active
                                  ? 'bg-slate-800/90 border-amber-400/70 text-white'
                                  : 'bg-slate-900/50 border-slate-800/80 text-slate-300 hover:border-slate-600'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: line.ownerCompanyColor ?? line.color }}
                                />
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-200 truncate">
                                    {line.code}{' '}
                                    <span className="font-normal text-slate-400">
                                      · {line.ownerCompanyName ?? 'Соперник'}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                                    €{(line.fareCents / 100).toFixed(2)} · {line.busCount} ТС ·{' '}
                                    {line.performance.todayBoardings} пас/д
                                  </div>
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* TF3-Style Interactive Line Editor OR Selected Line Details */}
                    {editingLine ? (
                      <LineEditorPanel
                        line={editingLine}
                        stopsById={stopsById}
                        insertIndex={editInsertIndex}
                        demandOverlay={editDemandOverlay}
                        onArmInsert={actions.armLineInsertAt}
                        onSetStops={actions.setLineStops}
                        onToggleLoop={actions.toggleLineLoop}
                        onFocusStop={(x, y) => actions.focusPoint(x, y, 260)}
                        onClose={actions.closeLineEditor}
                      />
                    ) : (
                      selectedLine && (
                      <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-700/80 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-3 h-3 rounded-full shrink-0"
                              style={{ backgroundColor: selectedLine.color }}
                            />
                            <ModeGlyph mode={selectedLine.mode} className="w-4 h-4 text-sky-300 shrink-0" />
                            <span className="font-semibold text-white truncate">
                              {selectedLine.name}
                            </span>
                          </div>
                          <span className="font-mono tabular-nums text-slate-400 shrink-0">
                            {(selectedLine.totalLengthMeters / 1000).toFixed(2)} км
                          </span>
                        </div>

                        {selectedLine.isBroken && selectedLine.issues.length > 0 && (
                          <div className="p-2 rounded-lg bg-rose-950/70 border border-rose-500/70 space-y-1.5 text-[11px]">
                            <div className="flex items-center gap-1.5 text-rose-300 font-semibold">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              Линия приостановлена ({selectedLine.issues.length})
                            </div>
                            <div className="text-rose-200/90">{selectedLine.issues[0].message}</div>
                            <button
                              onClick={() => actions.openLineEditor(selectedLine.id, null)}
                              className="w-full py-1 rounded bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/60 text-rose-100 font-semibold cursor-pointer"
                            >
                              Исправить порядок станций
                            </button>
                          </div>
                        )}

                        {/* Stats Grid */}
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                            <div className="text-slate-400 flex items-center gap-1">
                              Загрузка
                              <InfoTip
                                align="left"
                                text="Средняя заполненность салонов на этой линии. Выше 85% — стоит добавить транспорт."
                              />
                            </div>
                            <div className="font-mono tabular-nums text-sm font-semibold text-sky-300">
                              {selectedLine.performance.avgOccupancyPct}%
                            </div>
                          </div>
                          <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                            <div className="text-slate-400 flex items-center gap-1">
                              Интервал
                              <InfoTip
                                align="right"
                                text="Среднее время ожидания между прибытиями машин на линии."
                              />
                            </div>
                            <div className="font-mono tabular-nums text-sm font-semibold text-white">
                              {selectedLine.performance.headwayMin > 0
                                ? `${
                                    selectedLine.performance.headwayMin < 10
                                      ? selectedLine.performance.headwayMin.toFixed(1)
                                      : Math.round(selectedLine.performance.headwayMin)
                                  } мин`
                                : '—'}
                            </div>
                          </div>
                          <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                            <div className="text-slate-400">Посадок сегодня</div>
                            <div className="font-mono tabular-nums text-sm font-semibold text-white">
                              {selectedLine.performance.todayBoardings}
                            </div>
                          </div>
                          <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                            <div className="text-slate-400">Прибыль сегодня</div>
                            <div
                              className={`font-mono tabular-nums text-sm font-semibold ${
                                selectedLine.performance.todayRevenueCents -
                                  selectedLine.performance.todayCostCents >=
                                0
                                  ? 'text-emerald-400'
                                  : 'text-rose-400'
                              }`}
                            >
                              {fmtEuro(
                                selectedLine.performance.todayRevenueCents -
                                  selectedLine.performance.todayCostCents,
                                true
                              )}
                            </div>
                          </div>
                        </div>

                        {!isSelectedLineMine && (
                          <div className="px-2.5 py-1.5 rounded-lg bg-slate-800/70 border border-slate-700/80 text-[11px] text-slate-300 flex items-center justify-between gap-2">
                            <span>
                              Оператор:{' '}
                              <strong className="text-white">
                                {selectedLine.ownerCompanyName ?? 'Соперник'}
                              </strong>
                            </span>
                            <span className="font-mono tabular-nums text-sky-300">
                              €{(selectedLine.fareCents / 100).toFixed(2)}
                            </span>
                          </div>
                        )}

                        {/* Ticket Price Control (own lines only) */}
                        {isSelectedLineMine && (
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/70">
                          <span className="text-slate-300 flex items-center gap-1">
                            Билет
                            <InfoTip
                              align="left"
                              text="Базовая справедливая цена €1.80 = 100% спроса. Дешевле — едет больше людей, дороже — пассажиры отказываются от поездок."
                            />
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() =>
                                actions.setLineFare(selectedLine.id, selectedLine.fareCents - 10)
                              }
                              disabled={selectedLine.fareCents <= MIN_FARE_CENTS}
                              className="w-6 h-6 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center cursor-pointer"
                              title="Дешевле (-€0.10)"
                              aria-label="Снизить цену билета"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="font-mono tabular-nums text-white font-semibold w-12 text-center">
                              €{(selectedLine.fareCents / 100).toFixed(2)}
                            </span>
                            <button
                              onClick={() =>
                                actions.setLineFare(selectedLine.id, selectedLine.fareCents + 10)
                              }
                              disabled={selectedLine.fareCents >= MAX_FARE_CENTS}
                              className="w-6 h-6 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center cursor-pointer"
                              title="Дороже (+€0.10)"
                              aria-label="Повысить цену билета"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                            <span
                              className={`text-[10px] font-mono tabular-nums pl-1.5 border-l border-slate-600 ${
                                computeFareDemandFactor(selectedLine.fareCents) >= 0.95
                                  ? 'text-emerald-400'
                                  : computeFareDemandFactor(selectedLine.fareCents) >= 0.55
                                    ? 'text-amber-300'
                                    : 'text-rose-400'
                              }`}
                              title="Отклик пассажиропотока на текущий тариф"
                            >
                              {Math.round(computeFareDemandFactor(selectedLine.fareCents) * 100)}%
                            </span>
                          </div>
                        </div>
                        )}

                        {/* Analytics & Map Load Row */}
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            onClick={() => actions.openLineStats(selectedLine.id)}
                            className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 hover:border-sky-400/70 text-sky-200 text-xs font-medium transition-colors cursor-pointer"
                            title="Подробная статистика линии: время между станциями, пас/ч, доступность города"
                          >
                            <BarChart3 className="w-3.5 h-3.5 text-sky-400" />
                            Статистика
                          </button>

                          <button
                            onClick={() => actions.setLineLoadMap(selectedLine.id)}
                            className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                              lineLoadMapLineId === selectedLine.id
                                ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-semibold'
                                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                            }`}
                            title="Показать пассажиропоток (пас/ч) по участкам этой линии на карте"
                          >
                            <Activity className="w-3.5 h-3.5" />
                            На карте (пас/ч)
                          </button>
                        </div>

                        {/* Own-line editing & deletion controls */}
                        {isSelectedLineMine && (
                          <>
                            <button
                              onClick={() => actions.openLineEditor(selectedLine.id, null)}
                              className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/60 text-sky-200 text-xs font-semibold transition-colors cursor-pointer"
                              title="Изменить порядок станций, вставить станцию в любое место и увидеть карту спроса с учётом пересадок"
                            >
                              <Pencil className="w-3.5 h-3.5 text-sky-400" />
                              Редактировать станции ({selectedLine.stopIds.length})
                            </button>

                            <div className="flex items-center justify-between gap-1.5 pt-0.5">
                              <div className="flex items-center gap-1.5">
                                <button
                                  onClick={() => actions.toggleLineLoop(selectedLine.id)}
                                  title={
                                    selectedLine.isLoop
                                      ? 'Кольцевой маршрут (включено)'
                                      : 'Сделать маршрут кольцевым'
                                  }
                                  aria-label="Кольцевой маршрут"
                                  className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                                    selectedLine.isLoop
                                      ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                                  }`}
                                >
                                  <Repeat className="w-4 h-4" />
                                </button>

                                <button
                                  onClick={() => actions.toggleHeadwayHold(selectedLine.id)}
                                  title={
                                    selectedLine.headwayHoldEnabled
                                      ? 'Выравнивание интервалов включено (машины не сбиваются в пачку)'
                                      : 'Включить выравнивание интервалов'
                                  }
                                  aria-label="Выравнивание интервалов"
                                  className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                                    selectedLine.headwayHoldEnabled
                                      ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                                  }`}
                                >
                                  <Clock className="w-4 h-4" />
                                </button>

                                <button
                                  onClick={() =>
                                    actions.openLineEditor(selectedLine.id, selectedLine.stopIds.length)
                                  }
                                  title="Добавить станцию в конец этой линии с картой спроса"
                                  aria-label="Добавить станцию"
                                  className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                                    tool === 'edit_line'
                                      ? 'bg-sky-500 text-slate-950 border-sky-400'
                                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                                  }`}
                                >
                                  <GitCommitHorizontal className="w-4 h-4" />
                                </button>

                                <button
                                  onClick={() => setShopOpen(true)}
                                  title="Купить транспорт на эту линию"
                                  aria-label="Купить транспорт"
                                  className="p-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                                >
                                  <ShoppingBag className="w-4 h-4" />
                                </button>
                              </div>

                              <button
                                onClick={() => actions.deleteLine(selectedLine.id)}
                                title="Удалить линию"
                                aria-label="Удалить линию"
                                className="p-2 rounded-lg bg-rose-950/70 hover:bg-rose-900 border border-rose-800/60 text-rose-300 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                      )
                    )}
                  </>
                )}

                {/* 2. FLEET PANEL (own vehicles) */}
                {openPanel === 'fleet' && (
                  <>
                    {myBuses.length === 0 ? (
                      <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 text-slate-400 leading-relaxed">
                        В вашем парке пока нет машин. Нажмите иконку автосалона сверху или на боковой панели, чтобы выпустить транспорт на линию.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {myBuses.map((b) => {
                          const isSel = selectedBusId === b.id;
                          const loadRatio = b.capacity > 0 ? Math.min(1, b.occupancy / b.capacity) : 0;
                          const netCents = b.todayRevenueCents - b.todayCostCents;
                          return (
                            <div
                              key={b.id}
                              onClick={() => actions.selectBus(b.id, true)}
                              className={`p-2.5 rounded-xl border transition-colors cursor-pointer ${
                                isSel
                                  ? 'bg-slate-800/95 border-sky-400 text-white'
                                  : 'bg-slate-900/75 border-slate-800 text-slate-200 hover:border-slate-600'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="w-2.5 h-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: b.lineColor }}
                                  />
                                  <ModeGlyph mode={b.mode} className="w-4 h-4 text-sky-300 shrink-0" />
                                  <span className="font-semibold text-white truncate">
                                    {BUS_MODELS[b.modelId].shortName}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px]">
                                    {b.lineCode}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span
                                    className={`font-mono tabular-nums text-[11px] font-semibold ${
                                      netCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                  >
                                    {fmtEuro(netCents, true)}
                                  </span>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      actions.sellBus(b.id);
                                    }}
                                    title="Продать транспорт (возврат 65%)"
                                    aria-label="Продать транспорт"
                                    className="p-1 rounded hover:bg-rose-950/80 text-slate-400 hover:text-rose-300 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              <div className="mt-2 flex items-center gap-2">
                                <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${
                                      loadRatio >= 0.85
                                        ? 'bg-rose-500'
                                        : loadRatio >= 0.45
                                          ? 'bg-amber-400'
                                          : 'bg-sky-400'
                                    }`}
                                    style={{ width: `${Math.round(loadRatio * 100)}%` }}
                                  />
                                </div>
                                <span className="font-mono tabular-nums text-[11px] text-slate-300 shrink-0">
                                  {b.occupancy}/{b.capacity}
                                </span>
                                <span className="text-[11px] text-slate-400 truncate max-w-[110px]">
                                  → {b.nextStopName}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}

                {/* 3. FINANCE PANEL */}
                {openPanel === 'finance' && (
                  <>
                    {/* Clear Itemized Daily Report */}
                    <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white flex items-center gap-1">
                          Отчёт за день {snapshot.day}
                          <InfoTip
                            align="left"
                            text="Все доходы и операционные расходы компании за текущие игровые сутки (без учёта разовой покупки машин и остановок)."
                          />
                        </span>
                        <span
                          className={`font-mono tabular-nums font-bold ${
                            todayNetCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtEuro(todayNetCents, true)}
                        </span>
                      </div>

                      <div className="space-y-1.5 pt-1 border-t border-slate-800/80 text-slate-300">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1">
                            Выручка с билетов ({snapshot.todayLedger.passengersCarried} пас.)
                            <InfoTip
                              align="left"
                              text="Деньги, которые пассажиры заплатили при посадке на ваши маршруты сегодня."
                            />
                          </span>
                          <span className="font-mono tabular-nums text-emerald-400">
                            {fmtEuroExact(snapshot.todayLedger.fareRevenueCents, true)}
                          </span>
                        </div>

                        {snapshot.todayLedger.eventBonusCents > 0 && (
                          <div className="flex items-center justify-between gap-2">
                            <span>Бонусы городских событий</span>
                            <span className="font-mono tabular-nums text-emerald-400">
                              {fmtEuroExact(snapshot.todayLedger.eventBonusCents, true)}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1">
                            Обслуживание транспорта
                            <InfoTip
                              align="left"
                              text="Ежедневный техосмотр, зарплата водителей и амортизация всего автопарка."
                            />
                          </span>
                          <span className="font-mono tabular-nums text-rose-300">
                            -{fmtEuroExact(snapshot.todayLedger.busUpkeepCents)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1">
                            Топливо / энергия
                            <InfoTip
                              align="left"
                              text="Расход дизеля или электричества пропорционально пройденным километрам."
                            />
                          </span>
                          <span className="font-mono tabular-nums text-rose-300">
                            -{fmtEuroExact(snapshot.todayLedger.busFuelCents)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1">
                            Содержание остановок
                            <InfoTip
                              align="left"
                              text="Уборка, освещение и обслуживание всех построенных остановок и станций."
                            />
                          </span>
                          <span className="font-mono tabular-nums text-rose-300">
                            -{fmtEuroExact(snapshot.todayLedger.stopUpkeepCents)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1">
                            Проценты по кредитам
                            <InfoTip
                              align="left"
                              text="Ежедневные проценты банку по активным займам."
                            />
                          </span>
                          <span className="font-mono tabular-nums text-rose-300">
                            -{fmtEuroExact(snapshot.todayLedger.loanInterestCents)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Global Ticket Tariff */}
                    <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white flex items-center gap-1">
                          Единый тариф билета
                          <InfoTip
                            align="left"
                            text="Устанавливает одинаковую цену на всех линиях сразу. Чем выше цена выше €1.80, тем меньше горожан готовы ехать."
                          />
                        </span>
                        <span className="font-mono tabular-nums text-sky-300 font-bold">
                          €{(globalFareDraft / 100).toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={MIN_FARE_CENTS}
                        max={MAX_FARE_CENTS}
                        step={10}
                        value={globalFareDraft}
                        onChange={(e) => setGlobalFareDraft(Number(e.target.value))}
                        className="w-full accent-sky-400 cursor-pointer"
                      />
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span
                          className={`font-mono tabular-nums ${
                            computeFareDemandFactor(globalFareDraft) >= 0.95
                              ? 'text-emerald-400'
                              : computeFareDemandFactor(globalFareDraft) >= 0.55
                                ? 'text-amber-300'
                                : 'text-rose-400'
                          }`}
                        >
                          Спрос: {Math.round(computeFareDemandFactor(globalFareDraft) * 100)}%
                        </span>
                        <button
                          onClick={() => actions.setAllFares(globalFareDraft)}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Применить
                        </button>
                      </div>
                    </div>

                    {/* Bank Loans */}
                    <div className="p-3 rounded-xl bg-slate-900/85 border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white flex items-center gap-1">
                          Кредиты ({snapshot.loans.length}/3)
                          <InfoTip
                            align="left"
                            text="Позволяют быстро закупить транспорт или открыть новый район. Платёж списывается каждый игровой день автоматически."
                          />
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(Object.keys(LOAN_OFFERS) as LoanTierId[]).map((tid) => {
                          const offer = LOAN_OFFERS[tid];
                          const locked = snapshot.starRating < offer.minStars;
                          return (
                            <button
                              key={tid}
                              disabled={locked || snapshot.loans.length >= 3}
                              onClick={() => actions.takeLoan(tid)}
                              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-left transition-colors cursor-pointer disabled:cursor-not-allowed"
                            >
                              <div className="font-semibold font-mono tabular-nums text-slate-100">
                                {fmtEuro(offer.principalCents)}
                              </div>
                              <div className="text-[11px] text-sky-400 mt-0.5">
                                {locked ? `${offer.minStars}★` : `${offer.termDays} дн.`}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {snapshot.loans.length > 0 && (
                        <div className="space-y-1 pt-1">
                          {snapshot.loans.map((loan) => (
                            <div
                              key={loan.id}
                              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-800/75"
                            >
                              <span className="text-slate-200 font-mono tabular-nums">
                                {fmtEuro(loan.remainingPrincipalCents)} ({loan.daysRemaining} дн.)
                              </span>
                              <button
                                onClick={() => actions.repayLoan(loan.id)}
                                className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                              >
                                Погасить
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* 4. GOALS & UPGRADES (DISTRICTS) PANEL */}
                {openPanel === 'upgrades' && (
                  <>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-white font-semibold">
                        <span className="flex items-center gap-1">
                          Цели компании ({snapshot.starRating}★ / 5★)
                          <InfoTip
                            align="left"
                            text="Выполнение целей повышает рейтинг компании в звёздах и открывает доступ к более вместительному транспорту и крупным кредитам."
                          />
                        </span>
                      </div>
                      {snapshot.milestones.map((m) => (
                        <div
                          key={m.id}
                          className={`flex items-center justify-between px-2.5 py-2 rounded-xl border ${
                            m.completed
                              ? 'bg-emerald-950/45 border-emerald-700/55 text-emerald-200'
                              : 'bg-slate-900/80 border-slate-800 text-slate-300'
                          }`}
                        >
                          <span className="font-medium truncate">{m.title}</span>
                          <span className="font-mono tabular-nums text-[11px] shrink-0 ml-2">
                            {m.progressText}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center gap-1 text-white font-semibold">
                        <span>Расширение города</span>
                        <InfoTip
                          align="left"
                          text="Открытие соседнего сектора загружает реальные улицы и здания OSM, добавляя новых пассажиров и точки притяжения."
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {snapshot.unlockableNeighbors.slice(0, 6).map((n) => {
                          const cx = (n.boundsMeters.minX + n.boundsMeters.maxX) * 0.5;
                          const cy = (n.boundsMeters.minY + n.boundsMeters.maxY) * 0.5;
                          const dirLabel =
                            Math.abs(cx) > Math.abs(cy)
                              ? cx > 0
                                ? 'Восток'
                                : 'Запад'
                              : cy > 0
                                ? 'Юг'
                                : 'Север';
                          const canAfford = snapshot.cashCents >= n.costCents;
                          return (
                            <div
                              key={n.tileKey}
                              className="p-2 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between gap-2"
                            >
                              <button
                                onClick={() => actions.focusPoint(cx, cy, 620)}
                                className="text-left hover:text-sky-300 cursor-pointer min-w-0"
                                title="Показать сектор на карте"
                              >
                                <div className="font-medium text-slate-200 truncate">{dirLabel}</div>
                                <div className="text-[11px] font-mono tabular-nums text-slate-400">
                                  {fmtEuro(n.costCents)}
                                </div>
                              </button>
                              <button
                                disabled={!canAfford}
                                onClick={() => actions.unlockTile(n.tileKey)}
                                title={
                                  canAfford
                                    ? `Открыть сектор за ${fmtEuro(n.costCents)}`
                                    : 'Недостаточно средств'
                                }
                                aria-label={`Открыть сектор ${dirLabel}`}
                                className="p-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 cursor-pointer disabled:cursor-not-allowed shrink-0"
                              >
                                <LockOpen className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {/* 5. MULTIPLAYER ROOM & COMPETITOR SCOREBOARD PANEL */}
                {openPanel === 'multiplayer' && (
                  <>
                    {multiplayer && (
                      <div className="p-3 rounded-xl bg-slate-900/90 border border-emerald-500/40 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                multiplayer.connectionStatus === 'connected'
                                  ? 'bg-emerald-400'
                                  : multiplayer.connectionStatus === 'reconnecting'
                                    ? 'bg-amber-400 animate-pulse'
                                    : 'bg-rose-500'
                              }`}
                            />
                            <span className="font-semibold text-white">
                              Комната{' '}
                              <span className="font-mono text-emerald-300">
                                {multiplayer.roomCode}
                              </span>
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                            {onlineCount} онлайн
                          </span>
                        </div>

                        <button
                          onClick={actions.copyInviteLink}
                          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          Скопировать ссылку-приглашение
                        </button>

                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          Отправьте ссылку друзьям — они откроют этот же город прямо в браузере.
                          Пассажиры выбирают более быстрые и выгодные линии и умеют пересаживаться
                          между сетями игроков.
                        </p>
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="text-white font-semibold">
                        Компании в городе ({snapshot.competitors.length})
                      </div>
                      {snapshot.competitors.map((comp, idx) => {
                        const isMe = comp.id === snapshot.companyId;
                        const playerMeta = multiplayer?.players.find(
                          (p) => p.companyId === comp.id
                        );
                        return (
                          <div
                            key={comp.id}
                            className={`p-2.5 rounded-xl border space-y-1.5 ${
                              isMe
                                ? 'bg-slate-800/90 border-sky-400/75'
                                : 'bg-slate-900/80 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono text-slate-400 text-[11px] w-4">
                                  #{idx + 1}
                                </span>
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: comp.color }}
                                />
                                <span className="font-semibold text-white truncate">
                                  {comp.name}
                                </span>
                                {isMe && (
                                  <span className="text-[10px] text-sky-300 font-medium">
                                    (Вы)
                                  </span>
                                )}
                                {playerMeta?.isHost && (
                                  <span className="text-[10px] text-amber-300">Хост</span>
                                )}
                              </div>
                              {playerMeta && (
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    playerMeta.online ? 'bg-emerald-400' : 'bg-slate-600'
                                  }`}
                                  title={playerMeta.online ? 'В сети' : 'Офлайн'}
                                />
                              )}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-300">
                              <span>{comp.totalPassengersCarried} пас.</span>
                              <span>{fmtEuro(comp.cashCents)}</span>
                              <span
                                className={
                                  comp.operatingSurplusCents >= 0
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                                }
                              >
                                {fmtEuro(comp.operatingSurplusCents, true)}/д
                              </span>
                            </div>

                            <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
                              <span>
                                {comp.lineCount} лин · {comp.busCount} ТС · {comp.stopCount} ост
                              </span>
                              <span>
                                {comp.satisfaction}% · {comp.starRating}★
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* BOTTOM-RIGHT COMPACT CAMERA CONTROLS */}
        <div className="pointer-events-auto absolute right-3 bottom-3 flex flex-col gap-1 p-1 rounded-xl bg-[#0D1628]/95 border border-slate-700/80 shadow-xl">
          <button
            onClick={actions.zoomIn}
            title="Приблизить"
            aria-label="Приблизить"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            onClick={actions.zoomOut}
            title="Отдалить"
            aria-label="Отдалить"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            onClick={actions.resetCamera}
            title="Сбросить камеру в центр"
            aria-label="Центрировать камеру"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* BOTTOM-CENTER CONTEXTUAL AREA (Toasts, Hover Hint, Blueprint Planner OR Vehicle Inspector OR Stop Inspector) */}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 max-w-[calc(100vw-140px)]">
          {hoverHint && (
            <div className="px-3 py-1 rounded-lg bg-[#0D1628]/95 border border-sky-500/50 text-xs text-sky-200 shadow-md whitespace-nowrap">
              {hoverHint}
            </div>
          )}

          {toasts.length > 0 && (
            <div className="flex flex-col gap-1 items-center">
              {toasts.map((t) => (
                <div
                  key={t.id}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border shadow-md ${
                    t.tone === 'warn'
                      ? 'bg-rose-950/95 border-rose-500/70 text-rose-100'
                      : t.tone === 'success'
                        ? 'bg-emerald-950/95 border-emerald-500/70 text-emerald-100'
                        : 'bg-[#0D1628]/95 border-sky-500/60 text-sky-100'
                  }`}
                >
                  {t.text}
                </div>
              ))}
            </div>
          )}

          {/* 1. INTERACTIVE BLUEPRINT LINE PLANNING BAR */}
          {plan.active && (
            <div className="pointer-events-auto flex flex-col items-center gap-1.5">
              {/* Compact demand-heatmap legend during planning */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 rounded-lg bg-[#0D1628]/95 border border-slate-700/80 text-[11px] text-slate-300 shadow-lg">
                {plan.stops.length === 0 ? (
                  <span>
                    <strong className="text-rose-300">Потенциал улиц:</strong> кликните на ровный участок дороги для старта линии · повторный клик по точке = <strong className="text-emerald-300">⇄ в обе стороны</strong>
                  </span>
                ) : (
                  <>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                      Охвачено планом
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-500 -ml-1" />
                      Куда хотят ехать пассажиры
                    </span>
                    <span className="text-emerald-300">
                      · Повторный клик по точке = <strong>⇄ туда/обратно</strong>
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-[#0D1628]/96 border border-emerald-500/60 text-xs shadow-2xl">
                {/* Icon-only Mode Switch */}
                <div className="flex items-center gap-1 p-0.5 rounded-xl bg-slate-900 border border-slate-700/80">
                  {(['bus', 'trolleybus', 'tram'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => actions.setPlanMode(mode)}
                      title={TRANSIT_MODE_LABELS[mode].name}
                      aria-label={TRANSIT_MODE_LABELS[mode].name}
                      className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                        plan.mode === mode
                          ? mode === 'tram'
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <ModeGlyph mode={mode} className="w-4 h-4" />
                    </button>
                  ))}
                </div>

                {/* Live Forecast Summary */}
                <div className="flex items-center gap-3">
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase tracking-wide">План</div>
                    <div className="font-mono tabular-nums font-semibold text-white">
                      {plan.stops.length} ост
                      {plan.forecast && plan.forecast.totalLengthMeters > 0
                        ? ` · ${(plan.forecast.totalLengthMeters / 1000).toFixed(2)} км`
                        : ''}
                    </div>
                  </div>

                  <div className="h-6 w-px bg-slate-700/80" />

                  <div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                      Прогноз потока
                      <InfoTip text="Суммарный прогноз поездок между спланированными остановками без дублирования пассажиров из пересекающихся зон. На каждом участке на карте указан его личный поток." />
                    </div>
                    <div className="font-mono tabular-nums font-semibold text-sky-300">
                      {plan.forecast && plan.stops.length >= 2
                        ? `~${plan.forecast.totalEstimatedDailyRiders} пас/д`
                        : '—'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] text-slate-400">Ожидаемая выручка</div>
                    <div className="font-mono tabular-nums font-semibold text-emerald-400">
                      {plan.forecast && plan.stops.length >= 2
                        ? `~${fmtEuro(plan.forecast.estimatedDailyRevenueCents)}/д`
                        : '—'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                      Постройка
                      <InfoTip text="Стоимость новых остановок и трамвайных рельсов. Существующие совместимые остановки подключаются бесплатно (€0)." />
                    </div>
                    <div
                      className={`font-mono tabular-nums font-semibold ${
                        canAffordPlan ? 'text-white' : 'text-rose-400'
                      }`}
                    >
                      {plan.forecast ? fmtEuro(plan.forecast.totalBuildCostCents) : '€0'}
                    </div>
                  </div>
                </div>

                {/* Action Icons */}
                <div className="flex items-center gap-1.5 pl-1 border-l border-slate-700/80">
                  <button
                    onClick={actions.togglePlanLoop}
                    title={plan.isLoop ? 'Кольцевой маршрут (включено)' : 'Замкнуть маршрут в кольцо'}
                    aria-label="Замкнуть в кольцо"
                    className={`p-2 rounded-xl border transition-colors cursor-pointer ${
                      plan.isLoop
                        ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <Repeat className="w-4 h-4" />
                  </button>

                  <button
                    onClick={actions.undoPlanStop}
                    disabled={plan.stops.length === 0}
                    title="Отменить последнюю станцию"
                    aria-label="Отменить станцию"
                    className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Undo2 className="w-4 h-4" />
                  </button>

                  <button
                    onClick={() => void actions.confirmBlueprintPlan()}
                    disabled={plan.stops.length < 2 || !canAffordPlan}
                    title={
                      plan.stops.length < 2
                        ? 'Поставьте минимум 2 остановки'
                        : !canAffordPlan
                          ? 'Недостаточно средств'
                          : 'Построить станции и создать линию'
                    }
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Check className="w-4 h-4" />
                    <span className="font-mono tabular-nums">
                      {plan.forecast ? fmtEuro(plan.forecast.totalBuildCostCents) : '€0'}
                    </span>
                  </button>

                  <button
                    onClick={actions.cancelBlueprintPlan}
                    title="Отменить планирование (Esc)"
                    aria-label="Отменить планирование"
                    className="p-2 rounded-xl bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-600 text-slate-300 hover:text-rose-300 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 2. BOTTOM VEHICLE INSPECTOR + CAMERA FOLLOW BAR */}
          {!plan.active && selectedBus && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#0D1628]/96 border border-sky-500/60 text-xs shadow-2xl">
              {/* Identity */}
              <div className="flex items-center gap-2">
                <div
                  className="w-8 h-8 rounded-xl flex items-center justify-center border border-slate-700"
                  style={{ backgroundColor: `${selectedBus.lineColor}26`, color: selectedBus.lineColor }}
                >
                  <ModeGlyph mode={selectedBus.mode} className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5 font-semibold text-white">
                    <span>{BUS_MODELS[selectedBus.modelId].shortName}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono text-slate-950 font-bold"
                      style={{ backgroundColor: selectedBus.lineColor }}
                    >
                      {selectedBus.lineCode}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {selectedBus.holdingForHeadway
                      ? 'Выдержка интервала'
                      : selectedBus.dwelling
                        ? 'Посадка / высадка'
                        : `${selectedBus.speedKmh} км/ч`}{' '}
                    · → <span className="text-slate-200">{selectedBus.nextStopName}</span>
                  </div>
                </div>
              </div>

              <div className="h-7 w-px bg-slate-700/80 hidden sm:block" />

              {/* Occupancy Bar */}
              <div className="min-w-[105px]">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-slate-400">Салон</span>
                  <span className="font-mono tabular-nums font-semibold text-white">
                    {selectedBus.occupancy}/{selectedBus.capacity}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      selectedBus.occupancy / Math.max(1, selectedBus.capacity) >= 0.85
                        ? 'bg-rose-500'
                        : selectedBus.occupancy / Math.max(1, selectedBus.capacity) >= 0.45
                          ? 'bg-amber-400'
                          : 'bg-sky-400'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((selectedBus.occupancy / Math.max(1, selectedBus.capacity)) * 100)
                      )}%`,
                    }}
                  />
                </div>
              </div>

              {/* Today's Vehicle Performance */}
              <div className="flex items-center gap-3">
                <div>
                  <div className="text-[10px] text-slate-400">Перевёз сегодня</div>
                  <div className="font-mono tabular-nums font-semibold text-white">
                    {selectedBus.todayBoardings} пас.
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 flex items-center gap-1">
                    Прибыль сегодня
                    <InfoTip text="Выручка с билетов конкретно этой машины за сегодня минус её обслуживание и расход топлива/энергии." />
                  </div>
                  <div
                    className={`font-mono tabular-nums font-semibold ${
                      selectedBus.todayRevenueCents - selectedBus.todayCostCents >= 0
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    {fmtEuroExact(selectedBus.todayRevenueCents - selectedBus.todayCostCents, true)}
                  </div>
                </div>
              </div>

              {/* Reassign Line Select (own vehicles only) */}
              {isSelectedBusMine && myLines.filter((l) => l.mode === selectedBus.mode).length > 1 && (
                <select
                  value={selectedBus.lineId}
                  onChange={(e) => actions.assignBus(selectedBus.id, e.target.value)}
                  title="Перевести транспорт на другую линию"
                  className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 text-xs cursor-pointer focus:outline-none focus:border-sky-400"
                >
                  {myLines
                    .filter((l) => l.mode === selectedBus.mode)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        Линия {l.code}
                      </option>
                    ))}
                </select>
              )}

              {/* Actions: Follow Camera, Sell (own only), Close */}
              <div className="flex items-center gap-1.5 pl-1 border-l border-slate-700/80">
                <button
                  onClick={actions.toggleFollowBus}
                  title={
                    followBus
                      ? 'Камера следует за транспортом (нажмите, чтобы открепить)'
                      : 'Следовать камерой за транспортом'
                  }
                  aria-label="Следовать камерой"
                  className={`p-2 rounded-xl border transition-colors cursor-pointer ${
                    followBus
                      ? 'bg-sky-500 text-slate-950 border-sky-400'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <Crosshair className="w-4 h-4" />
                </button>

                {isSelectedBusMine && (
                  <button
                    onClick={() => actions.sellBus(selectedBus.id)}
                    title="Продать транспорт (возврат 65%)"
                    aria-label="Продать транспорт"
                    className="p-2 rounded-xl bg-rose-950/75 hover:bg-rose-900 border border-rose-800/70 text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}

                <button
                  onClick={() => actions.selectBus(null, false)}
                  title="Закрыть (Esc)"
                  aria-label="Закрыть панель транспорта"
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* 2.5. ARMED LINE STATION INSERTION HINT BAR */}
          {!plan.active && editingLine && editInsertIndex !== null && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-3 px-4 py-2 rounded-2xl bg-[#0D1628]/96 border border-sky-400/80 text-xs shadow-2xl">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: editingLine.color }}
              />
              <span className="font-semibold text-white">
                Вставка в {editingLine.code} на позицию #{editInsertIndex + 1}
              </span>
              <span className="text-slate-300">
                Кликните существующую остановку или любую дорогу · зелёный = охват, голубой = пересадки, оранжевый = спрос
              </span>
              <button
                onClick={() => actions.armLineInsertAt(null)}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                Отмена (Esc)
              </button>
            </div>
          )}

          {/* 3. COMPACT SELECTED STOP INSPECTOR */}
          {!plan.active && !selectedBus && selectedStop && editInsertIndex === null && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-3 px-4 py-2 rounded-2xl bg-[#0D1628]/96 border border-slate-700 text-xs shadow-2xl">
              <span
                className={`p-1.5 rounded-lg border ${
                  selectedStop.stopKind === 'tram'
                    ? 'bg-amber-500/20 border-amber-400/70 text-amber-300'
                    : 'bg-sky-500/20 border-sky-400/70 text-sky-300'
                }`}
                title={STOP_KIND_LABELS[selectedStop.stopKind].name}
              >
                <ModeGlyph
                  mode={selectedStop.stopKind === 'tram' ? 'tram' : 'bus'}
                  className="w-4 h-4"
                />
              </span>
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-white text-sm">{selectedStop.name}</span>
                {selectedStop.pairedStopId && (
                  <button
                    onClick={() => selectStop(selectedStop.pairedStopId!)}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/50 text-emerald-300 text-[10px] font-semibold cursor-pointer"
                    title="Переключиться на парную остановку напротив"
                  >
                    <ArrowLeftRight className="w-3 h-3" />
                  </button>
                )}
              </div>
              <span className="text-slate-400 flex items-center gap-1">
                Очередь
                <strong
                  className={`font-mono tabular-nums ${
                    selectedStop.waitingCount > 35 ? 'text-rose-400' : 'text-sky-300'
                  }`}
                >
                  {selectedStop.waitingCount}/{selectedStop.capacity}
                </strong>
                <InfoTip text="Дуги на карте от выбранной остановки показывают основные направления, куда хотят добраться пассажиры из этого квартала." />
              </span>
              <span className="text-slate-400 hidden sm:inline font-mono tabular-nums">
                <span className="text-emerald-400">↑{selectedStop.todayBoardings}</span>
                {' / '}
                <span className="text-amber-300">↓{selectedStop.todayAlightings}</span>
              </span>
              <span
                className="text-slate-400 hidden lg:inline font-mono tabular-nums"
                title="Оценка числа жителей, рабочих мест и точек OSM в радиусе 280 м"
              >
                ~{selectedStop.estimatedResidents} жит. · ~{selectedStop.estimatedJobs} раб. ·{' '}
                {selectedStop.poiCount} POI
              </span>
              <span className="text-slate-400 hidden md:inline">
                Линии:{' '}
                <strong className="text-slate-200">
                  {selectedStop.servedLineCodes.length > 0
                    ? selectedStop.servedLineCodes.join(', ')
                    : 'нет'}
                </strong>
              </span>
              <button
                onClick={() => actions.openStopStats(selectedStop.id)}
                title="Подробная статистика остановки"
                aria-label="Статистика остановки"
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 hover:border-sky-400/70 text-sky-200 font-medium cursor-pointer"
              >
                <BarChart3 className="w-3.5 h-3.5 text-sky-400" />
                Статистика
              </button>
              {!isSelectedStopMine && selectedStop.ownerCompanyName && (
                <span className="text-[11px] text-slate-400">
                  · {selectedStop.ownerCompanyName}
                </span>
              )}
              {isSelectedStopMine && (
                <button
                  onClick={() => actions.removeStop(selectedStop.id)}
                  title="Снести остановку"
                  aria-label="Снести остановку"
                  className="p-1.5 rounded-lg bg-rose-950/75 hover:bg-rose-900 border border-rose-800/60 text-rose-300 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => selectStop(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                aria-label="Закрыть"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      <VehicleShopModal
        open={shopOpen}
        onClose={() => setShopOpen(false)}
        cashCents={snapshot.cashCents}
        starRating={snapshot.starRating}
        lines={myLines}
        selectedLineId={isSelectedLineMine && selectedLine ? selectedLine.id : myLines[0]?.id ?? null}
        onSelectLine={(id) => selectLine(id)}
        onCreateLine={async (mode) => {
          actions.startBlueprintPlan(mode);
        }}
        onBuyVehicle={actions.buyBus}
      />
    </>
  );
};
