import { useCallback, useRef, useState } from 'react';
import type {
  CommandResult,
  GameCommand,
  LineEditDemandOverlay,
} from '../../core';
import type { IGameTransport } from '../../net/transport';
import type { InteractionTool, RoadPlacementTarget, SceneManager } from '../../scene';
import type { SoundEngine } from '../../audio/SoundEngine';

type CommandPayload = GameCommand extends infer C
  ? C extends GameCommand
    ? Omit<C, 'companyId'>
    : never
  : never;

interface UseLineEditorDeps {
  transportRef: React.MutableRefObject<IGameTransport | null>;
  sceneRef: React.MutableRefObject<SceneManager | null>;
  soundRef: React.MutableRefObject<SoundEngine | null>;
  toolRef: React.MutableRefObject<InteractionTool>;
  selectedLineRef: React.MutableRefObject<string | null>;
  setToolState: React.Dispatch<React.SetStateAction<InteractionTool>>;
  cancelBlueprintPlanIfActive: () => void;
  clearSelectionsForEditing: () => void;
  selectLine: (lineId: string | null) => void;
  bumpOpenLinesPanel: () => void;
  sendCommand: (cmd: CommandPayload) => Promise<CommandResult>;
  pushToast: (text: string, tone?: 'info' | 'success' | 'warn') => void;
}

export function useLineEditor({
  transportRef,
  sceneRef,
  soundRef,
  toolRef,
  selectedLineRef,
  setToolState,
  cancelBlueprintPlanIfActive,
  clearSelectionsForEditing,
  selectLine,
  bumpOpenLinesPanel,
  sendCommand,
  pushToast,
}: UseLineEditorDeps) {
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [editInsertIndex, setEditInsertIndex] = useState<number | null>(null);
  const [editDemandOverlay, setEditDemandOverlay] = useState<LineEditDemandOverlay | null>(null);

  const editingLineIdRef = useRef<string | null>(null);
  const editInsertIndexRef = useRef<number | null>(null);
  const lastEditOverlayRefreshMsRef = useRef<number>(0);

  const refreshLineEditOverlay = useCallback(
    (lineId: string | null) => {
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
    },
    [sceneRef, transportRef]
  );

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
  }, [refreshLineEditOverlay, sceneRef, setToolState, toolRef]);

  const openLineEditor = useCallback(
    (lineId: string, initialInsertIndex: number | null = null) => {
      const transport = transportRef.current;
      const targetLine = transport?.getWorldState().lines[lineId];
      if (targetLine && transport && targetLine.companyId !== transport.companyId) {
        pushToast('Можно редактировать только линии своей компании', 'warn');
        return;
      }
      cancelBlueprintPlanIfActive();
      clearSelectionsForEditing();

      selectLine(lineId);
      editingLineIdRef.current = lineId;
      setEditingLineId(lineId);
      editInsertIndexRef.current = initialInsertIndex;
      setEditInsertIndex(initialInsertIndex);
      refreshLineEditOverlay(lineId);
      bumpOpenLinesPanel();

      const nextTool: InteractionTool = initialInsertIndex !== null ? 'edit_line' : 'inspect';
      toolRef.current = nextTool;
      setToolState(nextTool);
      sceneRef.current?.setTool(nextTool);
    },
    [
      bumpOpenLinesPanel,
      cancelBlueprintPlanIfActive,
      clearSelectionsForEditing,
      pushToast,
      refreshLineEditOverlay,
      sceneRef,
      selectLine,
      setToolState,
      toolRef,
      transportRef,
    ]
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
    [pushToast, refreshLineEditOverlay, sceneRef, selectedLineRef, setToolState, toolRef]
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
    [refreshLineEditOverlay, sendCommand, soundRef]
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

      const worldState = transport.getWorldState();
      let resolvedExistingStopId = existingStopId;
      if (resolvedExistingStopId) {
        const clickedStop = worldState.stops[resolvedExistingStopId];
        if (
          clickedStop?.pairedStopId &&
          lineBefore.stopIds.includes(resolvedExistingStopId) &&
          !lineBefore.stopIds.includes(clickedStop.pairedStopId)
        ) {
          const twinStop = worldState.stops[clickedStop.pairedStopId];
          if (twinStop) {
            resolvedExistingStopId = twinStop.id;
          }
        }
      }

      const insertIndex =
        editInsertIndexRef.current !== null
          ? Math.max(0, Math.min(lineBefore.stopIds.length, editInsertIndexRef.current))
          : lineBefore.stopIds.length;

      const res = await sendCommand(
        resolvedExistingStopId
          ? {
              type: 'INSERT_STOP_INTO_LINE',
              lineId,
              insertIndex,
              existingStopId: resolvedExistingStopId,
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
    [pushToast, refreshLineEditOverlay, selectedLineRef, sendCommand, soundRef, transportRef]
  );

  const clearInsertIndex = useCallback(() => {
    editInsertIndexRef.current = null;
    setEditInsertIndex(null);
  }, []);

  const resetLineEditor = useCallback(() => {
    editingLineIdRef.current = null;
    editInsertIndexRef.current = null;
    setEditingLineId(null);
    setEditInsertIndex(null);
    setEditDemandOverlay(null);
  }, []);

  return {
    editingLineId,
    editInsertIndex,
    editDemandOverlay,
    editingLineIdRef,
    editInsertIndexRef,
    lastEditOverlayRefreshMsRef,
    refreshLineEditOverlay,
    openLineEditor,
    closeLineEditor,
    armLineInsertAt,
    setLineStops,
    insertStopAtArmedIndex,
    clearInsertIndex,
    resetLineEditor,
  };
}
