import type { CommandResult, GameCommand, PlannedStopDraft, TransitMode } from '../core/commands';
import {
  CoreEngine,
  parseTileKey,
  type BlueprintLineForecast,
  type CityConfig,
  type DemandCellAnalytics,
  type GameHudSnapshot,
  type LineDetailedAnalytics,
  type LineEditDemandOverlay,
  type LiveBusPose,
  type LiveRuntimeSyncPayload,
  type MapTileProvider,
  type ModeSplitDetailedAnalytics,
  type NormalizedTileData,
  type SerializedSaveData,
  type StopDesireTarget,
  type StopDetailedAnalytics,
  type TileKey,
  type VisualEvent,
  type WorldState,
} from '../core';
import type {
  IGameTransport,
  SnapshotListener,
  TileAddedListener,
  VisualEventListener,
} from './transport';
import type {
  ClientToServerMessage,
  ConnectionStatus,
  MultiplayerSessionInfo,
  RoomPlayerInfo,
  ServerToClientMessage,
} from './protocol';

export type SessionListener = (info: MultiplayerSessionInfo) => void;

function buildWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function lerpAngle(a: number, b: number, t: number): number {
  const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + diff * t;
}

interface PendingRequest {
  resolve: (result: CommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Client-side WebSocket transport implementing IGameTransport:
 * - Sends all mutations to the authoritative server room over /ws
 * - Maintains a read-only local CoreEngine mirror hydrated from cached OSM tiles + world:sync
 *   for zero-latency 3D road/building rendering, blueprint forecasts, and overlays
 * - Smoothly interpolates 5 Hz server bus poses to 60 FPS for Three.js rendering
 * - Automatically reconnects with in-memory reconnectToken on transient network drops
 */
export class WebSocketGameTransport implements IGameTransport {
  readonly companyId: string;
  readonly roomCode: string;
  readonly city: CityConfig;

  private ws: WebSocket | null = null;
  private connectingWs: WebSocket | null = null;
  private tileProvider: MapTileProvider;
  private mirrorEngine: CoreEngine;
  private loadedTiles = new Map<TileKey, NormalizedTileData>();
  private latestSnapshot: GameHudSnapshot;
  private latestLiveRuntime: LiveRuntimeSyncPayload | undefined;

  // Kept strictly in JS memory (never localStorage) for seamless auto-reconnect
  private reconnectToken: string;
  private playerName: string;
  private isHost: boolean;
  private players: RoomPlayerInfo[];
  private connectionStatus: ConnectionStatus = 'connected';
  private stopped = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reqSeq = 1;
  private pendingCommands = new Map<string, PendingRequest>();

  // Smooth 60 FPS interpolation buffers for live vehicle poses
  private prevPoses = new Map<string, LiveBusPose>();
  private nextPoses = new Map<string, LiveBusPose>();
  private lastPoseTimeMs = performance.now();
  private poseStepMs = 200;

  private snapshotListeners = new Set<SnapshotListener>();
  private visualEventListeners = new Set<VisualEventListener>();
  private tileAddedListeners = new Set<TileAddedListener>();
  private sessionListeners = new Set<SessionListener>();
  private syncQueue: Promise<void> = Promise.resolve();
  private smoothedSimMs = 0;

  private constructor(params: {
    ws: WebSocket;
    roomCode: string;
    companyId: string;
    reconnectToken: string;
    playerName: string;
    isHost: boolean;
    city: CityConfig;
    players: RoomPlayerInfo[];
    initialTiles: NormalizedTileData[];
    serialized: SerializedSaveData;
    snapshot: GameHudSnapshot;
    busPoses: LiveBusPose[];
    liveRuntime?: LiveRuntimeSyncPayload;
    bufferedMessages: ServerToClientMessage[];
    closedDuringLoad: boolean;
    tileProvider: MapTileProvider;
  }) {
    this.ws = params.closedDuringLoad ? null : params.ws;
    this.roomCode = params.roomCode;
    this.companyId = params.companyId;
    this.reconnectToken = params.reconnectToken;
    this.playerName = params.playerName;
    this.isHost = params.isHost;
    this.city = params.city;
    this.players = params.players;
    this.tileProvider = params.tileProvider;
    this.latestSnapshot = params.snapshot;
    this.latestLiveRuntime = params.liveRuntime;

    for (const tile of params.initialTiles) {
      this.loadedTiles.set(tile.tileKey, tile);
    }

    this.mirrorEngine = new CoreEngine(params.city, params.initialTiles, params.companyId, false);
    this.mirrorEngine.loadSerialized(params.serialized, params.initialTiles);
    this.mirrorEngine.applyLiveRuntimeSync(params.snapshot, params.busPoses, params.liveRuntime);

    this.resetPoseBuffers(params.busPoses);

    if (params.closedDuringLoad || params.ws.readyState !== WebSocket.OPEN) {
      this.ws = null;
      this.connectionStatus = 'reconnecting';
      this.scheduleReconnect();
    } else {
      this.bindSocketHandlers(params.ws);
    }

    for (const buffered of params.bufferedMessages) {
      this.handleServerMessage(buffered);
    }
  }

  private static async connectAndHandshake(
    initMsg: (reqId: string) => ClientToServerMessage,
    playerName: string,
    tileProvider: MapTileProvider
  ): Promise<WebSocketGameTransport> {
    const ws = new WebSocket(buildWsUrl());
    const reqId = `init_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const joined = await new Promise<Extract<ServerToClientMessage, { type: 'room:joined' }>>(
      (resolve, reject) => {
        const timeout = setTimeout(() => {
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error('Сервер не ответил вовремя. Попробуйте ещё раз.'));
        }, 20000);

        ws.onopen = () => {
          ws.send(JSON.stringify(initMsg(reqId)));
        };

        ws.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('Не удалось подключиться к серверу мультиплеера.'));
        };

        ws.onclose = () => {
          clearTimeout(timeout);
          reject(new Error('Соединение с сервером закрыто до входа в комнату.'));
        };

        ws.onmessage = (ev) => {
          let msg: ServerToClientMessage;
          try {
            msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
          } catch {
            return;
          }
          if (msg.type === 'room:error' && (!msg.reqId || msg.reqId === reqId)) {
            clearTimeout(timeout);
            try {
              ws.close();
            } catch {
              // ignore
            }
            reject(new Error(msg.message));
          } else if (msg.type === 'room:joined' && msg.reqId === reqId) {
            clearTimeout(timeout);
            resolve(msg);
          }
        };
      }
    );

    // Buffer early ticks/syncs & track disconnects while tiles load asynchronously
    const bufferedMessages: ServerToClientMessage[] = [];
    let closedDuringLoad = false;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
        if (bufferedMessages.length < 64) {
          bufferedMessages.push(msg);
        }
      } catch {
        // ignore malformed frame
      }
    };
    ws.onclose = () => {
      closedDuringLoad = true;
    };
    ws.onerror = () => {
      closedDuringLoad = true;
    };

    const loadedTiles = await Promise.all(
      joined.unlockedTileKeys.map((key) =>
        tileProvider.loadTile(parseTileKey(key), joined.city.originLat, joined.city.originLon)
      )
    );

    return new WebSocketGameTransport({
      ws,
      roomCode: joined.roomCode,
      companyId: joined.companyId,
      reconnectToken: joined.reconnectToken,
      playerName,
      isHost: joined.isHost,
      city: joined.city,
      players: joined.players,
      initialTiles: loadedTiles,
      serialized: joined.serialized,
      snapshot: joined.snapshot,
      busPoses: joined.busPoses,
      liveRuntime: joined.liveRuntime,
      bufferedMessages,
      closedDuringLoad,
      tileProvider,
    });
  }

  static createRoom(params: {
    city: CityConfig;
    playerName: string;
    playerColor?: string;
    tileProvider: MapTileProvider;
  }): Promise<WebSocketGameTransport> {
    return WebSocketGameTransport.connectAndHandshake(
      (reqId) => ({
        type: 'room:create',
        reqId,
        playerName: params.playerName,
        playerColor: params.playerColor,
        city: params.city,
      }),
      params.playerName,
      params.tileProvider
    );
  }

  static joinRoom(params: {
    roomCode: string;
    playerName: string;
    playerColor?: string;
    tileProvider: MapTileProvider;
  }): Promise<WebSocketGameTransport> {
    return WebSocketGameTransport.connectAndHandshake(
      (reqId) => ({
        type: 'room:join',
        reqId,
        roomCode: params.roomCode,
        playerName: params.playerName,
        playerColor: params.playerColor,
      }),
      params.playerName,
      params.tileProvider
    );
  }

  getInitialTiles(): NormalizedTileData[] {
    return Array.from(this.loadedTiles.values());
  }

  getSessionInfo(): MultiplayerSessionInfo {
    return {
      roomCode: this.roomCode,
      companyId: this.companyId,
      isHost: this.isHost,
      connectionStatus: this.connectionStatus,
      players: this.players,
    };
  }

  subscribeSession(listener: SessionListener): () => void {
    this.sessionListeners.add(listener);
    listener(this.getSessionInfo());
    return () => {
      this.sessionListeners.delete(listener);
    };
  }

  private emitSession(): void {
    const info = this.getSessionInfo();
    for (const fn of this.sessionListeners) fn(info);
  }

  start(): void {
    this.stopped = false;
    if (this.pingTimer === null) {
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() } satisfies ClientToServerMessage));
        }
      }, 15000);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const [, pending] of this.pendingCommands) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, reason: 'Отключено от комнаты' });
    }
    this.pendingCommands.clear();

    if (this.connectingWs) {
      try {
        this.connectingWs.onopen = null;
        this.connectingWs.onclose = null;
        this.connectingWs.onerror = null;
        this.connectingWs.onmessage = null;
        this.connectingWs.close();
      } catch {
        // ignore
      }
      this.connectingWs = null;
    }

    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connectionStatus = 'disconnected';
    this.emitSession();
  }

  private bindSocketHandlers(ws: WebSocket): void {
    ws.onmessage = (ev) => {
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
      } catch {
        return;
      }
      this.handleServerMessage(msg);
    };

    ws.onclose = () => {
      if (this.stopped) return;
      if (this.ws === ws) {
        this.ws = null;
      }
      this.connectionStatus = 'reconnecting';
      this.emitSession();
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles reconnect cleanly
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delayMs = Math.min(6000, 1000 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;

      const ws = new WebSocket(buildWsUrl());
      this.connectingWs = ws;
      const reqId = `rejoin_${Date.now()}`;

      ws.onopen = () => {
        if (this.stopped || this.connectingWs !== ws) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        const msg: ClientToServerMessage = {
          type: 'room:join',
          reqId,
          roomCode: this.roomCode,
          playerName: this.playerName,
          reconnectToken: this.reconnectToken,
        };
        ws.send(JSON.stringify(msg));
      };

      ws.onmessage = (ev) => {
        if (this.stopped) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        let msg: ServerToClientMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
        } catch {
          return;
        }
        if (msg.type === 'room:joined' && msg.reqId === reqId) {
          if (this.connectingWs === ws) this.connectingWs = null;
          this.ws = ws;
          this.reconnectAttempts = 0;
          this.isHost = msg.isHost;
          this.players = msg.players;
          this.connectionStatus = 'connected';
          this.latestSnapshot = msg.snapshot;
          if (msg.liveRuntime) this.latestLiveRuntime = msg.liveRuntime;
          this.resetPoseBuffers(msg.busPoses);
          this.bindSocketHandlers(ws);
          this.enqueueWorldSync(msg.unlockedTileKeys, msg.serialized);
          this.emitSession();
          this.emitSnapshot();
        } else if (msg.type === 'room:error' && msg.reqId === reqId) {
          if (this.connectingWs === ws) this.connectingWs = null;
          this.connectionStatus = 'disconnected';
          this.emitSession();
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      };

      ws.onclose = () => {
        if (this.connectingWs === ws) this.connectingWs = null;
        if (!this.stopped && this.ws !== ws) {
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        // handled by onclose
      };
    }, delayMs);
  }

  private handleServerMessage(msg: ServerToClientMessage): void {
    if (msg.type === 'cmd:result') {
      const pending = this.pendingCommands.get(msg.reqId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingCommands.delete(msg.reqId);
        pending.resolve(msg.result);
      }
      return;
    }

    if (msg.type === 'room:players') {
      this.players = msg.players;
      this.isHost = msg.hostCompanyId === this.companyId;
      this.emitSession();
      return;
    }

    if (msg.type === 'world:sync') {
      this.enqueueWorldSync(msg.unlockedTileKeys, msg.serialized);
      return;
    }

    if (msg.type === 'world:tick') {
      const t0 = performance.now();
      this.latestSnapshot = msg.snapshot;
      if (msg.liveRuntime) {
        this.latestLiveRuntime = msg.liveRuntime;
      }
      this.updatePoseBuffers(msg.busPoses);
      this.mirrorEngine.applyLiveRuntimeSync(msg.snapshot, msg.busPoses, msg.liveRuntime);
      const elapsed = performance.now() - t0;
      this.smoothedSimMs =
        this.smoothedSimMs === 0 ? elapsed : this.smoothedSimMs * 0.8 + elapsed * 0.2;
      if (msg.events.length > 0) {
        for (const fn of this.visualEventListeners) fn(msg.events);
      }
      this.emitSnapshot();
    }
  }

  private enqueueWorldSync(unlockedTileKeys: TileKey[], serialized: SerializedSaveData): void {
    this.syncQueue = this.syncQueue
      .then(async () => {
        const newlyAdded: NormalizedTileData[] = [];
        for (const key of unlockedTileKeys) {
          if (!this.loadedTiles.has(key)) {
            const tile = await this.tileProvider.loadTile(
              parseTileKey(key),
              this.city.originLat,
              this.city.originLon
            );
            this.loadedTiles.set(key, tile);
            newlyAdded.push(tile);
          }
        }
        const allTiles = Array.from(this.loadedTiles.values());
        this.mirrorEngine.loadSerialized(serialized, allTiles);
        this.mirrorEngine.applyLiveRuntimeSync(
          this.latestSnapshot,
          Array.from(this.nextPoses.values()),
          this.latestLiveRuntime
        );
        for (const tile of newlyAdded) {
          for (const fn of this.tileAddedListeners) fn(tile);
        }
        this.emitSnapshot();
      })
      .catch(() => {
        // Preserve queue continuity if a tile fetch transiently fails
      });
  }

  private resetPoseBuffers(poses: LiveBusPose[]): void {
    this.prevPoses.clear();
    this.nextPoses.clear();
    for (const pose of poses) {
      this.prevPoses.set(pose.id, pose);
      this.nextPoses.set(pose.id, pose);
    }
    this.lastPoseTimeMs = performance.now();
  }

  private updatePoseBuffers(incoming: LiveBusPose[]): void {
    // Snapshot currently interpolated positions as the new interpolation origin
    // BEFORE updating poseStepMs and lastPoseTimeMs (otherwise alpha would be 0).
    const currentRendered = this.getLiveBusPoses();

    const now = performance.now();
    const dt = now - this.lastPoseTimeMs;
    if (dt >= 40 && dt <= 600) {
      this.poseStepMs = this.poseStepMs * 0.7 + dt * 0.3;
    }
    this.lastPoseTimeMs = now;

    this.prevPoses.clear();
    for (const p of currentRendered) {
      this.prevPoses.set(p.id, p);
    }

    this.nextPoses.clear();
    for (const p of incoming) {
      this.nextPoses.set(p.id, p);
      if (!this.prevPoses.has(p.id)) {
        this.prevPoses.set(p.id, p);
      }
    }
  }

  sendCommand(cmd: GameCommand): Promise<CommandResult> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({
        ok: false,
        reason: 'Нет связи с сервером — переподключение…',
      });
    }

    const reqId = `c_${this.reqSeq++}`;
    return new Promise<CommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(reqId);
        resolve({ ok: false, reason: 'Превышено время ожидания ответа сервера' });
      }, 10000);

      this.pendingCommands.set(reqId, { resolve, timer });
      const payload: ClientToServerMessage = {
        type: 'cmd:send',
        reqId,
        command: { ...cmd, companyId: this.companyId },
      };
      this.ws?.send(JSON.stringify(payload));
    });
  }

  getSnapshot(): GameHudSnapshot {
    return this.latestSnapshot;
  }

  getWorldState(): WorldState {
    return this.mirrorEngine.getState();
  }

  getLastSimTickMs(): number {
    return this.smoothedSimMs;
  }

  getLiveBusPoses(): LiveBusPose[] {
    const elapsed = Math.max(0, performance.now() - this.lastPoseTimeMs);
    const alpha = Math.min(1, elapsed / Math.max(80, this.poseStepMs));
    const result: LiveBusPose[] = [];

    for (const [id, next] of this.nextPoses.entries()) {
      const prev = this.prevPoses.get(id);
      if (!prev) {
        result.push(next);
        continue;
      }
      // If bus jumped a large distance (e.g., reassigned to another line), snap cleanly
      const jumpDist = Math.hypot(next.x - prev.x, next.y - prev.y);
      if (jumpDist > 85) {
        result.push(next);
        continue;
      }
      result.push({
        ...next,
        x: prev.x + (next.x - prev.x) * alpha,
        y: prev.y + (next.y - prev.y) * alpha,
        angle: lerpAngle(prev.angle, next.angle, alpha),
      });
    }

    return result;
  }

  getOverlayAnalytics(): DemandCellAnalytics[] {
    return this.mirrorEngine.getOverlayAnalytics();
  }

  getStopDesireTargets(x: number, y: number, stopId?: string): StopDesireTarget[] {
    return this.mirrorEngine.getStopDesireTargets(x, y, stopId);
  }

  getBlueprintForecast(
    stops: PlannedStopDraft[],
    mode: TransitMode,
    isLoop: boolean
  ): BlueprintLineForecast {
    return this.mirrorEngine.getBlueprintForecast(stops, mode, isLoop);
  }

  getLineAnalytics(lineId: string): LineDetailedAnalytics | null {
    return this.mirrorEngine.getLineAnalytics(lineId);
  }

  getStopAnalytics(stopId: string): StopDetailedAnalytics | null {
    return this.mirrorEngine.getStopAnalytics(stopId);
  }

  getLineEditDemandOverlay(lineId: string): LineEditDemandOverlay | null {
    return this.mirrorEngine.getLineEditDemandOverlay(lineId);
  }

  getModeSplitAnalytics(
    lineId: string | null,
    companyId = this.companyId
  ): ModeSplitDetailedAnalytics {
    return this.mirrorEngine.getModeSplitAnalytics(lineId, companyId);
  }

  subscribeSnapshot(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    listener(this.latestSnapshot);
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
    return {
      ...this.mirrorEngine.serialize(),
      activeCompanyId: this.companyId,
    };
  }

  private emitSnapshot(): void {
    for (const fn of this.snapshotListeners) fn(this.latestSnapshot);
  }
}
