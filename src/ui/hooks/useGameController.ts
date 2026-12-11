import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CoreEngine,
  DEFAULT_FARE_CENTS,
  ECONOMY_CONFIG,
  HttpMvtTileProvider,
  parseTileKey,
  searchMapWorld,
  type BusModelId,
  type CityConfig,
  type DepotCandidateEval,
  type GameCommand,
  type GameHudSnapshot,
  type LineDetailedAnalytics,
  type LoanTierId,
  type MapSearchResult,
  type ModeSplitDetailedAnalytics,
  type OverlayMapMode,
  type SerializedSaveData,
  type SimSpeed,
  type StopDetailedAnalytics,
  type TileKey,
} from '../../core';
import { LocalGameTransport } from '../../net/localTransport';
import type { IGameTransport } from '../../net/transport';
import type { MultiplayerSessionInfo } from '../../net/protocol';
import { WebSocketGameTransport } from '../../net/wsTransport';
import {
  SceneManager,
  type DebugProbeSummary,
  type InteractionTool,
} from '../../scene';
import { SoundEngine } from '../../audio/SoundEngine';
import { saveStoredPlayerColor } from '../components/ColorPickerField';
import {
  getDefaultAppSettings,
  loadAppSettings,
  saveAppSettings,
  type AppSettings,
  type ProfilerTelemetrySnapshot,
} from '../settings';
import { useBlueprintPlanner, type BlueprintPlanState } from './useBlueprintPlanner';
import { useLineEditor } from './useLineEditor';

export type { BlueprintPlanState };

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

type CommandPayload = GameCommand extends infer C
  ? C extends GameCommand
    ? Omit<C, 'companyId'>
    : never
  : never;

export function useGameController(canvasHostRef: React.RefObject<HTMLDivElement | null>) {
  const [phase, setPhase] = useState<'title' | 'loading' | 'playing'>('title');
  const [loadingStatus, setLoadingStatus] = useState('Загрузка векторных тайлов OSM...');
  const [snapshot, setSnapshot] = useState<GameHudSnapshot | null>(null);
  const [tool, setToolState] = useState<InteractionTool>('inspect');
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [followBus, setFollowBusState] = useState(false);
  const [cabinView, setCabinViewState] = useState(false);
  const [cabinHudHidden, setCabinHudHiddenState] = useState(true);
  const [overlayMode, setOverlayModeState] = useState<OverlayMapMode>('none');
  const [settings, setSettingsState] = useState<AppSettings>(() => loadAppSettings());
  const [desireArcsVisible, setDesireArcsVisible] = useState<boolean>(
    () => loadAppSettings().desireArcsEnabled
  );
  const [hiddenLineIds, setHiddenLineIds] = useState<string[]>([]);
  const [debugGraphVisible, setDebugGraphVisible] = useState(false);
  const [debugProbe, setDebugProbe] = useState<DebugProbeSummary | null>(null);
  const [hoverHint, setHoverHint] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const [lineStatsModalLineId, setLineStatsModalLineId] = useState<string | null>(null);
  const [stopStatsModalStopId, setStopStatsModalStopId] = useState<string | null>(null);
  const [lineLoadMapLineId, setLineLoadMapLineId] = useState<string | null>(null);
  const [openLinesPanelSeq, setOpenLinesPanelSeq] = useState(0);
  const [lineAnalytics, setLineAnalytics] = useState<LineDetailedAnalytics | null>(null);
  const [stopAnalytics, setStopAnalytics] = useState<StopDetailedAnalytics | null>(null);
  const [financeModalOpen, setFinanceModalOpen] = useState(false);
  const [modeSplitTargetLineId, setModeSplitTargetLineId] = useState<string | null | undefined>(
    undefined
  );
  const [modeSplitAnalytics, setModeSplitAnalytics] = useState<ModeSplitDetailedAnalytics | null>(
    null
  );
  const [globalFareDraft, setGlobalFareDraft] = useState<number>(DEFAULT_FARE_CENTS);
  const [vehicleShopOpen, setVehicleShopOpen] = useState(false);
  const [pendingDepotCandidate, setPendingDepotCandidate] = useState<DepotCandidateEval | null>(
    null
  );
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
  const lineStatsLineRef = useRef<string | null>(null);
  const stopStatsStopRef = useRef<string | null>(null);
  const lineLoadLineRef = useRef<string | null>(null);
  const modeSplitTargetRef = useRef<string | null | undefined>(undefined);
  const fareDraftDirtyRef = useRef<boolean>(false);
  const lastAnalyticsRefreshMsRef = useRef<number>(0);
  const overlayModeRef = useRef<OverlayMapMode>('none');
  const desireArcsVisibleRef = useRef<boolean>(settings.desireArcsEnabled);
  const hiddenLineIdsRef = useRef<string[]>([]);
  const lastOverlayRefreshMsRef = useRef<number>(0);

  const pendingCityRef = useRef<{ transport: IGameTransport } | null>(null);
  const closeLineEditorRef = useRef<(() => void) | null>(null);
  const cancelBlueprintPlanRef = useRef<((restoreOverlay?: boolean) => void) | null>(null);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;

  if (!providerRef.current) providerRef.current = new HttpMvtTileProvider();
  if (!soundRef.current) {
    soundRef.current = new SoundEngine();
    soundRef.current.setMuted(!settings.soundEnabled);
  }

  const updateSettings = useCallback(
    (nextOrUpdater: AppSettings | ((prev: AppSettings) => AppSettings)) => {
      setSettingsState((prev) => {
        const next =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        settingsRef.current = next;
        saveAppSettings(next);
        if (next.desireArcsEnabled !== desireArcsVisibleRef.current) {
          desireArcsVisibleRef.current = next.desireArcsEnabled;
          setDesireArcsVisible(next.desireArcsEnabled);
          sceneRef.current?.setDesireArcsVisible(next.desireArcsEnabled);
        }
        return next;
      });
    },
    []
  );

  const resetSettings = useCallback(() => {
    const defaults = getDefaultAppSettings();
    settingsRef.current = defaults;
    desireArcsVisibleRef.current = defaults.desireArcsEnabled;
    setDesireArcsVisible(defaults.desireArcsEnabled);
    sceneRef.current?.setDesireArcsVisible(defaults.desireArcsEnabled);
    saveAppSettings(defaults);
    setSettingsState(defaults);
  }, []);

  useEffect(() => {
    soundRef.current?.setMuted(!settings.soundEnabled);
  }, [settings.soundEnabled]);

  useEffect(() => {
    sceneRef.current?.applyGraphicsSettings(settings.graphics);
  }, [settings.graphics]);

  useEffect(() => {
    if (phase !== 'playing' || !settings.autosaveEnabled || multiplayer) return;
    const timer = window.setInterval(() => {
      const transport = transportRef.current;
      if (!transport) return;
      try {
        const data: SerializedSaveData = {
          ...transport.serializeSave(),
          activeCompanyId: transport.companyId,
        };
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(data));
        setHasSavedGame(true);
      } catch {
        // Ignore storage quota errors during background autosave
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [phase, settings.autosaveEnabled, multiplayer]);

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

  const applyOverlayMode = useCallback((next: OverlayMapMode) => {
    overlayModeRef.current = next;
    setOverlayModeState(next);
    if (next === 'none') {
      sceneRef.current?.setOverlayMode('none');
    } else if (transportRef.current) {
      lastOverlayRefreshMsRef.current = performance.now();
      const ws = transportRef.current.getWorldState();
      const analytics = next === 'traffic' ? [] : transportRef.current.getOverlayAnalytics();
      sceneRef.current?.setOverlayMode(next, analytics, ws.simTimeSec);
    }
  }, []);

  const selectLine = useCallback((lineId: string | null) => {
    selectedLineRef.current = lineId;
    setSelectedLineId(lineId);
    sceneRef.current?.setSelectedLineId(lineId);
  }, []);

  const selectBus = useCallback(
    (busId: string | null, follow = true) => {
      selectedBusRef.current = busId;
      setSelectedBusId(busId);
      const shouldFollow = Boolean(busId && follow);
      setFollowBusState(shouldFollow);
      setCabinViewState(false);
      sceneRef.current?.setCabinView(false);
      sceneRef.current?.setSelectedBus(busId, shouldFollow);
      if (busId) {
        selectedStopRef.current = null;
        setSelectedStopId(null);
        sceneRef.current?.setSelectedStopId(null);
        refreshStopDesireLines(null);
      }
    },
    [refreshStopDesireLines]
  );

  const toggleFollowBus = useCallback(() => {
    if (!selectedBusRef.current) return;
    setFollowBusState((prev) => {
      const next = !prev;
      if (!next) {
        setCabinViewState(false);
        sceneRef.current?.setCabinView(false);
      }
      sceneRef.current?.setFollowBus(next);
      return next;
    });
  }, []);

  const toggleCabinView = useCallback(() => {
    if (!selectedBusRef.current) return;
    setCabinViewState((prev) => {
      const next = !prev;
      if (next) {
        setFollowBusState(true);
        setCabinHudHiddenState(true);
        sceneRef.current?.setCabinHideWorldUi(true);
      }
      sceneRef.current?.setCabinView(next);
      return next;
    });
  }, []);

  const toggleCabinHud = useCallback(() => {
    setCabinHudHiddenState((prev) => {
      const next = !prev;
      sceneRef.current?.setCabinHideWorldUi(next);
      return next;
    });
  }, []);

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

  const clearSelectionsForModeSwitch = useCallback(() => {
    selectBus(null, false);
    selectedStopRef.current = null;
    setSelectedStopId(null);
    sceneRef.current?.setSelectedStopId(null);
    if (lineLoadLineRef.current) {
      lineLoadLineRef.current = null;
      setLineLoadMapLineId(null);
      sceneRef.current?.setLineLoadOverlay(null);
    }
    refreshStopDesireLines(null);
  }, [refreshStopDesireLines, selectBus]);

  const closeLineEditorIfOpen = useCallback(() => {
    closeLineEditorRef.current?.();
  }, []);

  const cancelBlueprintPlanIfActive = useCallback(() => {
    cancelBlueprintPlanRef.current?.(false);
  }, []);

  const bumpOpenLinesPanel = useCallback(() => {
    setOpenLinesPanelSeq((seq) => seq + 1);
  }, []);

  const blueprint = useBlueprintPlanner({
    transportRef,
    sceneRef,
    soundRef,
    toolRef,
    overlayModeRef,
    setToolState,
    applyOverlayMode,
    clearSelectionsForPlanning: clearSelectionsForModeSwitch,
    closeLineEditorIfOpen,
    selectLine,
    sendCommand,
    pushToast,
  });

  const lineEditor = useLineEditor({
    transportRef,
    sceneRef,
    soundRef,
    toolRef,
    selectedLineRef,
    setToolState,
    cancelBlueprintPlanIfActive,
    clearSelectionsForEditing: clearSelectionsForModeSwitch,
    selectLine,
    bumpOpenLinesPanel,
    sendCommand,
    pushToast,
  });

  closeLineEditorRef.current = () => {
    if (lineEditor.editingLineIdRef.current) {
      lineEditor.closeLineEditor();
    }
  };
  cancelBlueprintPlanRef.current = (restoreOverlay = false) => {
    if (blueprint.planRef.current.active) {
      blueprint.cancelBlueprintPlan(restoreOverlay);
    }
  };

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

  const openFinanceModal = useCallback(() => {
    setFinanceModalOpen(true);
  }, []);

  const closeFinanceModal = useCallback(() => {
    setFinanceModalOpen(false);
  }, []);

  const openModeSplit = useCallback((lineId: string | null = null) => {
    modeSplitTargetRef.current = lineId;
    setModeSplitTargetLineId(lineId);
    const data = transportRef.current?.getModeSplitAnalytics(lineId) ?? null;
    setModeSplitAnalytics(data);
  }, []);

  const selectModeSplitLine = useCallback((lineId: string | null) => {
    modeSplitTargetRef.current = lineId;
    setModeSplitTargetLineId(lineId);
    const data = transportRef.current?.getModeSplitAnalytics(lineId) ?? null;
    setModeSplitAnalytics(data);
  }, []);

  const closeModeSplit = useCallback(() => {
    modeSplitTargetRef.current = undefined;
    setModeSplitTargetLineId(undefined);
    setModeSplitAnalytics(null);
  }, []);

  const updateGlobalFareDraft = useCallback((fareCents: number) => {
    fareDraftDirtyRef.current = true;
    setGlobalFareDraft(fareCents);
  }, []);

  const openVehicleShop = useCallback(
    (lineId?: string) => {
      if (lineId) selectLine(lineId);
      setVehicleShopOpen(true);
    },
    [selectLine]
  );

  const closeVehicleShop = useCallback(() => {
    setVehicleShopOpen(false);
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
    setHiddenLineIds([]);
    hiddenLineIdsRef.current = [];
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
    modeSplitTargetRef.current = undefined;
    fareDraftDirtyRef.current = false;
    setLineStatsModalLineId(null);
    setStopStatsModalStopId(null);
    setLineLoadMapLineId(null);
    setLineAnalytics(null);
    setStopAnalytics(null);
    setFinanceModalOpen(false);
    setModeSplitTargetLineId(undefined);
    setModeSplitAnalytics(null);
    setGlobalFareDraft(DEFAULT_FARE_CENTS);
    setVehicleShopOpen(false);
    setPendingDepotCandidate(null);
    lineEditor.resetLineEditor();
    blueprint.resetPlan();
  }, [blueprint.resetPlan, lineEditor.resetLineEditor]);

  useEffect(() => {
    if (phase !== 'playing') return;
    const host = canvasHostRef.current;
    const pending = pendingCityRef.current;
    if (!host || !pending) return;

    const { transport } = pending;
    pendingCityRef.current = null;

    const scene = new SceneManager(host, () => transport.getLiveBusPoses(), {
      onSelectDepotCandidate: (candidate) => {
        if (!candidate.ok) {
          soundRef.current?.playError();
          pushToast(candidate.reason ?? 'Здание не подходит для переоборудования в депо', 'warn');
          return;
        }
        soundRef.current?.playStopPlaced();
        setPendingDepotCandidate(candidate);
        scene.setPendingDepotPreview(candidate);
      },
      onClickRoadPlacement: (target) => {
        if (toolRef.current === 'place_bus_stop' || toolRef.current === 'place_tram_stop') {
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
      onPlanAddRoadStop: (target) => blueprint.addPlannedRoadStop(target),
      onPlanAddExistingStop: (stopId) => blueprint.addPlannedExistingStop(stopId),
      onEditLinePickExistingStop: (stopId) => void lineEditor.insertStopAtArmedIndex(stopId),
      onEditLinePickRoadStop: (target) => void lineEditor.insertStopAtArmedIndex(undefined, target),
      onClickBus: (busId) => selectBus(busId, true),
      onClickLine: (lineId) => {
        selectBus(null, false);
        selectedStopRef.current = null;
        setSelectedStopId(null);
        scene.setSelectedStopId(null);
        refreshStopDesireLines(null);
        selectLine(lineId);
        bumpOpenLinesPanel();
      },
      onFollowCanceled: () => {
        setFollowBusState(false);
        setCabinViewState(false);
      },
      onClickStop: (stopId) => {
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
    scene.setDesireArcsVisible(desireArcsVisibleRef.current);
    scene.setHiddenLineIds(new Set(hiddenLineIdsRef.current));
    scene.applyGraphicsSettings(settingsRef.current.graphics);

    const initialWorld = transport.getWorldState();
    const ignoreOneWay = Boolean(initialWorld.city.ignoreOneWay);
    for (const tile of Object.values(initialWorld.tiles)) {
      scene.mountTile(tile, ignoreOneWay);
    }

    const unsubTile = transport.subscribeTileAdded((tile) => {
      scene.mountTile(tile, ignoreOneWay);
    });

    const unsubSnap = transport.subscribeSnapshot((snap) => {
      setSnapshot(snap);
      if (!fareDraftDirtyRef.current) {
        const ownFirst = snap.lines.find((l) => l.companyId === snap.companyId);
        setGlobalFareDraft(ownFirst ? ownFirst.fareCents : DEFAULT_FARE_CENTS);
      }
      const ws = transport.getWorldState();

      let analytics;
      const now = performance.now();
      if (overlayModeRef.current !== 'none' && now - lastOverlayRefreshMsRef.current > 1800) {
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
        setCabinViewState(false);
        scene.setCabinView(false);
        scene.setSelectedBus(null, false);
      }

      const statsLineId = lineStatsLineRef.current;
      const loadLineId = lineLoadLineRef.current;
      const modeSplitTarget = modeSplitTargetRef.current;
      if (
        (statsLineId ||
          loadLineId ||
          stopStatsStopRef.current ||
          modeSplitTarget !== undefined) &&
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
        if (modeSplitTarget !== undefined) {
          let ms = transport.getModeSplitAnalytics(modeSplitTarget);
          if (!ms && modeSplitTarget !== null) {
            modeSplitTargetRef.current = null;
            setModeSplitTargetLineId(null);
            ms = transport.getModeSplitAnalytics(null);
          }
          setModeSplitAnalytics(ms);
        }
      }

      if (lineEditor.editingLineIdRef.current) {
        const editId = lineEditor.editingLineIdRef.current;
        if (!snap.lines.some((l) => l.id === editId)) {
          lineEditor.closeLineEditor();
        } else if (now - lineEditor.lastEditOverlayRefreshMsRef.current > 1800) {
          lineEditor.refreshLineEditOverlay(editId);
        }
      }
    });

    const unsubEv = transport.subscribeVisualEvents((events) => {
      scene.pushVisualEvents(events);
      for (const ev of events) {
        if (ev.kind === 'milestone' || ev.kind === 'tile_unlocked' || ev.kind === 'contract') {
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
    blueprint.addPlannedRoadStop,
    blueprint.addPlannedExistingStop,
    lineEditor.insertStopAtArmedIndex,
    lineEditor.closeLineEditor,
    lineEditor.refreshLineEditOverlay,
    lineEditor.editingLineIdRef,
    lineEditor.lastEditOverlayRefreshMsRef,
    selectBus,
    selectLine,
    bumpOpenLinesPanel,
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
        pushToast(err instanceof Error ? err.message : 'Ошибка загрузки карты', 'warn');
        setPhase('title');
      }
    },
    [pushToast, teardownSession]
  );

  const createMultiplayerRoom = useCallback(
    async (city: CityConfig, playerName: string, playerColor?: string) => {
      teardownSession();
      setPhase('loading');
      setLoadingStatus(`Создание комнаты в ${city.name}...`);

      try {
        const provider = providerRef.current!;
        const wsTransport = await WebSocketGameTransport.createRoom({
          city,
          playerName,
          playerColor,
          tileProvider: provider,
        });
        transportRef.current = wsTransport;
        sessionUnsubRef.current = wsTransport.subscribeSession((info) => setMultiplayer(info));
        pendingCityRef.current = { transport: wsTransport };
        setUrlRoomCode(wsTransport.roomCode);
        setPhase('playing');
        pushToast(
          `Комната ${wsTransport.roomCode} создана — скопируйте ссылку для друзей`,
          'success'
        );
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
    async (roomCode: string, playerName: string, playerColor?: string) => {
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
          playerColor,
          tileProvider: provider,
        });
        transportRef.current = wsTransport;
        sessionUnsubRef.current = wsTransport.subscribeSession((info) => setMultiplayer(info));
        pendingCityRef.current = { transport: wsTransport };
        setUrlRoomCode(wsTransport.roomCode);
        setPhase('playing');
        pushToast(
          `Вы вошли в комнату ${wsTransport.roomCode} (${wsTransport.city.name})`,
          'success'
        );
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
            provider.loadTile(parseTileKey(tk), save.city.originLat, save.city.originLon)
          )
        );
        const activeCompanyId =
          save.activeCompanyId && save.companies[save.activeCompanyId]
            ? save.activeCompanyId
            : save.companies['player-1']
              ? 'player-1'
              : Object.keys(save.companies)[0] ?? 'player-1';
        const engine = new CoreEngine(save.city, [loadedTiles[0]], activeCompanyId, false);
        engine.loadSerialized(save, loadedTiles);
        const transport = new LocalGameTransport(engine, provider, activeCompanyId);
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
      const data: SerializedSaveData = {
        ...transport.serializeSave(),
        activeCompanyId: transport.companyId,
      };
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
      if (next !== 'plan_line' && blueprint.planRef.current.active) {
        blueprint.cancelBlueprintPlan(true);
      }
      if (next === 'plan_line') {
        blueprint.startBlueprintPlan(blueprint.planRef.current.mode);
        return;
      }
      if (next === 'edit_line') {
        const lineId = lineEditor.editingLineIdRef.current ?? selectedLineRef.current;
        if (lineId && transportRef.current) {
          const line = transportRef.current.getWorldState().lines[lineId];
          if (line) {
            lineEditor.openLineEditor(lineId, line.stopIds.length);
            return;
          }
        }
      } else if (lineEditor.editInsertIndexRef.current !== null) {
        lineEditor.clearInsertIndex();
      }
      if (next !== 'edit_line' && next !== 'inspect' && lineEditor.editingLineIdRef.current) {
        lineEditor.closeLineEditor();
      }
      if (next !== 'place_depot') {
        setPendingDepotCandidate(null);
        sceneRef.current?.setPendingDepotPreview(null);
      }
      toolRef.current = next;
      setToolState(next);
      sceneRef.current?.setTool(next);
      if (next === 'inspect' && !selectedStopRef.current) {
        refreshStopDesireLines(null);
      }
    },
    [
      blueprint.cancelBlueprintPlan,
      blueprint.planRef,
      blueprint.startBlueprintPlan,
      lineEditor.clearInsertIndex,
      lineEditor.closeLineEditor,
      lineEditor.editInsertIndexRef,
      lineEditor.editingLineIdRef,
      lineEditor.openLineEditor,
      refreshStopDesireLines,
    ]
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

  const toggleDesireArcs = useCallback(() => {
    updateSettings((prev) => ({ ...prev, desireArcsEnabled: !prev.desireArcsEnabled }));
  }, [updateSettings]);

  const toggleLineVisibility = useCallback((lineId: string) => {
    setHiddenLineIds((prev) => {
      const next = prev.includes(lineId)
        ? prev.filter((id) => id !== lineId)
        : [...prev, lineId];
      hiddenLineIdsRef.current = next;
      sceneRef.current?.setHiddenLineIds(new Set(next));
      return next;
    });
  }, []);

  const setLinesVisibility = useCallback((lineIds: string[], visible: boolean) => {
    if (lineIds.length === 0) return;
    setHiddenLineIds((prev) => {
      const set = new Set(prev);
      for (const id of lineIds) {
        if (visible) set.delete(id);
        else set.add(id);
      }
      const next = Array.from(set);
      hiddenLineIdsRef.current = next;
      sceneRef.current?.setHiddenLineIds(set);
      return next;
    });
  }, []);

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
    updateSettings((prev) => ({
      ...prev,
      soundEnabled: !prev.soundEnabled,
    }));
  }, [updateSettings]);

  const getWorldPerfSummary = useCallback((transport: IGameTransport) => {
    const ws = transport.getWorldState();
    let waitingPassengers = 0;
    for (const stop of Object.values(ws.stops)) {
      waitingPassengers += stop.waiting.length;
    }
    let inTransitPassengers = 0;
    const busesList = Object.values(ws.buses);
    for (const bus of busesList) {
      inTransitPassengers += bus.passengers.length;
    }
    return {
      tilesCount: Object.keys(ws.tiles).length,
      roadNodesCount: Object.keys(ws.roadGraph.nodes).length,
      roadEdgesCount: Object.keys(ws.roadGraph.edges).length,
      stopsCount: Object.keys(ws.stops).length,
      linesCount: Object.keys(ws.lines).length,
      vehiclesCount: busesList.length,
      waitingPassengers,
      inTransitPassengers,
      simTickMs: Math.round(transport.getLastSimTickMs() * 100) / 100,
    };
  }, []);

  const getProfilerTelemetry = useCallback((): ProfilerTelemetrySnapshot | null => {
    const scene = sceneRef.current;
    const transport = transportRef.current;
    if (!scene || !transport) return null;
    const perf = scene.getPerformanceStats();
    const world = getWorldPerfSummary(transport);
    const perfWithMem = performance as Performance & {
      memory?: { usedJSHeapSize?: number };
    };
    const usedHeap = perfWithMem.memory?.usedJSHeapSize;
    const jsHeapMb =
      typeof usedHeap === 'number' && Number.isFinite(usedHeap)
        ? usedHeap / (1024 * 1024)
        : null;

    return {
      fps: perf.fps,
      minFps10s: perf.minFps10s,
      maxFps: perf.maxFps,
      avgFps: perf.avgFps,
      frameMs: perf.frameMs,
      renderMs: perf.renderMs,
      gpuMs: perf.gpuMs,
      frameP50Ms: perf.frameP50Ms,
      frameP95Ms: perf.frameP95Ms,
      frameP99Ms: perf.frameP99Ms,
      spikesOver33ms: perf.spikesOver33ms,
      cpuBreakdown: perf.cpuBreakdown,
      simTickMs: transport.getLastSimTickMs(),
      drawCalls: perf.drawCalls,
      triangles: perf.triangles,
      geometries: perf.geometries,
      textures: perf.textures,
      pixelRatio: perf.pixelRatio,
      jsHeapMb,
      tilesCount: world.tilesCount,
      roadNodesCount: world.roadNodesCount,
      roadEdgesCount: world.roadEdgesCount,
      stopsCount: world.stopsCount,
      linesCount: world.linesCount,
      vehiclesCount: world.vehiclesCount,
      waitingPassengers: world.waitingPassengers,
      inTransitPassengers: world.inTransitPassengers,
    };
  }, [getWorldPerfSummary]);

  const collectPerfReportJson = useCallback(() => {
    const scene = sceneRef.current;
    const transport = transportRef.current;
    if (!scene || !transport) return null;
    return {
      ...scene.collectPerfReport(),
      world: getWorldPerfSummary(transport),
    };
  }, [getWorldPerfSummary]);

  const runAutoBenchmark = useCallback(
    async (onStage?: (stage: string, index: number, total: number) => void) => {
      const scene = sceneRef.current;
      const transport = transportRef.current;
      if (!scene || !transport) return null;
      const res = await scene.runAutoBenchmark(onStage);
      return {
        ...res,
        world: getWorldPerfSummary(transport),
      };
    },
    [getWorldPerfSummary]
  );

  const resetProfilerMinMax = useCallback(() => {
    sceneRef.current?.resetPerformanceMinMax();
  }, []);

  const forceRebuildOverlay = useCallback(() => {
    const scene = sceneRef.current;
    const transport = transportRef.current;
    if (!scene || !transport) return;
    const mode = overlayModeRef.current;
    const ws = transport.getWorldState();
    const analytics =
      mode !== 'none' && mode !== 'traffic' ? transport.getOverlayAnalytics() : undefined;
    scene.forceRebuildOverlay(analytics, ws.simTimeSec);
    pushToast(
      mode === 'none'
        ? 'Кэш оверлея сброшен (активный слой сейчас выключен)'
        : 'Оверлей карты пересчитан',
      'info'
    );
  }, [pushToast]);

  const actions = {
    setSpeed: (speed: SimSpeed) => void sendCommand({ type: 'SET_SPEED', speed }),
    startBlueprintPlan: blueprint.startBlueprintPlan,
    setPlanMode: blueprint.setPlanMode,
    setPlanColor: blueprint.setPlanColor,
    togglePlanLoop: blueprint.togglePlanLoop,
    undoPlanStop: blueprint.undoPlanStop,
    redoPlanStop: blueprint.redoPlanStop,
    cancelBlueprintPlan: () => blueprint.cancelBlueprintPlan(true),
    confirmBlueprintPlan: blueprint.confirmBlueprintPlan,
    toggleLineLoop: (lineId: string) => void sendCommand({ type: 'TOGGLE_LINE_LOOP', lineId }),
    setLineFare: (lineId: string, fareCents: number) =>
      void sendCommand({ type: 'SET_LINE_FARE', lineId, fareCents }),
    setLineColor: (lineId: string, color: string) =>
      void sendCommand({ type: 'SET_LINE_COLOR', lineId, color }),
    setCompanyColor: (color: string) => {
      void sendCommand({ type: 'SET_COMPANY_COLOR', color }).then((res) => {
        if (res.ok) {
          saveStoredPlayerColor(color);
        }
      });
    },
    setAllFares: (fareCents: number) => {
      void sendCommand({ type: 'SET_ALL_FARES', fareCents }).then((res) => {
        if (res.ok) {
          fareDraftDirtyRef.current = false;
          setGlobalFareDraft(fareCents);
          pushToast(
            `Единый тариф €${(fareCents / 100).toFixed(2)}/км применён ко всем линиям`,
            'success'
          );
        }
      });
    },
    toggleHeadwayHold: (lineId: string) =>
      void sendCommand({ type: 'TOGGLE_HEADWAY_HOLD', lineId }),
    setLineSchedule: (
      lineId: string,
      schedule: { enabled: boolean; nightCount: number; dayCount: number; peakCount: number }
    ) => void sendCommand({ type: 'SET_LINE_SCHEDULE', lineId, schedule }),
    confirmPendingDepot: () => {
      const cand = pendingDepotCandidate;
      if (!cand || !cand.ok || cand.centroidX === undefined || cand.centroidY === undefined) {
        return;
      }
      void sendCommand({
        type: 'BUILD_DEPOT',
        x: cand.centroidX,
        y: cand.centroidY,
        edgeId: cand.edgeId,
        buildingId: cand.buildingId,
        footprint: cand.footprint,
        heightMeters: cand.heightMeters,
      }).then((res) => {
        if (res.ok) {
          soundRef.current?.playRouteConnected();
          pushToast(
            'Здание переоборудовано в депо! Автобусы вне смены будут заезжать сюда.',
            'success'
          );
          setPendingDepotCandidate(null);
          setHoverHint(null);
          sceneRef.current?.setPendingDepotPreview(null);
          setTool('inspect');
        }
      });
    },
    cancelPendingDepot: () => {
      setPendingDepotCandidate(null);
      setHoverHint(null);
      sceneRef.current?.setPendingDepotPreview(null);
    },
    upgradeDepot: (depotId: string, upgrade: 'capacity' | 'maintenance' | 'dispatch') => {
      void sendCommand({ type: 'UPGRADE_DEPOT', depotId, upgrade }).then((res) => {
        if (res.ok) {
          soundRef.current?.playRouteConnected();
          const label =
            upgrade === 'capacity'
              ? 'Вместимость депо увеличена'
              : upgrade === 'maintenance'
                ? 'Мастерская улучшена (снижены расходы на техобслуживание автопарка)'
                : 'Ускорен выезд и возврат транспорта';
          pushToast(label, 'success');
        }
      });
    },
    buildBusLane: (lineId: string) => {
      void sendCommand({ type: 'BUILD_BUS_LANE', lineId }).then((res) => {
        if (res.ok) {
          soundRef.current?.playRouteConnected();
          pushToast('Выделенная полоса построена (-80% задержек в пробках)', 'success');
          if (lineStatsLineRef.current === lineId && transportRef.current) {
            setLineAnalytics(transportRef.current.getLineAnalytics(lineId));
          }
        }
      });
    },
    claimCrisisGrant: () => {
      void sendCommand({ type: 'CLAIM_CRISIS_GRANT' }).then((res) => {
        if (res.ok) {
          soundRef.current?.playRouteConnected();
          const grantEur = Math.round(ECONOMY_CONFIG.crisisGrantCents / 100).toLocaleString(
            'ru-RU'
          );
          pushToast(`Муниципальный антикризисный грант +€${grantEur} зачислен!`, 'success');
        }
      });
    },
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
      void sendCommand({ type: 'ASSIGN_BUS', busId, lineId }).then((res) => {
        if (res.ok) {
          pushToast('Транспорт переведён на выбранную линию', 'success');
        }
      }),
    setBusDepotState: (busId: string, parked: boolean) =>
      void sendCommand({ type: 'SET_BUS_DEPOT_STATE', busId, parked }).then((res) => {
        if (res.ok) {
          pushToast(
            parked ? 'Транспорт снят с линии и направлен в депо' : 'Транспорт возвращается на линию',
            'info'
          );
        }
      }),
    setHideCompetitorAnalytics: (hidden: boolean) =>
      void sendCommand({ type: 'SET_HIDE_COMPETITOR_ANALYTICS', hidden }).then((res) => {
        if (res.ok) {
          pushToast(
            hidden
              ? 'Аналитика соперников скрыта для участников комнаты'
              : 'Аналитика соперников открыта для участников комнаты',
            'info'
          );
        }
      }),
    sellBus: (busId: string) => {
      void sendCommand({ type: 'SELL_BUS', busId }).then((res) => {
        if (res.ok && selectedBusRef.current === busId) {
          selectBus(null, false);
        }
      });
    },
    selectBus,
    toggleFollowBus,
    toggleCabinView,
    toggleCabinHud,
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
    resetCamera: () => {
      setCabinViewState(false);
      sceneRef.current?.resetCamera();
    },
    rotateCameraBy: (deltaRad: number) => sceneRef.current?.rotateCameraBy(deltaRad),
    focusPoint: (x: number, y: number, dist?: number) => {
      setFollowBusState(false);
      setCabinViewState(false);
      sceneRef.current?.setCabinView(false);
      sceneRef.current?.setFollowBus(false);
      sceneRef.current?.focusPoint(x, y, dist);
    },
    searchMap: (query: string): MapSearchResult[] => {
      const transport = transportRef.current;
      if (!transport) return [];
      return searchMapWorld(transport.getWorldState(), query, 10);
    },
    focusSearchResult: (result: MapSearchResult) => {
      setFollowBusState(false);
      setCabinViewState(false);
      sceneRef.current?.setCabinView(false);
      sceneRef.current?.setFollowBus(false);
      const targetDist = result.kind === 'street' ? 290 : 210;
      sceneRef.current?.focusPoint(result.x, result.y, targetDist);
      sceneRef.current?.showSearchPin(result.x, result.y);
      if (result.kind === 'stop' && result.stopId) {
        selectStop(result.stopId);
      }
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
          .then(() =>
            pushToast(`Ссылка на комнату ${multiplayer.roomCode} скопирована`, 'success')
          )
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
    openLineEditor: lineEditor.openLineEditor,
    closeLineEditor: lineEditor.closeLineEditor,
    armLineInsertAt: lineEditor.armLineInsertAt,
    setLineStops: lineEditor.setLineStops,
    toggleLineVisibility,
    setLinesVisibility,
    setGlobalFareDraft: updateGlobalFareDraft,
    openFinanceModal,
    closeFinanceModal,
    openModeSplit,
    selectModeSplitLine,
    closeModeSplit,
    openVehicleShop,
    closeVehicleShop,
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
    cabinView,
    cabinHudHidden,
    plan: blueprint.plan,
    editingLineId: lineEditor.editingLineId,
    editInsertIndex: lineEditor.editInsertIndex,
    editDemandOverlay: lineEditor.editDemandOverlay,
    overlayMode,
    setOverlayMode: applyOverlayMode,
    desireArcsVisible,
    toggleDesireArcs,
    hiddenLineIds,
    lineStatsModalLineId,
    stopStatsModalStopId,
    lineLoadMapLineId,
    openLinesPanelSeq,
    lineAnalytics,
    stopAnalytics,
    financeModalOpen,
    modeSplitTargetLineId,
    modeSplitAnalytics,
    globalFareDraft,
    vehicleShopOpen,
    pendingDepotCandidate,
    debugGraphVisible,
    toggleDebugGraph,
    debugProbe,
    clearDebugProbe,
    hoverHint,
    muted: !settings.soundEnabled,
    toggleMute,
    settings,
    updateSettings,
    resetSettings,
    getProfilerTelemetry,
    collectPerfReportJson,
    runAutoBenchmark,
    resetProfilerMinMax,
    forceRebuildOverlay,
    toasts,
    hasSavedGame,
    startNewCity,
    createMultiplayerRoom,
    joinMultiplayerRoom,
    loadFromLocalStorage,
    actions,
  };
}
