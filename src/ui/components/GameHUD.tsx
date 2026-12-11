import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Award,
  BookOpen,
  Building2,
  Bus,
  Car,
  Check,
  ClipboardCheck,
  Coins,
  Compass,
  Copy,
  Download,
  Flame,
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
  RotateCcw,
  RotateCw,
  Route,
  Save,
  Search,
  Settings,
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
  DEPOT_CONFIG,
  TIME_CONFIG,
  getDifficultyPreset,
  scaleCapexCents,
  type BusModelId,
  type DepotCandidateEval,
  type GameHudSnapshot,
  type LineEditDemandOverlay,
  type LoanTierId,
  type MapSearchResult,
  type OverlayMapMode,
  type SimSpeed,
  type StopHudInfo,
  type TileKey,
  type TransitMode,
  type DepotUpgradeKind,
  type LineFleetSchedule,
} from '../../core';
import type { MultiplayerSessionInfo } from '../../net/protocol';
import type { DebugProbeSummary, InteractionTool } from '../../scene';
import type { BlueprintPlanState, ToastNotice } from '../hooks/useGameController';
import { fmtEuro } from '../utils/format';
import { InfoTip } from './InfoTip';
import { VehicleShopModal } from './VehicleShopModal';
import { LinesPanel } from './hud/LinesPanel';
import { FleetPanel } from './hud/FleetPanel';
import { DepotSection } from './hud/DepotSection';
import { FinancePanel } from './hud/FinancePanel';
import { ContractsPanel } from './hud/ContractsPanel';
import { MultiplayerPanel } from './hud/MultiplayerPanel';
import { BottomContextBar } from './hud/BottomContextBar';
import { MobileBottomSheet } from './hud/MobileBottomSheet';
import { MapSearchBar } from './hud/MapSearchBar';
import { ColorPickerField } from './ColorPickerField';

type SidePanelId = 'lines' | 'fleet' | 'finance' | 'contracts' | 'multiplayer' | 'city';
type MobileCityTab = 'contracts' | 'finance' | 'layers' | 'multiplayer';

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
  cabinView: boolean;
  cabinHudHidden: boolean;
  plan: BlueprintPlanState;
  editingLineId: string | null;
  editInsertIndex: number | null;
  editDemandOverlay: LineEditDemandOverlay | null;
  overlayMode: OverlayMapMode;
  setOverlayMode: (mode: OverlayMapMode) => void;
  desireArcsVisible: boolean;
  toggleDesireArcs: () => void;
  hiddenLineIds: string[];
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
  globalFareDraft: number;
  vehicleShopOpen: boolean;
  pendingDepotCandidate: DepotCandidateEval | null;
  onOpenSettings: () => void;
  onOpenArchitecture: () => void;
  onOpenTutorial: () => void;
  onOpenGuidebook: () => void;
  actions: {
    setSpeed: (s: SimSpeed) => void;
    startBlueprintPlan: (mode?: TransitMode) => void;
    setPlanMode: (mode: TransitMode) => void;
    setPlanColor: (color: string) => void;
    togglePlanLoop: () => void;
    undoPlanStop: () => void;
    redoPlanStop: () => void;
    cancelBlueprintPlan: () => void;
    confirmBlueprintPlan: () => Promise<string | null | void>;
    toggleLineLoop: (lineId: string) => void;
    setLineFare: (lineId: string, fareCents: number) => void;
    setLineColor: (lineId: string, color: string) => void;
    setCompanyColor: (color: string) => void;
    setAllFares: (fareCents: number) => void;
    setGlobalFareDraft: (fareCents: number) => void;
    toggleHeadwayHold: (lineId: string) => void;
    buildBusLane: (lineId: string) => void;
    claimCrisisGrant: () => void;
    deleteLine: (lineId: string) => void;
    removeStop: (stopId: string) => void;
    buyBus: (modelId: BusModelId, lineId: string) => void;
    assignBus: (busId: string, lineId: string) => void;
    setBusDepotState: (busId: string, parked: boolean) => void;
    setHideCompetitorAnalytics: (hidden: boolean) => void;
    sellBus: (busId: string) => void;
    selectBus: (busId: string | null, follow?: boolean) => void;
    toggleFollowBus: () => void;
    toggleCabinView: () => void;
    toggleCabinHud: () => void;
    unlockTile: (tileKey: TileKey) => void;
    takeLoan: (tierId: LoanTierId) => void;
    repayLoan: (loanId: string) => void;
    zoomIn: () => void;
    zoomOut: () => void;
    resetCamera: () => void;
    rotateCameraBy: (deltaRad: number) => void;
    focusPoint: (x: number, y: number, dist?: number) => void;
    searchMap: (query: string) => MapSearchResult[];
    focusSearchResult: (result: MapSearchResult) => void;
    returnToMenu: () => void;
    copyInviteLink: () => void;
    saveGame: (download?: boolean) => void;
    openLineStats: (lineId: string | null) => void;
    openStopStats: (stopId: string | null) => void;
    openFinanceModal: () => void;
    openModeSplit: (lineId?: string | null) => void;
    openVehicleShop: (lineId?: string) => void;
    closeVehicleShop: () => void;
    setLineLoadMap: (lineId: string | null) => void;
    openLineEditor: (lineId: string, initialInsertIndex?: number | null) => void;
    closeLineEditor: () => void;
    armLineInsertAt: (index: number | null) => void;
    setLineStops: (lineId: string, stopIds: string[], isLoop?: boolean) => void;
    toggleLineVisibility: (lineId: string) => void;
    setLinesVisibility: (lineIds: string[], visible: boolean) => void;
    setLineSchedule: (lineId: string, schedule: LineFleetSchedule) => void;
    confirmPendingDepot: () => void;
    cancelPendingDepot: () => void;
    upgradeDepot: (depotId: string, upgrade: DepotUpgradeKind) => void;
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
  traffic: {
    label: 'Пробки и выделенки',
    tip: 'Живая загруженность магистралей в зависимости от времени суток. Трамваи не стоят в пробках, а выделенные полосы срезают задержки автобусов и троллейбусов на 80%.',
    legend: [
      { color: 'bg-cyan-400', text: 'Выделенная полоса' },
      { color: 'bg-emerald-500', text: 'Свободно' },
      { color: 'bg-amber-400', text: 'Плотно' },
      { color: 'bg-rose-500', text: 'Пробки' },
    ],
  },
  accessibility: {
    label: 'Охват сети',
    tip: 'Сетевой потенциал (0–100%) каждого района с учётом пересадок — напрямую влияет на генерацию пассажиров и не падает при открытии новых тайлов.',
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
  cabinView,
  cabinHudHidden,
  plan,
  editingLineId,
  editInsertIndex,
  editDemandOverlay,
  overlayMode,
  setOverlayMode,
  desireArcsVisible,
  toggleDesireArcs,
  hiddenLineIds,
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
  globalFareDraft,
  vehicleShopOpen,
  pendingDepotCandidate,
  onOpenSettings,
  onOpenArchitecture,
  onOpenTutorial,
  onOpenGuidebook,
  actions,
}) => {
  const [openPanel, setOpenPanel] = useState<SidePanelId | null>(null);
  const [mobileCityTab, setMobileCityTab] = useState<MobileCityTab>('contracts');
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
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
      if (plan.active && (e.ctrlKey || e.metaKey)) {
        if (e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) {
            actions.redoPlanStop();
          } else {
            actions.undoPlanStop();
          }
          return;
        }
        if (e.code === 'KeyY') {
          e.preventDefault();
          actions.redoPlanStop();
          return;
        }
      }
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setMenuOpen(false);
        setSearchOpen(true);
        return;
      }
      if (e.code === 'KeyG') {
        toggleDebugGraph();
      } else if (e.code === 'KeyC' && selectedBusId && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        actions.toggleCabinView();
      } else if (e.code === 'KeyH' && cabinView && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        actions.toggleCabinHud();
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (!multiplayer || multiplayer.isHost) {
          actions.setSpeed(snapshot.speed === 0 ? 1 : 0);
        }
      } else if (e.code === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (cabinView) {
          actions.toggleCabinView();
          return;
        }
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
        actions.closeVehicleShop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    actions,
    cabinView,
    clearDebugProbe,
    editInsertIndex,
    editingLineId,
    lineLoadMapLineId,
    multiplayer,
    openPanel,
    plan.active,
    searchOpen,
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
      const target = e.target as Element | null;
      if (target?.closest?.('[data-color-picker-popover]')) return;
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

  const hiddenLineSet = new Set(hiddenLineIds);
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

  const difficultyPreset = getDifficultyPreset(snapshot.difficulty);
  const speeds: readonly SimSpeed[] = TIME_CONFIG.allowedSpeeds;
  const surplusPositive = snapshot.operatingSurplusCents >= 0;
  const canAffordPlan =
    difficultyPreset.infiniteCash ||
    (plan.forecast ? snapshot.cashCents >= plan.forecast.totalBuildCostCents : true);
  const activeContractsCount = snapshot.contracts?.length ?? 0;

  const cycleMobileSpeed = () => {
    if (multiplayer && !multiplayer.isHost) return;
    const idx = speeds.indexOf(snapshot.speed);
    const next = speeds[(idx + 1) % speeds.length];
    actions.setSpeed(next);
  };

  const hideHudForCabin = cabinView && cabinHudHidden;

  return (
    <>
      {hideHudForCabin && (
        <div className="pointer-events-auto fixed bottom-3 right-3 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#0D1628]/70 hover:bg-[#0D1628]/95 border border-slate-700/60 text-[11px] text-slate-300 opacity-55 hover:opacity-100 transition-opacity backdrop-blur-sm select-none">
          <button
            type="button"
            onClick={actions.toggleCabinHud}
            title="Показать интерфейс и иконки POI (H)"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-slate-800 border border-slate-600/80 font-mono text-[10px] text-slate-200">
              H
            </kbd>
            <span>GUI / POI</span>
          </button>
          <span className="text-slate-600">·</span>
          <button
            type="button"
            onClick={actions.toggleCabinView}
            title="Выйти из вида кабины (C / Esc)"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-slate-800 border border-slate-600/80 font-mono text-[10px] text-slate-200">
              Esc
            </kbd>
            <span>Выход</span>
          </button>
        </div>
      )}

      <div
        className={`pointer-events-none fixed inset-0 z-20 select-none text-slate-100 ${
          hideHudForCabin ? 'hidden' : ''
        }`}
      >
        {/* TOP BAR */}
        <div className="absolute top-0 md:top-3 left-0 right-0 md:left-3 md:right-3 pt-safe md:pt-0 px-2.5 md:px-0 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            {/* Left: Compact Telemetry Strip (single row on mobile 414px, full on desktop) */}
            <div className="pointer-events-auto flex items-center gap-2 md:gap-3 px-2.5 md:px-3.5 h-9 md:h-10 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-xs shadow-lg whitespace-nowrap min-w-0">
              <span className="hidden md:inline font-semibold text-white text-sm max-w-[140px] lg:max-w-[200px] truncate">
                {snapshot.cityName}
              </span>
              <span
                className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-semibold border border-slate-700/80 bg-slate-900/90"
                style={{ color: difficultyPreset.badgeColor, borderColor: `${difficultyPreset.badgeColor}55` }}
                title={`${difficultyPreset.name}: ${difficultyPreset.description}`}
              >
                {difficultyPreset.shortName}
              </span>
              <span className="hidden md:inline text-slate-700">|</span>
              <button
                type="button"
                onClick={actions.openFinanceModal}
                className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 -mx-1 hover:bg-slate-800/80 transition-colors cursor-pointer"
                title={
                  difficultyPreset.infiniteCash
                    ? 'Песочница: открыть финансовый центр'
                    : 'Открыть финансовый центр'
                }
              >
                <span className="font-mono tabular-nums font-semibold text-white text-xs md:text-sm">
                  {difficultyPreset.infiniteCash ? '∞' : fmtEuro(snapshot.cashCents)}
                </span>
                <span
                  className={`font-mono tabular-nums text-[11px] md:text-xs ${
                    surplusPositive ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtEuro(snapshot.operatingSurplusCents, true)}/д
                </span>
              </button>
              <span className="hidden md:inline-flex">
                <InfoTip
                  side="bottom"
                  align="left"
                  text="Операционная прибыль за текущий день: билеты + субсидии города минус обслуживание транспорта, топливо/энергия, инфраструктура (остановки, полосы, пути) и проценты по кредитам."
                />
              </span>
              <span className="md:hidden text-slate-600">·</span>
              <span className="md:hidden font-mono tabular-nums text-[11px] text-slate-300">
                Д{snapshot.day} <strong className="text-white">{snapshot.timeOfDayLabel}</strong>
              </span>
              <span className="text-slate-700 hidden md:inline">|</span>
              <span
                className="hidden md:inline-flex items-center gap-1 text-slate-200 font-mono tabular-nums"
                title="Перевезено пассажиров за всё время"
              >
                <Users className="w-3.5 h-3.5 text-sky-400" />
                {snapshot.totalPassengersCarried}
              </span>
              <span className="hidden lg:inline-flex items-center gap-1">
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
                className="hidden lg:inline-flex items-center gap-0.5 text-amber-400 font-semibold"
                title="Рейтинг компании в звёздах — открывает новый транспорт и кредиты"
              >
                <Star className="w-3.5 h-3.5 fill-amber-400" />
                {snapshot.starRating}
              </span>
            </div>

            {/* Right: Mobile Speed Cycle + Desktop Clock/Speed/Overlays + Menu */}
            <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
              {multiplayer && (
                <div className="hidden md:flex items-center gap-2 px-2.5 h-10 rounded-xl bg-[#0D1628]/95 border border-emerald-500/45 text-xs shadow-lg whitespace-nowrap">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      multiplayer.connectionStatus === 'connected'
                        ? 'bg-emerald-400'
                        : multiplayer.connectionStatus === 'reconnecting'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-rose-500'
                    }`}
                  />
                  <button
                    onClick={() => togglePanel('multiplayer')}
                    className="font-mono font-semibold text-white hover:text-emerald-300 cursor-pointer"
                    title="Открыть рейтинг компаний и список игроков"
                  >
                    {multiplayer.roomCode}
                  </button>
                  <span className="text-slate-400 font-mono tabular-nums">
                    · {onlineCount} онлайн
                  </span>
                  <button
                    onClick={actions.copyInviteLink}
                    title="Скопировать ссылку-приглашение для друзей"
                    aria-label="Скопировать ссылку"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 transition-colors cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span className="text-[11px] font-medium">Ссылка</span>
                  </button>
                </div>
              )}

              {/* Mobile single-button speed cycle */}
              <button
                onClick={cycleMobileSpeed}
                disabled={Boolean(multiplayer && !multiplayer.isHost)}
                aria-label="Переключить скорость симуляции"
                className={`md:hidden min-w-[40px] min-h-[36px] px-2 rounded-xl border text-xs font-mono font-semibold flex items-center justify-center shadow-lg cursor-pointer ${
                  snapshot.speed === 0
                    ? 'bg-amber-500/20 border-amber-400/70 text-amber-200'
                    : 'bg-[#0D1628]/95 border-slate-700/75 text-sky-300'
                }`}
              >
                {snapshot.speed === 0 ? <Pause className="w-3.5 h-3.5" /> : `${snapshot.speed}×`}
              </button>

              {/* Desktop Clock + Speed selector */}
              <div className="hidden md:flex items-center gap-2 px-2.5 h-10 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-xs shadow-lg">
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

              {/* Desktop Overlay Layer Switcher (Potential / Coverage / Traffic / Accessibility) */}
              <div className="hidden md:flex items-center gap-0.5 p-1 h-10 rounded-xl bg-[#0D1628]/95 border border-slate-700/75 shadow-lg">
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
                  onClick={() => toggleOverlay('traffic')}
                  title="Карта пробок и выделенных полос"
                  aria-label="Карта пробок"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    overlayMode === 'traffic'
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-amber-300'
                  }`}
                >
                  <Car className="w-4 h-4" />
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

              <button
                onClick={onOpenGuidebook}
                title="Гайдбук симуляции и механик"
                aria-label="Гайдбук"
                className="hidden md:flex w-10 h-10 items-center justify-center rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-slate-300 hover:text-sky-300 hover:border-slate-500 shadow-lg cursor-pointer"
              >
                <BookOpen className="w-4 h-4" />
              </button>

              <button
                onClick={onOpenTutorial}
                title="Быстрое обучение"
                aria-label="Обучение"
                className="hidden md:flex w-10 h-10 items-center justify-center rounded-xl bg-[#0D1628]/95 border border-slate-700/75 text-slate-300 hover:text-sky-300 hover:border-slate-500 shadow-lg cursor-pointer"
              >
                <HelpCircle className="w-4 h-4" />
              </button>

              <div className="relative" ref={menuRef}>
                <button
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-label="Меню"
                  title="Меню и настройки"
                  className={`w-9 h-9 md:w-10 md:h-10 rounded-xl border flex items-center justify-center transition-colors cursor-pointer shadow-lg ${
                    menuOpen
                      ? 'bg-slate-800 border-sky-400 text-white'
                      : 'bg-[#0D1628]/95 border-slate-700/75 text-slate-200 hover:border-slate-500'
                  }`}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-1.5 w-60 rounded-xl bg-[#0D1628] border border-slate-700/90 shadow-2xl py-1.5 text-xs z-40">
                    <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-800/90 mb-1">
                      <span className="text-slate-300 font-medium truncate">Цвет компании</span>
                      <ColorPickerField
                        value={snapshot.companyColor}
                        onChange={actions.setCompanyColor}
                        size="xs"
                        showHexText
                        title="Цвет вашей компании"
                      />
                    </div>

                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        setSearchOpen(true);
                      }}
                      className="w-full flex items-center justify-between px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Search className="w-3.5 h-3.5 text-sky-400" />
                        Поиск улиц и POI
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 border border-slate-700/80 rounded px-1">
                        /
                      </span>
                    </button>

                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenGuidebook();
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5 text-sky-400" />
                      Гайдбук симуляции
                    </button>

                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenSettings();
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800/80 cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5 text-sky-400" />
                      Настройки и графика
                    </button>

                    <div className="my-1 border-t border-slate-800" />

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

          {/* Mobile-only clean map rotation buttons (±45°) since pinch is pure zoom */}
          <div className="flex md:hidden justify-end">
            <div className="pointer-events-auto inline-flex items-center gap-0.5 p-0.5 rounded-xl bg-[#0D1628]/90 border border-slate-700/75 shadow-lg">
              <button
                onClick={() => actions.rotateCameraBy(-Math.PI / 4)}
                aria-label="Повернуть карту влево на 45°"
                title="Повернуть влево (-45°)"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-200 active:bg-slate-700 hover:bg-slate-800 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                onClick={() => actions.rotateCameraBy(Math.PI / 4)}
                aria-label="Повернуть карту вправо на 45°"
                title="Повернуть вправо (+45°)"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-200 active:bg-slate-700 hover:bg-slate-800 cursor-pointer"
              >
                <RotateCw className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Depot Placement Banner or Starter Depot Prompt */}
          {tool === 'place_depot' ? (
            <div className="flex justify-center">
              {pendingDepotCandidate?.ok ? (
                (() => {
                  const myDepotsCount = (snapshot.depots ?? []).filter(
                    (d) => d.companyId === snapshot.companyId
                  ).length;
                  const nextCostCents =
                    myDepotsCount === 0
                      ? DEPOT_CONFIG.firstDepotCostCents
                      : scaleCapexCents(DEPOT_CONFIG.extraDepotCostCents, snapshot.difficulty);
                  const canAfford =
                    difficultyPreset.infiniteCash || snapshot.cashCents >= nextCostCents;
                  return (
                    <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-[#0D1628]/96 border border-amber-400/80 text-xs text-slate-100 shadow-2xl max-w-xl">
                      <Building2 className="w-4 h-4 text-amber-400 shrink-0" />
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-white">Переоборудовать в Депо?</span>
                        <span className="font-mono text-[11px] text-slate-300">
                          {Math.round(pendingDepotCandidate.areaM2 ?? 0)} м² · выс.{' '}
                          {Math.round(pendingDepotCandidate.heightMeters ?? 0)} м
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-emerald-300">
                          {nextCostCents === 0
                            ? 'Бесплатно'
                            : difficultyPreset.infiniteCash
                              ? '∞'
                              : fmtEuro(nextCostCents)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canAfford}
                          onClick={actions.confirmPendingDepot}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-semibold cursor-pointer disabled:cursor-not-allowed"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Подтвердить</span>
                        </button>
                        <button
                          type="button"
                          onClick={actions.cancelPendingDepot}
                          className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium cursor-pointer"
                        >
                          Другое здание
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            actions.cancelPendingDepot();
                            setTool('inspect');
                          }}
                          className="p-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                          title="Выйти из режима депо"
                          aria-label="Отмена"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#0D1628]/95 border border-amber-400/70 text-xs text-amber-100 shadow-lg">
                  <Building2 className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    Наведите и кликните на невысокое здание (≤ 18 м) рядом с дорогой — оно
                    переоборудуется в Депо
                  </span>
                  <button
                    type="button"
                    onClick={() => setTool('inspect')}
                    className="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium cursor-pointer"
                  >
                    Отмена
                  </button>
                </div>
              )}
            </div>
          ) : (
            !plan.active &&
            (snapshot.depots ?? []).filter((d) => d.companyId === snapshot.companyId).length === 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setTool('place_depot')}
                  className="pointer-events-auto flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/60 text-amber-200 text-xs font-semibold shadow-lg cursor-pointer"
                  title="Выберите невысокое здание под стартовое депо бесплатно — автобусы вне смены будут заезжать сюда"
                >
                  <Building2 className="w-3.5 h-3.5 text-amber-300" />
                  <span>Выбрать здание под депо (бесплатно)</span>
                </button>
              </div>
            )
          )}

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

        {/* DESKTOP LEFT VERTICAL ICON RAIL + MODULAR FLOATING SIDE PANEL */}
        <div className="hidden md:flex absolute left-3 top-[68px] bottom-3 items-start gap-2.5 pointer-events-none">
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
              aria-label="Новая линия"
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                plan.active
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-emerald-300 hover:bg-slate-800 border border-emerald-500/35'
              }`}
            >
              <Waypoints className="w-4 h-4" />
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
              onClick={() => togglePanel('contracts')}
              title="Контракты мэрии, этапы и расширение районов"
              aria-label="Контракты и город"
              className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                openPanel === 'contracts'
                  ? 'bg-slate-700 text-amber-300 ring-1 ring-amber-400/70'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              {(activeContractsCount > 0 || snapshot.crisisGrantAvailable) && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-amber-400 text-slate-950 text-[9px] font-bold font-mono flex items-center justify-center">
                  {snapshot.crisisGrantAvailable ? '!' : activeContractsCount}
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
              onClick={() => actions.openVehicleShop()}
              title="Автосалон и депо — купить автобус, троллейбус или трамвай"
              aria-label="Открыть автосалон"
              className="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-600/25 border border-emerald-500/60 text-emerald-300 hover:bg-emerald-500 hover:text-slate-950 transition-colors cursor-pointer"
            >
              <ShoppingBag className="w-4 h-4" />
            </button>
          </div>

          {/* Desktop Dedicated Modular Side Drawer */}
          {openPanel && openPanel !== 'city' && (
            <div className="pointer-events-auto w-80 sm:w-[360px] max-h-[calc(100dvh-145px)] flex flex-col rounded-2xl bg-[#0D1628]/96 border border-slate-700/85 shadow-2xl overflow-hidden text-xs">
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
                  {openPanel === 'contracts' && (
                    <>
                      <Award className="w-4 h-4 text-amber-400" />
                      <span>Контракты и город</span>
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
                      onClick={() => actions.openVehicleShop()}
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
                    cashCents={snapshot.cashCents}
                    difficulty={snapshot.difficulty}
                    isSandbox={difficultyPreset.infiniteCash}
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
                    hiddenLineIds={hiddenLineSet}
                    tool={tool}
                    selectLine={selectLine}
                    onToggleLineVisibility={actions.toggleLineVisibility}
                    onSetLinesVisibility={actions.setLinesVisibility}
                    onStartBlueprintPlan={actions.startBlueprintPlan}
                    onOpenLineEditor={actions.openLineEditor}
                    onCloseLineEditor={actions.closeLineEditor}
                    onArmLineInsertAt={actions.armLineInsertAt}
                    onSetLineStops={actions.setLineStops}
                    onToggleLineLoop={actions.toggleLineLoop}
                    onFocusPoint={actions.focusPoint}
                    onSetLineFare={actions.setLineFare}
                    onSetLineColor={actions.setLineColor}
                    onOpenLineStats={actions.openLineStats}
                    onSetLineLoadMap={actions.setLineLoadMap}
                    onToggleHeadwayHold={actions.toggleHeadwayHold}
                    simTimeSec={snapshot.simTimeSec}
                    onSetLineSchedule={actions.setLineSchedule}
                    onBuildBusLane={actions.buildBusLane}
                    onDeleteLine={actions.deleteLine}
                    onOpenShop={() => actions.openVehicleShop()}
                  />
                )}

                {openPanel === 'fleet' && (
                  <div className="space-y-3">
                    <DepotSection
                      depots={(snapshot.depots ?? []).filter((d) => d.companyId === snapshot.companyId)}
                      cashCents={snapshot.cashCents}
                      difficulty={snapshot.difficulty}
                      isSandbox={difficultyPreset.infiniteCash}
                      isPlacingDepot={tool === 'place_depot'}
                      onStartPlaceDepot={() =>
                        setTool(tool === 'place_depot' ? 'inspect' : 'place_depot')
                      }
                      onUpgradeDepot={actions.upgradeDepot}
                      onFocusDepot={(x, y) => actions.focusPoint(x, y, 220)}
                    />
                    <FleetPanel
                      myBuses={myBuses}
                      lines={myLines}
                      selectedBusId={selectedBusId}
                      onSelectBus={actions.selectBus}
                      onAssignBus={actions.assignBus}
                      onSetBusDepotState={actions.setBusDepotState}
                      onSellBus={actions.sellBus}
                    />
                  </div>
                )}

                {openPanel === 'finance' && (
                  <FinancePanel
                    snapshot={snapshot}
                    globalFareDraft={globalFareDraft}
                    setGlobalFareDraft={actions.setGlobalFareDraft}
                    onSetAllFares={actions.setAllFares}
                    onOpenFinanceModal={actions.openFinanceModal}
                    onOpenModeSplit={() => actions.openModeSplit(null)}
                  />
                )}

                {openPanel === 'contracts' && (
                  <ContractsPanel
                    snapshot={snapshot}
                    onFocusPoint={actions.focusPoint}
                    onClaimCrisisGrant={actions.claimCrisisGrant}
                    onUnlockTile={actions.unlockTile}
                  />
                )}

                {openPanel === 'multiplayer' && (
                  <MultiplayerPanel
                    snapshot={snapshot}
                    multiplayer={multiplayer}
                    onlineCount={onlineCount}
                    onCopyInviteLink={actions.copyInviteLink}
                    onSetCompanyColor={actions.setCompanyColor}
                    onSetHideCompetitorAnalytics={actions.setHideCompetitorAnalytics}
                  />
                )}
              </div>
            </div>
          )}
        </div>

        {/* MOBILE 4-BUTTON BOTTOM THUMB DOCK (iOS Safe Area) */}
        {!plan.active && (
          <div className="md:hidden pointer-events-auto fixed inset-x-0 bottom-0 z-20 px-2.5 pt-1.5 pb-safe bg-[#0D1628]/96 border-t border-slate-700/80 shadow-2xl">
            <div className="grid grid-cols-4 gap-1.5">
              <button
                onClick={() => {
                  setOpenPanel(null);
                  actions.startBlueprintPlan(selectedLine?.mode ?? 'bus');
                }}
                className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-0.5 bg-emerald-500/20 border border-emerald-500/50 text-emerald-300 active:bg-emerald-500/35 cursor-pointer"
              >
                <Waypoints className="w-4 h-4" />
                <span className="text-[11px] font-semibold">+ Линия</span>
              </button>

              <button
                onClick={() => togglePanel('lines')}
                className={`relative min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-0.5 border cursor-pointer ${
                  openPanel === 'lines'
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                    : 'bg-slate-900/80 border-slate-800 text-slate-300'
                }`}
              >
                <Route className="w-4 h-4" />
                <span className="text-[11px] font-medium">Линии ({myLines.length})</span>
              </button>

              <button
                onClick={() => togglePanel('fleet')}
                className={`min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-0.5 border cursor-pointer ${
                  openPanel === 'fleet'
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                    : 'bg-slate-900/80 border-slate-800 text-slate-300'
                }`}
              >
                <Bus className="w-4 h-4" />
                <span className="text-[11px] font-medium">Парк ({myBuses.length})</span>
              </button>

              <button
                onClick={() => togglePanel('city')}
                className={`relative min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-0.5 border cursor-pointer ${
                  openPanel === 'city'
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                    : 'bg-slate-900/80 border-slate-800 text-slate-300'
                }`}
              >
                <Building2 className="w-4 h-4" />
                <span className="text-[11px] font-medium">Город</span>
                {snapshot.crisisGrantAvailable && (
                  <span className="absolute top-1.5 right-2 w-2 h-2 rounded-full bg-amber-400" />
                )}
              </button>
            </div>
          </div>
        )}

        {/* MOBILE UNIFIED BOTTOM SHEET */}
        <MobileBottomSheet
          open={openPanel !== null}
          onClose={() => setOpenPanel(null)}
          title={
            openPanel === 'lines' ? (
              <>
                <Route className="w-4 h-4 text-sky-400" />
                <span>Линии и маршруты ({myLines.length})</span>
              </>
            ) : openPanel === 'fleet' ? (
              <>
                <Bus className="w-4 h-4 text-sky-400" />
                <span>Транспортный парк ({myBuses.length})</span>
              </>
            ) : (
              <>
                <Building2 className="w-4 h-4 text-amber-400" />
                <span>Управление городом</span>
              </>
            )
          }
        >
          {openPanel === 'lines' && (
            <LinesPanel
              cashCents={snapshot.cashCents}
              difficulty={snapshot.difficulty}
              isSandbox={difficultyPreset.infiniteCash}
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
              hiddenLineIds={hiddenLineSet}
              tool={tool}
              selectLine={selectLine}
              onToggleLineVisibility={actions.toggleLineVisibility}
              onSetLinesVisibility={actions.setLinesVisibility}
              onStartBlueprintPlan={(mode) => {
                setOpenPanel(null);
                actions.startBlueprintPlan(mode);
              }}
              onOpenLineEditor={actions.openLineEditor}
              onCloseLineEditor={actions.closeLineEditor}
              onArmLineInsertAt={actions.armLineInsertAt}
              onSetLineStops={actions.setLineStops}
              onToggleLineLoop={actions.toggleLineLoop}
              onFocusPoint={(x, y, dist) => {
                setOpenPanel(null);
                actions.focusPoint(x, y, dist);
              }}
              onSetLineFare={actions.setLineFare}
              onSetLineColor={actions.setLineColor}
              onOpenLineStats={(id) => {
                setOpenPanel(null);
                actions.openLineStats(id);
              }}
              onSetLineLoadMap={(id) => {
                setOpenPanel(null);
                actions.setLineLoadMap(id);
              }}
              onToggleHeadwayHold={actions.toggleHeadwayHold}
              simTimeSec={snapshot.simTimeSec}
              onSetLineSchedule={actions.setLineSchedule}
              onBuildBusLane={actions.buildBusLane}
              onDeleteLine={actions.deleteLine}
              onOpenShop={() => {
                setOpenPanel(null);
                actions.openVehicleShop();
              }}
            />
          )}

          {openPanel === 'fleet' && (
            <div className="space-y-3">
              <DepotSection
                depots={(snapshot.depots ?? []).filter((d) => d.companyId === snapshot.companyId)}
                cashCents={snapshot.cashCents}
                difficulty={snapshot.difficulty}
                isSandbox={difficultyPreset.infiniteCash}
                isPlacingDepot={tool === 'place_depot'}
                onStartPlaceDepot={() => {
                  setOpenPanel(null);
                  setTool(tool === 'place_depot' ? 'inspect' : 'place_depot');
                }}
                onUpgradeDepot={actions.upgradeDepot}
                onFocusDepot={(x, y) => {
                  setOpenPanel(null);
                  actions.focusPoint(x, y, 220);
                }}
              />
              <button
                onClick={() => {
                  setOpenPanel(null);
                  actions.openVehicleShop();
                }}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                <ShoppingBag className="w-4 h-4" />
                <span>Открыть автосалон и депо</span>
              </button>
              <FleetPanel
                myBuses={myBuses}
                lines={myLines}
                selectedBusId={selectedBusId}
                onSelectBus={(id, follow) => {
                  setOpenPanel(null);
                  actions.selectBus(id, follow);
                }}
                onAssignBus={actions.assignBus}
                onSetBusDepotState={actions.setBusDepotState}
                onSellBus={actions.sellBus}
              />
            </div>
          )}

          {(openPanel === 'city' ||
            openPanel === 'contracts' ||
            openPanel === 'finance' ||
            openPanel === 'multiplayer') && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
                {(
                  [
                    { id: 'contracts', label: 'Контракты' },
                    { id: 'finance', label: 'Финансы' },
                    { id: 'layers', label: 'Слои карты' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setMobileCityTab(tab.id)}
                    className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      mobileCityTab === tab.id
                        ? 'bg-sky-500 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {mobileCityTab === 'contracts' && (
                <ContractsPanel
                  snapshot={snapshot}
                  onFocusPoint={(x, y, dist) => {
                    setOpenPanel(null);
                    actions.focusPoint(x, y, dist);
                  }}
                  onClaimCrisisGrant={actions.claimCrisisGrant}
                  onUnlockTile={actions.unlockTile}
                />
              )}

              {mobileCityTab === 'finance' && (
                <FinancePanel
                  snapshot={snapshot}
                  globalFareDraft={globalFareDraft}
                  setGlobalFareDraft={actions.setGlobalFareDraft}
                  onSetAllFares={actions.setAllFares}
                  onOpenFinanceModal={() => {
                    setOpenPanel(null);
                    actions.openFinanceModal();
                  }}
                  onOpenModeSplit={() => {
                    setOpenPanel(null);
                    actions.openModeSplit(null);
                  }}
                />
              )}

              {mobileCityTab === 'layers' && (
                <div className="space-y-2">
                  {(
                    [
                      { id: 'none', label: 'Выключить слои', desc: 'Чистая 3D-карта города' },
                      {
                        id: 'potential',
                        label: 'Потенциал спроса',
                        desc: 'Где пассажирам не хватает маршрутов',
                      },
                      {
                        id: 'coverage',
                        label: 'Покрытие сетью',
                        desc: 'Зоны пешей доступности 280 м',
                      },
                      {
                        id: 'traffic',
                        label: 'Пробки и выделенки',
                        desc: 'Загруженность дорог и выделенные полосы',
                      },
                      {
                        id: 'accessibility',
                        label: 'Охват сети',
                        desc: 'Сетевой потенциал районов с пересадками',
                      },
                    ] as const
                  ).map((layer) => (
                    <button
                      key={layer.id}
                      onClick={() => {
                        setOverlayMode(layer.id);
                        setOpenPanel(null);
                      }}
                      className={`w-full min-h-[48px] flex items-center justify-between px-3 py-2 rounded-xl border text-left cursor-pointer ${
                        overlayMode === layer.id
                          ? 'bg-sky-500/20 border-sky-400 text-white'
                          : 'bg-slate-900/80 border-slate-800 text-slate-300'
                      }`}
                    >
                      <div>
                        <div className="font-semibold text-xs">{layer.label}</div>
                        <div className="text-[11px] text-slate-400">{layer.desc}</div>
                      </div>
                      {overlayMode === layer.id && (
                        <span className="px-2 py-0.5 rounded bg-sky-500 text-slate-950 text-[10px] font-bold">
                          ВКЛ
                        </span>
                      )}
                    </button>
                  ))}

                  {(multiplayer || snapshot.competitors.length > 1) && (
                    <div className="pt-2 border-t border-slate-800">
                      <MultiplayerPanel
                        snapshot={snapshot}
                        multiplayer={multiplayer}
                        onlineCount={onlineCount}
                        onCopyInviteLink={actions.copyInviteLink}
                        onSetCompanyColor={actions.setCompanyColor}
                        onSetHideCompetitorAnalytics={actions.setHideCompetitorAnalytics}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </MobileBottomSheet>

        {/* DESKTOP BOTTOM-RIGHT COMPACT CAMERA CONTROLS */}
        <div className="hidden md:flex pointer-events-auto absolute right-3 bottom-3 flex-col gap-1 p-1 rounded-xl bg-[#0D1628]/95 border border-slate-700/80 shadow-xl">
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
          isSandbox={difficultyPreset.infiniteCash}
          selectedBus={selectedBus}
          isSelectedBusMine={isSelectedBusMine}
          followBus={followBus}
          cabinView={cabinView}
          myLines={myLines}
          competitorLines={competitorLines}
          hiddenLineIds={hiddenLineSet}
          editingLine={editingLine}
          editInsertIndex={editInsertIndex}
          selectedStop={selectedStop}
          isSelectedStopMine={isSelectedStopMine}
          desireArcsVisible={desireArcsVisible}
          onToggleDesireArcs={toggleDesireArcs}
          onSetLinesVisibility={actions.setLinesVisibility}
          selectStop={selectStop}
          onSetPlanMode={actions.setPlanMode}
          onSetPlanColor={actions.setPlanColor}
          onTogglePlanLoop={actions.togglePlanLoop}
          onUndoPlanStop={actions.undoPlanStop}
          onRedoPlanStop={actions.redoPlanStop}
          onConfirmBlueprintPlan={actions.confirmBlueprintPlan}
          onCancelBlueprintPlan={actions.cancelBlueprintPlan}
          onAssignBus={actions.assignBus}
          onToggleFollowBus={actions.toggleFollowBus}
          onToggleCabinView={actions.toggleCabinView}
          onSellBus={actions.sellBus}
          onSelectBus={actions.selectBus}
          onArmLineInsertAt={actions.armLineInsertAt}
          onOpenStopStats={actions.openStopStats}
          onRemoveStop={actions.removeStop}
          onFocusPoint={actions.focusPoint}
        />
      </div>

      <MapSearchBar
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        searchMap={actions.searchMap}
        onSelectResult={actions.focusSearchResult}
      />

      <VehicleShopModal
        open={vehicleShopOpen}
        onClose={actions.closeVehicleShop}
        cashCents={snapshot.cashCents}
        starRating={snapshot.starRating}
        difficulty={snapshot.difficulty}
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
