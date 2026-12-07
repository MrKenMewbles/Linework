import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CoreEngine,
  HttpMvtTileProvider,
  TRANSIT_MODE_LABELS,
  latLonToTile,
  parseTileKey,
  type BlueprintLineForecast,
  type BusModelId,
  type CityConfig,
  type GameCommand,
  type GameHudSnapshot,
  type LineDetailedAnalytics,
  type LineEditDemandOverlay,
  type LoanTierId,
  type OverlayMapMode,
  type PlannedStopDraft,
  type SerializedSaveData,
  type SimSpeed,
  type StopDetailedAnalytics,
  type TileKey,
  type TransitMode,
} from '../../core';
import { LocalGameTransport } from '../../net/localTransport';
import type { IGameTransport } from '../../net/transport';
import type { MultiplayerSessionInfo } from '../../net/protocol';
import { WebSocketGameTransport } from '../../net/wsTransport';
import {
  SceneManager,
  type DebugProbeSummary,
  type InteractionTool,
  type RoadPlacementTarget,
} from '../../scene';
import { SoundEngine } from '../../audio/SoundEngine';

const AUTOSAVE_KEY = 'metrolink_save_v2';

function readRoomCodeFromUrl(): string {
  try {
    const raw = new URLSearchParams(window.location.search).get('room') || '';
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  } catch {
    return '';
  }
}

function setUrlRoomCode(roomCode: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (roomCode) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history restrictions in sandboxed iframes
  }
}

export interface ToastNotice {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'warn';
}

export interface BlueprintPlanState {
  active: boolean;
  mode: TransitMode;
  isLoop: boolean;
  stops: PlannedStopDraft[];
  forecast: BlueprintLineForecast | null;
}

export function useGameController(canvasHostRef: React.RefObject<HTMLDivElement | null>) {
  const [phase, setPhase] = useState<'title' | 'loading' | 'playing'>('title');
  const [loadingStatus, setLoadingStatus] = useState('Загрузка векторных тайлов OSM...');
  const [snapshot, setSnapshot] = useState<GameHudSnapshot | null>(null);
  const [tool, setToolState] = useState<InteractionTool>('inspect');
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [followBus, setFollowBusState] = useState(false);
  const [overlayMode, setOverlayModeState] = useState<OverlayMapMode>('none');
  const [debugGraphVisible, setDebugGraphVisible] = useState(false);
  const [debugProbe, setDebugProbe] = useState<DebugProbeSummary | null>(null);
  const [hoverHint, setHoverHint] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const [lineStatsModalLineId, setLineStatsModalLineId] = useState<string | null>(null);
  const [stopStatsModalStopId, setStopStatsModalStopId] = useState<string | null>(null);
  const [lineLoadMapLineId, setLineLoadMapLineId] = useState<string | null>(null);
  const [openLinesPanelSeq, setOpenLinesPanelSeq] = useState(0);
  const [lineAnalytics, setLineAnalytics] = useState<LineDetailedAnalytics | null>(null);
  const [stopAnalytics, setStopAnalytics] = useState<StopDetailedAnalytics | null>(null);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [editInsertIndex, setEditInsertIndex] = useState<number | null>(null);
  const [editDemandOverlay, setEditDemandOverlay] = useState<LineEditDemandOverlay | null>(null);
  const [plan, setPlan] = useState<BlueprintPlanState>({
    active: false,
    mode: 'bus',
    isLoop: false,
    stops: [],
    forecast: null,
  });
  const [initialRoomCode] = useState<string>(() => readRoomCodeFromUrl());
  const [multiplayer, setMultiplayer] = useState<MultiplayerSessionInfo | null>(null);
  const [hasSavedGame, setHasSavedGame] = useState(() => {
    try {
      return Boolean(localStorage.getItem(AUTOSAVE_KEY));
    } catch {
      return false;
    }
  });

  const providerRef = useRef<HttpMvtTileProvider | null>(null);
  const transportRef = useRef<IGameTransport | null>(null);
  const sessionUnsubRef = useRef<(() => void) | null>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const soundRef = useRef<SoundEngine | null>(null);
  const toolRef = useRef<InteractionTool>('inspect');
  const selectedLineRef = useRef<string | null>(null);
  const selectedStopRef = useRef<string | null>(null);
  const selectedBusRef = useRef<string | null>(null);
  const editingLineIdRef = useRef<string | null>(null);
  const editInsertIndexRef = useRef<number | null>(null);
  const lastEditOverlayRefreshMsRef = useRef<number>(0);
  const lineStatsLineRef = useRef<string | null>(null);
  const stopStatsStopRef = useRef<string | null>(null);
  const lineLoadLineRef = useRef<string | null>(null);
  const lastAnalyticsRefreshMsRef = useRef<number>(0);
  const overlayModeRef = useRef<OverlayMapMode>('none');
  const prevOverlayBeforePlanRef = useRef<OverlayMapMode>('none');
  const lastOverlayRefreshMsRef = useRef<number>(0);
  const planRef = useRef<BlueprintPlanState>(plan);
  planRef.current = plan;

  const pendingCityRef = useRef<{
    transport: IGameTransport;
  } | null>(null);

  if (!providerRef.current) providerRef.current = new HttpMvtTileProvider();
  if (!soundRef.current) soundRef.current = new SoundEngine();

  const pushToast = useCallback((text: string, tone: ToastNotice['tone'] = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const refreshStopDesireLines = useCallback(
    (origin: { x: number; y: number; stopId?: string } | null) => {
      const transport = transportRef.current;
      const scene = sceneRef.current;
      if (!transport || !scene) return;
      if (!origin) {
        scene.setDesirePreview(null, []);
        return;
      }
      const targets = transport.getStopDesireTargets(origin.x, origin.y, origin.stopId);
      scene.setDesirePreview({ x: origin.x, y: origin.y }, targets);
    },
    []
  );

  const syncBlueprintToScene = useCallback(
    (stops: PlannedStopDraft[], mode: TransitMode, isLoop: boolean): BlueprintLineForecast | null => {
      const transport = transportRef.current;
      const scene = sceneRef.current;
      if (!transport || !scene) return null;
      if (stops.length === 0) {
        scene.setBlueprintPreview([], null, mode);
        return null;
      }
      const forecast = transport.getBlueprintForecast(stops, mode, isLoop);
      scene.setBlueprintPreview(stops, forecast, mode);
      return forecast;
    },
    []
  );

  const applyOverlayMode = useCallback((next: OverlayMapMode) => {
    overlayModeRef.current = next;
    setOverlayModeState(next);
    if (next === 'none') {
      sceneRef.current?.setOverlayMode('none');
    } else if (transportRef.current) {
      lastOverlayRefreshMsRef.current = performance.now();
      const analytics = transportRef.current.getOverlayAnalytics();
      sceneRef.current?.setOverlayMode(next, analytics);
    }
  }, []);

  const cancelBlueprintPlan = useCallback(
    (restoreOverlay = true) => {
      const wasActive = planRef.current.active;
      const cleared: BlueprintPlanState = {
        active: false,
        mode: planRef.current.mode,
        isLoop: false,
        stops: [],
        forecast: null,
      };
      planRef.current = cleared;
      setPlan(cleared);
      sceneRef.current?.setBlueprintPreview([], null, cleared.mode);
      if (toolRef.current === 'plan_line') {
        toolRef.current = 'inspect';
        setToolState('inspect');
        sceneRef.current?.setTool('inspect');
      }
      if (wasActive && restoreOverlay) {
        applyOverlayMode(prevOverlayBeforePlanRef.current);
      }
    },
    [applyOverlayMode]
  );

  const refreshLineEditOverlay = useCallback((lineId: string | null) => {
    const transport = transportRef.current;
    const scene = sceneRef.current;
    if (!lineId || !transport || !scene) {
      setEditDemandOverlay(null);
      scene?.setLineEditDemandOverlay(null);
      return;
    }
    const line = transport.getWorldState().lines[lineId];
    if (!line) {
      setEditDemandOverlay(null);
      scene.setLineEditDemandOverlay(null);
      return;
    }
    const overlay = transport.getLineEditDemandOverlay(lineId);
    lastEditOverlayRefreshMsRef.current = performance.now();
    setEditDemandOverlay(overlay);
    scene.setLineEditDemandOverlay(overlay, line.mode);
  }, []);

  const closeLineEditor = useCallback(() => {
    editingLineIdRef.current = null;
    editInsertIndexRef.current = null;
    setEditingLineId(null);
    setEditInsertIndex(null);
    refreshLineEditOverlay(null);
    if (toolRef.current === 'edit_line') {
      toolRef.current = 'inspect';
      setToolState('inspect');
      sceneRef.current?.setTool('inspect');
    }
  }, [refreshLineEditOverlay]);

  const startBlueprintPlan = useCallback(
    (mode: TransitMode = 'bus') => {
      if (editingLineIdRef.current) {
        closeLineEditor();
      }
      if (!planRef.current.active) {
        prevOverlayBeforePlanRef.current = overlayModeRef.current;
      }
      // Automatically show organic Potential heatmap so player sees high-demand streets immediately
      applyOverlayMode('potential');
      setSelectedStopId(null);
      selectedStopRef.current = null;
      sceneRef.current?.setSelectedStopId(null);
      setSelectedBusId(null);
      selectedBusRef.current = null;
      setFollowBusState(false);
      sceneRef.current?.setSelectedBus(null, false);
      if (lineLoadLineRef.current) {
        lineLoadLineRef.current = null;
        setLineLoadMapLineId(null);
        sceneRef.current?.setLineLoadOverlay(null);
      }
      refreshStopDesireLines(null);

      const next: BlueprintPlanState = {
        active: true,
        mode,
        isLoop: false,
        stops: [],
        forecast: null,
      };
      planRef.current = next;
      setPlan(next);
      sceneRef.current?.setBlueprintPreview([], null, mode);
      toolRef.current = 'plan_line';
      setToolState('plan_line');
      sceneRef.current?.setTool('plan_line');
    },
    [applyOverlayMode, closeLineEditor, refreshStopDesireLines]
  );

  const setPlanMode = useCallback(
    (mode: TransitMode) => {
      const cur = planRef.current;
      if (!cur.active) {
        startBlueprintPlan(mode);
        return;
      }
      const nextStopKind: 'bus' | 'tram' = mode === 'tram' ? 'tram' : 'bus';
      // Filter out incompatible existing stops if switching bus <-> tram
      const updatedStops: PlannedStopDraft[] = cur.stops
        .filter((s) => !s.existingStopId || s.stopKind === nextStopKind)
        .map((s) => ({ ...s, stopKind: nextStopKind }));
      const forecast = syncBlueprintToScene(updatedStops, mode, cur.isLoop);
      const next: BlueprintPlanState = {
        ...cur,
        mode,
        stops: updatedStops,
        forecast,
      };
      planRef.current = next;
      setPlan(next);
    },
    [startBlueprintPlan, syncBlueprintToScene]
  );

  const togglePlanLoop = useCallback(() => {
    const cur = planRef.current;
    if (!cur.active) return;
    const nextLoop = !cur.isLoop;
    const forecast = syncBlueprintToScene(cur.stops, cur.mode, nextLoop);
    const next: BlueprintPlanState = { ...cur, isLoop: nextLoop, forecast };
    planRef.current = next;
    setPlan(next);
  }, [syncBlueprintToScene]);

  const undoPlanStop = useCallback(() => {
    const cur = planRef.current;
    if (!cur.active || cur.stops.length === 0) return;
    const updatedStops = cur.stops.slice(0, -1);
    const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop);
    const next: BlueprintPlanState = { ...cur, stops: updatedStops, forecast };
    planRef.current = next;
    setPlan(next);
  }, [syncBlueprintToScene]);

  const addPlannedRoadStop = useCallback(
    (target: RoadPlacementTarget) => {
      const cur = planRef.current;
      if (!cur.active) return;

      // Second click on an already-planned stop toggles bidirectional two-way stops (туда и обратно)!
      const clickedIdx = cur.stops.findIndex(
        (s) => Math.hypot(s.snapX - target.snapX, s.snapY - target.snapY) < 24
      );
      if (clickedIdx >= 0) {
        const existing = cur.stops[clickedIdx];
        if (existing.isOneWay) {
          pushToast('Односторонняя дорога — здесь возможна только 1 остановка', 'warn');
          return;
        }
        const nextBidir = !existing.bidirectional;
        const updatedStops = cur.stops.map((s, idx) =>
          idx === clickedIdx ? { ...s, bidirectional: nextBidir } : s
        );
        const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop);
        const next: BlueprintPlanState = { ...cur, stops: updatedStops, forecast };
        planRef.current = next;
        setPlan(next);
        soundRef.current?.playRouteConnected();
        pushToast(
          nextBidir
            ? `«${existing.label}»: двусторонняя ⇄ (туда и обратно)`
            : `«${existing.label}»: односторонняя (1 сторона)`,
          'info'
        );
        return;
      }

      if (!target.isValidStopSpot) {
        soundRef.current?.playError();
        pushToast(
          target.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
          'warn'
        );
        return;
      }

      const draft: PlannedStopDraft = {
        tempId: `plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        stopKind: cur.mode === 'tram' ? 'tram' : 'bus',
        roadNodeId: target.roadNodeId,
        edgeId: target.edgeId,
        snapX: target.snapX,
        snapY: target.snapY,
        curbX: target.curbX,
        curbY: target.curbY,
        headingRad: target.headingRad,
        bidirectional: false,
        isOneWay: target.isOneWay,
        oppositeCurbX: target.oppositeCurbX,
        oppositeCurbY: target.oppositeCurbY,
        oppositeHeadingRad: target.oppositeHeadingRad,
        distAlongEdge: target.distAlongEdge,
        cursorX: target.cursorX,
        cursorY: target.cursorY,
        label: target.streetName || `Станция #${cur.stops.length + 1}`,
      };
      const updatedStops = [...cur.stops, draft];
      const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop);
      const next: BlueprintPlanState = { ...cur, stops: updatedStops, forecast };
      planRef.current = next;
      setPlan(next);
      soundRef.current?.playStopPlaced();
    },
    [pushToast, syncBlueprintToScene]
  );

  const addPlannedExistingStop = useCallback(
    (stopId: string) => {
      const cur = planRef.current;
      const transport = transportRef.current;
      if (!cur.active || !transport) return;
      const st = transport.getWorldState().stops[stopId];
      if (!st) return;
      const expectedKind = cur.mode === 'tram' ? 'tram' : 'bus';
      if (st.stopKind !== expectedKind) {
        pushToast(
          expectedKind === 'tram'
            ? 'Эта остановка автобусная — выберите трамвайную или кликните дорогу'
            : 'Эта станция трамвайная — выберите автобусную или кликните дорогу',
          'warn'
        );
        return;
      }
      const existingIdx = cur.stops.findIndex((s) => s.existingStopId === stopId);
      if (existingIdx >= 0) {
        if (cur.stops.length >= 3 && existingIdx === 0) {
          togglePlanLoop();
          return;
        }
        const entry = cur.stops[existingIdx];
        if (!entry.isOneWay) {
          const nextBidir = !entry.bidirectional;
          const updatedStops = cur.stops.map((s, idx) =>
            idx === existingIdx ? { ...s, bidirectional: nextBidir } : s
          );
          const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop);
          const next: BlueprintPlanState = { ...cur, stops: updatedStops, forecast };
          planRef.current = next;
          setPlan(next);
          pushToast(
            nextBidir
              ? `«${entry.label}»: двусторонняя ⇄ (туда и обратно)`
              : `«${entry.label}»: односторонняя`,
            'info'
          );
        }
        return;
      }

      const oppCurbX = st.x - (st.curbX - st.x);
      const oppCurbY = st.y - (st.curbY - st.y);
      const oppHeading = Math.atan2(-Math.sin(st.headingRad), -Math.cos(st.headingRad));
      const draft: PlannedStopDraft = {
        tempId: `plan_ex_${stopId}`,
        existingStopId: stopId,
        stopKind: st.stopKind,
        roadNodeId: st.roadNodeId,
        snapX: st.x,
        snapY: st.y,
        curbX: st.curbX,
        curbY: st.curbY,
        headingRad: st.headingRad,
        bidirectional: Boolean(st.pairedStopId),
        isOneWay: false,
        oppositeCurbX: oppCurbX,
        oppositeCurbY: oppCurbY,
        oppositeHeadingRad: oppHeading,
        label: st.name,
      };
      const updatedStops = [...cur.stops, draft];
      const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop);
      const next: BlueprintPlanState = { ...cur, stops: updatedStops, forecast };
      planRef.current = next;
      setPlan(next);
      soundRef.current?.playRouteConnected();
    },
    [pushToast, syncBlueprintToScene, togglePlanLoop]
  );

  const openLineStats = useCallback((lineId: string | null) => {
    lineStatsLineRef.current = lineId;
    setLineStatsModalLineId(lineId);
    if (lineId) {
      stopStatsStopRef.current = null;
      setStopStatsModalStopId(null);
      setStopAnalytics(null);
      const data = transportRef.current?.getLineAnalytics(lineId) ?? null;
      setLineAnalytics(data);
    } else if (!lineLoadLineRef.current) {
      setLineAnalytics(null);
    }
  }, []);

  const openStopStats = useCallback((stopId: string | null) => {
    stopStatsStopRef.current = stopId;
    setStopStatsModalStopId(stopId);
    if (stopId) {
      lineStatsLineRef.current = null;
      setLineStatsModalLineId(null);
      const data = transportRef.current?.getStopAnalytics(stopId) ?? null;
      setStopAnalytics(data);
    } else {
      setStopAnalytics(null);
    }
  }, []);

  const setLineLoadMap = useCallback((lineId: string | null) => {
    const nextId = lineLoadLineRef.current === lineId && lineId !== null ? null : lineId;
    lineLoadLineRef.current = nextId;
    setLineLoadMapLineId(nextId);
    if (nextId && transportRef.current) {
      const data = transportRef.current.getLineAnalytics(nextId);
      setLineAnalytics(data);
      sceneRef.current?.setLineLoadOverlay(data);
    } else {
      sceneRef.current?.setLineLoadOverlay(null);
      if (!lineStatsLineRef.current) {
        setLineAnalytics(null);
      }
    }
  }, []);

  const selectLine = useCallback((lineId: string | null) => {
    selectedLineRef.current = lineId;
    setSelectedLineId(lineId);
    sceneRef.current?.setSelectedLineId(lineId);
  }, []);

  const selectBus = useCallback((busId: string | null, follow = true) => {
    selectedBusRef.current = busId;
    setSelectedBusId(busId);
    const shouldFollow = Boolean(busId && follow);
    setFollowBusState(shouldFollow);
    sceneRef.current?.setSelectedBus(busId, shouldFollow);
    if (busId) {
      selectedStopRef.current = null;
      setSelectedStopId(null);
      sceneRef.current?.setSelectedStopId(null);
      refreshStopDesireLines(null);
    }
  }, [refreshStopDesireLines]);

  const toggleFollowBus = useCallback(() => {
    if (!selectedBusRef.current) return;
    setFollowBusState((prev) => {
      const next = !prev;
      sceneRef.current?.setFollowBus(next);
      return next;
    });
  }, []);

  const teardownSession = useCallback(() => {
    sessionUnsubRef.current?.();
    sessionUnsubRef.current = null;
    transportRef.current?.stop();
    transportRef.current = null;
    sceneRef.current?.dispose();
    sceneRef.current = null;
    pendingCityRef.current = null;
    setMultiplayer(null);
    setSnapshot(null);
    setSelectedStopId(null);
    setSelectedLineId(null);
    setSelectedBusId(null);
    setFollowBusState(false);
    setOverlayModeState('none');
    overlayModeRef.current = 'none';
    setDebugGraphVisible(false);
    setDebugProbe(null);
    setToolState('inspect');
    toolRef.current = 'inspect';
    selectedLineRef.current = null;
    selectedStopRef.current = null;
    selectedBusRef.current = null;
    lineStatsLineRef.current = null;
    stopStatsStopRef.current = null;
    lineLoadLineRef.current = null;
    setLineStatsModalLineId(null);
    setStopStatsModalStopId(null);
    setLineLoadMapLineId(null);
    setLineAnalytics(null);
    setStopAnalytics(null);
    editingLineIdRef.current = null;
    editInsertIndexRef.current = null;
    setEditingLineId(null);
    setEditInsertIndex(null);
    setEditDemandOverlay(null);
    const emptyPlan: BlueprintPlanState = {
      active: false,
      mode: 'bus',
      isLoop: false,
      stops: [],
      forecast: null,
    };
    planRef.current = emptyPlan;
    setPlan(emptyPlan);
  }, []);

  type CommandPayload = GameCommand extends infer C
    ? C extends GameCommand
      ? Omit<C, 'companyId'>
      : never
    : never;

  const sendCommand = useCallback(
    async (cmd: CommandPayload) => {
      const transport = transportRef.current;
      if (!transport) return { ok: false, reason: 'Сессия не активна' };
      const fullCmd = { ...cmd, companyId: transport.companyId } as GameCommand;
      const res = await transport.sendCommand(fullCmd);
      if (!res.ok && res.reason) {
        soundRef.current?.playError();
        pushToast(res.reason, 'warn');
      }
      return res;
    },
    [pushToast]
  );

  const confirmBlueprintPlan = useCallback(async () => {
    const cur = planRef.current;
    if (!cur.active || cur.stops.length < 2) {
      pushToast('Поставьте минимум 2 станции на маршруте', 'warn');
      return null;
    }
    const res = await sendCommand({
      type: 'BUILD_PLANNED_LINE',
      mode: cur.mode,
      isLoop: cur.isLoop,
      stops: cur.stops,
    });
    if (res.ok && res.createdId) {
      soundRef.current?.playRouteConnected();
      selectLine(res.createdId);
      cancelBlueprintPlan(true);
      pushToast('Линия построена! Назначьте транспорт из парка', 'success');
      return res.createdId;
    }
    return null;
  }, [cancelBlueprintPlan, pushToast, selectLine, sendCommand]);

  const openLineEditor = useCallback(
    (lineId: string, initialInsertIndex: number | null = null) => {
      const transport = transportRef.current;
      const targetLine = transport?.getWorldState().lines[lineId];
      if (targetLine && transport && targetLine.companyId !== transport.companyId) {
        pushToast('Можно редактировать только линии своей компании', 'warn');
        return;
      }
      if (planRef.current.active) {
        cancelBlueprintPlan(false);
      }
      if (lineLoadLineRef.current) {
        lineLoadLineRef.current = null;
        setLineLoadMapLineId(null);
        sceneRef.current?.setLineLoadOverlay(null);
      }
      selectBus(null, false);
      selectedStopRef.current = null;
      setSelectedStopId(null);
      sceneRef.current?.setSelectedStopId(null);
      refreshStopDesireLines(null);

      selectLine(lineId);
      editingLineIdRef.current = lineId;
      setEditingLineId(lineId);
      editInsertIndexRef.current = initialInsertIndex;
      setEditInsertIndex(initialInsertIndex);
      refreshLineEditOverlay(lineId);
      setOpenLinesPanelSeq((seq) => seq + 1);

      const nextTool: InteractionTool = initialInsertIndex !== null ? 'edit_line' : 'inspect';
      toolRef.current = nextTool;
      setToolState(nextTool);
      sceneRef.current?.setTool(nextTool);
    },
    [cancelBlueprintPlan, pushToast, refreshLineEditOverlay, refreshStopDesireLines, selectBus, selectLine]
  );

  const armLineInsertAt = useCallback(
    (index: number | null) => {
      const targetLineId = editingLineIdRef.current ?? selectedLineRef.current;
      if (index !== null && !targetLineId) {
        pushToast('Сначала выберите линию для редактирования', 'warn');
        return;
      }
      if (index !== null && targetLineId && editingLineIdRef.current !== targetLineId) {
        editingLineIdRef.current = targetLineId;
        setEditingLineId(targetLineId);
      }
      editInsertIndexRef.current = index;
      setEditInsertIndex(index);
      if (index !== null && targetLineId) {
        refreshLineEditOverlay(targetLineId);
        toolRef.current = 'edit_line';
        setToolState('edit_line');
        sceneRef.current?.setTool('edit_line');
      } else if (toolRef.current === 'edit_line') {
        toolRef.current = 'inspect';
        setToolState('inspect');
        sceneRef.current?.setTool('inspect');
      }
    },
    [pushToast, refreshLineEditOverlay]
  );

  const setLineStops = useCallback(
    (lineId: string, stopIds: string[], isLoop?: boolean) => {
      void sendCommand({ type: 'SET_LINE_STOPS', lineId, stopIds, isLoop }).then((res) => {
        if (res.ok) {
          soundRef.current?.playRouteConnected();
          if (editingLineIdRef.current === lineId) {
            refreshLineEditOverlay(lineId);
          }
        }
      });
    },
    [refreshLineEditOverlay, sendCommand]
  );

  const insertStopAtArmedIndex = useCallback(
    async (existingStopId?: string, target?: RoadPlacementTarget) => {
      const lineId = editingLineIdRef.current ?? selectedLineRef.current;
      const transport = transportRef.current;
      if (!lineId || !transport) {
        pushToast('Сначала выберите или создайте линию', 'warn');
        return;
      }
      const lineBefore = transport.getWorldState().lines[lineId];
      if (!lineBefore) return;

      if (target && !target.isValidStopSpot) {
        soundRef.current?.playError();
        pushToast(
          target.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
          'warn'
        );
        return;
      }

      const insertIndex =
        editInsertIndexRef.current !== null
          ? Math.max(0, Math.min(lineBefore.stopIds.length, editInsertIndexRef.current))
          : lineBefore.stopIds.length;

      const res = await sendCommand(
        existingStopId
          ? {
              type: 'INSERT_STOP_INTO_LINE',
              lineId,
              insertIndex,
              existingStopId,
            }
          : {
              type: 'INSERT_STOP_INTO_LINE',
              lineId,
              insertIndex,
              roadDraft: target
                ? {
                    tempId: `ins_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    stopKind: lineBefore.mode === 'tram' ? 'tram' : 'bus',
                    roadNodeId: target.roadNodeId,
                    edgeId: target.edgeId,
                    snapX: target.snapX,
                    snapY: target.snapY,
                    curbX: target.curbX,
                    curbY: target.curbY,
                    headingRad: target.headingRad,
                    bidirectional: false,
                    isOneWay: target.isOneWay,
                    oppositeCurbX: target.oppositeCurbX,
                    oppositeCurbY: target.oppositeCurbY,
                    oppositeHeadingRad: target.oppositeHeadingRad,
                    distAlongEdge: target.distAlongEdge,
                    cursorX: target.cursorX,
                    cursorY: target.cursorY,
                    label: target.streetName || `Станция #${insertIndex + 1}`,
                  }
                : undefined,
            }
      );

      if (res.ok) {
        if (existingStopId) soundRef.current?.playRouteConnected();
        else soundRef.current?.playStopPlaced();

        const nextSlot = insertIndex + 1;
        editInsertIndexRef.current = nextSlot;
        setEditInsertIndex(nextSlot);
        refreshLineEditOverlay(lineId);

        const updatedLine = transport.getWorldState().lines[lineId];
        if (updatedLine?.isBroken && updatedLine.issues.length > 0) {
          pushToast(`Конфликт линии: ${updatedLine.issues[0].message}`, 'warn');
        }
      }
    },
    [pushToast, refreshLineEditOverlay, sendCommand]
  );

  useEffect(() => {
    if (phase !== 'playing') return;
    const host = canvasHostRef.current;
    const pending = pendingCityRef.current;
    if (!host || !pending) return;

    const { transport } = pending;
    pendingCityRef.current = null;

    const scene = new SceneManager(host, () => transport.getLiveBusPoses(), {
      onClickRoadPlacement: (target) => {
        if (
          toolRef.current === 'place_bus_stop' ||
          toolRef.current === 'place_tram_stop'
        ) {
          if (!target.isValidStopSpot) {
            soundRef.current?.playError();
            pushToast(
              target.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
              'warn'
            );
            return;
          }
          void sendCommand({
            type: 'BUILD_STOP',
            stopKind: target.stopKind,
            roadNodeId: target.roadNodeId,
            edgeId: target.edgeId,
            snapX: target.snapX,
            snapY: target.snapY,
            distAlongEdge: target.distAlongEdge,
            cursorX: target.cursorX,
            cursorY: target.cursorY,
          }).then((res) => {
            if (res.ok) {
              soundRef.current?.playStopPlaced();
              pushToast(
                target.stopKind === 'tram'
                  ? 'Трамвайная станция построена'
                  : 'Автобусная остановка построена',
                'success'
              );
              if (res.createdId) {
                setSelectedStopId(res.createdId);
                selectedStopRef.current = res.createdId;
                const st = transport.getWorldState().stops[res.createdId];
                if (st) {
                  refreshStopDesireLines({ x: st.x, y: st.y, stopId: st.id });
                }
              }
            }
          });
        }
      },
      onPlanAddRoadStop: (target) => addPlannedRoadStop(target),
      onPlanAddExistingStop: (stopId) => addPlannedExistingStop(stopId),
      onEditLinePickExistingStop: (stopId) => void insertStopAtArmedIndex(stopId),
      onEditLinePickRoadStop: (target) => void insertStopAtArmedIndex(undefined, target),
      onClickBus: (busId) => selectBus(busId, true),
      onClickLine: (lineId) => {
        selectBus(null, false);
        selectedStopRef.current = null;
        setSelectedStopId(null);
        scene.setSelectedStopId(null);
        refreshStopDesireLines(null);
        selectLine(lineId);
        setOpenLinesPanelSeq((seq) => seq + 1);
      },
      onFollowCanceled: () => setFollowBusState(false),
      onClickStop: (stopId) => {
        if (toolRef.current === 'edit_line') {
          const lineId = selectedLineRef.current;
          if (!lineId) {
            pushToast('Сначала выберите или создайте линию', 'warn');
            return;
          }
          void sendCommand({ type: 'APPEND_STOP_TO_LINE', lineId, stopId }).then((res) => {
            if (res.ok) {
              soundRef.current?.playRouteConnected();
              const st = transport.getWorldState().stops[stopId];
              if (st) {
                refreshStopDesireLines({ x: st.x, y: st.y, stopId: st.id });
              }
            }
          });
        } else {
          selectBus(null, false);
          setSelectedStopId((prev) => {
            const next = prev === stopId ? null : stopId;
            selectedStopRef.current = next;
            scene.setSelectedStopId(next);
            if (next) {
              const st = transport.getWorldState().stops[next];
              if (st) refreshStopDesireLines({ x: st.x, y: st.y, stopId: st.id });
            } else {
              refreshStopDesireLines(null);
            }
            return next;
          });
        }
      },
      onClickUnlockTile: (tileKey) => {
        void sendCommand({ type: 'UNLOCK_TILE', tileKey }).then((res) => {
          if (res.ok) {
            soundRef.current?.playRouteConnected();
          }
        });
      },
      onHoverInfo: (info) => setHoverHint(info),
      onHoverStopPlacement: (pt) => {
        if (pt) {
          refreshStopDesireLines({ x: pt.x, y: pt.y });
        } else if (selectedStopRef.current) {
          const st = transport.getWorldState().stops[selectedStopRef.current];
          if (st) refreshStopDesireLines({ x: st.x, y: st.y, stopId: st.id });
          else refreshStopDesireLines(null);
        } else {
          refreshStopDesireLines(null);
        }
      },
      onDebugProbeChange: (summary) => setDebugProbe(summary),
    });

    sceneRef.current = scene;

    const initialWorld = transport.getWorldState();
    for (const tile of Object.values(initialWorld.tiles)) {
      scene.mountTile(tile);
    }

    const unsubTile = transport.subscribeTileAdded((tile) => {
      scene.mountTile(tile);
    });

    const unsubSnap = transport.subscribeSnapshot((snap) => {
      setSnapshot(snap);
      const ws = transport.getWorldState();

      let analytics;
      const now = performance.now();
      if (
        overlayModeRef.current !== 'none' &&
        now - lastOverlayRefreshMsRef.current > 1800
      ) {
        lastOverlayRefreshMsRef.current = now;
        analytics = transport.getOverlayAnalytics();
      }

      scene.syncWorld(ws.roadGraph, ws.demandCells, ws.lines, snap, analytics);
      setSelectedLineId((curr) => {
        if (curr && snap.lines.some((l) => l.id === curr)) {
          scene.setSelectedLineId(curr);
          return curr;
        }
        const ownFirst = snap.lines.find((l) => l.companyId === snap.companyId);
        const firstId = ownFirst?.id ?? snap.lines[0]?.id ?? null;
        selectedLineRef.current = firstId;
        scene.setSelectedLineId(firstId);
        return firstId;
      });
      if (selectedBusRef.current && !snap.buses.some((b) => b.id === selectedBusRef.current)) {
        selectedBusRef.current = null;
        setSelectedBusId(null);
        setFollowBusState(false);
        scene.setSelectedBus(null, false);
      }

      // Refresh open Line/Stop Statistics modals & 3D Line Load Map cleanly every ~1.2s
      const statsLineId = lineStatsLineRef.current;
      const loadLineId = lineLoadLineRef.current;
      if (
        (statsLineId || loadLineId || stopStatsStopRef.current) &&
        now - lastAnalyticsRefreshMsRef.current > 1200
      ) {
        lastAnalyticsRefreshMsRef.current = now;
        let cachedStatsLa: LineDetailedAnalytics | null = null;
        if (statsLineId) {
          cachedStatsLa = transport.getLineAnalytics(statsLineId);
          setLineAnalytics(cachedStatsLa);
          if (!cachedStatsLa) {
            lineStatsLineRef.current = null;
            setLineStatsModalLineId(null);
          }
        }
        if (loadLineId) {
          const loadLa =
            loadLineId === statsLineId
              ? cachedStatsLa
              : transport.getLineAnalytics(loadLineId);
          scene.setLineLoadOverlay(loadLa);
          if (!statsLineId) {
            setLineAnalytics(loadLa);
          }
          if (!loadLa) {
            lineLoadLineRef.current = null;
            setLineLoadMapLineId(null);
            scene.setLineLoadOverlay(null);
          }
        }
        if (stopStatsStopRef.current) {
          const sa = transport.getStopAnalytics(stopStatsStopRef.current);
          setStopAnalytics(sa);
          if (!sa) {
            stopStatsStopRef.current = null;
            setStopStatsModalStopId(null);
          }
        }
      }

      // Keep TF3 Line Editor transfer-aware demand overlay synced & handle line deletion
      if (editingLineIdRef.current) {
        const editId = editingLineIdRef.current;
        if (!snap.lines.some((l) => l.id === editId)) {
          closeLineEditor();
        } else if (now - lastEditOverlayRefreshMsRef.current > 1800) {
          refreshLineEditOverlay(editId);
        }
      }
    });

    const unsubEv = transport.subscribeVisualEvents((events) => {
      scene.pushVisualEvents(events);
      for (const ev of events) {
        if (ev.kind === 'milestone' || ev.kind === 'tile_unlocked') {
          soundRef.current?.playRouteConnected();
          pushToast(ev.text, 'success');
        } else if (ev.kind === 'city_event') {
          soundRef.current?.playCityEvent();
          pushToast(ev.text, 'info');
        }
      }
    });

    transport.start();

    return () => {
      unsubTile();
      unsubSnap();
      unsubEv();
    };
  }, [
    phase,
    canvasHostRef,
    pushToast,
    refreshStopDesireLines,
    sendCommand,
    addPlannedRoadStop,
    addPlannedExistingStop,
    insertStopAtArmedIndex,
    closeLineEditor,
    refreshLineEditOverlay,
    selectBus,
  ]);

  useEffect(() => {
    return () => teardownSession();
  }, [teardownSession]);

  const startNewCity = useCallback(
    async (city: CityConfig) => {
      teardownSession();
      setUrlRoomCode(null);
      setPhase('loading');
      setLoadingStatus(`Загрузка тайлов ${city.name}...`);

      try {
        const provider = providerRef.current!;
        const centerTile = await provider.loadTile(
          city.centerTile,
          city.originLat,
          city.originLon
        );

        const engine = new CoreEngine(city, [centerTile], 'player-1', true);
        const transport = new LocalGameTransport(engine, provider, 'player-1');
        transportRef.current = transport;
        pendingCityRef.current = { transport };
        setPhase('playing');
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Ошибка загрузки карты',
          'warn'
        );
        setPhase('title');
      }
    },
    [pushToast, teardownSession]
  );

  const createMultiplayerRoom = useCallback(
    async (city: CityConfig, playerName: string) => {
      teardownSession();
      setPhase('loading');
      setLoadingStatus(`Создание комнаты в ${city.name}...`);

      try {
        const provider = providerRef.current!;
        const wsTransport = await WebSocketGameTransport.createRoom({
          city,
          playerName,
          tileProvider: provider,
        });
        transportRef.current = wsTransport;
        sessionUnsubRef.current = wsTransport.subscribeSession((info) => setMultiplayer(info));
        pendingCityRef.current = { transport: wsTransport };
        setUrlRoomCode(wsTransport.roomCode);
        setPhase('playing');
        pushToast(`Комната ${wsTransport.roomCode} создана — скопируйте ссылку для друзей`, 'success');
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Не удалось создать мультиплеерную комнату',
          'warn'
        );
        setPhase('title');
      }
    },
    [pushToast, teardownSession]
  );

  const joinMultiplayerRoom = useCallback(
    async (roomCode: string, playerName: string) => {
      const cleaned = roomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
      if (cleaned.length < 4) {
        pushToast('Введите корректный код комнаты', 'warn');
        return;
      }
      teardownSession();
      setPhase('loading');
      setLoadingStatus(`Подключение к комнате ${cleaned}...`);

      try {
        const provider = providerRef.current!;
        const wsTransport = await WebSocketGameTransport.joinRoom({
          roomCode: cleaned,
          playerName,
          tileProvider: provider,
        });
        transportRef.current = wsTransport;
        sessionUnsubRef.current = wsTransport.subscribeSession((info) => setMultiplayer(info));
        pendingCityRef.current = { transport: wsTransport };
        setUrlRoomCode(wsTransport.roomCode);
        setPhase('playing');
        pushToast(`Вы вошли в комнату ${wsTransport.roomCode} (${wsTransport.city.name})`, 'success');
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Не удалось войти в комнату',
          'warn'
        );
        setPhase('title');
      }
    },
    [pushToast, teardownSession]
  );

  const startCustomLatLon = useCallback(
    async (name: string, lat: number, lon: number) => {
      const city: CityConfig = {
        id: `custom_${lat.toFixed(3)}_${lon.toFixed(3)}`,
        name,
        district: `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
        country: 'OSM',
        originLat: lat,
        originLon: lon,
        centerTile: latLonToTile(lat, lon, 14),
        seed: Math.abs(Math.round(lat * 10000 + lon * 10000)),
      };
      await startNewCity(city);
    },
    [startNewCity]
  );

  const loadSaveData = useCallback(
    async (save: SerializedSaveData) => {
      teardownSession();
      setUrlRoomCode(null);
      setPhase('loading');
      setLoadingStatus(
        `Восстановление ${save.city.name} (${save.unlockedTileKeys.length} сект.)...`
      );

      try {
        const provider = providerRef.current!;
        const loadedTiles = await Promise.all(
          save.unlockedTileKeys.map((tk) =>
            provider.loadTile(
              parseTileKey(tk),
              save.city.originLat,
              save.city.originLon
            )
          )
        );
        const engine = new CoreEngine(save.city, [loadedTiles[0]], 'player-1', false);
        engine.loadSerialized(save, loadedTiles);
        const transport = new LocalGameTransport(engine, provider, 'player-1');
        transportRef.current = transport;
        pendingCityRef.current = { transport };
        setPhase('playing');
        pushToast(`Сохранение «${save.city.name}» загружено`, 'success');
      } catch {
        pushToast('Не удалось загрузить файл сохранения', 'warn');
        setPhase('title');
      }
    },
    [pushToast, teardownSession]
  );

  const loadFromLocalStorage = useCallback(async () => {
    try {
      const raw = localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as SerializedSaveData;
      if (parsed.version !== 2) throw new Error('Invalid save version');
      await loadSaveData(parsed);
    } catch {
      pushToast('Сохранённая игра повреждена или устарела', 'warn');
    }
  }, [loadSaveData, pushToast]);

  const saveGame = useCallback(
    (downloadFile = false) => {
      const transport = transportRef.current;
      if (!transport) return;
      const data = transport.serializeSave();
      const json = JSON.stringify(data, null, 2);
      try {
        localStorage.setItem(AUTOSAVE_KEY, json);
        setHasSavedGame(true);
      } catch {
        // Ignore storage quota errors
      }

      if (downloadFile) {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `transit-${data.city.id}-day${data.day}.json`;
        a.click();
        URL.revokeObjectURL(url);
        pushToast('Сохранение экспортировано в JSON', 'success');
      } else {
        pushToast('Игра сохранена в браузере', 'success');
      }
    },
    [pushToast]
  );

  const importSaveFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as SerializedSaveData;
        if (parsed.version !== 2 || !parsed.city) {
          throw new Error('Неверный формат файла сохранения');
        }
        await loadSaveData(parsed);
      } catch {
        pushToast('Неверный формат JSON сохранения', 'warn');
      }
    },
    [loadSaveData, pushToast]
  );

  const setTool = useCallback(
    (next: InteractionTool) => {
      if (next !== 'plan_line' && planRef.current.active) {
        cancelBlueprintPlan(true);
      }
      if (next === 'plan_line') {
        startBlueprintPlan(planRef.current.mode);
        return;
      }
      if (next === 'edit_line') {
        const lineId = editingLineIdRef.current ?? selectedLineRef.current;
        if (lineId && transportRef.current) {
          const line = transportRef.current.getWorldState().lines[lineId];
          if (line) {
            openLineEditor(lineId, line.stopIds.length);
            return;
          }
        }
      } else if (editInsertIndexRef.current !== null) {
        editInsertIndexRef.current = null;
        setEditInsertIndex(null);
      }
      if (next !== 'edit_line' && next !== 'inspect' && editingLineIdRef.current) {
        closeLineEditor();
      }
      toolRef.current = next;
      setToolState(next);
      sceneRef.current?.setTool(next);
      if (next === 'inspect' && !selectedStopRef.current) {
        refreshStopDesireLines(null);
      }
    },
    [cancelBlueprintPlan, closeLineEditor, openLineEditor, refreshStopDesireLines, startBlueprintPlan]
  );

  const selectStop = useCallback(
    (stopId: string | null) => {
      selectedStopRef.current = stopId;
      setSelectedStopId(stopId);
      sceneRef.current?.setSelectedStopId(stopId);
      if (stopId && transportRef.current) {
        selectBus(null, false);
        const st = transportRef.current.getWorldState().stops[stopId];
        if (st) {
          refreshStopDesireLines({ x: st.x, y: st.y, stopId: st.id });
          return;
        }
      }
      refreshStopDesireLines(null);
    },
    [refreshStopDesireLines, selectBus]
  );

  const toggleDebugGraph = useCallback(() => {
    setDebugGraphVisible((prev) => {
      const next = !prev;
      sceneRef.current?.setDebugGraphVisible(next);
      if (!next) setDebugProbe(null);
      return next;
    });
  }, []);

  const clearDebugProbe = useCallback(() => {
    sceneRef.current?.clearDebugProbe();
    setDebugProbe(null);
  }, []);

  const toggleMute = useCallback(() => {
    if (!soundRef.current) return;
    setMuted(soundRef.current.toggleMute());
  }, []);

  const actions = {
    setSpeed: (speed: SimSpeed) => void sendCommand({ type: 'SET_SPEED', speed }),
    createLine: async (mode: TransitMode = 'bus') => {
      const res = await sendCommand({ type: 'CREATE_LINE', mode });
      if (res.ok && res.createdId) {
        selectLine(res.createdId);
        setTool('edit_line');
        pushToast(
          `Создана линия (${TRANSIT_MODE_LABELS[mode].name}) — кликайте по остановкам`,
          'info'
        );
      }
    },
    startBlueprintPlan,
    setPlanMode,
    togglePlanLoop,
    undoPlanStop,
    cancelBlueprintPlan: () => cancelBlueprintPlan(true),
    confirmBlueprintPlan,
    toggleLineLoop: (lineId: string) => void sendCommand({ type: 'TOGGLE_LINE_LOOP', lineId }),
    setLineFare: (lineId: string, fareCents: number) =>
      void sendCommand({ type: 'SET_LINE_FARE', lineId, fareCents }),
    setAllFares: (fareCents: number) => {
      void sendCommand({ type: 'SET_ALL_FARES', fareCents }).then((res) => {
        if (res.ok) {
          pushToast(`Единый билет €${(fareCents / 100).toFixed(2)} применён ко всем линиям`, 'success');
        }
      });
    },
    toggleHeadwayHold: (lineId: string) =>
      void sendCommand({ type: 'TOGGLE_HEADWAY_HOLD', lineId }),
    deleteLine: (lineId: string) => void sendCommand({ type: 'DELETE_LINE', lineId }),
    removeStop: (stopId: string) => {
      void sendCommand({ type: 'REMOVE_STOP', stopId }).then((res) => {
        if (res.ok) selectStop(null);
      });
    },
    buyBus: (modelId: BusModelId, lineId: string) => {
      void sendCommand({ type: 'BUY_BUS', modelId, lineId }).then((res) => {
        if (res.ok) {
          soundRef.current?.playVehicleDeployed();
          pushToast('Транспорт выпущен на маршрут', 'success');
        }
      });
    },
    assignBus: (busId: string, lineId: string) =>
      void sendCommand({ type: 'ASSIGN_BUS', busId, lineId }),
    sellBus: (busId: string) => {
      void sendCommand({ type: 'SELL_BUS', busId }).then((res) => {
        if (res.ok && selectedBusRef.current === busId) {
          selectBus(null, false);
        }
      });
    },
    selectBus,
    toggleFollowBus,
    unlockTile: (tileKey: TileKey) => void sendCommand({ type: 'UNLOCK_TILE', tileKey }),
    takeLoan: (tierId: LoanTierId) => {
      void sendCommand({ type: 'TAKE_LOAN', tierId }).then((res) => {
        if (res.ok) pushToast('Кредит зачислен на счёт компании', 'success');
      });
    },
    repayLoan: (loanId: string) => {
      void sendCommand({ type: 'REPAY_LOAN', loanId }).then((res) => {
        if (res.ok) pushToast('Кредит досрочно погашен', 'success');
      });
    },
    zoomIn: () => sceneRef.current?.zoomBy(0.78),
    zoomOut: () => sceneRef.current?.zoomBy(1.28),
    resetCamera: () => sceneRef.current?.resetCamera(),
    focusPoint: (x: number, y: number, dist?: number) => {
      setFollowBusState(false);
      sceneRef.current?.setFollowBus(false);
      sceneRef.current?.focusPoint(x, y, dist);
    },
    returnToMenu: () => {
      teardownSession();
      setUrlRoomCode(null);
      setPhase('title');
    },
    copyInviteLink: () => {
      if (!multiplayer) return;
      const inviteUrl = `${window.location.origin}/?room=${multiplayer.roomCode}`;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        void navigator.clipboard
          .writeText(inviteUrl)
          .then(() => pushToast(`Ссылка на комнату ${multiplayer.roomCode} скопирована`, 'success'))
          .catch(() => pushToast(`Код комнаты: ${multiplayer.roomCode}`, 'info'));
      } else {
        pushToast(`Код комнаты: ${multiplayer.roomCode}`, 'info');
      }
    },
    saveGame,
    importSaveFile,
    openLineStats,
    openStopStats,
    setLineLoadMap,
    openLineEditor,
    closeLineEditor,
    armLineInsertAt,
    setLineStops,
  };

  return {
    phase,
    loadingStatus,
    snapshot,
    multiplayer,
    initialRoomCode,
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
    setOverlayMode: applyOverlayMode,
    lineStatsModalLineId,
    stopStatsModalStopId,
    lineLoadMapLineId,
    openLinesPanelSeq,
    lineAnalytics,
    stopAnalytics,
    debugGraphVisible,
    toggleDebugGraph,
    debugProbe,
    clearDebugProbe,
    hoverHint,
    muted,
    toggleMute,
    toasts,
    hasSavedGame,
    startNewCity,
    createMultiplayerRoom,
    joinMultiplayerRoom,
    startCustomLatLon,
    loadFromLocalStorage,
    actions,
  };
}
