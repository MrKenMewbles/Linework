import type { CommandResult, GameCommand, PlannedStopDraft, TransitMode } from '../core/commands';
import type {
  BlueprintLineForecast,
  DemandCellAnalytics,
  GameHudSnapshot,
  LineDetailedAnalytics,
  LineEditDemandOverlay,
  LiveBusPose,
  ModeSplitDetailedAnalytics,
  NormalizedTileData,
  SerializedSaveData,
  StopDesireTarget,
  StopDetailedAnalytics,
  VisualEvent,
  WorldState,
} from '../core';

export type SnapshotListener = (snapshot: GameHudSnapshot) => void;
export type VisualEventListener = (events: VisualEvent[]) => void;
export type TileAddedListener = (tile: NormalizedTileData) => void;

/**
 * Abstract transport contract separating UI/Scene from where CoreEngine runs.
 * Solo uses LocalGameTransport; multiplayer swaps in WebSocketGameTransport.
 */
export interface IGameTransport {
  readonly companyId: string;
  start(): void;
  stop(): void;
  sendCommand(cmd: GameCommand): Promise<CommandResult>;
  getSnapshot(): GameHudSnapshot;
  getWorldState(): WorldState;
  getLiveBusPoses(): LiveBusPose[];
  getOverlayAnalytics(): DemandCellAnalytics[];
  getStopDesireTargets(x: number, y: number, stopId?: string): StopDesireTarget[];
  getBlueprintForecast(
    stops: PlannedStopDraft[],
    mode: TransitMode,
    isLoop: boolean
  ): BlueprintLineForecast;
  getLineAnalytics(lineId: string): LineDetailedAnalytics | null;
  getStopAnalytics(stopId: string): StopDetailedAnalytics | null;
  getLineEditDemandOverlay(lineId: string): LineEditDemandOverlay | null;
  getModeSplitAnalytics(lineId: string | null, companyId?: string): ModeSplitDetailedAnalytics;
  subscribeSnapshot(listener: SnapshotListener): () => void;
  subscribeVisualEvents(listener: VisualEventListener): () => void;
  subscribeTileAdded(listener: TileAddedListener): () => void;
  serializeSave(): SerializedSaveData;
  getLastSimTickMs(): number;
}
