import crypto from 'crypto';
import type { WebSocket } from 'ws';
import {
  COMPANY_PALETTE,
  CoreEngine,
  generateFallbackTile,
  parseMvtTile,
  parseTileKey,
  type CityConfig,
  type CommandResult,
  type GameCommand,
  type NormalizedTileData,
  type TileId,
  type TileKey,
} from '../core';
import type {
  ClientToServerMessage,
  RoomPlayerInfo,
  RoomSummary,
  ServerToClientMessage,
} from '../net/protocol';

const MAX_ROOMS = 24;
const MAX_PLAYERS_PER_ROOM = 6;
const IDLE_ROOM_TTL_MS = 10 * 60 * 1000;
const TICK_INTERVAL_MS = 50; // 20 Hz simulation loop
const BROADCAST_INTERVAL_MS = 200; // 5 Hz state & bus-pose snapshots
const MAX_MSGS_PER_SECOND = 30;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ALLOWED_COMMAND_TYPES = new Set<GameCommand['type']>([
  'SET_SPEED',
  'BUILD_STOP',
  'REMOVE_STOP',
  'CREATE_LINE',
  'BUILD_PLANNED_LINE',
  'APPEND_STOP_TO_LINE',
  'SET_LINE_STOPS',
  'INSERT_STOP_INTO_LINE',
  'TOGGLE_LINE_LOOP',
  'SET_LINE_FARE',
  'SET_ALL_FARES',
  'TOGGLE_HEADWAY_HOLD',
  'DELETE_LINE',
  'BUY_BUS',
  'ASSIGN_BUS',
  'SELL_BUS',
  'UNLOCK_TILE',
  'TAKE_LOAN',
  'REPAY_LOAN',
]);

export interface RoomServerDeps {
  loadTilePbf: (z: number, x: number, y: number) => Promise<Buffer>;
}

interface RoomPlayerSession {
  companyId: string;
  name: string;
  color: string;
  reconnectToken: string;
  socket: WebSocket | null;
  lastSeenMs: number;
}

interface GameRoom {
  code: string;
  city: CityConfig;
  engine: CoreEngine;
  hostCompanyId: string;
  players: Map<string, RoomPlayerSession>;
  createdAtMs: number;
  lastActiveMs: number;
  lastTickMs: number;
  lastBroadcastMs: number;
  pendingTileLoads: Set<TileKey>;
}

interface SocketBinding {
  roomCode: string | null;
  companyId: string | null;
  windowStartMs: number;
  msgCountInWindow: number;
  inFlightRoomAction: boolean;
}

function generateRoomCode(): string {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

function generateToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function sanitizePlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Перевозчик';
  const cleaned = raw
    .replace(/[<>&"'`\x00-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return cleaned.length >= 2 ? cleaned : 'Перевозчик';
}

export function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
}

export function sanitizeCityConfig(raw: unknown): CityConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Partial<CityConfig>;
  if (
    typeof c.originLat !== 'number' ||
    typeof c.originLon !== 'number' ||
    !Number.isFinite(c.originLat) ||
    !Number.isFinite(c.originLon) ||
    c.originLat < -85 ||
    c.originLat > 85 ||
    c.originLon < -180 ||
    c.originLon > 180
  ) {
    return null;
  }
  const ct = c.centerTile;
  if (
    !ct ||
    !Number.isInteger(ct.z) ||
    !Number.isInteger(ct.x) ||
    !Number.isInteger(ct.y) ||
    ct.z < 12 ||
    ct.z > 15 ||
    ct.x < 0 ||
    ct.y < 0 ||
    ct.x >= 1 << ct.z ||
    ct.y >= 1 << ct.z
  ) {
    return null;
  }

  const cleanStr = (val: unknown, fallback: string, max = 48): string => {
    if (typeof val !== 'string') return fallback;
    const s = val.replace(/[<>&"'`\x00-\x1F\x7F]/g, '').trim().slice(0, max);
    return s || fallback;
  };

  return {
    id: cleanStr(c.id, 'custom-city', 48),
    name: cleanStr(c.name, 'Город', 48),
    district: cleanStr(c.district, 'Центр', 48),
    country: cleanStr(c.country, '', 48),
    originLat: c.originLat,
    originLon: c.originLon,
    centerTile: { z: ct.z, x: ct.x, y: ct.y },
    seed:
      typeof c.seed === 'number' && Number.isFinite(c.seed)
        ? Math.floor(Math.abs(c.seed)) % 1_000_000
        : 104729,
  };
}

function sendJson(ws: WebSocket | null, payload: ServerToClientMessage): void {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore transient send failure; close handler will clean up socket
  }
}

/**
 * Authoritative multiplayer room server running one real CoreEngine per room
 * with strict server-side company ownership enforcement and tile synchronization.
 */
export class MultiplayerRoomManager {
  private deps: RoomServerDeps;
  private rooms = new Map<string, GameRoom>();
  private socketBindings = new Map<WebSocket, SocketBinding>();
  private tickTimer: ReturnType<typeof setInterval>;

  constructor(deps: RoomServerDeps) {
    this.deps = deps;
    this.tickTimer = setInterval(() => this.tickAllRooms(), TICK_INTERVAL_MS);
  }

  dispose(): void {
    clearInterval(this.tickTimer);
    for (const ws of this.socketBindings.keys()) {
      try {
        ws.close();
      } catch {
        // Ignore close errors during disposal
      }
    }
    this.socketBindings.clear();
    this.rooms.clear();
  }

  getPublicRooms(): RoomSummary[] {
    const list: RoomSummary[] = [];
    for (const room of this.rooms.values()) {
      let onlineCount = 0;
      for (const p of room.players.values()) {
        if (p.socket && p.socket.readyState === 1) onlineCount++;
      }
      if (onlineCount === 0) continue;
      list.push({
        roomCode: room.code,
        cityName: room.city.name,
        district: room.city.district,
        playerCount: room.players.size,
        onlineCount,
        maxPlayers: MAX_PLAYERS_PER_ROOM,
        day: room.engine.getState().day,
      });
    }
    return list;
  }

  private async loadNormalizedTile(
    tileId: TileId,
    originLat: number,
    originLon: number
  ): Promise<NormalizedTileData> {
    try {
      const buf = await this.deps.loadTilePbf(tileId.z, tileId.x, tileId.y);
      if (buf.byteLength > 64) {
        const parsed = parseMvtTile(
          new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          tileId,
          originLat,
          originLon
        );
        if (parsed.roads.length >= 6) {
          return parsed;
        }
      }
    } catch {
      // Fall back to deterministic synthetic sector if upstream MVT is temporarily unreachable
    }
    return generateFallbackTile(tileId, originLat, originLon);
  }

  private listRoomPlayers(room: GameRoom): RoomPlayerInfo[] {
    return Array.from(room.players.values()).map((p) => ({
      companyId: p.companyId,
      name: p.name,
      color: p.color,
      isHost: p.companyId === room.hostCompanyId,
      online: Boolean(p.socket && p.socket.readyState === 1),
    }));
  }

  private broadcastPlayers(room: GameRoom): void {
    const payload: ServerToClientMessage = {
      type: 'room:players',
      players: this.listRoomPlayers(room),
      hostCompanyId: room.hostCompanyId,
    };
    for (const p of room.players.values()) {
      sendJson(p.socket, payload);
    }
  }

  private broadcastWorldSync(room: GameRoom): void {
    const serialized = room.engine.serialize();
    const unlockedTileKeys = Object.keys(room.engine.getState().tiles) as TileKey[];
    const payload: ServerToClientMessage = {
      type: 'world:sync',
      unlockedTileKeys,
      serialized,
    };
    for (const p of room.players.values()) {
      sendJson(p.socket, payload);
    }
  }

  attachSocket(ws: WebSocket): void {
    const binding: SocketBinding = {
      roomCode: null,
      companyId: null,
      windowStartMs: Date.now(),
      msgCountInWindow: 0,
      inFlightRoomAction: false,
    };
    this.socketBindings.set(ws, binding);

    ws.on('message', (rawData) => {
      const now = Date.now();
      if (now - binding.windowStartMs >= 1000) {
        binding.windowStartMs = now;
        binding.msgCountInWindow = 0;
      }
      binding.msgCountInWindow += 1;
      if (binding.msgCountInWindow > MAX_MSGS_PER_SECOND) {
        sendJson(ws, {
          type: 'room:error',
          message: 'Слишком много запросов, подождите секунду',
        });
        return;
      }

      let parsed: ClientToServerMessage;
      try {
        const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
        parsed = JSON.parse(text) as ClientToServerMessage;
      } catch {
        sendJson(ws, { type: 'room:error', message: 'Некорректный формат сообщения' });
        return;
      }

      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        sendJson(ws, { type: 'room:error', message: 'Неизвестное сообщение' });
        return;
      }

      void this.handleMessage(ws, binding, parsed);
    });

    ws.on('close', () => {
      this.detachSocket(ws);
    });

    ws.on('error', () => {
      this.detachSocket(ws);
    });
  }

  private detachFromCurrentRoom(ws: WebSocket, binding: SocketBinding): void {
    if (!binding.roomCode || !binding.companyId) return;
    const prevRoomCode = binding.roomCode;
    const prevCompanyId = binding.companyId;
    binding.roomCode = null;
    binding.companyId = null;

    const room = this.rooms.get(prevRoomCode);
    if (!room) return;
    const player = room.players.get(prevCompanyId);
    if (player && player.socket === ws) {
      player.socket = null;
      player.lastSeenMs = Date.now();
    }

    // Transfer host role automatically if host went offline and another player is online
    if (room.hostCompanyId === prevCompanyId) {
      for (const candidate of room.players.values()) {
        if (candidate.socket && candidate.socket.readyState === 1) {
          room.hostCompanyId = candidate.companyId;
          break;
        }
      }
    }

    this.broadcastPlayers(room);
  }

  private detachSocket(ws: WebSocket): void {
    const binding = this.socketBindings.get(ws);
    this.socketBindings.delete(ws);
    if (!binding) return;
    this.detachFromCurrentRoom(ws, binding);
  }

  private async handleMessage(
    ws: WebSocket,
    binding: SocketBinding,
    msg: ClientToServerMessage
  ): Promise<void> {
    if (msg.type === 'ping') {
      sendJson(ws, { type: 'pong', ts: typeof msg.ts === 'number' ? msg.ts : Date.now() });
      return;
    }

    if (msg.type === 'room:create') {
      const reqId = typeof msg.reqId === 'string' ? msg.reqId.slice(0, 48) : 'create';
      if (binding.inFlightRoomAction) {
        sendJson(ws, {
          type: 'room:error',
          reqId,
          message: 'Создание комнаты уже выполняется, подождите',
        });
        return;
      }
      if (this.rooms.size >= MAX_ROOMS) {
        sendJson(ws, {
          type: 'room:error',
          reqId,
          message: 'На сервере достигнут лимит активных комнат — попробуйте позже',
        });
        return;
      }

      const city = sanitizeCityConfig(msg.city);
      if (!city) {
        sendJson(ws, { type: 'room:error', reqId, message: 'Некорректные параметры города' });
        return;
      }
      const playerName = sanitizePlayerName(msg.playerName);
      binding.inFlightRoomAction = true;

      try {
        const initialTile = await this.loadNormalizedTile(
          city.centerTile,
          city.originLat,
          city.originLon
        );

        // Abort cleanly if the client disconnected while the initial tile was loading
        if (!this.socketBindings.has(ws) || ws.readyState !== 1) {
          return;
        }
        if (this.rooms.size >= MAX_ROOMS) {
          sendJson(ws, {
            type: 'room:error',
            reqId,
            message: 'На сервере достигнут лимит активных комнат — попробуйте позже',
          });
          return;
        }

        if (binding.roomCode) {
          this.detachFromCurrentRoom(ws, binding);
        }

        let code = generateRoomCode();
        while (this.rooms.has(code)) {
          code = generateRoomCode();
        }

        const hostCompanyId = 'company-1';
        const engine = new CoreEngine(city, [initialTile], hostCompanyId, true);
        const hostCompany = engine.getState().companies[hostCompanyId];
        if (hostCompany) {
          hostCompany.name = playerName;
          hostCompany.color = COMPANY_PALETTE[0];
        }

        const reconnectToken = generateToken();
        const now = Date.now();
        const playerSession: RoomPlayerSession = {
          companyId: hostCompanyId,
          name: playerName,
          color: COMPANY_PALETTE[0],
          reconnectToken,
          socket: ws,
          lastSeenMs: now,
        };

        const room: GameRoom = {
          code,
          city,
          engine,
          hostCompanyId,
          players: new Map([[hostCompanyId, playerSession]]),
          createdAtMs: now,
          lastActiveMs: now,
          lastTickMs: now,
          lastBroadcastMs: now,
          pendingTileLoads: new Set(),
        };

        this.rooms.set(code, room);
        binding.roomCode = code;
        binding.companyId = hostCompanyId;

        sendJson(ws, {
          type: 'room:joined',
          reqId,
          roomCode: code,
          companyId: hostCompanyId,
          reconnectToken,
          isHost: true,
          city,
          unlockedTileKeys: Object.keys(engine.getState().tiles) as TileKey[],
          serialized: engine.serialize(),
          players: this.listRoomPlayers(room),
          snapshot: engine.getHudSnapshot(hostCompanyId),
          busPoses: engine.getLiveBusPoses(),
        });
      } catch {
        sendJson(ws, {
          type: 'room:error',
          reqId,
          message: 'Не удалось создать комнату — попробуйте ещё раз',
        });
      } finally {
        binding.inFlightRoomAction = false;
      }
      return;
    }

    if (msg.type === 'room:join') {
      const reqId = typeof msg.reqId === 'string' ? msg.reqId.slice(0, 48) : 'join';
      if (binding.inFlightRoomAction) {
        sendJson(ws, {
          type: 'room:error',
          reqId,
          message: 'Подключение к комнате уже выполняется, подождите',
        });
        return;
      }
      const code = sanitizeRoomCode(msg.roomCode);
      const room = this.rooms.get(code);
      if (!room) {
        sendJson(ws, {
          type: 'room:error',
          reqId,
          message: `Комната ${code || '—'} не найдена. Проверьте код приглашения.`,
        });
        return;
      }

      const playerName = sanitizePlayerName(msg.playerName);
      const token = typeof msg.reconnectToken === 'string' ? msg.reconnectToken.trim() : '';

      // 1. Reconnect to an existing company using valid reconnectToken
      let session: RoomPlayerSession | undefined;
      if (token.length >= 16) {
        for (const p of room.players.values()) {
          if (p.reconnectToken === token) {
            session = p;
            break;
          }
        }
      }

      if (session) {
        if (session.socket && session.socket !== ws) {
          try {
            session.socket.close();
          } catch {
            // Ignore stale socket close error
          }
        }
        session.socket = ws;
        session.lastSeenMs = Date.now();
      } else {
        if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
          sendJson(ws, {
            type: 'room:error',
            reqId,
            message: `Комната ${code} заполнена (макс. ${MAX_PLAYERS_PER_ROOM} игроков).`,
          });
          return;
        }

        const idx = room.players.size;
        const companyId = `company-${idx + 1}`;
        const color = COMPANY_PALETTE[idx % COMPANY_PALETTE.length];
        room.engine.addCompany(companyId, playerName, color, false);

        session = {
          companyId,
          name: playerName,
          color,
          reconnectToken: generateToken(),
          socket: ws,
          lastSeenMs: Date.now(),
        };
        room.players.set(companyId, session);
      }

      // If previous host was offline, promote returning/joining player if nobody else is online
      const currentHost = room.players.get(room.hostCompanyId);
      if (!currentHost?.socket || currentHost.socket.readyState !== 1) {
        room.hostCompanyId = session.companyId;
      }

      if (binding.roomCode && binding.roomCode !== room.code) {
        this.detachFromCurrentRoom(ws, binding);
      }

      room.lastActiveMs = Date.now();
      binding.roomCode = room.code;
      binding.companyId = session.companyId;

      sendJson(ws, {
        type: 'room:joined',
        reqId,
        roomCode: room.code,
        companyId: session.companyId,
        reconnectToken: session.reconnectToken,
        isHost: room.hostCompanyId === session.companyId,
        city: room.city,
        unlockedTileKeys: Object.keys(room.engine.getState().tiles) as TileKey[],
        serialized: room.engine.serialize(),
        players: this.listRoomPlayers(room),
        snapshot: room.engine.getHudSnapshot(session.companyId),
        busPoses: room.engine.getLiveBusPoses(),
      });

      this.broadcastPlayers(room);
      this.broadcastWorldSync(room);
      return;
    }

    if (msg.type === 'cmd:send') {
      const reqId = typeof msg.reqId === 'string' ? msg.reqId.slice(0, 48) : 'cmd';
      if (!binding.roomCode || !binding.companyId) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: 'Вы не подключены к комнате' },
        });
        return;
      }

      const room = this.rooms.get(binding.roomCode);
      if (!room) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: 'Комната завершена' },
        });
        return;
      }

      const rawCmd = msg.command;
      if (
        !rawCmd ||
        typeof rawCmd !== 'object' ||
        typeof rawCmd.type !== 'string' ||
        !ALLOWED_COMMAND_TYPES.has(rawCmd.type)
      ) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: 'Неизвестная команда' },
        });
        return;
      }

      // Security: NEVER trust client-supplied companyId; enforce authenticated session identity
      const safeCmd: GameCommand = {
        ...rawCmd,
        companyId: binding.companyId,
      };

      // Only the room host controls simulation speed so no player can disrupt everyone's pace
      if (safeCmd.type === 'SET_SPEED' && binding.companyId !== room.hostCompanyId) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: 'Скорость времени регулирует хост комнаты' },
        });
        return;
      }

      room.lastActiveMs = Date.now();
      let result: CommandResult = room.engine.dispatch(safeCmd);

      // Load newly unlocked OSM tile server-side so all clients share the exact expanded city
      if (result.ok && result.tileKeyToLoad) {
        const key = result.tileKeyToLoad;
        if (!room.pendingTileLoads.has(key)) {
          room.pendingTileLoads.add(key);
          try {
            const tileId = parseTileKey(key);
            const tile = await this.loadNormalizedTile(
              tileId,
              room.city.originLat,
              room.city.originLon
            );
            room.engine.addLoadedTile(tile, binding.companyId);
          } catch {
            room.engine.cancelPendingTileUnlock(key);
            result = { ok: false, reason: 'Не удалось загрузить новый сектор карты' };
          } finally {
            room.pendingTileLoads.delete(key);
          }
        }
      }

      sendJson(ws, { type: 'cmd:result', reqId, result });

      if (result.ok) {
        if (safeCmd.type !== 'SET_SPEED') {
          this.broadcastWorldSync(room);
        }
        this.broadcastTickNow(room);
      }
    }
  }

  /**
   * Direct programmatic dispatch helper used for automated server tests.
   */
  async createRoomDirect(city: CityConfig, hostName: string): Promise<{
    roomCode: string;
    hostCompanyId: string;
    engine: CoreEngine;
  }> {
    const initialTile = await this.loadNormalizedTile(
      city.centerTile,
      city.originLat,
      city.originLon
    );
    const code = generateRoomCode();
    const hostCompanyId = 'company-1';
    const engine = new CoreEngine(city, [initialTile], hostCompanyId, true);
    const hostCompany = engine.getState().companies[hostCompanyId];
    if (hostCompany) {
      hostCompany.name = sanitizePlayerName(hostName);
      hostCompany.color = COMPANY_PALETTE[0];
    }
    const now = Date.now();
    const room: GameRoom = {
      code,
      city,
      engine,
      hostCompanyId,
      players: new Map([
        [
          hostCompanyId,
          {
            companyId: hostCompanyId,
            name: sanitizePlayerName(hostName),
            color: COMPANY_PALETTE[0],
            reconnectToken: generateToken(),
            socket: null,
            lastSeenMs: now,
          },
        ],
      ]),
      createdAtMs: now,
      lastActiveMs: now,
      lastTickMs: now,
      lastBroadcastMs: now,
      pendingTileLoads: new Set(),
    };
    this.rooms.set(code, room);
    return { roomCode: code, hostCompanyId, engine };
  }

  private broadcastTickNow(room: GameRoom): void {
    const events = room.engine.drainVisualEvents();
    const busPoses = room.engine.getLiveBusPoses();
    for (const p of room.players.values()) {
      if (!p.socket || p.socket.readyState !== 1) continue;
      sendJson(p.socket, {
        type: 'world:tick',
        snapshot: room.engine.getHudSnapshot(p.companyId),
        busPoses,
        events,
      });
    }
  }

  private tickAllRooms(): void {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      let onlineCount = 0;
      for (const p of room.players.values()) {
        if (p.socket && p.socket.readyState === 1) onlineCount++;
      }

      if (onlineCount === 0) {
        room.lastTickMs = now;
        if (now - room.lastActiveMs > IDLE_ROOM_TTL_MS) {
          this.rooms.delete(code);
        }
        continue;
      }

      room.lastActiveMs = now;
      const dtReal = Math.min(0.25, Math.max(0, (now - room.lastTickMs) / 1000));
      room.lastTickMs = now;
      room.engine.advanceRealTime(dtReal);

      if (now - room.lastBroadcastMs >= BROADCAST_INTERVAL_MS) {
        room.lastBroadcastMs = now;
        this.broadcastTickNow(room);
      }
    }
  }
}
