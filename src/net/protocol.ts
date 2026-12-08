import type { CommandResult, GameCommand } from '../core/commands';
import type {
  CityConfig,
  GameHudSnapshot,
  LiveBusPose,
  LiveRuntimeSyncPayload,
  SerializedSaveData,
  TileKey,
  VisualEvent,
} from '../core';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface RoomPlayerInfo {
  companyId: string;
  name: string;
  color: string;
  isHost: boolean;
  online: boolean;
}

export interface RoomSummary {
  roomCode: string;
  cityName: string;
  district: string;
  playerCount: number;
  onlineCount: number;
  maxPlayers: number;
  day: number;
}

export interface MultiplayerSessionInfo {
  roomCode: string;
  companyId: string;
  isHost: boolean;
  connectionStatus: ConnectionStatus;
  players: RoomPlayerInfo[];
}

export type ClientToServerMessage =
  | {
      type: 'room:create';
      reqId: string;
      playerName: string;
      playerColor?: string;
      city: CityConfig;
    }
  | {
      type: 'room:join';
      reqId: string;
      roomCode: string;
      playerName: string;
      playerColor?: string;
      reconnectToken?: string;
    }
  | {
      type: 'cmd:send';
      reqId: string;
      command: GameCommand;
    }
  | {
      type: 'ping';
      ts: number;
    };

export type ServerToClientMessage =
  | {
      type: 'room:joined';
      reqId: string;
      roomCode: string;
      companyId: string;
      reconnectToken: string;
      isHost: boolean;
      city: CityConfig;
      unlockedTileKeys: TileKey[];
      serialized: SerializedSaveData;
      players: RoomPlayerInfo[];
      snapshot: GameHudSnapshot;
      busPoses: LiveBusPose[];
      liveRuntime?: LiveRuntimeSyncPayload;
    }
  | {
      type: 'room:error';
      reqId?: string;
      message: string;
    }
  | {
      type: 'room:players';
      players: RoomPlayerInfo[];
      hostCompanyId: string;
    }
  | {
      type: 'cmd:result';
      reqId: string;
      result: CommandResult;
    }
  | {
      type: 'world:sync';
      unlockedTileKeys: TileKey[];
      serialized: SerializedSaveData;
    }
  | {
      type: 'world:tick';
      snapshot: GameHudSnapshot;
      busPoses: LiveBusPose[];
      events: VisualEvent[];
      liveRuntime?: LiveRuntimeSyncPayload;
    }
  | {
      type: 'pong';
      ts: number;
    };
