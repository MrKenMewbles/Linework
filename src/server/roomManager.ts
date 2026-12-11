import crypto from 'crypto';
import type { WebSocket } from 'ws';
import {
  BUS_MODELS,
  COMPANY_PALETTE,
  CoreEngine,
  LOAN_OFFERS,
  TIME_CONFIG,
  generateFallbackTile,
  isValidDifficultyId,
  normalizeHexColor,
  parseMvtTile,
  parseTileKey,
  type BusModelId,
  type CityConfig,
  type CommandResult,
  type GameCommand,
  type LoanTierId,
  type NormalizedTileData,
  type PlannedStopDraft,
  type SimSpeed,
  type StopKind,
  type TileId,
  type TileKey,
  type TransitMode,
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
  'SET_LINE_COLOR',
  'SET_COMPANY_COLOR',
  'SET_ALL_FARES',
  'TOGGLE_HEADWAY_HOLD',
  'DELETE_LINE',
  'BUY_BUS',
  'ASSIGN_BUS',
  'SET_BUS_DEPOT_STATE',
  'SELL_BUS',
  'SET_HIDE_COMPETITOR_ANALYTICS',
  'UNLOCK_TILE',
  'TAKE_LOAN',
  'REPAY_LOAN',
  'BUILD_BUS_LANE',
  'CLAIM_CRISIS_GRANT',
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
  broadcastCount: number;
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

export function sanitizeHexColor(raw: unknown): string | null {
  return normalizeHexColor(raw);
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
    ignoreOneWay: c.ignoreOneWay === true ? true : undefined,
    difficulty: isValidDifficultyId(c.difficulty) ? c.difficulty : 'normal',
    playerName:
      typeof c.playerName === 'string' ? sanitizePlayerName(c.playerName) : undefined,
    playerColor: sanitizeHexColor(c.playerColor) ?? undefined,
  };
}

const VALID_SIM_SPEEDS = new Set<number>(TIME_CONFIG.allowedSpeeds);
const VALID_TRANSIT_MODES = new Set<string>(['bus', 'trolleybus', 'tram']);
const VALID_STOP_KINDS = new Set<string>(['bus', 'tram']);

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isNonEmptyStr(v: unknown, maxLen = 128): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function validatePlannedStopDraft(raw: unknown): PlannedStopDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (!isNonEmptyStr(d.tempId, 64)) return null;
  if (typeof d.stopKind !== 'string' || !VALID_STOP_KINDS.has(d.stopKind)) return null;
  if (
    !isFiniteNum(d.snapX) ||
    !isFiniteNum(d.snapY) ||
    !isFiniteNum(d.curbX) ||
    !isFiniteNum(d.curbY) ||
    !isFiniteNum(d.headingRad)
  ) {
    return null;
  }
  if (d.distAlongEdge !== undefined && !isFiniteNum(d.distAlongEdge)) return null;
  if (d.cursorX !== undefined && !isFiniteNum(d.cursorX)) return null;
  if (d.cursorY !== undefined && !isFiniteNum(d.cursorY)) return null;
  if (d.oppositeCurbX !== undefined && !isFiniteNum(d.oppositeCurbX)) return null;
  if (d.oppositeCurbY !== undefined && !isFiniteNum(d.oppositeCurbY)) return null;
  if (d.oppositeHeadingRad !== undefined && !isFiniteNum(d.oppositeHeadingRad)) return null;
  if (d.existingStopId !== undefined && !isNonEmptyStr(d.existingStopId, 64)) return null;
  if (d.roadNodeId !== undefined && !isNonEmptyStr(d.roadNodeId, 96)) return null;
  if (d.edgeId !== undefined && !isNonEmptyStr(d.edgeId, 96)) return null;

  return {
    tempId: d.tempId,
    existingStopId: typeof d.existingStopId === 'string' ? d.existingStopId : undefined,
    stopKind: d.stopKind as StopKind,
    roadNodeId: typeof d.roadNodeId === 'string' ? d.roadNodeId : undefined,
    edgeId: typeof d.edgeId === 'string' ? d.edgeId : undefined,
    snapX: d.snapX,
    snapY: d.snapY,
    curbX: d.curbX,
    curbY: d.curbY,
    headingRad: d.headingRad,
    bidirectional: Boolean(d.bidirectional),
    isOneWay: Boolean(d.isOneWay),
    oppositeCurbX: typeof d.oppositeCurbX === 'number' ? d.oppositeCurbX : undefined,
    oppositeCurbY: typeof d.oppositeCurbY === 'number' ? d.oppositeCurbY : undefined,
    oppositeHeadingRad: typeof d.oppositeHeadingRad === 'number' ? d.oppositeHeadingRad : undefined,
    distAlongEdge: typeof d.distAlongEdge === 'number' ? d.distAlongEdge : undefined,
    cursorX: typeof d.cursorX === 'number' ? d.cursorX : undefined,
    cursorY: typeof d.cursorY === 'number' ? d.cursorY : undefined,
    label: typeof d.label === 'string' ? d.label.replace(/[<>&"'`\x00-\x1F\x7F]/g, '').trim().slice(0, 64) : '',
  };
}

export function validateGameCommand(
  raw: unknown,
  companyId: string
): { ok: true; command: GameCommand } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'Некорректная команда' };
  }
  const c = raw as Record<string, unknown>;
  if (typeof c.type !== 'string' || !ALLOWED_COMMAND_TYPES.has(c.type as GameCommand['type'])) {
    return { ok: false, reason: 'Неизвестная команда' };
  }

  switch (c.type as GameCommand['type']) {
    case 'SET_SPEED':
      if (!isFiniteNum(c.speed) || !VALID_SIM_SPEEDS.has(c.speed)) {
        return { ok: false, reason: 'Некорректная скорость симуляции' };
      }
      return { ok: true, command: { type: 'SET_SPEED', companyId, speed: c.speed as SimSpeed } };

    case 'BUILD_STOP': {
      if (c.stopKind !== undefined && (typeof c.stopKind !== 'string' || !VALID_STOP_KINDS.has(c.stopKind))) {
        return { ok: false, reason: 'Некорректный тип остановки' };
      }
      if (c.snapX !== undefined && !isFiniteNum(c.snapX)) return { ok: false, reason: 'Некорректные координаты' };
      if (c.snapY !== undefined && !isFiniteNum(c.snapY)) return { ok: false, reason: 'Некорректные координаты' };
      if (c.distAlongEdge !== undefined && !isFiniteNum(c.distAlongEdge)) {
        return { ok: false, reason: 'Некорректное смещение по дороге' };
      }
      if (c.cursorX !== undefined && !isFiniteNum(c.cursorX)) return { ok: false, reason: 'Некорректные координаты' };
      if (c.cursorY !== undefined && !isFiniteNum(c.cursorY)) return { ok: false, reason: 'Некорректные координаты' };
      if (c.roadNodeId !== undefined && !isNonEmptyStr(c.roadNodeId, 96)) {
        return { ok: false, reason: 'Некорректный узел дороги' };
      }
      if (c.edgeId !== undefined && !isNonEmptyStr(c.edgeId, 96)) {
        return { ok: false, reason: 'Некорректный сегмент дороги' };
      }
      return {
        ok: true,
        command: {
          type: 'BUILD_STOP',
          companyId,
          stopKind: c.stopKind as StopKind | undefined,
          roadNodeId: c.roadNodeId as string | undefined,
          edgeId: c.edgeId as string | undefined,
          snapX: c.snapX as number | undefined,
          snapY: c.snapY as number | undefined,
          distAlongEdge: c.distAlongEdge as number | undefined,
          cursorX: c.cursorX as number | undefined,
          cursorY: c.cursorY as number | undefined,
          name: typeof c.name === 'string' ? c.name.replace(/[<>&"'`\x00-\x1F\x7F]/g, '').trim().slice(0, 64) : undefined,
        },
      };
    }

    case 'REMOVE_STOP':
      if (!isNonEmptyStr(c.stopId, 64)) return { ok: false, reason: 'Не указана остановка' };
      return { ok: true, command: { type: 'REMOVE_STOP', companyId, stopId: c.stopId } };

    case 'CREATE_LINE': {
      if (c.mode !== undefined && (typeof c.mode !== 'string' || !VALID_TRANSIT_MODES.has(c.mode))) {
        return { ok: false, reason: 'Некорректный вид транспорта' };
      }
      let color: string | undefined;
      if (c.color !== undefined) {
        const cleanColor = sanitizeHexColor(c.color);
        if (!cleanColor) return { ok: false, reason: 'Некорректный HEX-цвет линии' };
        color = cleanColor;
      }
      return {
        ok: true,
        command: {
          type: 'CREATE_LINE',
          companyId,
          mode: (c.mode as TransitMode | undefined) ?? 'bus',
          name: typeof c.name === 'string' ? c.name.replace(/[<>&"'`\x00-\x1F\x7F]/g, '').trim().slice(0, 64) : undefined,
          color,
        },
      };
    }

    case 'BUILD_PLANNED_LINE': {
      if (typeof c.mode !== 'string' || !VALID_TRANSIT_MODES.has(c.mode)) {
        return { ok: false, reason: 'Некорректный вид транспорта' };
      }
      if (!Array.isArray(c.stops) || c.stops.length < 2 || c.stops.length > 64) {
        return { ok: false, reason: 'Некорректный список остановок линии' };
      }
      let color: string | undefined;
      if (c.color !== undefined) {
        const cleanColor = sanitizeHexColor(c.color);
        if (!cleanColor) return { ok: false, reason: 'Некорректный HEX-цвет линии' };
        color = cleanColor;
      }
      const validatedStops: PlannedStopDraft[] = [];
      for (const s of c.stops) {
        const vs = validatePlannedStopDraft(s);
        if (!vs) return { ok: false, reason: 'Некорректные параметры станции в плане линии' };
        validatedStops.push(vs);
      }
      return {
        ok: true,
        command: {
          type: 'BUILD_PLANNED_LINE',
          companyId,
          mode: c.mode as TransitMode,
          isLoop: Boolean(c.isLoop),
          stops: validatedStops,
          name: typeof c.name === 'string' ? c.name.replace(/[<>&"'`\x00-\x1F\x7F]/g, '').trim().slice(0, 64) : undefined,
          color,
        },
      };
    }

    case 'APPEND_STOP_TO_LINE':
      if (!isNonEmptyStr(c.lineId, 64) || !isNonEmptyStr(c.stopId, 64)) {
        return { ok: false, reason: 'Некорректные параметры линии или остановки' };
      }
      return { ok: true, command: { type: 'APPEND_STOP_TO_LINE', companyId, lineId: c.lineId, stopId: c.stopId } };

    case 'SET_LINE_STOPS':
      if (!isNonEmptyStr(c.lineId, 64) || !Array.isArray(c.stopIds) || c.stopIds.length > 100) {
        return { ok: false, reason: 'Некорректный список остановок' };
      }
      if (!c.stopIds.every((id) => isNonEmptyStr(id, 64))) {
        return { ok: false, reason: 'Некорректный идентификатор остановки' };
      }
      return {
        ok: true,
        command: {
          type: 'SET_LINE_STOPS',
          companyId,
          lineId: c.lineId,
          stopIds: c.stopIds as string[],
          isLoop: c.isLoop === undefined ? undefined : Boolean(c.isLoop),
        },
      };

    case 'INSERT_STOP_INTO_LINE': {
      if (!isNonEmptyStr(c.lineId, 64) || !isFiniteNum(c.insertIndex) || c.insertIndex < 0 || c.insertIndex > 100) {
        return { ok: false, reason: 'Некорректный индекс вставки' };
      }
      let roadDraft: PlannedStopDraft | undefined;
      if (c.roadDraft !== undefined) {
        const vd = validatePlannedStopDraft(c.roadDraft);
        if (!vd) return { ok: false, reason: 'Некорректные координаты новой остановки' };
        roadDraft = vd;
      }
      if (c.existingStopId !== undefined && !isNonEmptyStr(c.existingStopId, 64)) {
        return { ok: false, reason: 'Некорректная существующая остановка' };
      }
      return {
        ok: true,
        command: {
          type: 'INSERT_STOP_INTO_LINE',
          companyId,
          lineId: c.lineId,
          insertIndex: Math.round(c.insertIndex),
          existingStopId: c.existingStopId as string | undefined,
          roadDraft,
        },
      };
    }

    case 'TOGGLE_LINE_LOOP':
      if (!isNonEmptyStr(c.lineId, 64)) return { ok: false, reason: 'Не указана линия' };
      return { ok: true, command: { type: 'TOGGLE_LINE_LOOP', companyId, lineId: c.lineId } };

    case 'SET_LINE_FARE':
      if (!isNonEmptyStr(c.lineId, 64) || !isFiniteNum(c.fareCents)) {
        return { ok: false, reason: 'Некорректная цена билета' };
      }
      return { ok: true, command: { type: 'SET_LINE_FARE', companyId, lineId: c.lineId, fareCents: c.fareCents } };

    case 'SET_LINE_COLOR': {
      if (!isNonEmptyStr(c.lineId, 64)) {
        return { ok: false, reason: 'Не указана линия' };
      }
      const cleanColor = sanitizeHexColor(c.color);
      if (!cleanColor) {
        return { ok: false, reason: 'Некорректный HEX-цвет линии' };
      }
      return { ok: true, command: { type: 'SET_LINE_COLOR', companyId, lineId: c.lineId, color: cleanColor } };
    }

    case 'SET_COMPANY_COLOR': {
      const cleanColor = sanitizeHexColor(c.color);
      if (!cleanColor) {
        return { ok: false, reason: 'Некорректный HEX-цвет компании' };
      }
      return { ok: true, command: { type: 'SET_COMPANY_COLOR', companyId, color: cleanColor } };
    }

    case 'SET_ALL_FARES':
      if (!isFiniteNum(c.fareCents)) {
        return { ok: false, reason: 'Некорректная цена билета' };
      }
      return { ok: true, command: { type: 'SET_ALL_FARES', companyId, fareCents: c.fareCents } };

    case 'TOGGLE_HEADWAY_HOLD':
      if (!isNonEmptyStr(c.lineId, 64)) return { ok: false, reason: 'Не указана линия' };
      return { ok: true, command: { type: 'TOGGLE_HEADWAY_HOLD', companyId, lineId: c.lineId } };

    case 'SET_LINE_SCHEDULE': {
      if (!isNonEmptyStr(c.lineId, 64) || !c.schedule || typeof c.schedule !== 'object') {
        return { ok: false, reason: 'Некорректный график линии' };
      }
      const s = c.schedule as Record<string, unknown>;
      if (
        !isFiniteNum(s.nightCount) ||
        !isFiniteNum(s.dayCount) ||
        !isFiniteNum(s.peakCount)
      ) {
        return { ok: false, reason: 'Некорректные значения графика' };
      }
      return {
        ok: true,
        command: {
          type: 'SET_LINE_SCHEDULE',
          companyId,
          lineId: c.lineId,
          schedule: {
            enabled: Boolean(s.enabled),
            nightCount: Math.max(0, Math.min(50, Math.round(s.nightCount))),
            dayCount: Math.max(0, Math.min(50, Math.round(s.dayCount))),
            peakCount: Math.max(0, Math.min(50, Math.round(s.peakCount))),
          },
        },
      };
    }

    case 'BUILD_DEPOT': {
      if (!isFiniteNum(c.x) || !isFiniteNum(c.y)) {
        return { ok: false, reason: 'Некорректные координаты депо' };
      }
      return {
        ok: true,
        command: {
          type: 'BUILD_DEPOT',
          companyId,
          x: c.x,
          y: c.y,
          edgeId: isNonEmptyStr(c.edgeId, 96) ? c.edgeId : undefined,
          buildingId: isNonEmptyStr(c.buildingId, 96) ? c.buildingId : undefined,
          name:
            typeof c.name === 'string'
              ? c.name.replace(/[<>&"'`\x00-\x1F\x7F]/g, '').trim().slice(0, 64)
              : undefined,
        },
      };
    }

    case 'UPGRADE_DEPOT': {
      if (
        !isNonEmptyStr(c.depotId, 64) ||
        (c.upgrade !== 'capacity' && c.upgrade !== 'maintenance' && c.upgrade !== 'dispatch')
      ) {
        return { ok: false, reason: 'Некорректные параметры улучшения депо' };
      }
      return {
        ok: true,
        command: {
          type: 'UPGRADE_DEPOT',
          companyId,
          depotId: c.depotId,
          upgrade: c.upgrade,
        },
      };
    }

    case 'DELETE_LINE':
      if (!isNonEmptyStr(c.lineId, 64)) return { ok: false, reason: 'Не указана линия' };
      return { ok: true, command: { type: 'DELETE_LINE', companyId, lineId: c.lineId } };

    case 'BUY_BUS':
      if (typeof c.modelId !== 'string' || !(c.modelId in BUS_MODELS) || !isNonEmptyStr(c.lineId, 64)) {
        return { ok: false, reason: 'Некорректная модель транспорта или линия' };
      }
      return {
        ok: true,
        command: { type: 'BUY_BUS', companyId, modelId: c.modelId as BusModelId, lineId: c.lineId },
      };

    case 'SET_BUS_DEPOT_STATE':
      if (!isNonEmptyStr(c.busId, 64) || typeof c.parked !== 'boolean') {
        return { ok: false, reason: 'Некорректные параметры статуса депо' };
      }
      return {
        ok: true,
        command: { type: 'SET_BUS_DEPOT_STATE', companyId, busId: c.busId, parked: c.parked },
      };

    case 'SET_HIDE_COMPETITOR_ANALYTICS':
      if (typeof c.hidden !== 'boolean') {
        return { ok: false, reason: 'Некорректное значение настройки приватности' };
      }
      return {
        ok: true,
        command: { type: 'SET_HIDE_COMPETITOR_ANALYTICS', companyId, hidden: c.hidden },
      };

    case 'ASSIGN_BUS':
      if (!isNonEmptyStr(c.busId, 64) || !isNonEmptyStr(c.lineId, 64)) {
        return { ok: false, reason: 'Некорректный транспорт или линия' };
      }
      return { ok: true, command: { type: 'ASSIGN_BUS', companyId, busId: c.busId, lineId: c.lineId } };

    case 'SELL_BUS':
      if (!isNonEmptyStr(c.busId, 64)) return { ok: false, reason: 'Не указан транспорт' };
      return { ok: true, command: { type: 'SELL_BUS', companyId, busId: c.busId } };

    case 'UNLOCK_TILE':
      if (!isNonEmptyStr(c.tileKey, 32)) return { ok: false, reason: 'Не указан сектор карты' };
      return { ok: true, command: { type: 'UNLOCK_TILE', companyId, tileKey: c.tileKey as TileKey } };

    case 'TAKE_LOAN':
      if (typeof c.tierId !== 'string' || !(c.tierId in LOAN_OFFERS)) {
        return { ok: false, reason: 'Некорректный тип кредита' };
      }
      return { ok: true, command: { type: 'TAKE_LOAN', companyId, tierId: c.tierId as LoanTierId } };

    case 'REPAY_LOAN':
      if (!isNonEmptyStr(c.loanId, 64)) return { ok: false, reason: 'Не указан кредит' };
      return { ok: true, command: { type: 'REPAY_LOAN', companyId, loanId: c.loanId } };

    case 'BUILD_BUS_LANE': {
      if (!isNonEmptyStr(c.lineId, 64)) return { ok: false, reason: 'Не указана линия' };
      let edgeIds: string[] | undefined;
      if (c.edgeIds !== undefined) {
        if (!Array.isArray(c.edgeIds) || c.edgeIds.length > 500 || !c.edgeIds.every((id) => isNonEmptyStr(id, 96))) {
          return { ok: false, reason: 'Некорректный список сегментов выделенки' };
        }
        edgeIds = c.edgeIds as string[];
      }
      return { ok: true, command: { type: 'BUILD_BUS_LANE', companyId, lineId: c.lineId, edgeIds } };
    }

    case 'CLAIM_CRISIS_GRANT':
      return { ok: true, command: { type: 'CLAIM_CRISIS_GRANT', companyId } };

    default:
      return { ok: false, reason: 'Неизвестная команда' };
  }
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

      // Transfer host role automatically ONLY if this socket was the host's active socket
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
        const hostColor =
          sanitizeHexColor(msg.playerColor) ??
          sanitizeHexColor(city.playerColor) ??
          COMPANY_PALETTE[0];
        city.playerName = playerName;
        city.playerColor = hostColor;
        const engine = new CoreEngine(city, [initialTile], hostCompanyId, true);
        const hostCompany = engine.getState().companies[hostCompanyId];
        if (hostCompany) {
          hostCompany.name = playerName;
          hostCompany.color = hostColor;
        }

        const reconnectToken = generateToken();
        const now = Date.now();
        const playerSession: RoomPlayerSession = {
          companyId: hostCompanyId,
          name: playerName,
          color: hostColor,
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
          broadcastCount: 0,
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
          liveRuntime: engine.getLiveRuntimeSync(),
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
        const color =
          sanitizeHexColor(msg.playerColor) ?? COMPANY_PALETTE[idx % COMPANY_PALETTE.length];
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
        liveRuntime: room.engine.getLiveRuntimeSync(),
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

      // Security: strictly validate command schema & enforce authenticated session companyId
      const validated = validateGameCommand(msg.command, binding.companyId);
      if ('reason' in validated) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: validated.reason },
        });
        return;
      }
      const safeCmd = validated.command;

      // Only the room host controls simulation speed and room privacy settings
      if (safeCmd.type === 'SET_SPEED' && binding.companyId !== room.hostCompanyId) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: 'Скорость времени регулирует хост комнаты' },
        });
        return;
      }
      if (
        safeCmd.type === 'SET_HIDE_COMPETITOR_ANALYTICS' &&
        binding.companyId !== room.hostCompanyId
      ) {
        sendJson(ws, {
          type: 'cmd:result',
          reqId,
          result: { ok: false, reason: 'Приватность аналитики настраивает только хост комнаты' },
        });
        return;
      }

      room.lastActiveMs = Date.now();
      let result: CommandResult;
      try {
        result = room.engine.dispatch(safeCmd);
      } catch {
        result = { ok: false, reason: 'Ошибка выполнения команды на сервере' };
      }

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
        if (safeCmd.type === 'SET_COMPANY_COLOR') {
          const session = room.players.get(binding.companyId);
          if (session) {
            session.color = safeCmd.color;
            this.broadcastPlayers(room);
          }
        }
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
      broadcastCount: 0,
      pendingTileLoads: new Set(),
    };
    this.rooms.set(code, room);
    return { roomCode: code, hostCompanyId, engine };
  }

  private broadcastTickNow(room: GameRoom): void {
    const events = room.engine.drainVisualEvents();
    const busPoses = room.engine.getLiveBusPoses();
    room.broadcastCount += 1;
    // Sync compact live runtime analytics (simTimeSec, leg riders, waiting groups) at 1 Hz
    const liveRuntime =
      room.broadcastCount % 5 === 1 ? room.engine.getLiveRuntimeSync() : undefined;
    for (const p of room.players.values()) {
      if (!p.socket || p.socket.readyState !== 1) continue;
      const scopedEvents = events.filter(
        (ev) => !ev.companyId || ev.companyId === p.companyId
      );
      sendJson(p.socket, {
        type: 'world:tick',
        snapshot: room.engine.getHudSnapshot(p.companyId),
        busPoses,
        events: scopedEvents,
        liveRuntime,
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
