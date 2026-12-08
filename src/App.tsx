import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useGameController } from './ui/hooks/useGameController';
import { TitleScreen } from './ui/components/TitleScreen';
import { GameHUD } from './ui/components/GameHUD';
import { ArchitectureModal } from './ui/components/ArchitectureModal';
import { TutorialModal } from './ui/components/TutorialModal';
import { LineAnalyticsModal } from './ui/components/LineAnalyticsModal';
import { StopAnalyticsModal } from './ui/components/StopAnalyticsModal';

const TUTORIAL_SEEN_KEY = 'metrolink_tutorial_seen_v1';

export default function App() {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const [archOpen, setArchOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);

  const {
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
    setOverlayMode,
    desireArcsVisible,
    toggleDesireArcs,
    hiddenLineIds,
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
    loadFromLocalStorage,
    actions,
  } = useGameController(canvasHostRef);

  // Show interactive tutorial automatically on first launch into a city
  useEffect(() => {
    if (phase !== 'playing') return;
    try {
      if (!localStorage.getItem(TUTORIAL_SEEN_KEY)) {
        setTutorialOpen(true);
        localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
      }
    } catch {
      // Ignore storage errors
    }
  }, [phase]);

  return (
    <div className="relative w-screen h-[100dvh] overflow-hidden bg-[#0B1221]">
      {/* Full-bleed WebGL 3D City Viewport */}
      <div ref={canvasHostRef} className="w-full h-full" />

      {phase === 'title' && (
        <TitleScreen
          hasSavedGame={hasSavedGame}
          initialRoomCode={initialRoomCode}
          onStartCity={(city) => void startNewCity(city)}
          onCreateRoom={(city, playerName, playerColor) =>
            void createMultiplayerRoom(city, playerName, playerColor)
          }
          onJoinRoom={(roomCode, playerName, playerColor) =>
            void joinMultiplayerRoom(roomCode, playerName, playerColor)
          }
          onContinueSave={() => void loadFromLocalStorage()}
          onImportSave={(file) => void actions.importSaveFile(file)}
          onOpenArchitecture={() => setArchOpen(true)}
        />
      )}

      {phase === 'loading' && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-[#0B1221] text-slate-100 gap-3">
          <Loader2 className="w-8 h-8 text-sky-400 animate-spin" />
          <p className="text-sm font-medium text-slate-200">{loadingStatus}</p>
          <p className="text-xs text-slate-500">
            OpenFreeMap Vector Tiles · Сшивка дорожного графа и 3D-геометрии
          </p>
        </div>
      )}

      {phase === 'playing' && snapshot && (
        <GameHUD
          snapshot={snapshot}
          multiplayer={multiplayer}
          tool={tool}
          setTool={setTool}
          selectedLineId={selectedLineId}
          selectLine={selectLine}
          selectedStopId={selectedStopId}
          selectStop={selectStop}
          selectedBusId={selectedBusId}
          followBus={followBus}
          plan={plan}
          editingLineId={editingLineId}
          editInsertIndex={editInsertIndex}
          editDemandOverlay={editDemandOverlay}
          overlayMode={overlayMode}
          setOverlayMode={setOverlayMode}
          desireArcsVisible={desireArcsVisible}
          toggleDesireArcs={toggleDesireArcs}
          hiddenLineIds={hiddenLineIds}
          lineLoadMapLineId={lineLoadMapLineId}
          openLinesPanelSeq={openLinesPanelSeq}
          debugGraphVisible={debugGraphVisible}
          toggleDebugGraph={toggleDebugGraph}
          debugProbe={debugProbe}
          clearDebugProbe={clearDebugProbe}
          hoverHint={hoverHint}
          muted={muted}
          toggleMute={toggleMute}
          toasts={toasts}
          onOpenArchitecture={() => setArchOpen(true)}
          onOpenTutorial={() => setTutorialOpen(true)}
          actions={actions}
        />
      )}

      <LineAnalyticsModal
        open={lineStatsModalLineId !== null}
        analytics={lineAnalytics}
        cashCents={snapshot?.cashCents ?? 0}
        isSandbox={snapshot?.difficulty === 'sandbox'}
        isLoadMapActive={
          lineStatsModalLineId !== null && lineLoadMapLineId === lineStatsModalLineId
        }
        onClose={() => actions.openLineStats(null)}
        onToggleLoadMap={(lineId) => actions.setLineLoadMap(lineId)}
        onBuildBusLane={(lineId) => actions.buildBusLane(lineId)}
        onSelectStop={(stopId) => {
          selectStop(stopId);
          actions.openStopStats(stopId);
        }}
        onFocusStop={(stopId) => {
          const st = snapshot?.stops.find((s) => s.id === stopId);
          actions.openLineStats(null);
          selectStop(stopId);
          if (st) {
            actions.focusPoint(st.x, st.y, 240);
          }
        }}
      />

      <StopAnalyticsModal
        open={stopStatsModalStopId !== null}
        analytics={stopAnalytics}
        onClose={() => actions.openStopStats(null)}
        onSelectLine={(lineId) => {
          selectLine(lineId);
          actions.openLineStats(lineId);
        }}
        onSelectStop={(stopId) => {
          selectStop(stopId);
          actions.openStopStats(stopId);
        }}
      />

      <TutorialModal open={tutorialOpen} onClose={() => setTutorialOpen(false)} />
      <ArchitectureModal open={archOpen} onClose={() => setArchOpen(false)} />
    </div>
  );
}
