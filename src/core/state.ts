import type { BusModelId, LineFleetSchedule, LoanTierId, SimSpeed, StopKind, TransitMode } from './commands';
import type { NormalizedTileData, RoadGraph, TileId, TileKey, Vec2 } from './types/map';
import {
  ACTION_COST_CENTS,
  BUS_MODELS,
  CONTRACT_CONFIG,
  DEMAND_CONFIG,
  DIFFICULTY_ORDER,
  DIFFICULTY_PRESETS,
  ECONOMY_CONFIG,
  LOAN_OFFERS,
  OPEX_CALIBRATION,
  TIME_CONFIG,
  TRAFFIC_CONFIG,
  VEHICLE_ECONOMICS,
  computeFareDemandFactor,
  computeVehiclePower,
  deriveOpexMult,
  deriveVehicleEconomics,
  getDifficultyPreset,
  getStartingCashCents,
  isValidDifficultyId,
  kmPerRealMinAt2x,
  scaleCapexCents,
  scaleOpexCents,
  type BusModelSpec,
  type DifficultyId,
  type DifficultyPreset,
  type LoanOfferSpec,
  type VehicleEconomics,
} from './config/balance';

export {
  ACTION_COST_CENTS,
  BUS_MODELS,
  CONTRACT_CONFIG,
  DEMAND_CONFIG,
  DIFFICULTY_ORDER,
  DIFFICULTY_PRESETS,
  ECONOMY_CONFIG,
  LOAN_OFFERS,
  OPEX_CALIBRATION,
  TIME_CONFIG,
  TRAFFIC_CONFIG,
  VEHICLE_ECONOMICS,
  computeFareDemandFactor,
  computeVehiclePower,
  deriveOpexMult,
  deriveVehicleEconomics,
  getDifficultyPreset,
  getStartingCashCents,
  isValidDifficultyId,
  kmPerRealMinAt2x,
  scaleCapexCents,
  scaleOpexCents,
  type BusModelSpec,
  type DifficultyId,
  type DifficultyPreset,
  type LoanOfferSpec,
  type VehicleEconomics,
};

export const TRANSIT_MODE_LABELS: Record<
  TransitMode,
  { name: string; plural: string; prefix: string; badge: string }
> = {
  bus: { name: 'Автобус', plural: 'Автобусы', prefix: 'M', badge: 'Авт' },
  trolleybus: { name: 'Троллейбус', plural: 'Троллейбусы', prefix: 'Тб', badge: 'Тб' },
  tram: { name: 'Трамвай', plural: 'Трамваи', prefix: 'Тр', badge: 'Тр' },
};

export const STOP_KIND_LABELS: Record<StopKind, { name: string; short: string }> = {
  bus: { name: 'Автобусная остановка', short: 'Авт / Тб' },
  tram: { name: 'Трамвайная станция', short: 'Трамвай' },
};

/** Re-exported from src/core/config/balance.ts for backwards-compatible imports */
export const BUS_PHYSICAL_TIME_SCALE = TIME_CONFIG.busPhysicalTimeScale;
export const BUS_DWELL_TIME_SCALE = TIME_CONFIG.busDwellTimeScale;
export const STOP_BUILD_COST_CENTS = ECONOMY_CONFIG.stopBuildCostCents;
export const TRAM_STOP_BUILD_COST_CENTS = ECONOMY_CONFIG.tramStopBuildCostCents;
export const STOP_REFUND_RATIO = ECONOMY_CONFIG.stopRefundRatio;
export const CRISIS_GRANT_CENTS = ECONOMY_CONFIG.crisisGrantCents;
export const TRAM_TRACK_COST_PER_100M_CENTS = ECONOMY_CONFIG.tramTrackCostPer100mCents;
export const DEFAULT_FARE_CENTS = ECONOMY_CONFIG.defaultFareCents;
export const MIN_FARE_CENTS = ECONOMY_CONFIG.minFareCents;
export const MAX_FARE_CENTS = ECONOMY_CONFIG.maxFareCents;
export const BASE_TILE_UNLOCK_COST_CENTS = ECONOMY_CONFIG.baseTileUnlockCostCents;

export const LINE_PALETTE = [
  '#38bdf8',
  '#f43f5e',
  '#f59e0b',
  '#10b981',
  '#a855f7',
  '#fb923c',
  '#14b8a6',
  '#ec4899',
];

export const COMPANY_PALETTE = [
  '#38bdf8',
  '#f43f5e',
  '#10b981',
  '#f59e0b',
  '#a855f7',
  '#fb923c',
];

const STRICT_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Strictly validates and normalizes a 6-digit hex color (#rrggbb) or returns null */
export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!STRICT_HEX_COLOR_RE.test(raw)) return null;
  return raw.toLowerCase();
}

export type OverlayMapMode = 'none' | 'potential' | 'coverage' | 'traffic' | 'accessibility';

export interface ModeSplitBreakdown {
  transitPct: number;
  carPct: number;
  walkPct: number;
  primaryLossReason: 'none' | 'slow_wait' | 'congestion' | 'transfers' | 'high_fare' | 'short_walk';
}

export interface CompanyHourlyPoint {
  simHourIndex: number;
  day: number;
  hourOfDay: number;
  fareRevenueCents: number;
  subsidyRevenueCents: number;
  opexCents: number;
  netOperatingCents: number;
  capexCents: number;
  cashCents: number;
  passengersCarried: number;
}

export interface LineHourlyPoint {
  simHourIndex: number;
  day: number;
  hourOfDay: number;
  revenueCents: number;
  costCents: number;
  netCents: number;
  boardings: number;
}

export interface ModeSplitFactor {
  id: string;
  label: string;
  impactPct: number;
  detail: string;
  actionHint?: string;
  kind?: 'loss' | 'opportunity';
}

export interface ModeSplitAttributionStep {
  id: string;
  label: string;
  valueLabel: string;
  /** Signed percentage-point contribution (e.g. +8, -5, 0) computed from the live Logit model */
  deltaPct: number;
}

export interface ModeSplitAttribution {
  /** Reference transit share (%) for a neutral baseline bus (10 min headway, base fare, no traffic) */
  baselinePct: number;
  /** Short human-readable explanation of why the corridor baseline is at this level (e.g. length/distance) */
  baselineDetail?: string;
  /** Resulting transit share (%) after applying all active factors */
  finalPct: number;
  steps: ModeSplitAttributionStep[];
}

export interface ModeSplitDetailedAnalytics {
  scope: 'line' | 'network' | 'room';
  targetLineId?: string;
  targetLineCode?: string;
  targetLineName?: string;
  targetLineColor?: string;
  targetMode?: TransitMode;
  targetCompanyId?: string;
  targetCompanyName?: string;
  hasActiveService: boolean;
  isBroken: boolean;
  busCount: number;
  chosenPct: number;
  carPct: number;
  walkPct: number;
  otherOrLostPct: number;
  avgWaitMin: number;
  avgTrafficDelayMin: number;
  fareCents: number;
  baseFareCents: number;
  primaryDiagnosis: string;
  attribution?: ModeSplitAttribution;
  positiveFactors: ModeSplitFactor[];
  lossFactors: ModeSplitFactor[];
}

export interface DemandCellAnalytics {
  cellId: string;
  x: number;
  y: number;
  totalWeight: number;
  /** 0..1: high where many riders want destinations not yet covered by lines/capacity */
  potentialScore: number;
  coverageStatus: 'served' | 'unserved_stop' | 'uncovered';
  /** 0..100: tile-invariant network reach potential (Michaelis-Menten curve used by the demand simulation) */
  accessibilityPct: number;
}

export interface StopDesireTarget {
  cellId: string;
  x: number;
  y: number;
  weight: number;
  /** Normalized 0..1 visual intensity */
  intensity: number;
  served: boolean;
  label?: string;
}

export interface BlueprintDemandCell {
  cellId: string;
  x: number;
  y: number;
  /** 0..1 destination attraction strength from planned stops' deduplicated catchment */
  desireScore: number;
  /** True if this cell is already within 280m of one of the planned stops */
  coveredByPlan: boolean;
}

export interface BlueprintLegForecast {
  fromTempId: string;
  toTempId: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  polyline: Vec2[];
  lengthMeters: number;
  /** Predicted daily passenger trips specifically between this stop pair (both directions) */
  estimatedDailyRiders: number;
  /** Predicted riders per average single trip */
  estimatedRidersPerTrip: number;
  newTramRailMeters: number;
}

export interface BlueprintLineForecast {
  cells: BlueprintDemandCell[];
  legs: BlueprintLegForecast[];
  totalLengthMeters: number;
  totalEstimatedDailyRiders: number;
  estimatedDailyRevenueCents: number;
  newStopCount: number;
  totalBuildCostCents: number;
}

export type LineValidationIssueCode =
  | 'too_few_stops'
  | 'consecutive_duplicate'
  | 'duplicate_stop'
  | 'incompatible_stop_kind'
  | 'unreachable_segment';

export interface LineValidationIssue {
  code: LineValidationIssueCode;
  message: string;
  stopIndex?: number;
  secondStopIndex?: number;
  stopId?: string;
}

export interface LineEditDemandCell {
  cellId: string;
  x: number;
  y: number;
  /** 0..1 intensity of unserved or weakly-served passenger desire from this line's stops */
  desireScore: number;
  status: 'covered_direct' | 'covered_transfer' | 'unserved';
}

export interface LineEditDemandOverlay {
  lineId: string;
  cells: LineEditDemandCell[];
  coveredDirectPct: number;
  coveredTransferPct: number;
}

export interface PoiCategoryCount {
  kind: string;
  count: number;
}

export interface StopCatchmentSummary {
  estimatedResidents: number;
  estimatedJobs: number;
  poiCount: number;
  poiCountsByKind: PoiCategoryCount[];
}

export interface LineLegAnalytics {
  legIndex: number;
  direction: 'outbound' | 'return';
  fromStopId: string;
  fromStopName: string;
  toStopId: string;
  toStopName: string;
  lengthMeters: number;
  travelTimeMin: number;
  /** Extra minutes lost to car traffic congestion on this segment right now */
  trafficDelayMin: number;
  /** Average congestion ratio 0..1 on this leg */
  avgCongestion: number;
  /** True if >= 50% of this leg already has a dedicated bus lane */
  hasBusLane: boolean;
  /** Estimated/live passengers per hour carried across this specific segment */
  paxPerHour: number;
  /** 0..100% load relative to hourly seat supply on this line */
  loadFactorPct: number;
  polyline: Vec2[];
}

export interface LineStopAnalytics {
  stopId: string;
  stopName: string;
  orderIndex: number;
  isPaired: boolean;
  waitingCount: number;
  waitingForLine: number;
  todayBoardings: number;
  todayAlightings: number;
  paxPerHour: number;
  estimatedResidents: number;
  estimatedJobs: number;
  poiCount: number;
}

export interface LineDetailedAnalytics {
  lineId: string;
  code: string;
  name: string;
  mode: TransitMode;
  color: string;
  isLoop: boolean;
  isBroken: boolean;
  issues: LineValidationIssue[];
  fareCents: number;
  busCount: number;
  hourlySeatSupply: number;
  totalLengthMeters: number;
  roundTripMinutes: number;
  headwayMin: number;
  avgOccupancyPct: number;
  todayBoardings: number;
  todayRevenueCents: number;
  todayCostCents: number;
  totalPaxPerHour: number;
  peakLegPaxPerHour: number;
  legs: LineLegAnalytics[];
  stops: LineStopAnalytics[];
  /** Index into `legs` of the highest-load leg (if any) */
  bottleneckLegIndex: number | null;
  /** Index into `legs` of the leg losing the most time in traffic (if delay >= 0.3 min) */
  trafficBottleneckLegIndex: number | null;
  /** 1-line actionable diagnosis explaining what to fix on this line */
  bottleneckTip: string | null;
  /** Remaining CAPEX to equip non-bus-lane segments of this bus/trolleybus line with bus lanes */
  busLaneCostCents: number;
  busLaneUpgradeMeters: number;
  hasBusLaneCoveragePct: number;
  /** 0..100: tile-invariant network reach potential from direct 280m walking catchment */
  directAccessPct: number;
  /** 0..100: additional network reach potential unlocked via 1+ transfers on other lines */
  transferAccessPct: number;
  /** 0..100: total tile-invariant network reach potential (direct + transfer) */
  totalAccessPct: number;
  /** How many times transfers expand this line's reachable demand weight (e.g. 2.4x) */
  networkReachMultiplier: number;
  transferLineCodes: string[];
  topNearbyPois: Array<{ name: string; kind: string; distMeters: number }>;
  totalCatchmentResidents: number;
  totalCatchmentJobs: number;
  totalCatchmentPois: number;
  /** Additional residents reachable via transfers (outside direct 280m catchment) */
  transferCatchmentResidents: number;
  /** Additional jobs reachable via transfers (outside direct 280m catchment) */
  transferCatchmentJobs: number;
  hourlyHistory?: LineHourlyPoint[];
}

export interface StopDestinationGroup {
  destStopId: string;
  destStopName: string;
  lineCode: string;
  lineColor: string;
  waitingCount: number;
}

export interface StopServingLineInfo {
  lineId: string;
  code: string;
  name: string;
  color: string;
  mode: TransitMode;
  busCount: number;
  headwayMin: number;
  nextStopName: string;
}

export interface StopTransferInfo {
  stopId: string;
  stopName: string;
  distMeters: number;
  isPairedOpposite: boolean;
  lineCodes: string[];
}

export interface StopNearbyPoi {
  name: string;
  kind: string;
  distMeters: number;
}

export interface StopDetailedAnalytics {
  stopId: string;
  name: string;
  stopKind: StopKind;
  pairedStopId?: string;
  pairedStopName?: string;
  waitingCount: number;
  capacity: number;
  todayBoardings: number;
  todayAlightings: number;
  totalBoardings: number;
  totalAbandoned: number;
  paxPerHour: number;
  catchmentCityPct: number;
  estimatedResidents: number;
  estimatedJobs: number;
  poiCount: number;
  poiCountsByKind: PoiCategoryCount[];
  waitingByDest: StopDestinationGroup[];
  servingLines: StopServingLineInfo[];
  nearbyTransfers: StopTransferInfo[];
  nearbyPois: StopNearbyPoi[];
  /** Explainable Logit X-Ray: transit vs car vs walk share around this stop */
  modeSplit: ModeSplitBreakdown;
  modeSplitDiagnosis: string;
}

export type LedgerCategory =
  | 'fareRevenue'
  | 'subsidyRevenue'
  | 'eventBonus'
  | 'busUpkeep'
  | 'busFuel'
  | 'stopUpkeep'
  | 'loanInterest'
  | 'loanPrincipal'
  | 'capexBus'
  | 'capexStop'
  | 'capexTile'
  | 'busSale';

export interface DailyLedger {
  day: number;
  fareRevenueCents: number;
  subsidyRevenueCents: number;
  totalPaxKm: number;
  totalDrivenKm: number;
  seatKmDelivered: number;
  drivenPaxKm: number;
  eventBonusCents: number;
  busUpkeepCents: number;
  busFuelCents: number;
  stopUpkeepCents: number;
  loanInterestCents: number;
  loanPrincipalCents: number;
  capexCents: number;
  busSaleCents: number;
  passengersCarried: number;
  passengersAbandoned: number;
}

export interface LinePerformance {
  lineId: string;
  todayRevenueCents: number;
  todaySubsidyCents?: number;
  todayPaxKm?: number;
  todayCostCents: number;
  todayBoardings: number;
  todayAbandoned: number;
  lastDayRevenueCents: number;
  lastDayCostCents: number;
  lastDayBoardings: number;
  avgOccupancyPct: number;
  headwayMin: number;
  hourlyHistory?: LineHourlyPoint[];
}

export interface CompanyLoan {
  id: string;
  tierId: LoanTierId;
  name: string;
  originalPrincipalCents: number;
  remainingPrincipalCents: number;
  dailyInterestRate: number;
  dailyPaymentCents: number;
  daysRemaining: number;
  takenOnDay: number;
}

export interface StopPassenger {
  id: string;
  originStopId: string;
  destinationStopId: string;
  nextLineId: string;
  nextAlighStopId: string;
  waitTimeSec: number;
  maxPatienceSec: number;
  fareCents: number;
  isTransfer: boolean;
  /** Company that already collected fare for the current trip leg (free intra-company transfers; inter-company pays again) */
  paidCompanyId?: string;
  /** Road graph node ID where this passenger started their current company journey (for OSM shortest-road fare) */
  journeyOriginNodeId?: string;
  /** World coordinates where this passenger started their current company journey (fallback for legacy saves) */
  journeyOriginX?: number;
  journeyOriginY?: number;
  /** Cumulative shortest-road distance (km) already paid to `paidCompanyId` during this journey */
  paidStraightKm?: number;
}

export interface BusPassenger {
  destinationStopId: string;
  alightStopId: string;
  paidCompanyId?: string;
  journeyOriginNodeId?: string;
  journeyOriginX?: number;
  journeyOriginY?: number;
  paidStraightKm?: number;
  /** Concert/event bonus captured on boarding stop if boarded during an active event */
  boardingEventBonusCents?: number;
}

export interface StopState {
  id: string;
  companyId: string;
  stopKind: StopKind;
  roadNodeId: string;
  name: string;
  x: number;
  y: number;
  /** Curbside shelter world position on ONE side of the street */
  curbX: number;
  curbY: number;
  /** Legal forward lane heading (rad) along which vehicles pull away from this stop */
  headingRad: number;
  /** Optional paired stop directly across the same two-way street (opposite direction) */
  pairedStopId?: string;
  tileKey: TileKey;
  waiting: StopPassenger[];
  capacity: number;
  todayBoardings: number;
  todayAlightings: number;
  totalBoardings: number;
  totalAbandoned: number;
  /** Latest timestamp a vehicle of each line departed this stop (for headway calculation) */
  lastDepartureByLine: Record<string, number>;
}

export interface LineLeg {
  fromStopId: string;
  toStopId: string;
  edgeIds: string[];
  polyline: Vec2[];
  lengthMeters: number;
  /** Live count of passengers carried across this leg since day start */
  todayRidersCarried?: number;
}

export interface TransitLineState {
  id: string;
  companyId: string;
  mode: TransitMode;
  code: string;
  name: string;
  color: string;
  stopIds: string[];
  isLoop: boolean;
  fareCents: number;
  headwayHoldEnabled: boolean;
  /** Outbound legs connecting stopIds[0]->...->stopIds[n-1] (plus closing leg if isLoop) */
  legs: LineLeg[];
  /** Return legs for non-loop lines using legal one-way return carriageways & forward departures */
  returnLegs: LineLeg[];
  totalLengthMeters: number;
  utilization: number;
  activeSinceSimSec: number;
  /** Validation conflicts (e.g. duplicate stop, disconnected leg, mismatched stop type) */
  issues: LineValidationIssue[];
  /** When true, line service is suspended until conflicts are resolved */
  isBroken: boolean;
  /** Optional time-of-day fleet schedule (Night / Day / Peak active vehicle counts) */
  schedule?: LineFleetSchedule;
}

export type BusShiftState =
  | 'in_service'
  | 'returning_to_depot'
  | 'in_depot'
  | 'deploying_from_depot';

export interface DepotState {
  id: string;
  companyId: string;
  name: string;
  x: number;
  y: number;
  edgeId?: string;
  buildingId?: string;
  footprint?: Vec2[];
  heightMeters?: number;
  /** 1..3: expands fleet bay capacity */
  level: number;
  /** 0..2: reduces company-wide vehicle daily upkeep (-10% / -20%) */
  maintenanceLevel: number;
  /** 0..2: increases depot exit/return speed (+35% / +75%) */
  dispatchLevel: number;
}

export interface BusState {
  id: string;
  companyId: string;
  modelId: BusModelId;
  lineId: string;
  /** 1 = outbound along `legs`, -1 = return along `returnLegs` */
  direction: 1 | -1;
  legIndex: number;
  distanceOnLeg: number;
  x: number;
  y: number;
  angle: number;
  speedMps: number;
  dwellRemainingSec: number;
  holdingForHeadway: boolean;
  passengers: BusPassenger[];
  odometerMeters: number;
  occupancySamples: number;
  occupancySum: number;
  todayRevenueCents: number;
  todayFuelCents: number;
  todayUpkeepCents: number;
  todayBoardings: number;
  /** Depot shift lifecycle state (defaults to 'in_service') */
  shiftState?: BusShiftState;
  /** Assigned or target depot ID */
  depotId?: string;
  /** True when the player manually sent this vehicle to the depot (ignores auto-schedule deploy) */
  manualDepotHold?: boolean;
  /** Simulation timestamp (sec) when this vehicle was purchased (for Fleet sorting) */
  purchasedAtSimSec?: number;
}

export type DemandLevel = 'low' | 'medium' | 'high';

export interface DemandCell {
  id: string;
  gx: number;
  gy: number;
  x: number;
  y: number;
  tileKey: TileKey;
  /** Calibrated urban demographics stored directly on the cell (shared single source of truth) */
  residents: number;
  jobs: number;
  visitors: number;
  residentialWeight: number;
  workWeight: number;
  funWeight: number;
  totalWeight: number;
  level: DemandLevel;
  nearestStopId?: string;
  /** Strongest named OSM POI located inside this demand cell */
  poiLabel?: string;
}

export interface DemandReservoir {
  fromStopId: string;
  toStopId: string;
  accumulator: number;
}

export type CityEventType = 'concert' | 'roadwork' | 'rain';

export interface ActiveCityEvent {
  id: string;
  type: CityEventType;
  title: string;
  description: string;
  x: number;
  y: number;
  radiusMeters: number;
  remainingSec: number;
  durationSec: number;
  demandMultiplier: number;
  speedMultiplier: number;
  bonusFareCents: number;
  affectedStopIds: string[];
}

export interface MilestoneProgress {
  id: string;
  title: string;
  description: string;
  completed: boolean;
  progressText: string;
  rewardStars: number;
}

export type CityContractType = 'poi_link' | 'rush_hour' | 'beat_traffic' | 'expansion';

export interface CityContract {
  id: string;
  type: CityContractType;
  title: string;
  description: string;
  rewardCashCents: number;
  rewardStars: number;
  progressCurrent: number;
  progressTarget: number;
  unitLabel: string;
  createdDay: number;
  expiresDay: number;
  focusX: number;
  focusY: number;
  /** Optional secondary focus point (e.g. destination POI for poi_link) */
  targetX?: number;
  targetY?: number;
  poiAName?: string;
  poiBName?: string;
  minSatisfaction?: number;
  targetCoveragePct?: number;
  baselinePassengers?: number;
  baselineTiles?: number;
}

export interface CompanyState {
  id: string;
  name: string;
  color: string;
  cashCents: number;
  unlockedTileKeys: TileKey[];
  loans: CompanyLoan[];
  ledgerHistory: DailyLedger[];
  todayLedger: DailyLedger;
  linePerformance: Record<string, LinePerformance>;
  completedMilestones: string[];
  /** Active live municipal contracts generated from real OSM POIs (up to 3) */
  contracts: CityContract[];
  /** Sim-time timestamps (sec) when recently completed contract slots unlock for replenishment */
  contractSlotCooldowns?: number[];
  completedContractCount: number;
  /** Cumulative star bonuses earned from completed contracts */
  contractBonusStars: number;
  /** One-time municipal crisis grant used flag (anti-softlock safeguard) */
  crisisGrantUsed: boolean;
  starRating: number;
  satisfaction: number;
  totalPassengersCarried: number;
  totalPassengersAbandoned: number;
  /** Smooth rolling 24h operating surplus (cents/day) — excludes one-time CAPEX */
  operatingSurplusCents: number;
  /** Smooth hourly equivalent (cents/hour) computed from rolling daily surplus */
  operatingPerHourCents: number;
  /** Passive hourly financial telemetry ring buffer (up to 48 in-game hours) */
  hourlyHistory?: CompanyHourlyPoint[];
  /** Last integer sim hour index recorded into hourlyHistory */
  lastRecordedSimHour?: number;
}

export interface CityConfig {
  id: string;
  name: string;
  district: string;
  country: string;
  originLat: number;
  originLon: number;
  centerTile: TileId;
  seed: number;
  /** When true, all streets are treated as two-way and one-way arrows are hidden */
  ignoreOneWay?: boolean;
  /** Game difficulty preset (defaults to 'normal') */
  difficulty?: DifficultyId;
  /** Optional player company display name */
  playerName?: string;
  /** Optional player company hex color (#rrggbb) */
  playerColor?: string;
  /** When true in multiplayer, hides detailed analytics of rival companies */
  hideCompetitorAnalytics?: boolean;
}

export interface WorldState {
  city: CityConfig;
  simTimeSec: number;
  day: number;
  speed: SimSpeed;
  allowInterCompanyTransfers: boolean;
  /** Host-controlled multiplayer privacy setting: hides rival analytics when true */
  hideCompetitorAnalytics?: boolean;
  tiles: Record<TileKey, NormalizedTileData>;
  roadGraph: RoadGraph;
  demandCells: DemandCell[];
  stops: Record<string, StopState>;
  lines: Record<string, TransitLineState>;
  buses: Record<string, BusState>;
  depots?: Record<string, DepotState>;
  companies: Record<string, CompanyState>;
  activeEvents: ActiveCityEvent[];
  reservoirs: Record<string, DemandReservoir>;
  rngState: number;
  nextSeq: number;
}

export interface LiveBusPose {
  id: string;
  companyId: string;
  modelId: BusModelId;
  mode: TransitMode;
  lineId: string;
  lineCode: string;
  lineColor: string;
  x: number;
  y: number;
  angle: number;
  occupancy: number;
  capacity: number;
  speedMps?: number;
  dwelling: boolean;
  holding: boolean;
  /** True when the vehicle is actively boarding/alighting at a stop (dwellRemainingSec > 0 && !holdingForHeadway). */
  isDwelling: boolean;
  layer?: number;
  shiftState?: BusShiftState;
}

export interface VisualEvent {
  id: string;
  kind: 'boarding' | 'fare' | 'tile_unlocked' | 'milestone' | 'city_event' | 'contract' | 'alert';
  text: string;
  companyId?: string;
  x?: number;
  y?: number;
  color?: string;
  alighted?: number;
  boarded?: number;
  revenueCents?: number;
}

export interface UnlockableNeighborTile {
  tileKey: TileKey;
  tileId: TileId;
  costCents: number;
  boundsMeters: { minX: number; maxX: number; minY: number; maxY: number };
}

export interface StopHudInfo {
  id: string;
  companyId: string;
  ownerCompanyName?: string;
  ownerCompanyColor?: string;
  stopKind: StopKind;
  roadNodeId: string;
  name: string;
  x: number;
  y: number;
  curbX: number;
  curbY: number;
  headingRad: number;
  pairedStopId?: string;
  tileKey: TileKey;
  waitingCount: number;
  capacity: number;
  todayBoardings: number;
  todayAlightings: number;
  totalBoardings: number;
  totalAbandoned: number;
  servedLineCodes: string[];
  estimatedResidents: number;
  estimatedJobs: number;
  poiCount: number;
}

export interface LineHudInfo {
  id: string;
  companyId: string;
  ownerCompanyName?: string;
  ownerCompanyColor?: string;
  mode: TransitMode;
  code: string;
  name: string;
  color: string;
  stopIds: string[];
  isLoop: boolean;
  fareCents: number;
  headwayHoldEnabled: boolean;
  busCount: number;
  totalLengthMeters: number;
  utilization: number;
  performance: LinePerformance;
  issues: LineValidationIssue[];
  isBroken: boolean;
  busLaneCostCents: number;
  avgTrafficDelayMin: number;
  schedule?: LineFleetSchedule;
  activeBusCount?: number;
  inDepotBusCount?: number;
}

export interface DepotHudInfo {
  id: string;
  companyId: string;
  name: string;
  x: number;
  y: number;
  buildingId?: string;
  footprint?: Vec2[];
  heightMeters?: number;
  level: number;
  capacity: number;
  parkedCount: number;
  maintenanceLevel: number;
  maintenanceDiscountPct: number;
  dispatchLevel: number;
  dispatchSpeedMult: number;
  nextCapacityCostCents: number | null;
  nextMaintenanceCostCents: number | null;
  nextDispatchCostCents: number | null;
}

export interface BusHudInfo {
  id: string;
  companyId: string;
  modelId: BusModelId;
  mode: TransitMode;
  lineId: string;
  lineCode: string;
  lineColor: string;
  occupancy: number;
  capacity: number;
  holdingForHeadway: boolean;
  dwelling: boolean;
  speedKmh: number;
  nextStopName: string;
  odometerKm: number;
  avgOccupancyPct: number;
  todayRevenueCents: number;
  todayCostCents: number;
  todayBoardings: number;
  shiftState?: BusShiftState;
  manualDepotHold?: boolean;
  purchasedAtSimSec?: number;
}

export interface CompetitorHudInfo {
  id: string;
  name: string;
  color: string;
  cashCents: number;
  operatingSurplusCents: number;
  starRating: number;
  satisfaction: number;
  totalPassengersCarried: number;
  lineCount: number;
  busCount: number;
  stopCount: number;
}

export interface GameHudSnapshot {
  cityName: string;
  district: string;
  difficulty: DifficultyId;
  tileCount: number;
  buildingCount: number;
  sourceLabel: string;
  day: number;
  simTimeSec: number;
  timeOfDayLabel: string;
  demandMultiplier: number;
  /** Live rush-hour traffic level (0..1) */
  rushHourLevel: number;
  speed: SimSpeed;
  /** Host-controlled multiplayer flag: hides rival companies' detailed analytics */
  hideCompetitorAnalytics?: boolean;
  companyId: string;
  companyName: string;
  companyColor: string;
  cashCents: number;
  operatingSurplusCents: number;
  operatingPerHourCents: number;
  satisfaction: number;
  starRating: number;
  totalPassengersCarried: number;
  totalWaiting: number;
  stops: StopHudInfo[];
  lines: LineHudInfo[];
  buses: BusHudInfo[];
  depots?: DepotHudInfo[];
  competitors: CompetitorHudInfo[];
  loans: CompanyLoan[];
  todayLedger: DailyLedger;
  ledgerHistory: DailyLedger[];
  hourlyHistory?: CompanyHourlyPoint[];
  milestones: MilestoneProgress[];
  contracts: CityContract[];
  crisisGrantAvailable: boolean;
  activeEvents: ActiveCityEvent[];
  unlockableNeighbors: UnlockableNeighborTile[];
  unlockedTileKeys: TileKey[];
  nextTileBaseCostCents: number;
}

export interface SerializedSaveData {
  version: 2;
  savedAtIso: string;
  activeCompanyId?: string;
  city: CityConfig;
  simTimeSec: number;
  day: number;
  rngState: number;
  nextSeq: number;
  unlockedTileKeys: TileKey[];
  /** Edge IDs equipped with dedicated bus lanes */
  busLaneEdgeIds?: string[];
  depots?: Record<string, DepotState>;
  companies: Record<
    string,
    Pick<
      CompanyState,
      | 'id'
      | 'name'
      | 'color'
      | 'cashCents'
      | 'unlockedTileKeys'
      | 'loans'
      | 'ledgerHistory'
      | 'todayLedger'
      | 'completedMilestones'
      | 'starRating'
      | 'satisfaction'
      | 'totalPassengersCarried'
      | 'totalPassengersAbandoned'
      | 'operatingSurplusCents'
      | 'operatingPerHourCents'
    > & {
      linePerformance?: Record<string, LinePerformance>;
      contracts?: CityContract[];
      contractSlotCooldowns?: number[];
      completedContractCount?: number;
      contractBonusStars?: number;
      crisisGrantUsed?: boolean;
      hourlyHistory?: CompanyHourlyPoint[];
      lastRecordedSimHour?: number;
    }
  >;
  stops: Array<{
    id: string;
    companyId: string;
    stopKind?: StopKind;
    roadNodeId: string;
    name: string;
    x?: number;
    y?: number;
    tileKey: TileKey;
    curbX?: number;
    curbY?: number;
    headingRad?: number;
    pairedStopId?: string;
    todayBoardings?: number;
    todayAlightings?: number;
    totalBoardings: number;
    totalAbandoned: number;
  }>;
  lines: Array<{
    id: string;
    companyId: string;
    mode?: TransitMode;
    code: string;
    name: string;
    color: string;
    stopIds: string[];
    isLoop: boolean;
    fareCents: number;
    headwayHoldEnabled: boolean;
    utilization: number;
    activeSinceSimSec: number;
    schedule?: LineFleetSchedule;
  }>;
  buses: Array<{
    id: string;
    companyId: string;
    modelId: BusModelId;
    lineId: string;
    odometerMeters: number;
    direction?: 1 | -1;
    legIndex?: number;
    distanceOnLeg?: number;
    todayRevenueCents?: number;
    todayFuelCents?: number;
    todayUpkeepCents?: number;
    todayBoardings?: number;
  }>;
}

export interface LiveRuntimeSyncPayload {
  simTimeSec: number;
  legRiders: Record<string, { outbound: number[]; return: number[] }>;
  stopWaiting: Record<string, Array<{ destId: string; lineId: string; count: number }>>;
  lineHourlyHistory?: Record<string, LineHourlyPoint[]>;
}
