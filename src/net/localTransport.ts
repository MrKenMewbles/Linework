import type { CommandResult, GameCommand } from '../core/commands';
import {
  CoreEngine,
  parseTileKey,
  type GameHudSnapshot,
  type LiveBusPose,
  type MapTileProvider,
  type NormalizedTileData,
  type SerializedSaveData,
  type VisualEvent,
  type WorldState,
} from '../core';
import type {
  IGameTransport,
  SnapshotListener,
  TileAddedListener,
  VisualEventListener,
} from './transport';

const HUD_EMIT_INTERVAL_MS = 200; // ~5 Hz HUD snapshots

/**
 * In-process solo transport wrapping CoreEngine + MapTileProvider.
 * Emits throttled ~5Hz HUD snapshots while allowing 60 FPS direct bus-pose sampling for Three.js.
 */
export class LocalGameTransport implements IGameTransport {
  readonly companyId: string;
  private engine: CoreEngine;
  private tileProvider: MapTileProvider;
  private snapshotListeners = new Set<SnapshotListener>();
  private visualEventListeners = new Set<VisualEventListener>();
  private tileAddedListeners = new Set<TileAddedListener>();
  private timerId: number | null = null;
  private lastTickMs = 0;
  private lastHudEmitMs = 0;
  private smoothedSimMs = 0;

  constructor(
    engine: CoreEngine,
    tileProvider: MapTileProvider,
    companyId = 'player-1'
  ) {
    this.engine = engine;
    this.tileProvider = tileProvider;
    this.companyId = companyId;
  }

  getLastSimTickMs(): number {
    return this.smoothedSimMs;
  }

  start(): void {
    if (this.timerId !== null) return;
    this.lastTickMs = performance.now();
    this.lastHudEmitMs = this.lastTickMs;

    // 20Hz simulation heartbeat; CoreEngine integrates with fixed timestep
    this.timerId = window.setInterval(() => {
      const now = performance.now();
      const dtReal = (now - this.lastTickMs) / 1000;
      this.lastTickMs = now;

      const simStart = performance.now();
      this.engine.advanceRealTime(dtReal);
      const simElapsed = performance.now() - simStart;
      this.smoothedSimMs =
        this.smoothedSimMs === 0 ? simElapsed : this.smoothedSimMs * 0.8 + simElapsed * 0.2;

      const events = this.engine.drainVisualEvents();
      if (events.length > 0) {
        for (const fn of this.visualEventListeners) fn(events);
      }

      if (now - this.lastHudEmitMs >= HUD_EMIT_INTERVAL_MS) {
        this.lastHudEmitMs = now;
        this.emitSnapshot();
      }
    }, 50);
  }

  stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  async sendCommand(cmd: GameCommand): Promise<CommandResult> {
    const result = this.engine.dispatch(cmd);

    if (result.ok && result.tileKeyToLoad) {
      const keyToLoad = result.tileKeyToLoad;
      const state = this.engine.getState();
      const tileId = parseTileKey(keyToLoad);
      try {
        const tile = await this.tileProvider.loadTile(
          tileId,
          state.city.originLat,
          state.city.originLon
        );
        this.engine.addLoadedTile(tile, cmd.companyId);
        for (const fn of this.tileAddedListeners) fn(tile);
      } catch {
        this.engine.cancelPendingTileUnlock(keyToLoad);
        this.emitSnapshot();
        return { ok: false, reason: 'Не удалось загрузить новый сектор карты' };
      }
    }

    const events = this.engine.drainVisualEvents();
    if (events.length > 0) {
      for (const fn of this.visualEventListeners) fn(events);
    }

    this.emitSnapshot();
    return result;
  }

  getSnapshot(): GameHudSnapshot {
    return this.engine.getHudSnapshot(this.companyId);
  }

  getWorldState(): WorldState {
    return this.engine.getState();
  }

  getLiveBusPoses(): LiveBusPose[] {
    return this.engine.getLiveBusPoses();
  }

  getOverlayAnalytics() {
    return this.engine.getOverlayAnalytics();
  }

  getStopDesireTargets(x: number, y: number, stopId?: string) {
    return this.engine.getStopDesireTargets(x, y, stopId);
  }

  getBlueprintForecast(
    stops: Parameters<CoreEngine['getBlueprintForecast']>[0],
    mode: Parameters<CoreEngine['getBlueprintForecast']>[1],
    isLoop: boolean
  ) {
    return this.engine.getBlueprintForecast(stops, mode, isLoop);
  }

  getLineAnalytics(lineId: string) {
    return this.engine.getLineAnalytics(lineId);
  }

  getStopAnalytics(stopId: string) {
    return this.engine.getStopAnalytics(stopId);
  }

  getLineEditDemandOverlay(lineId: string) {
    return this.engine.getLineEditDemandOverlay(lineId);
  }

  getModeSplitAnalytics(lineId: string | null, companyId = this.companyId) {
    return this.engine.getModeSplitAnalytics(lineId, companyId);
  }

  subscribeSnapshot(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  subscribeVisualEvents(listener: VisualEventListener): () => void {
    this.visualEventListeners.add(listener);
    return () => {
      this.visualEventListeners.delete(listener);
    };
  }

  subscribeTileAdded(listener: TileAddedListener): () => void {
    this.tileAddedListeners.add(listener);
    return () => {
      this.tileAddedListeners.delete(listener);
    };
  }

  serializeSave(): SerializedSaveData {
    return this.engine.serialize();
  }

  private emitSnapshot(): void {
    const snap = this.getSnapshot();
    for (const fn of this.snapshotListeners) fn(snap);
  }
}
