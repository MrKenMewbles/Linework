import type {
  BusModelId,
  LoanTierId,
  SimSpeed,
  TransitMode,
} from "../commands";
import type { RoadClass } from "../types/map";

// =============================================================================
// 1. DIFFICULTY PRESETS (5 levels: Sandbox -> Very Hard / Expert)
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
  startingCashMult: number;
  opexMult: number;
  capexMult: number;
  demandMult: number;
  patienceMult: number;
  fareSensitivityMult: number;
  contractRewardMult: number;
  crisisGrantEnabled: boolean;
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
    startingCashMult: 1.35,
    opexMult: 0.72,
    capexMult: 0.82,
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
      "Сбалансированная экономика: продуманные линии окупаются за 1–2 дня, сеть даёт бонус.",
    badgeColor: "#38bdf8",
    infiniteCash: false,
    unlockAllVehicles: false,
    startingCashMult: 1.0,
    opexMult: 1.0,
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
      "Дороже обслуживание и стройка, требовательные пассажиры, строже цена билета.",
    badgeColor: "#f59e0b",
    infiniteCash: false,
    unlockAllVehicles: false,
    startingCashMult: 0.85,
    opexMult: 1.28,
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
    startingCashMult: 0.7,
    opexMult: 1.55,
    capexMult: 1.3,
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
// 2. TIME & SIMULATION PACE (1x = 90 real min/day, 2x = 45 min, 3x = 30 min)
// =============================================================================

const GAME_DAY_REAL_MINUTES_AT_1X = 90;
const VISUAL_BUS_SPEEDUP_AT_1X = 5.6;
const VISUAL_DWELL_SPEEDUP_AT_1X = 6.0;
const SIM_SECONDS_PER_REAL_SEC = 86400 / (GAME_DAY_REAL_MINUTES_AT_1X * 60); // 16 sim-s / real-s

export const TIME_CONFIG = {
  /** Fixed real-time simulation step (sec) for deterministic vehicle integration */
  fixedDtRealSec: 0.05,
  /** Real minutes for 1 full 24h game day at 1x speed (90 min at 1x, 45 min at 2x, 30 min at 3x) */
  gameDayRealMinutesAt1x: GAME_DAY_REAL_MINUTES_AT_1X,
  /** Visual vehicle speed multiplier on screen at 1x */
  visualBusSpeedupAt1x: VISUAL_BUS_SPEEDUP_AT_1X,
  /** Visual stop dwell speed multiplier on screen at 1x */
  visualDwellSpeedupAt1x: VISUAL_DWELL_SPEEDUP_AT_1X,
  /** Derived: 86400 / (90 * 60) = 16 sim-seconds per real second at 1x */
  simSecondsPerRealSec: SIM_SECONDS_PER_REAL_SEC,
  /** New games start at 07:30 morning rush */
  startOfDaySec: 7 * 3600 + 30 * 60,
  /** Derived: 5.6 / 16 = 0.35 (~12–15 km/h commercial clock speed; 3 km loop in ~15–20 sim min) */
  busPhysicalTimeScale: VISUAL_BUS_SPEEDUP_AT_1X / SIM_SECONDS_PER_REAL_SEC,
  /** Derived: 6.0 / 16 = 0.375 */
  busDwellTimeScale: VISUAL_DWELL_SPEEDUP_AT_1X / SIM_SECONDS_PER_REAL_SEC,
  /** Allowed simulation speed multipliers */
  allowedSpeeds: [0, 1, 2, 3] as readonly SimSpeed[],
} as const;

// =============================================================================
// 3. PASSENGER DEMAND, LOGIT MODE-SPLIT & ROUTING
// =============================================================================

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

  /** Transparent daily trip generation rates (zero opaque flow scalars) */
  trips: {
    tripsPerResidentPerDay: 2.2,
    tripsPerJobPerDay: 0.8,
    tripsPerVisitorPerDay: 0.6,
    secondsPerDay: 86400,
  },

  /**
   * Relative metropolis size denominator: 1 starter tile represents 1 / 2.0 of the baseline
   * metropolis, so unlocking tile 2 never shrinks tile 1 ridership (the denominator stays constant
   * until the open network outgrows it).
   */
  virtualMetroTileMultiplier: 2.0,
  /**
   * Michaelis–Menten half-saturation share for network reach: a cell that can reach 18% of the
   * virtual metropolis generates 50% of its full transit trip potential.
   */
  reachHalfSaturationShare: 0.18,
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
  /** Base passenger patience at stops (sim-sec, matched to 0.35 physical time scale) */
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
    beta: 0.0032,
    walkSpeedMps: 1.35,
    walkFatigueStartMeters: 600,
    walkFatigueDivisorMeters: 140,
    walkFatigueExponent: 1.85,
    walkFatigueWeightSec: 180,
    carSpeedMps: 7.2,
    carBaseCostSec: 680,
    accessEgressSec: 155,
    transferFrictionSec: 110,
    fareBaseEquivSec: 175,
    fareOverBasePenaltySec: 280,
    minTransitCostSec: 160,
    /** Floor / ceiling of the transit Logit share for any useful (non-stub) trip */
    minModeShare: 0.03,
    maxModeShare: 0.96,
    longDecayStartMeters: 2400,
    longDecaySpanMeters: 3400,
    longDecayExponent: 1.15,
  },

  /** Transit graph Dijkstra routing parameters */
  routing: {
    transferPenaltySec: 110,
    initialWalkFrictionSec: 40,
    maxTransitHops: 3,
    maxAltRoutes: 3,
    maxAltCostRatio: 1.75,
    fareUtilityPerCentSec: 0.85,
    stopDwellEstimateSec: 12,
    minHeadwaySec: 90,
    maxHeadwaySec: 2600,
    waitHeadwayFraction: 0.45,
    tramReliabilityBonus: 1.12,
    trolleybusReliabilityBonus: 1.04,
  },
} as const;

// =============================================================================
// 4. TRAFFIC & CONGESTION
// =============================================================================

export const TRAFFIC_CONFIG = {
  /** Radius (m) around each road edge used to sample nearby demand density */
  cellRadiusMeters: 220,
  /** Dedicated bus/trolleybus lane CAPEX per 100m (cents) */
  busLaneCostPer100mCents: 9_500,
  /** Minimum charge for painting a short bus lane segment (cents) */
  busLaneMinCostCents: 5_000,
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
// 5. VEHICLES, LOANS, CONTRACTS & ECONOMY (capacity-bound OPEX, normal = 1.0)
// =============================================================================

const DEFAULT_CITY_FARE_CENTS = 180;

/** Propulsion classes that share a fuel/energy share of total daily OPEX */
export type VehiclePropulsion =
  | "diesel"
  | "diesel_artic"
  | "electric"
  | "trolleybus"
  | "tram";

/**
 * Single source of truth for EVERY vehicle price and running cost. Nothing is hard-coded per model:
 * purchase price, fixed daily upkeep and per-km fuel/energy cost are all derived from the physical
 * revenue ceiling of the vehicle (`capacity × dailyFullLoadTurnovers × defaultFareCents`).
 * - Normal (`opexMult = 1.0`): break-even at 38% average load factor
 * - Very Hard (`opexMult = 1.55`): break-even at ~59% average load factor
 * - Trams reach roughly half the OPEX per seat of a standard 12 m diesel bus.
 */
export const VEHICLE_ECONOMICS = {
  /**
   * Realistic full-saloon passenger turnovers per vehicle per 24h day at 100% load
   * (short urban trips on a ~15–20 min loop shaped by the daily demand curve).
   */
  dailyFullLoadTurnovers: 26,
  /** Reference daily distance driven per active vehicle (km/day at busPhysicalTimeScale ≈ 0.35) */
  referenceDailyKm: 245,
  /** Average load factor at which a standard vehicle breaks even on Normal (×opexMult on harder presets) */
  normalBreakEvenLoadFactor: 0.38,
  /** Purchase price = this many days of the vehicle's maximum daily revenue (× capexModeMult) */
  capexRevenueCeilingDays: 0.85,
  /** Rounding granularity for derived prices (cents) */
  upkeepRoundingCents: 500,
  purchaseRoundingCents: 5_000,
  /** Share of total daily OPEX spent on per-km fuel / electricity by propulsion class */
  fuelShareByPropulsion: {
    diesel: 0.26,
    diesel_artic: 0.28,
    electric: 0.13,
    trolleybus: 0.13,
    tram: 0.12,
  } as Record<VehiclePropulsion, number>,
  /** Purchase price premium/discount relative to revenue ceiling by vehicle class */
  capexModeMult: {
    bus: 1.0,
    electric: 1.15,
    trolleybus: 1.0,
    tram: 0.9,
  },
} as const;

/** @deprecated Use `VEHICLE_ECONOMICS`. Kept as an alias for backward compatibility. */
export const OPEX_CALIBRATION = VEHICLE_ECONOMICS;

export interface VehicleEconomics {
  /** Maximum daily fare revenue at 100% load at the default city fare */
  dailyRevenueCeilingCents: number;
  /** Total target daily OPEX at the reference daily distance (Normal difficulty) */
  dailyOpexCents: number;
  dailyUpkeepCents: number;
  perKmCostCents: number;
  purchaseCostCents: number;
}

/**
 * Derives purchase price and running costs purely from capacity and the model's efficiency factors.
 * @param capacity seats + standing places
 * @param perSeatEfficiency OPEX-per-seat multiplier vs. a standard 12 m diesel bus (lower = cheaper)
 * @param fuelShare share (0..1) of total OPEX that is per-km fuel/energy
 * @param capexModeMult purchase price multiplier by vehicle class
 */
export function deriveVehicleEconomics(
  capacity: number,
  perSeatEfficiency: number,
  fuelShare: number,
  capexModeMult: number,
  fareCents: number = DEFAULT_CITY_FARE_CENTS,
): VehicleEconomics {
  const cfg = VEHICLE_ECONOMICS;
  const seats = Math.max(0, capacity);
  const share = Math.min(1, Math.max(0, fuelShare));
  const dailyRevenueCeilingCents =
    seats * cfg.dailyFullLoadTurnovers * Math.max(0, fareCents);
  const dailyOpexCents =
    dailyRevenueCeilingCents *
    cfg.normalBreakEvenLoadFactor *
    Math.max(0, perSeatEfficiency);
  const dailyUpkeepCents =
    Math.round((dailyOpexCents * (1 - share)) / cfg.upkeepRoundingCents) *
    cfg.upkeepRoundingCents;
  const perKmCostCents =
    dailyOpexCents > 0
      ? Math.max(1, Math.round((dailyOpexCents * share) / cfg.referenceDailyKm))
      : 0;
  const purchaseCostCents =
    Math.round(
      (dailyRevenueCeilingCents *
        cfg.capexRevenueCeilingDays *
        Math.max(0, capexModeMult)) /
        cfg.purchaseRoundingCents,
    ) * cfg.purchaseRoundingCents;
  return {
    dailyRevenueCeilingCents,
    dailyOpexCents,
    dailyUpkeepCents,
    perKmCostCents,
    purchaseCostCents,
  };
}

/** Physical parameters of a vehicle model; all prices are derived from these. */
export interface BusModelPhysicalSpec {
  id: BusModelId;
  mode: TransitMode;
  name: string;
  shortName: string;
  capacity: number;
  maxSpeedKmh: number;
  lengthMeters: number;
  unlockStars: number;
  /** OPEX-per-seat multiplier vs. a standard 12 m diesel bus (lower = cheaper per seat) */
  perSeatEfficiency: number;
  /** Share of total daily OPEX spent on per-km fuel/energy */
  fuelShare: number;
  /** Purchase price multiplier by vehicle class */
  capexModeMult: number;
  description: string;
}

export interface BusModelSpec extends BusModelPhysicalSpec, VehicleEconomics {}

function defineBusModel(spec: BusModelPhysicalSpec): BusModelSpec {
  return {
    ...spec,
    ...deriveVehicleEconomics(
      spec.capacity,
      spec.perSeatEfficiency,
      spec.fuelShare,
      spec.capexModeMult,
    ),
  };
}

const FUEL = VEHICLE_ECONOMICS.fuelShareByPropulsion;
const CAPEX = VEHICLE_ECONOMICS.capexModeMult;

export const BUS_MODELS: Record<BusModelId, BusModelSpec> = {
  minibus: defineBusModel({
    id: "minibus",
    mode: "bus",
    name: "Микроавтобус",
    shortName: "Мини",
    capacity: 22,
    maxSpeedKmh: 52,
    lengthMeters: 7.4,
    unlockStars: 1,
    perSeatEfficiency: 1.24,
    fuelShare: FUEL.diesel,
    capexModeMult: CAPEX.bus,
    description: "Быстрый и недорогой шаттл для подвоза и узких улиц.",
  }),
  diesel: defineBusModel({
    id: "diesel",
    mode: "bus",
    name: "Городской автобус",
    shortName: "Автобус",
    capacity: 55,
    maxSpeedKmh: 46,
    lengthMeters: 12.0,
    unlockStars: 1,
    perSeatEfficiency: 1.0,
    fuelShare: FUEL.diesel,
    capexModeMult: CAPEX.bus,
    description:
      "Универсальная рабочая лошадка для любых городских улиц без рельсов.",
  }),
  articulated: defineBusModel({
    id: "articulated",
    mode: "bus",
    name: "Сочленённая гармошка",
    shortName: "Гармошка",
    capacity: 95,
    maxSpeedKmh: 40,
    lengthMeters: 18.0,
    unlockStars: 2,
    perSeatEfficiency: 0.9,
    fuelShare: FUEL.diesel_artic,
    capexModeMult: CAPEX.bus,
    description:
      "Запуск на любой улице без вложений в рельсы, но стоит в пробках и дороже трамвая на место.",
  }),
  electric: defineBusModel({
    id: "electric",
    mode: "bus",
    name: "Электробус",
    shortName: "Электро",
    capacity: 68,
    maxSpeedKmh: 48,
    lengthMeters: 12.6,
    unlockStars: 3,
    perSeatEfficiency: 0.84,
    fuelShare: FUEL.electric,
    capexModeMult: CAPEX.electric,
    description:
      "Минимальный расход энергии на километр и тихий ход в центре без проводов.",
  }),
  trolleybus: defineBusModel({
    id: "trolleybus",
    mode: "trolleybus",
    name: "Городской троллейбус",
    shortName: "Троллейбус",
    capacity: 74,
    maxSpeedKmh: 45,
    lengthMeters: 12.2,
    unlockStars: 1,
    perSeatEfficiency: 0.8,
    fuelShare: FUEL.trolleybus,
    capexModeMult: CAPEX.trolleybus,
    description:
      "Экологичный электротранспорт: дешёвый пробег и повышенный комфорт пассажиров.",
  }),
  trolleybus_artic: defineBusModel({
    id: "trolleybus_artic",
    mode: "trolleybus",
    name: "Троллейбус-гармошка",
    shortName: "Тб-18",
    capacity: 120,
    maxSpeedKmh: 42,
    lengthMeters: 18.2,
    unlockStars: 2,
    perSeatEfficiency: 0.74,
    fuelShare: FUEL.trolleybus,
    capexModeMult: CAPEX.trolleybus,
    description:
      "Вместительный сочленённый троллейбус с низким расходом энергии для проспектов.",
  }),
  tram_classic: defineBusModel({
    id: "tram_classic",
    mode: "tram",
    name: "Классический трамвай T3",
    shortName: "Трамвай T3",
    capacity: 150,
    maxSpeedKmh: 44,
    lengthMeters: 15.8,
    unlockStars: 1,
    perSeatEfficiency: 0.52,
    fuelShare: FUEL.tram,
    capexModeMult: CAPEX.tram,
    description:
      "100% иммунитет к пробкам и низкий OPEX на место, но требует рельсы и трамвайные станции.",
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
    perSeatEfficiency: 0.46,
    fuelShare: FUEL.tram,
    capexModeMult: CAPEX.tram,
    description:
      "Трёхсекционный магистральный флагман: минимальная цена места и полная защита от пробок.",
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
    principalCents: 500_000,
    dailyInterestRate: 0.008,
    termDays: 20,
    minStars: 1,
    minOperatingSurplusCents: -999_999_999,
    description: "Быстрый старт на закупку транспорта и новых остановок.",
  },
  expansion: {
    id: "expansion",
    name: "Кредит на расширение",
    principalCents: 1_500_000,
    dailyInterestRate: 0.0065,
    termDays: 30,
    minStars: 2,
    minOperatingSurplusCents: 5_000,
    description: "Для открытия соседних районов и запуска трамвайных линий.",
  },
  municipal: {
    id: "municipal",
    name: "Муниципальный заём",
    principalCents: 3_500_000,
    dailyInterestRate: 0.0045,
    termDays: 45,
    minStars: 3,
    minOperatingSurplusCents: 25_000,
    description: "Низкая ставка для масштабной сети трамваев и электробусов.",
  },
};

export const CONTRACT_CONFIG = {
  maxActiveContracts: 3,
  /** Cooldown (12 in-game hours) before a completed contract slot spawns a replacement */
  replenishCooldownSimSec: 12 * 3600,
  poiLinkMinDistMeters: 360,
  poiLinkBasePax: 300,
  poiLinkBaseRewardCents: 100_000,
  poiLinkMaxRewardCents: 180_000,
  poiLinkDurationDays: 5,
  rushHourBasePax: 390,
  rushHourRewardCents: 110_000,
  rushHourMinSatisfaction: 80,
  rushHourDurationDays: 4,
  beatTrafficBasePax: 330,
  beatTrafficRewardCents: 170_000,
  beatTrafficDurationDays: 6,
  expansionRewardCents: 160_000,
  expansionDurationDays: 7,
} as const;

/** Starting cash on Normal = this many standard diesel buses (rounded to €500) */
const STARTING_CASH_BASE_BUS_MULTIPLE = 6.8;
const STARTING_CASH_ROUNDING_CENTS = 50_000;

export const ECONOMY_CONFIG = {
  /** Base starting cash on Normal difficulty, derived from the diesel bus price (≈ €15,000) */
  startingCashCents:
    Math.round(
      (BUS_MODELS.diesel.purchaseCostCents * STARTING_CASH_BASE_BUS_MULTIPLE) /
        STARTING_CASH_ROUNDING_CENTS,
    ) * STARTING_CASH_ROUNDING_CENTS,
  /** Default single city ticket (€1.80) */
  defaultFareCents: 180,
  minFareCents: 50,
  maxFareCents: 600,
  /** Infrastructure CAPEX (cents) */
  stopBuildCostCents: 45_000,
  tramStopBuildCostCents: 65_000,
  /** Daily operating upkeep per stop (€14/day) */
  stopDailyUpkeepCents: 1_400,
  /** 50% refund when dismantling a stop */
  stopRefundRatio: 0.5,
  /** 65% refund when selling a vehicle */
  busSaleRefundRatio: 0.65,
  /** Cost to lay new tram rails on street segments without OSM tracks (cents per 100m) */
  tramTrackCostPer100mCents: 28_000,
  /** Dedicated bus lane CAPEX per 100m (cents) */
  busLaneCostPer100mCents: TRAFFIC_CONFIG.busLaneCostPer100mCents,
  /** Base district unlock cost (€3800) and exponential growth per bought tile */
  baseTileUnlockCostCents: 380_000,
  tileUnlockGrowthFactor: 1.28,
  /** One-time municipal crisis bailout (€2,500) */
  crisisGrantCents: 250_000,
  crisisGrantMaxCashCents: 100_000,
  maxActiveLoans: 3,
  maxLedgerDays: 14,
  busModels: BUS_MODELS,
  loanOffers: LOAN_OFFERS,
  contracts: CONTRACT_CONFIG,
} as const;

// =============================================================================
// 6. SCALING HELPERS & FARE ELASTICITY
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
 * Realistic transit fare price elasticity:
 *  - €1.80 (fair city price) => 1.00 (100% ridership)
 *  - €0.50 => ~1.49 (149% ridership)
 *  - €2.50 => ~0.72 (72% ridership)
 *  - €3.50 => ~0.36 (36% ridership)
 *  - €5.00+ => <= 0.10 (almost nobody rides)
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
