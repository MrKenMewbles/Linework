import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Award,
  Bus,
  Coins,
  Compass,
  Copy,
  Download,
  Flame,
  GitCommitHorizontal,
  GitFork,
  HelpCircle,
  Home,
  Layers,
  Minus,
  MoreHorizontal,
  MousePointer2,
  Pause,
  Plus,
  Radio,
  RefreshCw,
  Route,
  Save,
  ShoppingBag,
  Smile,
  Star,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Waypoints,
  X,
} from 'lucide-react';
import {
  DEFAULT_FARE_CENTS,
  STOP_BUILD_COST_CENTS,
  TRAM_STOP_BUILD_COST_CENTS,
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
import { fmtEuro } from '../utils/format';
import { InfoTip, ModeGlyph } from './InfoTip';
import { VehicleShopModal } from './VehicleShopModal';
import { LinesPanel } from './hud/LinesPanel';
import { FleetPanel } from './hud/FleetPanel';
import { FinancePanel } from './hud/FinancePanel';
import { UpgradesPanel } from './hud/UpgradesPanel';
import { MultiplayerPanel } from './hud/MultiplayerPanel';
import { BottomContextBar } from './hud/BottomContextBar';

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
    ? snapshot.lines.find((l) => l.id === editingLineId && l.companyId === snapshot.companyId) ??
      null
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
  const canAffordPlan = plan.forecast
    ? snapshot.cashCents >= plan.forecast.totalBuildCostCents
    : true;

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

            {/* Right: Multiplayer Room Strip, Clock, Speed, Analytical Maps, Tutorial, Menu */}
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
                  Д{snapshot.day} ·{' '}
                  <strong className="text-white">{snapshot.timeOfDayLabel}</strong>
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
                      <span className="text-[11px] text-slate-400">
                        {muted ? 'Выкл' : 'Вкл'}
                      </span>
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

          {/* Active Line Load Map Legend Strip */}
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

          {/* Active Analytical Overlay Legend Strip */}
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

          {/* Dismissible Corner Event Strip */}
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
                      Точка <strong className="text-emerald-400">A</strong>:{' '}
                      {debugProbe.startLabel} — кликните точку{' '}
                      <strong className="text-rose-400">B</strong>
                    </span>
                  ) : (
                    <>
                      <span className="font-semibold text-white">
                        {debugProbe.startLabel} → {debugProbe.goalLabel}
                      </span>
                      <span className="text-cyan-300 font-mono tabular-nums font-semibold">
                        A*:{' '}
                        {debugProbe.directedMeters !== null
                          ? `${debugProbe.directedMeters} м`
                          : 'НЕТ ПУТИ'}
                      </span>
                      <span className="text-fuchsia-300 font-mono tabular-nums">
                        Без одностор.:{' '}
                        {debugProbe.undirectedMeters !== null
                          ? `${debugProbe.undirectedMeters} м`
                          : '—'}
                      </span>
                      {debugProbe.usedFallback ? (
                        <span className="text-rose-400 font-semibold">Fallback против шерсти</span>
                      ) : debugProbe.onewayDetourMeters > 25 ? (
                        <span className="text-amber-300">
                          Объезд +{debugProbe.onewayDetourMeters} м
                        </span>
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
          <div className="pointer-events-auto flex flex-col items-center gap-1 p-1.5 rounded-2xl bg-[#0D1628]/95 border border-slate-700/80 shadow-2xl">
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

              <div className="p-3 overflow-y-auto space-y-3">
                {openPanel === 'lines' && (
                  <LinesPanel
                    myLines={myLines}
                    competitorLines={competitorLines}
                    selectedLine={selectedLine}
                    isSelectedLineMine={isSelectedLineMine}
                    editingLine={editingLine}
                    editingLineId={editingLineId}
                    editInsertIndex={editInsertIndex}
                    editDemandOverlay={editDemandOverlay}
                    stopsById={stopsById}
                    lineLoadMapLineId={lineLoadMapLineId}
                    tool={tool}
                    selectLine={selectLine}
                    onStartBlueprintPlan={actions.startBlueprintPlan}
                    onOpenLineEditor={actions.openLineEditor}
                    onCloseLineEditor={actions.closeLineEditor}
                    onArmLineInsertAt={actions.armLineInsertAt}
                    onSetLineStops={actions.setLineStops}
                    onToggleLineLoop={actions.toggleLineLoop}
                    onFocusPoint={actions.focusPoint}
                    onSetLineFare={actions.setLineFare}
                    onOpenLineStats={actions.openLineStats}
                    onSetLineLoadMap={actions.setLineLoadMap}
                    onToggleHeadwayHold={actions.toggleHeadwayHold}
                    onDeleteLine={actions.deleteLine}
                    onOpenShop={() => setShopOpen(true)}
                  />
                )}

                {openPanel === 'fleet' && (
                  <FleetPanel
                    myBuses={myBuses}
                    selectedBusId={selectedBusId}
                    onSelectBus={actions.selectBus}
                    onSellBus={actions.sellBus}
                  />
                )}

                {openPanel === 'finance' && (
                  <FinancePanel
                    snapshot={snapshot}
                    globalFareDraft={globalFareDraft}
                    setGlobalFareDraft={setGlobalFareDraft}
                    onSetAllFares={actions.setAllFares}
                    onTakeLoan={actions.takeLoan}
                    onRepayLoan={actions.repayLoan}
                  />
                )}

                {openPanel === 'upgrades' && (
                  <UpgradesPanel
                    snapshot={snapshot}
                    onFocusPoint={actions.focusPoint}
                    onUnlockTile={actions.unlockTile}
                  />
                )}

                {openPanel === 'multiplayer' && (
                  <MultiplayerPanel
                    snapshot={snapshot}
                    multiplayer={multiplayer}
                    onlineCount={onlineCount}
                    onCopyInviteLink={actions.copyInviteLink}
                  />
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

        <BottomContextBar
          hoverHint={hoverHint}
          toasts={toasts}
          plan={plan}
          canAffordPlan={canAffordPlan}
          selectedBus={selectedBus}
          isSelectedBusMine={isSelectedBusMine}
          followBus={followBus}
          myLines={myLines}
          editingLine={editingLine}
          editInsertIndex={editInsertIndex}
          selectedStop={selectedStop}
          isSelectedStopMine={isSelectedStopMine}
          selectStop={selectStop}
          onSetPlanMode={actions.setPlanMode}
          onTogglePlanLoop={actions.togglePlanLoop}
          onUndoPlanStop={actions.undoPlanStop}
          onConfirmBlueprintPlan={actions.confirmBlueprintPlan}
          onCancelBlueprintPlan={actions.cancelBlueprintPlan}
          onAssignBus={actions.assignBus}
          onToggleFollowBus={actions.toggleFollowBus}
          onSellBus={actions.sellBus}
          onSelectBus={actions.selectBus}
          onArmLineInsertAt={actions.armLineInsertAt}
          onOpenStopStats={actions.openStopStats}
          onRemoveStop={actions.removeStop}
        />
      </div>

      <VehicleShopModal
        open={shopOpen}
        onClose={() => setShopOpen(false)}
        cashCents={snapshot.cashCents}
        starRating={snapshot.starRating}
        lines={myLines}
        selectedLineId={
          isSelectedLineMine && selectedLine ? selectedLine.id : myLines[0]?.id ?? null
        }
        onSelectLine={(id) => selectLine(id)}
        onCreateLine={async (mode) => {
          actions.startBlueprintPlan(mode);
        }}
        onBuyVehicle={actions.buyBus}
      />
    </>
  );
};
