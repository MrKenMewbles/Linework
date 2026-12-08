import type { BusModelId, LoanTierId, SimSpeed, StopKind, TransitMode } from './commands';
import type { NormalizedTileData, RoadGraph, TileId, TileKey, Vec2 } from './types/map';

export interface BusModelSpec {
  id: BusModelId;
  mode: TransitMode;
  name: string;
  shortName: string;
  capacity: number;
  purchaseCostCents: number;
  dailyUpkeepCents: number;
  perKmCostCents: number;
  maxSpeedKmh: number;
  lengthMeters: number;
  unlockStars: number;
  description: string;
}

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

/**
 * Decouples visual street travel speed from macro 24h clock speed:
 * shared across buses.ts, transitGraph.ts, demand.ts, and analytics.ts
 * so routing, mode-split, forecasts, and physical vehicle movement share one exact time scale.
 */
export const BUS_PHYSICAL_TIME_SCALE = 0.34;
export const BUS_DWELL_TIME_SCALE = 0.42;

export const BUS_MODELS: Record<BusModelId, BusModelSpec> = {
  minibus: {
    id: 'minibus',
    mode: 'bus',
    name: 'Микроавтобус',
    shortName: 'Мини',
    capacity: 22,
    purchaseCostCents: 110_000,
    dailyUpkeepCents: 9_500,
    perKmCostCents: 35,
    maxSpeedKmh: 52,
    lengthMeters: 7.4,
    unlockStars: 1,
    description: 'Быстрый и недорогой шаттл для подвоза и узких улиц.',
  },
  diesel: {
    id: 'diesel',
    mode: 'bus',
    name: 'Городской автобус',
    shortName: 'Автобус',
    capacity: 55,
    purchaseCostCents: 220_000,
    dailyUpkeepCents: 16_000,
    perKmCostCents: 55,
    maxSpeedKmh: 46,
    lengthMeters: 12.0,
    unlockStars: 1,
    description: 'Сбалансированная рабочая лошадка для основных магистралей.',
  },
  articulated: {
    id: 'articulated',
    mode: 'bus',
    name: 'Сочленённая гармошка',
    shortName: 'Гармошка',
    capacity: 100,
    purchaseCostCents: 420_000,
    dailyUpkeepCents: 25_000,
    perKmCostCents: 75,
    maxSpeedKmh: 40,
    lengthMeters: 18.0,
    unlockStars: 2,
    description: 'Высокая вместимость для перегруженных коридоров в час пик.',
  },
  electric: {
    id: 'electric',
    mode: 'bus',
    name: 'Электробус',
    shortName: 'Электро',
    capacity: 68,
    purchaseCostCents: 380_000,
    dailyUpkeepCents: 18_500,
    perKmCostCents: 22,
    maxSpeedKmh: 48,
    lengthMeters: 12.6,
    unlockStars: 3,
    description: 'Минимальные расходы на километр и тихий ход в центре.',
  },
  trolleybus: {
    id: 'trolleybus',
    mode: 'trolleybus',
    name: 'Городской троллейбус',
    shortName: 'Троллейбус',
    capacity: 74,
    purchaseCostCents: 265_000,
    dailyUpkeepCents: 16_000,
    perKmCostCents: 20,
    maxSpeedKmh: 45,
    lengthMeters: 12.2,
    unlockStars: 1,
    description: 'Экологичный электротранспорт с низким расходом энергии на км.',
  },
  trolleybus_artic: {
    id: 'trolleybus_artic',
    mode: 'trolleybus',
    name: 'Троллейбус-гармошка',
    shortName: 'Тб-18',
    capacity: 124,
    purchaseCostCents: 440_000,
    dailyUpkeepCents: 24_000,
    perKmCostCents: 26,
    maxSpeedKmh: 42,
    lengthMeters: 18.2,
    unlockStars: 2,
    description: 'Вместительный сочленённый троллейбус для плотных проспектов.',
  },
  tram_classic: {
    id: 'tram_classic',
    mode: 'tram',
    name: 'Классический трамвай T3',
    shortName: 'Трамвай T3',
    capacity: 135,
    purchaseCostCents: 460_000,
    dailyUpkeepCents: 23_500,
    perKmCostCents: 22,
    maxSpeedKmh: 44,
    lengthMeters: 15.8,
    unlockStars: 1,
    description: 'Легендарный городской вагон. Бесплатно использует рельсы OSM!',
  },
  tram_modern: {
    id: 'tram_modern',
    mode: 'tram',
    name: 'Низкопольный трамвай 15T',
    shortName: 'Трамвай 15T',
    capacity: 215,
    purchaseCostCents: 740_000,
    dailyUpkeepCents: 34_000,
    perKmCostCents: 28,
    maxSpeedKmh: 50,
    lengthMeters: 23.5,
    unlockStars: 2,
    description: 'Трёхсекционный магистральный трамвай для максимальных потоков.',
  },
};

export interface LoanOfferSpec {
  id: LoanTierId;
  name: string;
  principalCents: number;
  dailyInterestRate: number;
  termDays: number;
  minStars: number;
  minOperatingSurplusCents: number;
  description: string;
}

export const LOAN_OFFERS: Record<LoanTierId, LoanOfferSpec> = {
  starter: {
    id: 'starter',
    name: 'Оборотный кредит',
    principalCents: 500_000,
    dailyInterestRate: 0.008,
    termDays: 20,
    minStars: 1,
    minOperatingSurplusCents: -999_999_999,
    description: 'Быстрый старт на закупку транспорта и новых остановок.',
  },
  expansion: {
    id: 'expansion',
    name: 'Кредит на расширение',
    principalCents: 1_500_000,
    dailyInterestRate: 0.0065,
    termDays: 30,
    minStars: 2,
    minOperatingSurplusCents: 5_000,
    description: 'Для открытия соседних районов и запуска трамвайных линий.',
  },
  municipal: {
    id: 'municipal',
    name: 'Муниципальный заём',
    principalCents: 3_500_000,
    dailyInterestRate: 0.0045,
    termDays: 45,
    minStars: 3,
    minOperatingSurplusCents: 25_000,
    description: 'Низкая ставка для масштабной сети трамваев и электробусов.',
  },
};

export const STOP_BUILD_COST_CENTS = 45_000;
export const TRAM_STOP_BUILD_COST_CENTS = 65_000;
/** 50% refund when dismantling a stop so players never softlock from misclicks */
export const STOP_REFUND_RATIO = 0.5;
/** One-time municipal crisis bailout (€2,500) if cash < €1,000, negative surplus, and no loans left */
export const CRISIS_GRANT_CENTS = 250_000;
/** Cost to lay new tram rails on street segments without existing OSM tram tracks (cents per 100m) */
export const TRAM_TRACK_COST_PER_100M_CENTS = 28_000;
export const DEFAULT_FARE_CENTS = 180; // €1.80 realistic single city ticket
export const MIN_FARE_CENTS = 50;      // €0.50
export const MAX_FARE_CENTS = 600;     // €6.00
export const BASE_TILE_UNLOCK_COST_CENTS = 380_000;

/**
 * Realistic transit fare price elasticity:
 *  - €1.80 (fair city price) => 1.00 (100% ridership)
 *  - €0.50 => ~1.49 (149% ridership)
 *  - €2.50 => ~0.72 (72% ridership)
 *  - €3.50 => ~0.36 (36% ridership)
 *  - €5.00+ => <= 0.10 (almost nobody rides)
 */
export function computeFareDemandFactor(fareCents: number): number {
  const ratio = Math.max(0.2, fareCents / DEFAULT_FARE_CENTS);
  if (ratio <= 1.0) {
    return Math.min(1.5, 1 + (1 - ratio) * 0.68);
  }
  return Math.max(0.05, Math.exp(-1.12 * Math.pow(ratio - 1, 1.28)));
}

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

export type OverlayMapMode = 'none' | 'potential' | 'coverage' | 'traffic' | 'accessibility';

export interface ModeSplitBreakdown {
  transitPct: number;
  carPct: number;
  walkPct: number;
  primaryLossReason: 'none' | 'slow_wait' | 'congestion' | 'transfers' | 'high_fare' | 'short_walk';
}

export interface DemandCellAnalytics {
  cellId: string;
  x: number;
  y: number;
  totalWeight: number;
  /** 0..1: high where many riders want destinations not yet covered by lines/capacity */
  potentialScore: number;
  coverageStatus: 'served' | 'unserved_stop' | 'uncovered';
  /** 0..100: % of city demand reachable from this zone via the current transit network */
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
  /** % of city demand within 280m walking distance of this line's stops */
  directAccessPct: number;
  /** Additional % of city demand reachable via 1+ transfers on other lines */
  transferAccessPct: number;
  /** Total city demand reachable from this line (direct + transfer) */
  totalAccessPct: number;
  transferLineCodes: string[];
  topNearbyPois: Array<{ name: string; kind: string; distMeters: number }>;
  totalCatchmentResidents: number;
  totalCatchmentJobs: number;
  totalCatchmentPois: number;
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
  todayCostCents: number;
  todayBoardings: number;
  todayAbandoned: number;
  lastDayRevenueCents: number;
  lastDayCostCents: number;
  lastDayBoardings: number;
  avgOccupancyPct: number;
  headwayMin: number;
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
}

export interface BusPassenger {
  destinationStopId: string;
  alightStopId: string;
  paidCompanyId?: string;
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
}

export type DemandLevel = 'low' | 'medium' | 'high';

export interface DemandCell {
  id: string;
  gx: number;
  gy: number;
  x: number;
  y: number;
  tileKey: TileKey;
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
}

export interface WorldState {
  city: CityConfig;
  simTimeSec: number;
  day: number;
  speed: SimSpeed;
  allowInterCompanyTransfers: boolean;
  tiles: Record<TileKey, NormalizedTileData>;
  roadGraph: RoadGraph;
  demandCells: DemandCell[];
  stops: Record<string, StopState>;
  lines: Record<string, TransitLineState>;
  buses: Record<string, BusState>;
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
  layer?: number;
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
  competitors: CompetitorHudInfo[];
  loans: CompanyLoan[];
  todayLedger: DailyLedger;
  ledgerHistory: DailyLedger[];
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
}
