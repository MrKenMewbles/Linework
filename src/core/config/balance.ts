import type {
  BusModelId,
  LoanTierId,
  SimSpeed,
  TransitMode,
} from "../commands";
import type { RoadClass } from "../types/map";

// =============================================================================
// 1. TIME & SIMULATION PACE (1x = 90 real min/day, 2x = 45 min, 3x = 30 min)
// =============================================================================

const GAME_DAY_REAL_MINUTES_AT_1X = 90;
const CRUISE_SPEED = 2;
const GAME_DAY_REAL_MINUTES_AT_2X = GAME_DAY_REAL_MINUTES_AT_1X / CRUISE_SPEED; // 45 min
const VISUAL_BUS_SPEEDUP_AT_1X = 3.6;
const VISUAL_DWELL_SPEEDUP_AT_1X = 4.0;
const SIM_SECONDS_PER_REAL_SEC = 86400 / (GAME_DAY_REAL_MINUTES_AT_1X * 60); // 16 sim-s / real-s

export const TIME_CONFIG = {
  /** Fixed real-time simulation step (sec) for deterministic vehicle integration */
  fixedDtRealSec: 0.05,
  /** Cruise speed multiplier that anchors the entire economy pace */
  cruiseSpeed: CRUISE_SPEED,
  /** Real minutes for 1 full 24h game day at 1x speed (90 min at 1x, 45 min at 2x, 30 min at 3x) */
  gameDayRealMinutesAt1x: GAME_DAY_REAL_MINUTES_AT_1X,
  /** Real minutes for 1 full 24h game day at cruise speed 2x (45 min) */
  gameDayRealMinutesAt2x: GAME_DAY_REAL_MINUTES_AT_2X,
  /** Visual vehicle speed multiplier on screen at 1x (3.6x at 1x, 7.2x at 2x) */
  visualBusSpeedupAt1x: VISUAL_BUS_SPEEDUP_AT_1X,
  /** Visual stop dwell speed multiplier on screen at 1x */
  visualDwellSpeedupAt1x: VISUAL_DWELL_SPEEDUP_AT_1X,
  /** Derived: 86400 / (90 * 60) = 16 sim-seconds per real second at 1x */
  simSecondsPerRealSec: SIM_SECONDS_PER_REAL_SEC,
  /** New games start at 07:30 morning rush */
  startOfDaySec: 7 * 3600 + 30 * 60,
  /** Derived: 3.6 / 16 = 0.225 */
  busPhysicalTimeScale: VISUAL_BUS_SPEEDUP_AT_1X / SIM_SECONDS_PER_REAL_SEC,
  /** Derived: 4.0 / 16 = 0.25 */
  busDwellTimeScale: VISUAL_DWELL_SPEEDUP_AT_1X / SIM_SECONDS_PER_REAL_SEC,
  /** Allowed simulation speed multipliers */
  allowedSpeeds: [0, 1, 2, 3] as readonly SimSpeed[],
} as const;

// =============================================================================
// 2. REVENUE, YIELD & ACTION_COST ANCHOR (frozen on Normal, in 2x real minutes)
// =============================================================================

const COMMERCIAL_SPEED_RATIO = 0.53;
const DEFAULT_FARE_PER_KM_CENTS = 120; // €1.20 / shortest OSM road km
const MIN_FARE_PER_KM_CENTS = 50; // €0.50 / km
const MAX_FARE_PER_KM_CENTS = 380; // €3.80 / km
const SUBSIDY_PER_KM_CENTS = 110; // €1.10 / shortest OSM road km from city
const MIN_PAID_DISTANCE_KM = 0.15; // trips shorter than 150 m are unpaid

const YIELD_PER_DRIVEN_PAX_KM_CENTS =
  DEFAULT_FARE_PER_KM_CENTS + SUBSIDY_PER_KM_CENTS; // 230 cents/pax-km

const BE_LOAD_24H = 0.20;
const BE_VEHICLE_OPEX_SHARE = 0.92; // 92% of 20% BE load -> vehicle OPEX (18.4% load)
const BE_STOPS_OPEX_SHARE = 0.08; // 8% (~2% per stop × 4 stops) -> stop upkeep (1.6% load)
const GOOD_LOAD_24H = 0.40;
const ACTIONS_PER_REAL_MIN_REF_BUS = 0.09;
const VEHICLE_COST_ACTIONS = 4.0;

const REF_BUS_CAPACITY = 55;
const REF_BUS_MAX_SPEED_KMH = 50;

/** Driven km per real minute at 2x cruise speed for a vehicle with given maxSpeedKmh */
export function kmPerRealMinAt2x(maxSpeedKmh: number): number {
  return (
    (maxSpeedKmh *
      COMMERCIAL_SPEED_RATIO *
      (VISUAL_BUS_SPEEDUP_AT_1X * CRUISE_SPEED)) /
    60
  );
}

/** Linear transport power relative to the reference 55-seat / 50 km/h diesel bus */
export function computeVehiclePower(
  capacity: number,
  maxSpeedKmh: number,
): number {
  return (
    (Math.max(0, capacity) * Math.max(0, maxSpeedKmh)) /
    (REF_BUS_CAPACITY * REF_BUS_MAX_SPEED_KMH)
  );
}

const REF_KM_PER_REAL_MIN = kmPerRealMinAt2x(REF_BUS_MAX_SPEED_KMH);
const REF_SEAT_KM_PER_REAL_MIN = REF_BUS_CAPACITY * REF_KM_PER_REAL_MIN;
/** Full 20% line break-even OPEX budget for reference diesel (vehicle 92% + stops 8%) */
const REF_TOTAL_BE_OPEX_PER_REAL_MIN_CENTS =
  REF_SEAT_KM_PER_REAL_MIN * YIELD_PER_DRIVEN_PAX_KM_CENTS * BE_LOAD_24H;
/** Vehicle-only OPEX (92% of BE_LOAD_24H) so 4 stops take the remaining 8% without pushing lines over 20% */
const REF_OPEX_PER_REAL_MIN_CENTS =
  REF_TOTAL_BE_OPEX_PER_REAL_MIN_CENTS * BE_VEHICLE_OPEX_SHARE;
const REF_GROSS_GOOD_PER_REAL_MIN_CENTS =
  REF_SEAT_KM_PER_REAL_MIN * YIELD_PER_DRIVEN_PAX_KM_CENTS * GOOD_LOAD_24H;
const REF_NET_PER_REAL_MIN_CENTS =
  REF_GROSS_GOOD_PER_REAL_MIN_CENTS - REF_TOTAL_BE_OPEX_PER_REAL_MIN_CENTS;

/** Universal unit of economic action (derived automatically on Normal difficulty) */
export const ACTION_COST_CENTS = Math.round(
  REF_NET_PER_REAL_MIN_CENTS / ACTIONS_PER_REAL_MIN_REF_BUS,
);

function round500(cents: number): number {
  return Math.round(cents / 500) * 500;
}

function round1000(cents: number): number {
  return Math.round(cents / 1000) * 1000;
}

function round5000(cents: number): number {
  return Math.round(cents / 5000) * 5000;
}

function round10000(cents: number): number {
  return Math.round(cents / 10000) * 10000;
}

// =============================================================================
// 3. DIFFICULTY PRESETS (5 levels; opexMult derived from paceMult & capexMult)
// =============================================================================

export type DifficultyId = "sandbox" | "easy" | "normal" | "hard" | "very_hard";

export interface DifficultyPreset {
  id: DifficultyId;
  name: string;
  shortName: string;
  description: string;
  badgeColor: string;
  /** Purchases and construction are never blocked by cash; HUD shows ∞ */
  infiniteCash: boolean;
  /** All vehicle models are unlocked immediately regardless of star rating */
  unlockAllVehicles: boolean;
  /** Target economic progression speed relative to Normal */
  paceMult: number;
  startingCashMult: number;
  opexMult: number;
  capexMult: number;
  demandMult: number;
  patienceMult: number;
  fareSensitivityMult: number;
  contractRewardMult: number;
  crisisGrantEnabled: boolean;
}

/**
 * Derives opexMult from desired economic pace and CAPEX multiplier:
 * opexMult = (goodLoad24h - (goodLoad24h - beLoad24h) * pace * capexMult) / beLoad24h
 */
export function deriveOpexMult(pace: number, capexMult: number): number {
  return Number(
    (
      (GOOD_LOAD_24H - (GOOD_LOAD_24H - BE_LOAD_24H) * pace * capexMult) /
      BE_LOAD_24H
    ).toFixed(2),
  );
}

export const DIFFICULTY_ORDER: readonly DifficultyId[] = [
  "sandbox",
  "easy",
  "normal",
  "hard",
  "very_hard",
] as const;

export const DIFFICULTY_PRESETS: Record<DifficultyId, DifficultyPreset> = {
  sandbox: {
    id: "sandbox",
    name: "Песочница",
    shortName: "Песочница",
    description:
      "Бесконечный бюджет и весь транспорт открыт сразу. Свободное проектирование сети.",
    badgeColor: "#a855f7",
    infiniteCash: true,
    unlockAllVehicles: true,
    paceMult: 1.0,
    startingCashMult: 1.0,
    opexMult: 1.0,
    capexMult: 1.0,
    demandMult: 1.0,
    patienceMult: 1.0,
    fareSensitivityMult: 1.0,
    contractRewardMult: 1.0,
    crisisGrantEnabled: false,
  },
  easy: {
    id: "easy",
    name: "Лёгкий",
    shortName: "Лёгкий",
    description:
      "Больше стартового капитала, ниже расходы, выше спрос и терпение пассажиров.",
    badgeColor: "#10b981",
    infiniteCash: false,
    unlockAllVehicles: false,
    paceMult: 1.5,
    startingCashMult: 1.35,
    opexMult: deriveOpexMult(1.5, 0.85), // 0.80
    capexMult: 0.85,
    demandMult: 1.15,
    patienceMult: 1.3,
    fareSensitivityMult: 0.85,
    contractRewardMult: 1.25,
    crisisGrantEnabled: true,
  },
  normal: {
    id: "normal",
    name: "Стандартный",
    shortName: "Стандарт",
    description:
      "Сбалансированная экономика: продуманные линии окупаются стабильно, сеть даёт бонус.",
    badgeColor: "#38bdf8",
    infiniteCash: false,
    unlockAllVehicles: false,
    paceMult: 1.0,
    startingCashMult: 1.0,
    opexMult: deriveOpexMult(1.0, 1.0), // 1.00
    capexMult: 1.0,
    demandMult: 1.0,
    patienceMult: 1.0,
    fareSensitivityMult: 1.0,
    contractRewardMult: 1.0,
    crisisGrantEnabled: true,
  },
  hard: {
    id: "hard",
    name: "Сложный",
    shortName: "Сложный",
    description:
      "Дороже обслуживание и стройка, требовательные пассажиры, строже цена проезда.",
    badgeColor: "#f59e0b",
    infiniteCash: false,
    unlockAllVehicles: false,
    paceMult: 0.65,
    startingCashMult: 0.85,
    opexMult: deriveOpexMult(0.65, 1.15), // 1.18
    capexMult: 1.15,
    demandMult: 0.92,
    patienceMult: 0.82,
    fareSensitivityMult: 1.18,
    contractRewardMult: 0.75,
    crisisGrantEnabled: true,
  },
  very_hard: {
    id: "very_hard",
    name: "Эксперт",
    shortName: "Эксперт",
    description:
      "Жёсткие расходы, малый бюджет, без антикризисного гранта. Каждая ошибка стоит дорого.",
    badgeColor: "#f43f5e",
    infiniteCash: false,
    unlockAllVehicles: false,
    paceMult: 0.4,
    startingCashMult: 0.7,
    opexMult: deriveOpexMult(0.4, 1.25), // 1.36
    capexMult: 1.25,
    demandMult: 0.85,
    patienceMult: 0.72,
    fareSensitivityMult: 1.32,
    contractRewardMult: 0.65,
    crisisGrantEnabled: false,
  },
};

export function isValidDifficultyId(value: unknown): value is DifficultyId {
  return typeof value === "string" && value in DIFFICULTY_PRESETS;
}

export function getDifficultyPreset(
  difficulty?: DifficultyId,
): DifficultyPreset {
  if (difficulty && difficulty in DIFFICULTY_PRESETS) {
    return DIFFICULTY_PRESETS[difficulty];
  }
  return DIFFICULTY_PRESETS.normal;
}

// =============================================================================
// 4. PASSENGER DEMAND, LOGIT MODE-SPLIT & ROUTING
// =============================================================================

const TRIPS_PER_PERSON_PER_DAY = 2.25;
const HOME_TRIP_SHARE = 0.56;
const WORK_TRIP_SHARE = 0.29;
const POI_TRIP_SHARE = 0.15;

export const DEMAND_CONFIG = {
  /** Demand heatmap & generation grid cell size (meters) */
  cellSizeMeters: 120,
  /** Walking catchment radius around a stop (meters) */
  stopCatchmentRadiusMeters: 280,
  /** Maximum pedestrian transfer walk distance between distinct stops (meters) */
  maxTransferWalkMeters: 150,
  /** Minimum cell-to-destination distance before boarding transit instead of walking */
  minCellToDestMeters: 120,
  /**
   * Single ultra-short ride cutoff (applied ONLY inside computeTransitModeShare): stop-to-stop rides
   * shorter than this are pure "stubs" nobody pays for. Above it the Logit walk cost alone decides.
   */
  minUsefulRideMeters: 180,
  /** Linear ramp (m) above minUsefulRideMeters over which the stub cutoff fades out */
  usefulRideRampMeters: 30,

  /**
   * Single source of truth for building & POI demographics (shared by demand sim & UI analytics).
   * Converts OSM building floor area and POIs into real residents, jobs, and daily visitors.
   */
  demographics: {
    netUsableFloorRatio: 0.58,
    sqmPerResident: 44,
    sqmPerJob: 34,
    floorHeightMeters: 3.4,
    maxBuildingFootprintSqm: 8000,
    maxBuildingFloors: 20,
    /** Base daily visitors generated per unit of OSM POI weight */
    poiVisitorsPerWeight: 26,
    /** Diminishing-returns slope for multiple POIs within the same 120m cell */
    poiCellDiminishingStep: 0.45,
  },

  /** Transparent daily trip generation rates (per ECONOMY_DESIGN.md) */
  trips: {
    tripsPerPersonPerDay: TRIPS_PER_PERSON_PER_DAY,
    homeShare: HOME_TRIP_SHARE,
    workShare: WORK_TRIP_SHARE,
    poiShare: POI_TRIP_SHARE,
    tripsPerResidentPerDay: TRIPS_PER_PERSON_PER_DAY * HOME_TRIP_SHARE, // 1.26
    tripsPerJobPerDay: TRIPS_PER_PERSON_PER_DAY * WORK_TRIP_SHARE, // 0.6525
    tripsPerVisitorPerDay: TRIPS_PER_PERSON_PER_DAY * POI_TRIP_SHARE, // 0.3375
    secondsPerDay: 86400,
  },

  /**
   * Relative metropolis size denominator: 1 starter tile represents 1 / 2.0 of the baseline
   * metropolis, so unlocking tile 2 never shrinks tile 1 ridership (the denominator stays constant
   * until the open network outgrows it).
   */
  virtualMetroTileMultiplier: 2.0,
  /**
   * Michaelis–Menten half-saturation share for network reach: a cell that can reach 12% of the
   * virtual metropolis generates 50% of its full transit trip potential (boosts early 1-tile play
   * while preserving strict tile-2 unlock invariance via virtualMetroTileMultiplier = 2.0).
   */
  reachHalfSaturationShare: 0.12,
  /** Extra spatial reach synergy per additional distinct transit line reachable from a cell (capped at +3 lines) */
  networkLineSynergyBonus: 0.28,

  /** Crowding & queue-denial penalties in TransitRouter so overloaded lines lose Logit share */
  crowding: {
    /** Smoothed average line occupancy (%) above which crowding wait penalties begin */
    occupancyThresholdPct: 85,
    /** Extra wait added at 100% average occupancy (multiple of line headway) */
    fullLoadExtraHeadwayMult: 0.45,
    /** Hard cap on the crowding wait penalty (sim-sec) so ridership never collapses to zero */
    maxCrowdingWaitSec: 420,
    /** Missed-vehicle wait penalty multiplier when THIS line's queue exceeds vehicle capacity */
    queueDenialMultiplier: 0.35,
    /** Hard cap on the queue-denial wait penalty (sim-sec) */
    maxQueueDenialWaitSec: 360,
  },

  /** Maximum waiting queue per stop before overflow */
  stopMaxQueue: 120,
  /** Base passenger patience at stops (sim-sec) */
  basePatienceSec: 1800,
  /** Transfer passenger patience at transfer stops (sim-sec) */
  transferPatienceSec: 1500,
  /** Trolleybus comfort patience bonus */
  trolleybusPatienceMult: 1.15,
  /** Satisfaction penalty per abandoned passenger */
  abandonSatisfactionPenalty: 0.35,
  /** Minimum satisfaction floor */
  minSatisfaction: 20,
  /** Load factor (%) above which a segment is flagged as overloaded / crowded */
  overloadPenaltyThresholdPct: 85,
  /** Passenger flow cache TTL (sim-sec, 10 in-game minutes) */
  flowCacheTtlSimSec: 600,
  /** Line utilization ramp-up duration (sim-sec) */
  lineRampUpSimSec: 600,
  lineMinUtilization: 0.55,

  /** Multinomial Logit mode-split parameters (Transit vs Walk vs Private Car) */
  logit: {
    beta: 0.0036,
    walkSpeedMps: 1.35,
    walkFatigueStartMeters: 600,
    walkFatigueDivisorMeters: 140,
    walkFatigueExponent: 1.85,
    walkFatigueWeightSec: 180,
    carSpeedMps: 7.2,
    carBaseCostSec: 540,
    accessEgressSec: 155,
    transferFrictionSec: 110,
    fareBaseEquivSec: 175,
    fareOverBasePenaltySec: 340,
    minTransitCostSec: 160,
    /** Floor / ceiling of the transit Logit share for any useful (non-stub) trip */
    minModeShare: 0.03,
    maxModeShare: 0.96,
    longDecayStartMeters: 2400,
    longDecaySpanMeters: 3400,
    longDecayExponent: 1.15,
  },

  /** 24-hour time-of-day demand curve shape (normalized automatically to mean 1.0) */
  timeOfDayCurve: {
    /** Baseline night demand floor before 24h mean normalization */
    nightFloor: 0.3,
    morningPeakAmplitude: 0.58,
    middayPlateauAmplitude: 0.45,
    eveningPeakAmplitude: 0.62,
  },

  /** Transit graph Dijkstra routing parameters */
  routing: {
    transferPenaltySec: 110,
    initialWalkFrictionSec: 40,
    maxTransitHops: 3,
    maxAltRoutes: 3,
    maxAltCostRatio: 1.75,
    /** Scaled for per-km fare (120c/km default, preserving relative line-vs-line elasticity) */
    fareUtilityPerCentSec: 0.73,
    stopDwellEstimateSec: 12,
    minHeadwaySec: 90,
    maxHeadwaySec: 2600,
    waitHeadwayFraction: 0.45,
    tramReliabilityBonus: 1.12,
    trolleybusReliabilityBonus: 1.04,
  },
} as const;

// =============================================================================
// 5. TRAFFIC & CONGESTION
// =============================================================================

const BUS_LANE_COST_PER_100M_CENTS = round500(0.25 * ACTION_COST_CENTS); // 10,000

export const TRAFFIC_CONFIG = {
  /** Radius (m) around each road edge used to sample nearby demand density */
  cellRadiusMeters: 220,
  /** Dedicated bus/trolleybus lane CAPEX per 100m (cents = round500(0.25 * A)) */
  busLaneCostPer100mCents: BUS_LANE_COST_PER_100M_CENTS,
  /** Minimum charge for painting a short bus lane segment (cents) */
  busLaneMinCostCents: round500(0.125 * ACTION_COST_CENTS),
  /** Maximum speed drag for mixed-traffic buses (1 - c * 0.62, floor 0.38) */
  mixedTrafficDrag: 0.62,
  mixedTrafficMinSpeedMult: 0.38,
  /** Dedicated bus lane eliminates ~80% of congestion drag (1 - c * 0.12, floor 0.84) */
  busLaneDrag: 0.12,
  busLaneMinSpeedMult: 0.84,
  roadClassBaseLoad: {
    motorway: 0.58,
    primary: 0.62,
    secondary: 0.5,
    tertiary: 0.36,
    minor: 0.16,
    service: 0.08,
    pedestrian: 0.02,
    tram: 0.0,
  } as Record<RoadClass, number>,
} as const;

// =============================================================================
// 6. VEHICLES, LOANS, CONTRACTS & ECONOMY (linear power(v) * ACTION_COST)
// =============================================================================

/** Propulsion classes that share a fuel/energy share of total daily OPEX */
export type VehiclePropulsion = "diesel" | "electric" | "trolleybus" | "tram";

/**
 * Single source of truth for EVERY vehicle price and running cost (per ECONOMY_DESIGN.md).
 * All models scale strictly linearly by transport power `(capacity * maxSpeedKmh) / (55 * 50)`
 * anchored to `ACTION_COST_CENTS` on Normal difficulty in 2x real minutes.
 */
export const VEHICLE_ECONOMICS = {
  commercialSpeedRatio: COMMERCIAL_SPEED_RATIO,
  defaultFarePerKmCents: DEFAULT_FARE_PER_KM_CENTS,
  subsidyPerKmCents: SUBSIDY_PER_KM_CENTS,
  minPaidDistanceKm: MIN_PAID_DISTANCE_KM,
  yieldPerDrivenPaxKmCents: YIELD_PER_DRIVEN_PAX_KM_CENTS,
  beLoad24h: BE_LOAD_24H,
  beVehicleOpexShare: BE_VEHICLE_OPEX_SHARE,
  beStopsOpexShare: BE_STOPS_OPEX_SHARE,
  goodLoad24h: GOOD_LOAD_24H,
  actionsPerRealMinRefBus: ACTIONS_PER_REAL_MIN_REF_BUS,
  vehicleCostActions: VEHICLE_COST_ACTIONS,
  refBusCapacity: REF_BUS_CAPACITY,
  refBusMaxSpeedKmh: REF_BUS_MAX_SPEED_KMH,
  refKmPerRealMinAt2x: REF_KM_PER_REAL_MIN,
  refSeatKmPerRealMin: REF_SEAT_KM_PER_REAL_MIN,
  refTotalBeOpexPerRealMinCents: REF_TOTAL_BE_OPEX_PER_REAL_MIN_CENTS,
  refOpexPerRealMinCents: REF_OPEX_PER_REAL_MIN_CENTS,
  refGrossGoodPerRealMinCents: REF_GROSS_GOOD_PER_REAL_MIN_CENTS,
  refNetPerRealMinCents: REF_NET_PER_REAL_MIN_CENTS,
  actionCostCents: ACTION_COST_CENTS,
  upkeepRoundingCents: 100,
  purchaseRoundingCents: 5_000,
  /** Share of total OPEX spent on per-km fuel/energy & mileage wear by propulsion class */
  fuelShareByPropulsion: {
    diesel: 0.48,
    electric: 0.35,
    trolleybus: 0.35,
    tram: 0.28,
  } as Record<VehiclePropulsion, number>,
} as const;

/** @deprecated Use `VEHICLE_ECONOMICS`. Kept as an alias for backward compatibility. */
export const OPEX_CALIBRATION = VEHICLE_ECONOMICS;

export interface VehicleEconomics {
  /** Relative transport power vs. reference diesel (55 seats * 50 km/h) */
  power: number;
  /** Total vehicle OPEX per real minute at 2x cruise speed (Normal difficulty, 92% of BE_LOAD_24H) */
  opexPerRealMinCents: number;
  /** Total target daily vehicle OPEX over 1 game day (30 real min at 2x, Normal difficulty) */
  dailyOpexCents: number;
  /** Fixed daily upkeep portion (1 - fuelShare), rounded to 100 cents */
  dailyUpkeepCents: number;
  /** Variable fuel/electricity cost per driven km (cents) */
  perKmCostCents: number;
  /** Vehicle purchase price (CAPEX), rounded to 5,000 cents */
  purchaseCostCents: number;
}

/**
 * Derives purchase price and running costs strictly linearly from vehicle power
 * `power(v) = (capacity * maxSpeedKmh) / (55 * 50)` and `ACTION_COST_CENTS`.
 */
export function deriveVehicleEconomics(
  capacity: number,
  maxSpeedKmh: number,
  fuelShare: number,
): VehicleEconomics {
  const power = computeVehiclePower(capacity, maxSpeedKmh);
  const share = Math.min(1, Math.max(0, fuelShare));
  const opexPerRealMinCents = REF_OPEX_PER_REAL_MIN_CENTS * power;
  const dailyOpexCents = opexPerRealMinCents * GAME_DAY_REAL_MINUTES_AT_2X;
  const dailyUpkeepCents =
    Math.round((dailyOpexCents * (1 - share)) / 100) * 100;
  const dailyDrivenKm =
    kmPerRealMinAt2x(Math.max(1, maxSpeedKmh)) * GAME_DAY_REAL_MINUTES_AT_2X;
  const perKmCostCents =
    dailyOpexCents > 0
      ? Math.max(1, Math.round((dailyOpexCents * share) / dailyDrivenKm))
      : 0;
  const purchaseCostCents =
    Math.round((VEHICLE_COST_ACTIONS * power * ACTION_COST_CENTS) / 5_000) *
    5_000;
  return {
    power,
    opexPerRealMinCents,
    dailyOpexCents,
    dailyUpkeepCents,
    perKmCostCents,
    purchaseCostCents,
  };
}

/** Physical parameters of a vehicle model; all prices are derived linearly from these. */
export interface BusModelPhysicalSpec {
  id: BusModelId;
  mode: TransitMode;
  name: string;
  shortName: string;
  capacity: number;
  maxSpeedKmh: number;
  lengthMeters: number;
  unlockStars: number;
  /** Share of total daily OPEX spent on per-km fuel/energy */
  fuelShare: number;
  description: string;
}

export interface BusModelSpec extends BusModelPhysicalSpec, VehicleEconomics {}

function defineBusModel(spec: BusModelPhysicalSpec): BusModelSpec {
  return {
    ...spec,
    ...deriveVehicleEconomics(spec.capacity, spec.maxSpeedKmh, spec.fuelShare),
  };
}

const FUEL = VEHICLE_ECONOMICS.fuelShareByPropulsion;

export const BUS_MODELS: Record<BusModelId, BusModelSpec> = {
  minibus: defineBusModel({
    id: "minibus",
    mode: "bus",
    name: "Микроавтобус",
    shortName: "Мини",
    capacity: 22,
    maxSpeedKmh: 50,
    lengthMeters: 7.4,
    unlockStars: 1,
    fuelShare: FUEL.diesel,
    description: "Компактный шаттл для подвоза и узких улиц.",
  }),
  diesel: defineBusModel({
    id: "diesel",
    mode: "bus",
    name: "Городской автобус",
    shortName: "Автобус",
    capacity: 55,
    maxSpeedKmh: 50,
    lengthMeters: 12.0,
    unlockStars: 1,
    fuelShare: FUEL.diesel,
    description:
      "Универсальная рабочая лошадка для любых городских улиц без рельсов.",
  }),
  articulated: defineBusModel({
    id: "articulated",
    mode: "bus",
    name: "Сочленённая гармошка",
    shortName: "Гармошка",
    capacity: 95,
    maxSpeedKmh: 50,
    lengthMeters: 18.0,
    unlockStars: 2,
    fuelShare: FUEL.diesel,
    description:
      "Высокая вместимость на любой улице без вложений в рельсы, но подвержена пробкам.",
  }),
  electric: defineBusModel({
    id: "electric",
    mode: "bus",
    name: "Электробус",
    shortName: "Электро",
    capacity: 68,
    maxSpeedKmh: 50,
    lengthMeters: 12.6,
    unlockStars: 3,
    fuelShare: FUEL.electric,
    description:
      "Тихий электротранспорт без проводов с низкой долей затрат на энергию.",
  }),
  trolleybus: defineBusModel({
    id: "trolleybus",
    mode: "trolleybus",
    name: "Городской троллейбус",
    shortName: "Троллейбус",
    capacity: 74,
    maxSpeedKmh: 50,
    lengthMeters: 12.2,
    unlockStars: 1,
    fuelShare: FUEL.trolleybus,
    description:
      "Экологичный электротранспорт с повышенным комфортом пассажиров.",
  }),
  trolleybus_artic: defineBusModel({
    id: "trolleybus_artic",
    mode: "trolleybus",
    name: "Троллейбус-гармошка",
    shortName: "Тб-18",
    capacity: 120,
    maxSpeedKmh: 50,
    lengthMeters: 18.2,
    unlockStars: 2,
    fuelShare: FUEL.trolleybus,
    description:
      "Вместительный сочленённый троллейбус для загруженных проспектов.",
  }),
  tram_classic: defineBusModel({
    id: "tram_classic",
    mode: "tram",
    name: "Классический трамвай T3",
    shortName: "Трамвай T3",
    capacity: 150,
    maxSpeedKmh: 50,
    lengthMeters: 15.8,
    unlockStars: 1,
    fuelShare: FUEL.tram,
    description:
      "100% иммунитет к автопробкам и высокая провозная способность, требует рельсы и платформы.",
  }),
  tram_modern: defineBusModel({
    id: "tram_modern",
    mode: "tram",
    name: "Низкопольный трамвай 15T",
    shortName: "Трамвай 15T",
    capacity: 215,
    maxSpeedKmh: 50,
    lengthMeters: 23.5,
    unlockStars: 2,
    fuelShare: FUEL.tram,
    description:
      "Быстрый трёхсекционный магистральный флагман с полной защитой от пробок.",
  }),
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
    id: "starter",
    name: "Оборотный кредит",
    principalCents: round10000(12.5 * ACTION_COST_CENTS),
    dailyInterestRate: 0.008,
    termDays: 20,
    minStars: 1,
    minOperatingSurplusCents: -999_999_999,
    description: "Быстрый старт на закупку транспорта и новых остановок.",
  },
  expansion: {
    id: "expansion",
    name: "Кредит на расширение",
    principalCents: round10000(37.0 * ACTION_COST_CENTS),
    dailyInterestRate: 0.0065,
    termDays: 30,
    minStars: 2,
    minOperatingSurplusCents: 5_000,
    description: "Для открытия соседних районов и запуска трамвайных линий.",
  },
  municipal: {
    id: "municipal",
    name: "Муниципальный заём",
    principalCents: round10000(86.0 * ACTION_COST_CENTS),
    dailyInterestRate: 0.0045,
    termDays: 45,
    minStars: 3,
    minOperatingSurplusCents: 25_000,
    description: "Низкая ставка для масштабной сети трамваев и электробусов.",
  },
};

const BASE_CONTRACT_REWARD_CENTS = round5000(3.0 * ACTION_COST_CENTS); // ~120,000

export const CONTRACT_CONFIG = {
  maxActiveContracts: 3,
  /** Cooldown (12 in-game hours) before a completed contract slot spawns a replacement */
  replenishCooldownSimSec: 12 * 3600,
  /** Base municipal contract reward derived from 3.0 * ACTION_COST_CENTS */
  baseRewardCents: BASE_CONTRACT_REWARD_CENTS,
  poiLinkMinDistMeters: 360,
  poiLinkBasePax: 300,
  poiLinkBaseRewardCents: BASE_CONTRACT_REWARD_CENTS,
  poiLinkMaxRewardCents: round5000(4.5 * ACTION_COST_CENTS),
  poiLinkDurationDays: 5,
  rushHourBasePax: 390,
  rushHourRewardCents: BASE_CONTRACT_REWARD_CENTS,
  rushHourMinSatisfaction: 80,
  rushHourDurationDays: 4,
  beatTrafficBasePax: 330,
  beatTrafficRewardCents: round5000(3.5 * ACTION_COST_CENTS),
  beatTrafficDurationDays: 6,
  expansionRewardCents: round5000(3.5 * ACTION_COST_CENTS),
  expansionDurationDays: 7,
} as const;

export const ECONOMY_CONFIG = {
  /** Universal action cost anchor (Normal difficulty, 2x real minutes) */
  actionCostCents: ACTION_COST_CENTS,
  /** Starting cash on Normal: round10000(35.0 * A) = 3,090,000 (€30,900) */
  startingCashCents: round10000(35.0 * ACTION_COST_CENTS),
  /** Passenger distance fare per shortest OSM road km (€0.80/km) */
  defaultFarePerKmCents: DEFAULT_FARE_PER_KM_CENTS,
  /** Backward-compatible alias for defaultFarePerKmCents (80 cents/km) */
  defaultFareCents: DEFAULT_FARE_PER_KM_CENTS,
  minFareCents: MIN_FARE_PER_KM_CENTS,
  maxFareCents: MAX_FARE_PER_KM_CENTS,
  /** Municipal distance subsidy per shortest OSM road pax-km (€0.70/km) */
  subsidyPerKmCents: SUBSIDY_PER_KM_CENTS,
  /** Minimum shortest-road journey distance (km) eligible for payment (150 m) */
  minPaidDistanceKm: MIN_PAID_DISTANCE_KM,
  /** Infrastructure CAPEX (strictly derived from ACTION_COST_CENTS) */
  stopBuildCostCents: round1000(1.0 * ACTION_COST_CENTS),
  tramStopBuildCostCents: round1000(1.6 * ACTION_COST_CENTS),
  busLaneCostPer100mCents: BUS_LANE_COST_PER_100M_CENTS,
  catenaryCostPer100mCents: round500(0.35 * ACTION_COST_CENTS),
  tramTrackCostPer100mCents: round500(0.75 * ACTION_COST_CENTS),
  /**
   * Daily infrastructure upkeep over 1 game day (30 real min at 2x).
   * Bus stop upkeep is calibrated to ~2% of a minibus's 20% BE budget
   * so 4 stops take the remaining 8% alongside 92% vehicle OPEX (total BE = 20%).
   */
  stopDailyUpkeepCents: Math.round(
    0.00048 * ACTION_COST_CENTS * GAME_DAY_REAL_MINUTES_AT_2X,
  ),
  tramStopDailyUpkeepCents: Math.round(
    0.0012 * ACTION_COST_CENTS * GAME_DAY_REAL_MINUTES_AT_2X,
  ), // 3,176 (€31.76/day)
  busLaneDailyUpkeepPer100mCents: Math.round(
    0.0005 * ACTION_COST_CENTS * GAME_DAY_REAL_MINUTES_AT_2X,
  ), // 1,323 (€13.23/day)
  catenaryDailyUpkeepPer100mCents: Math.round(
    0.0007 * ACTION_COST_CENTS * GAME_DAY_REAL_MINUTES_AT_2X,
  ), // 1,853 (€18.53/day)
  tramTrackDailyUpkeepPer100mCents: Math.round(
    0.0015 * ACTION_COST_CENTS * GAME_DAY_REAL_MINUTES_AT_2X,
  ), // 3,970 (€39.70/day)
  /** 50% refund when dismantling a stop */
  stopRefundRatio: 0.5,
  /** 65% refund when selling a vehicle */
  busSaleRefundRatio: 0.65,
  /** Base district unlock cost: round5000(10.0 * A) = 880,000 (€8,800) */
  baseTileUnlockCostCents: round5000(10.0 * ACTION_COST_CENTS),
  tileUnlockGrowthFactor: 1.22,
  /** One-time municipal crisis bailout: round5000(5.0 * A) = 440,000 (€4,400) */
  crisisGrantCents: round5000(5.0 * ACTION_COST_CENTS),
  crisisGrantMaxCashCents: round5000(2.5 * ACTION_COST_CENTS),
  maxActiveLoans: 3,
  maxLedgerDays: 14,
  busModels: BUS_MODELS,
  loanOffers: LOAN_OFFERS,
  contracts: CONTRACT_CONFIG,
} as const;

// =============================================================================
// 7. SCALING HELPERS & FARE ELASTICITY
// =============================================================================

export function getStartingCashCents(difficulty?: DifficultyId): number {
  const preset = getDifficultyPreset(difficulty);
  return (
    Math.round(
      (ECONOMY_CONFIG.startingCashCents * preset.startingCashMult) / 100,
    ) * 100
  );
}

export function scaleCapexCents(
  baseCents: number,
  difficulty?: DifficultyId,
): number {
  if (baseCents <= 0) return 0;
  const preset = getDifficultyPreset(difficulty);
  if (preset.capexMult === 1.0) return baseCents;
  return Math.round(baseCents * preset.capexMult);
}

export function scaleOpexCents(
  baseCents: number,
  difficulty?: DifficultyId,
): number {
  if (baseCents <= 0) return 0;
  const preset = getDifficultyPreset(difficulty);
  if (preset.opexMult === 1.0) return baseCents;
  return baseCents * preset.opexMult;
}

/**
 * Transit distance-fare price elasticity (anchored to defaultFareCents = €0.80/km):
 *  - €0.80/km (fair city price) => 1.00 (100% ridership)
 *  - €0.30/km => ~1.43 (143% ridership)
 *  - €1.30/km => ~0.54 (54% ridership)
 *  - €1.90/km => ~0.18 (18% ridership)
 *  - €2.50/km => <= 0.05 (almost nobody rides)
 */
export function computeFareDemandFactor(
  fareCents: number,
  fareSensitivityMult = 1.0,
): number {
  const ratio = Math.max(0.2, fareCents / ECONOMY_CONFIG.defaultFareCents);
  if (ratio <= 1.0) {
    return Math.min(1.5, 1 + (1 - ratio) * 0.68);
  }
  return Math.max(
    0.05,
    Math.exp(-1.12 * fareSensitivityMult * Math.pow(ratio - 1, 1.28)),
  );
}

// =============================================================================
// 8. DEPOTS & TIME-OF-DAY FLEET SCHEDULING
// =============================================================================

export type SchedulePeriodId = 'night' | 'day' | 'peak';

export const DEPOT_CONFIG = {
  /** First depot for a company is free so players can place their base right away */
  firstDepotCostCents: 0,
  /** Additional depots cost €3,000 */
  extraDepotCostCents: 300_000,
  /** Vehicle bay capacity per depot level (1..3) */
  capacityByLevel: [8, 16, 28] as readonly number[],
  /** Upgrade CAPEX for level 1->2 and 2->3 */
  capacityUpgradeCostsCents: [250_000, 450_000] as readonly number[],
  /** Company-wide vehicle daily upkeep discount by maintenance level (0..2) */
  maintenanceDiscountByLevel: [0, 0.1, 0.2] as readonly number[],
  /** Upgrade CAPEX for maintenance bay 0->1 and 1->2 */
  maintenanceUpgradeCostsCents: [300_000, 550_000] as readonly number[],
  /** Depot exit/return speed multiplier by dispatch level (0..2) */
  dispatchSpeedMultByLevel: [1.0, 1.35, 1.75] as readonly number[],
  /** Upgrade CAPEX for dispatch bay 0->1 and 1->2 */
  dispatchUpgradeCostsCents: [180_000, 340_000] as readonly number[],
  /** Parked in-depot buses pay only 30% of fixed daily upkeep and 0 fuel */
  parkedUpkeepFactor: 0.3,
} as const;

/**
 * Classifies current simulation time into Night (22:00-06:00), Peak (06:00-10:00, 16:00-20:00),
 * or Day/Off-peak (10:00-16:00, 20:00-22:00).
 */
export function getSchedulePeriod(simTimeSec: number): SchedulePeriodId {
  const hour = (((simTimeSec % 86400) + 86400) % 86400) / 3600;
  if (hour >= 22 || hour < 6) return 'night';
  if ((hour >= 6 && hour < 10) || (hour >= 16 && hour < 20)) return 'peak';
  return 'day';
}

export function getDesiredScheduledBusCount(
  schedule: { enabled: boolean; nightCount: number; dayCount: number; peakCount: number } | undefined,
  totalAssigned: number,
  simTimeSec: number,
): number {
  if (!schedule || !schedule.enabled) return totalAssigned;
  const period = getSchedulePeriod(simTimeSec);
  const raw =
    period === 'night'
      ? schedule.nightCount
      : period === 'peak'
        ? schedule.peakCount
        : schedule.dayCount;
  return Math.max(0, Math.min(totalAssigned, Math.round(raw)));
}
