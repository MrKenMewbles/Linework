import type { TileKey } from './types/map';

export type TransitMode = 'bus' | 'trolleybus' | 'tram';
export type StopKind = 'bus' | 'tram';

export type BusModelId =
  | 'minibus'
  | 'diesel'
  | 'articulated'
  | 'electric'
  | 'trolleybus'
  | 'trolleybus_artic'
  | 'tram_classic'
  | 'tram_modern';

export type LoanTierId = 'starter' | 'expansion' | 'municipal';
export type SimSpeed = 0 | 1 | 2 | 3;

export interface PlannedStopDraft {
  tempId: string;
  existingStopId?: string;
  stopKind: StopKind;
  roadNodeId?: string;
  edgeId?: string;
  snapX: number;
  snapY: number;
  curbX: number;
  curbY: number;
  headingRad: number;
  /** If true on a two-way street, builds a paired stop on the opposite curb too (туда и обратно) */
  bidirectional?: boolean;
  isOneWay?: boolean;
  oppositeCurbX?: number;
  oppositeCurbY?: number;
  oppositeHeadingRad?: number;
  distAlongEdge?: number;
  cursorX?: number;
  cursorY?: number;
  label: string;
}

export type DepotUpgradeKind = 'capacity' | 'maintenance' | 'dispatch';

export interface LineFleetSchedule {
  enabled: boolean;
  nightCount: number;
  dayCount: number;
  peakCount: number;
}

export type GameCommand =
  | {
      type: 'BUILD_STOP';
      companyId: string;
      roadNodeId?: string;
      edgeId?: string;
      snapX?: number;
      snapY?: number;
      distAlongEdge?: number;
      stopKind?: StopKind;
      name?: string;
      cursorX?: number;
      cursorY?: number;
    }
  | { type: 'REMOVE_STOP'; companyId: string; stopId: string }
  | {
      type: 'CREATE_LINE';
      companyId: string;
      name?: string;
      color?: string;
      mode?: TransitMode;
    }
  | {
      type: 'BUILD_PLANNED_LINE';
      companyId: string;
      mode: TransitMode;
      isLoop: boolean;
      stops: PlannedStopDraft[];
      name?: string;
      color?: string;
    }
  | { type: 'APPEND_STOP_TO_LINE'; companyId: string; lineId: string; stopId: string }
  | {
      type: 'SET_LINE_STOPS';
      companyId: string;
      lineId: string;
      stopIds: string[];
      isLoop?: boolean;
    }
  | {
      type: 'INSERT_STOP_INTO_LINE';
      companyId: string;
      lineId: string;
      insertIndex: number;
      existingStopId?: string;
      roadDraft?: PlannedStopDraft;
    }
  | { type: 'TOGGLE_LINE_LOOP'; companyId: string; lineId: string }
  | { type: 'SET_LINE_FARE'; companyId: string; lineId: string; fareCents: number }
  | { type: 'SET_LINE_COLOR'; companyId: string; lineId: string; color: string }
  | { type: 'SET_COMPANY_COLOR'; companyId: string; color: string }
  | { type: 'SET_ALL_FARES'; companyId: string; fareCents: number }
  | { type: 'TOGGLE_HEADWAY_HOLD'; companyId: string; lineId: string }
  | { type: 'SET_LINE_SCHEDULE'; companyId: string; lineId: string; schedule: LineFleetSchedule }
  | { type: 'DELETE_LINE'; companyId: string; lineId: string }
  | { type: 'BUY_BUS'; companyId: string; modelId: BusModelId; lineId: string }
  | { type: 'ASSIGN_BUS'; companyId: string; busId: string; lineId: string }
  | { type: 'SET_BUS_DEPOT_STATE'; companyId: string; busId: string; parked: boolean }
  | { type: 'SELL_BUS'; companyId: string; busId: string }
  | {
      type: 'BUILD_DEPOT';
      companyId: string;
      x: number;
      y: number;
      edgeId?: string;
      buildingId?: string;
      footprint?: Array<{ x: number; y: number }>;
      heightMeters?: number;
      name?: string;
    }
  | { type: 'UPGRADE_DEPOT'; companyId: string; depotId: string; upgrade: DepotUpgradeKind }
  | { type: 'UNLOCK_TILE'; companyId: string; tileKey: TileKey }
  | { type: 'TAKE_LOAN'; companyId: string; tierId: LoanTierId }
  | { type: 'REPAY_LOAN'; companyId: string; loanId: string }
  | { type: 'BUILD_BUS_LANE'; companyId: string; lineId: string; edgeIds?: string[] }
  | { type: 'CLAIM_CRISIS_GRANT'; companyId: string }
  | { type: 'SET_HIDE_COMPETITOR_ANALYTICS'; companyId: string; hidden: boolean }
  | { type: 'SET_SPEED'; companyId: string; speed: SimSpeed };

export interface CommandResult {
  ok: boolean;
  reason?: string;
  createdId?: string;
  tileKeyToLoad?: TileKey;
}
