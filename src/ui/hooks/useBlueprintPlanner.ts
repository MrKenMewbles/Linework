import { useCallback, useRef, useState } from 'react';
import {
  LINE_PALETTE,
  computeNodeLanePlacement,
  normalizeHexColor,
  type BlueprintLineForecast,
  type CommandResult,
  type GameCommand,
  type OverlayMapMode,
  type PlannedStopDraft,
  type TransitMode,
} from '../../core';
import type { IGameTransport } from '../../net/transport';
import type { InteractionTool, RoadPlacementTarget, SceneManager } from '../../scene';
import type { SoundEngine } from '../../audio/SoundEngine';

export interface BlueprintPlanState {
  active: boolean;
  mode: TransitMode;
  color: string;
  isLoop: boolean;
  stops: PlannedStopDraft[];
  redoStack: PlannedStopDraft[];
  forecast: BlueprintLineForecast | null;
}

type CommandPayload = GameCommand extends infer C
  ? C extends GameCommand
    ? Omit<C, 'companyId'>
    : never
  : never;

const EMPTY_PLAN: BlueprintPlanState = {
  active: false,
  mode: 'bus',
  color: LINE_PALETTE[0],
  isLoop: false,
  stops: [],
  redoStack: [],
  forecast: null,
};

function pickUnusedPlanColor(transport: IGameTransport | null): string {
  if (!transport) return LINE_PALETTE[0];
  const ws = transport.getWorldState();
  const used = new Set(Object.values(ws.lines).map((l) => l.color.toLowerCase()));
  for (const c of LINE_PALETTE) {
    if (!used.has(c.toLowerCase())) return c;
  }
  const ownCount = Object.values(ws.lines).filter((l) => l.companyId === transport.companyId).length;
  return LINE_PALETTE[ownCount % LINE_PALETTE.length];
}

interface UseBlueprintPlannerDeps {
  transportRef: React.MutableRefObject<IGameTransport | null>;
  sceneRef: React.MutableRefObject<SceneManager | null>;
  soundRef: React.MutableRefObject<SoundEngine | null>;
  toolRef: React.MutableRefObject<InteractionTool>;
  overlayModeRef: React.MutableRefObject<OverlayMapMode>;
  setToolState: React.Dispatch<React.SetStateAction<InteractionTool>>;
  applyOverlayMode: (next: OverlayMapMode) => void;
  clearSelectionsForPlanning: () => void;
  closeLineEditorIfOpen: () => void;
  selectLine: (lineId: string | null) => void;
  sendCommand: (cmd: CommandPayload) => Promise<CommandResult>;
  pushToast: (text: string, tone?: 'info' | 'success' | 'warn') => void;
}

export function useBlueprintPlanner({
  transportRef,
  sceneRef,
  soundRef,
  toolRef,
  overlayModeRef,
  setToolState,
  applyOverlayMode,
  clearSelectionsForPlanning,
  closeLineEditorIfOpen,
  selectLine,
  sendCommand,
  pushToast,
}: UseBlueprintPlannerDeps) {
  const [plan, setPlan] = useState<BlueprintPlanState>(EMPTY_PLAN);
  const planRef = useRef<BlueprintPlanState>(plan);
  planRef.current = plan;
  const prevOverlayBeforePlanRef = useRef<OverlayMapMode>('none');

  const syncBlueprintToScene = useCallback(
    (
      stops: PlannedStopDraft[],
      mode: TransitMode,
      isLoop: boolean,
      color: string
    ): BlueprintLineForecast | null => {
      const transport = transportRef.current;
      const scene = sceneRef.current;
      if (!transport || !scene) return null;
      if (stops.length === 0) {
        scene.setBlueprintPreview([], null, mode, color);
        return null;
      }
      const forecast = transport.getBlueprintForecast(stops, mode, isLoop);
      scene.setBlueprintPreview(stops, forecast, mode, color);
      return forecast;
    },
    [sceneRef, transportRef]
  );

  const cancelBlueprintPlan = useCallback(
    (restoreOverlay = true) => {
      const wasActive = planRef.current.active;
      const cleared: BlueprintPlanState = {
        active: false,
        mode: planRef.current.mode,
        color: planRef.current.color,
        isLoop: false,
        stops: [],
        redoStack: [],
        forecast: null,
      };
      planRef.current = cleared;
      setPlan(cleared);
      sceneRef.current?.setBlueprintPreview([], null, cleared.mode, cleared.color);
      if (toolRef.current === 'plan_line') {
        toolRef.current = 'inspect';
        setToolState('inspect');
        sceneRef.current?.setTool('inspect');
      }
      if (wasActive && restoreOverlay) {
        applyOverlayMode(prevOverlayBeforePlanRef.current);
      }
    },
    [applyOverlayMode, sceneRef, setToolState, toolRef]
  );

  const startBlueprintPlan = useCallback(
    (mode: TransitMode = 'bus') => {
      closeLineEditorIfOpen();
      if (!planRef.current.active) {
        prevOverlayBeforePlanRef.current = overlayModeRef.current;
      }
      applyOverlayMode('potential');
      clearSelectionsForPlanning();

      const initialColor = pickUnusedPlanColor(transportRef.current);
      const next: BlueprintPlanState = {
        active: true,
        mode,
        color: initialColor,
        isLoop: false,
        stops: [],
        redoStack: [],
        forecast: null,
      };
      planRef.current = next;
      setPlan(next);
      sceneRef.current?.setBlueprintPreview([], null, mode, initialColor);
      toolRef.current = 'plan_line';
      setToolState('plan_line');
      sceneRef.current?.setTool('plan_line');
    },
    [
      applyOverlayMode,
      clearSelectionsForPlanning,
      closeLineEditorIfOpen,
      overlayModeRef,
      sceneRef,
      setToolState,
      toolRef,
      transportRef,
    ]
  );

  const setPlanColor = useCallback(
    (rawColor: string) => {
      const normalized = normalizeHexColor(rawColor);
      if (!normalized) return;
      const cur = planRef.current;
      const next: BlueprintPlanState = { ...cur, color: normalized };
      planRef.current = next;
      setPlan(next);
      if (cur.active && cur.stops.length > 0) {
        sceneRef.current?.setBlueprintPreview(cur.stops, cur.forecast, cur.mode, normalized);
      }
    },
    [sceneRef]
  );

  const setPlanMode = useCallback(
    (mode: TransitMode) => {
      const cur = planRef.current;
      if (!cur.active) {
        startBlueprintPlan(mode);
        return;
      }
      const nextStopKind: 'bus' | 'tram' = mode === 'tram' ? 'tram' : 'bus';
      const updatedStops: PlannedStopDraft[] = cur.stops
        .filter((s) => !s.existingStopId || s.stopKind === nextStopKind)
        .map((s) => ({ ...s, stopKind: nextStopKind }));
      const forecast = syncBlueprintToScene(updatedStops, mode, cur.isLoop, cur.color);
      const next: BlueprintPlanState = {
        ...cur,
        mode,
        stops: updatedStops,
        redoStack: [],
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
    const forecast = syncBlueprintToScene(cur.stops, cur.mode, nextLoop, cur.color);
    const next: BlueprintPlanState = { ...cur, isLoop: nextLoop, forecast };
    planRef.current = next;
    setPlan(next);
  }, [syncBlueprintToScene]);

  const undoPlanStop = useCallback(() => {
    const cur = planRef.current;
    if (!cur.active || cur.stops.length === 0) return;
    const removed = cur.stops[cur.stops.length - 1];
    const updatedStops = cur.stops.slice(0, -1);
    const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop, cur.color);
    const next: BlueprintPlanState = {
      ...cur,
      stops: updatedStops,
      redoStack: [...cur.redoStack, removed],
      forecast,
    };
    planRef.current = next;
    setPlan(next);
  }, [syncBlueprintToScene]);

  const redoPlanStop = useCallback(() => {
    const cur = planRef.current;
    if (!cur.active || cur.redoStack.length === 0) return;
    const restored = cur.redoStack[cur.redoStack.length - 1];
    const nextRedo = cur.redoStack.slice(0, -1);
    const updatedStops = [...cur.stops, restored];
    const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop, cur.color);
    const next: BlueprintPlanState = {
      ...cur,
      stops: updatedStops,
      redoStack: nextRedo,
      forecast,
    };
    planRef.current = next;
    setPlan(next);
    soundRef.current?.playStopPlaced();
  }, [soundRef, syncBlueprintToScene]);

  const addPlannedRoadStop = useCallback(
    (target: RoadPlacementTarget) => {
      const cur = planRef.current;
      if (!cur.active) return;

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
        const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop, cur.color);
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
      const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop, cur.color);
      const next: BlueprintPlanState = { ...cur, stops: updatedStops, redoStack: [], forecast };
      planRef.current = next;
      setPlan(next);
      soundRef.current?.playStopPlaced();
    },
    [pushToast, soundRef, syncBlueprintToScene]
  );

  const addPlannedExistingStop = useCallback(
    (stopId: string) => {
      const cur = planRef.current;
      const transport = transportRef.current;
      if (!cur.active || !transport) return;
      const ws = transport.getWorldState();
      const st = ws.stops[stopId];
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
          const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop, cur.color);
          const next: BlueprintPlanState = { ...cur, stops: updatedStops, forecast };
          planRef.current = next;
          setPlan(next);
          pushToast(
            nextBidir
              ? `«${entry.label}»: двусторонняя ⇄ (туда и обратно)`
              : `«${entry.label}»: односторонняя`,
            'info'
          );
        } else {
          pushToast(
            `«${entry.label}»: односторонняя улица — обратную остановку поставить нельзя`,
            'warn'
          );
        }
        return;
      }

      const laneInfo = computeNodeLanePlacement(ws.roadGraph, st.roadNodeId, st.curbX, st.curbY);
      const isOneWay = laneInfo.isOneWay;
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
        bidirectional: isOneWay ? false : Boolean(st.pairedStopId),
        isOneWay,
        oppositeCurbX: oppCurbX,
        oppositeCurbY: oppCurbY,
        oppositeHeadingRad: oppHeading,
        label: st.name,
      };
      const updatedStops = [...cur.stops, draft];
      const forecast = syncBlueprintToScene(updatedStops, cur.mode, cur.isLoop, cur.color);
      const next: BlueprintPlanState = { ...cur, stops: updatedStops, redoStack: [], forecast };
      planRef.current = next;
      setPlan(next);
      soundRef.current?.playRouteConnected();
    },
    [pushToast, soundRef, syncBlueprintToScene, togglePlanLoop, transportRef]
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
      color: cur.color,
    });
    if (res.ok && res.createdId) {
      soundRef.current?.playRouteConnected();
      selectLine(res.createdId);
      cancelBlueprintPlan(true);
      pushToast('Линия построена! Назначьте транспорт из парка', 'success');
      return res.createdId;
    }
    return null;
  }, [cancelBlueprintPlan, pushToast, selectLine, sendCommand, soundRef]);

  const resetPlan = useCallback(() => {
    planRef.current = EMPTY_PLAN;
    setPlan(EMPTY_PLAN);
  }, []);

  return {
    plan,
    planRef,
    startBlueprintPlan,
    setPlanMode,
    setPlanColor,
    togglePlanLoop,
    undoPlanStop,
    redoPlanStop,
    addPlannedRoadStop,
    addPlannedExistingStop,
    cancelBlueprintPlan,
    confirmBlueprintPlan,
    resetPlan,
  };
}
