import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useGameController } from './ui/hooks/useGameController';
import { TitleScreen } from './ui/components/TitleScreen';
import { GameHUD } from './ui/components/GameHUD';
import { ArchitectureModal } from './ui/components/ArchitectureModal';
import { TutorialModal } from './ui/components/TutorialModal';
import { GuidebookModal } from './ui/components/GuidebookModal';
import { LineAnalyticsModal } from './ui/components/LineAnalyticsModal';
import { StopAnalyticsModal } from './ui/components/StopAnalyticsModal';
import { FinanceModal } from './ui/components/FinanceModal';
import { ModeSplitModal } from './ui/components/ModeSplitModal';
import { SettingsModal } from './ui/components/SettingsModal';
import { DevToolsProfiler } from './ui/components/DevToolsProfiler';

const TUTORIAL_SEEN_KEY = 'metrolink_tutorial_seen_v1';

export default function App() {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const [archOpen, setArchOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [guidebookOpen, setGuidebookOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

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
    muted,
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
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenArchitecture={() => setArchOpen(true)}
        />
      )}

      {phase === 'loading' && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-[#0B1221] text-slate-100 gap-3 px-6 text-center">
          <Loader2 className="w-8 h-8 text-sky-400 animate-spin shrink-0" />
          <p className="text-sm sm:text-base font-medium text-slate-200 max-w-md leading-relaxed text-balance">
            {loadingStatus}
          </p>
          <p className="text-xs text-slate-500 max-w-md leading-relaxed text-balance">
            OpenFreeMap Vector Tiles (OpenStreetMap) · Сшивка дорожного графа и 3D-геометрии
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
          cabinView={cabinView}
          cabinHudHidden={cabinHudHidden}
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
          hoverHint={settings.hoverHintsEnabled ? hoverHint : null}
          muted={muted}
          toggleMute={toggleMute}
          toasts={toasts}
          globalFareDraft={globalFareDraft}
          vehicleShopOpen={vehicleShopOpen}
          pendingDepotCandidate={pendingDepotCandidate}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenArchitecture={() => setArchOpen(true)}
          onOpenTutorial={() => setTutorialOpen(true)}
          onOpenGuidebook={() => setGuidebookOpen(true)}
          actions={actions}
        />
      )}

      {phase === 'playing' && (
        <DevToolsProfiler
          open={settings.devToolsOpen}
          fpsBadgeEnabled={settings.fpsOverlayEnabled}
          fpsMetrics={settings.fpsMetrics}
          fpsBadgePos={settings.fpsBadgePos}
          onChangeFpsMetrics={(fpsMetrics) =>
            updateSettings((prev) => ({ ...prev, fpsMetrics }))
          }
          onChangeFpsBadgePos={(fpsBadgePos) =>
            updateSettings((prev) => ({ ...prev, fpsBadgePos }))
          }
          onCloseDevTools={() =>
            updateSettings((prev) => ({ ...prev, devToolsOpen: false }))
          }
          getTelemetry={getProfilerTelemetry}
          onCollectPerfReport={collectPerfReportJson}
          onRunBenchmark={runAutoBenchmark}
          onResetMinMax={resetProfilerMinMax}
          debugGraphVisible={debugGraphVisible}
          onToggleDebugGraph={toggleDebugGraph}
          onRebuildOverlay={forceRebuildOverlay}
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
        onOpenModeSplit={(lineId) => {
          actions.openLineStats(null);
          actions.openModeSplit(lineId);
        }}
        onSelectStop={(stopId) => {
          selectStop(stopId);
          actions.openStopStats(stopId);
        }}
        onFocusLine={(lineId) => {
          const line = snapshot?.lines.find((l) => l.id === lineId);
          actions.openLineStats(null);
          selectLine(lineId);
          if (line && snapshot) {
            const stops = line.stopIds
              .map((sid) => snapshot.stops.find((s) => s.id === sid))
              .filter((s): s is NonNullable<typeof s> => Boolean(s));
            if (stops.length > 0) {
              let minX = Infinity;
              let maxX = -Infinity;
              let minY = Infinity;
              let maxY = -Infinity;
              for (const st of stops) {
                if (st.x < minX) minX = st.x;
                if (st.x > maxX) maxX = st.x;
                if (st.y < minY) minY = st.y;
                if (st.y > maxY) maxY = st.y;
              }
              const cx = (minX + maxX) * 0.5;
              const cy = (minY + maxY) * 0.5;
              const span = Math.hypot(maxX - minX, maxY - minY);
              const dist = Math.max(280, Math.min(1350, span * 0.95));
              actions.focusPoint(cx, cy, dist);
            }
          }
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
        onFocusStop={(stopId) => {
          const st = snapshot?.stops.find((s) => s.id === stopId);
          actions.openStopStats(null);
          selectStop(stopId);
          if (st) {
            actions.focusPoint(st.x, st.y, 240);
          }
        }}
        onFocusLine={(lineId) => {
          const line = snapshot?.lines.find((l) => l.id === lineId);
          actions.openStopStats(null);
          selectLine(lineId);
          if (line && snapshot) {
            const stops = line.stopIds
              .map((sid) => snapshot.stops.find((s) => s.id === sid))
              .filter((s): s is NonNullable<typeof s> => Boolean(s));
            if (stops.length > 0) {
              let minX = Infinity;
              let maxX = -Infinity;
              let minY = Infinity;
              let maxY = -Infinity;
              for (const st of stops) {
                if (st.x < minX) minX = st.x;
                if (st.x > maxX) maxX = st.x;
                if (st.y < minY) minY = st.y;
                if (st.y > maxY) maxY = st.y;
              }
              const cx = (minX + maxX) * 0.5;
              const cy = (minY + maxY) * 0.5;
              const span = Math.hypot(maxX - minX, maxY - minY);
              const dist = Math.max(280, Math.min(1350, span * 0.95));
              actions.focusPoint(cx, cy, dist);
            }
          }
        }}
      />

      {snapshot && (
        <FinanceModal
          open={financeModalOpen}
          onClose={actions.closeFinanceModal}
          snapshot={snapshot}
          globalFareDraft={globalFareDraft}
          setGlobalFareDraft={actions.setGlobalFareDraft}
          onSetAllFares={actions.setAllFares}
          onTakeLoan={actions.takeLoan}
          onRepayLoan={actions.repayLoan}
          onClaimCrisisGrant={actions.claimCrisisGrant}
          onOpenLineStats={(lineId) => actions.openLineStats(lineId)}
          onOpenModeSplit={(lineId) => {
            actions.closeFinanceModal();
            actions.openModeSplit(lineId);
          }}
        />
      )}

      {snapshot && (
        <ModeSplitModal
          open={modeSplitTargetLineId !== undefined}
          onClose={actions.closeModeSplit}
          analytics={modeSplitAnalytics}
          myLines={snapshot.lines.filter((l) => l.companyId === snapshot.companyId)}
          companyId={snapshot.companyId}
          competitors={snapshot.competitors}
          hideCompetitorAnalytics={snapshot.hideCompetitorAnalytics}
          selectedTargetLineId={modeSplitTargetLineId ?? null}
          onSelectTargetLineId={actions.selectModeSplitLine}
          onOpenLineEditor={(lineId) => actions.openLineEditor(lineId)}
          onOpenShopForLine={(lineId) => actions.openVehicleShop(lineId)}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onChange={updateSettings}
        onResetDefaults={resetSettings}
        onClose={() => setSettingsOpen(false)}
      />
      <TutorialModal open={tutorialOpen} onClose={() => setTutorialOpen(false)} />
      <GuidebookModal open={guidebookOpen} onClose={() => setGuidebookOpen(false)} />
      <ArchitectureModal open={archOpen} onClose={() => setArchOpen(false)} />
    </div>
  );
}
