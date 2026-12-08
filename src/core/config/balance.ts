import type { BusModelId, LoanTierId, SimSpeed, TransitMode } from '../commands';
import type { RoadClass } from '../types/map';

// =============================================================================
// 1. DIFFICULTY PRESETS (5 levels: Sandbox -> Very Hard / Expert)
// =============================================================================

export type DifficultyId = 'sandbox' | 'easy' | 'normal' | 'hard' | 'very_hard';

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
  'sandbox',
  'easy',
  'normal',
  'hard',
  'very_hard',
] as const;

export const DIFFICULTY_PRESETS: Record<DifficultyId, DifficultyPreset> = {
  sandbox: {
    id: 'sandbox',
    name: 'Песочница',
    shortName: 'Песочница',
    description: 'Бесконечный бюджет и весь транспорт открыт сразу. Свободное проектирование сети.',
    badgeColor: '#a855f7',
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
    id: 'easy',
    name: 'Лёгкий',
    shortName: 'Лёгкий',
    description: 'Больше стартового капитала, ниже расходы, выше спрос и терпение пассажиров.',
    badgeColor: '#10b981',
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
    id: 'normal',
    name: 'Стандартный',
    shortName: 'Стандарт',
    description: 'Сбалансированная экономика: продуманные линии окупаются за 1–2 дня, сеть даёт бонус.',
    badgeColor: '#38bdf8',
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
    id: 'hard',
    name: 'Сложный',
    shortName: 'Сложный',
    description: 'Дороже обслуживание и стройка, требовательные пассажиры, строже цена билета.',
    badgeColor: '#f59e0b',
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
    id: 'very_hard',
    name: 'Эксперт',
    shortName: 'Эксперт',
    description: 'Жёсткие расходы, малый бюджет, без антикризисного гранта. Каждая ошибка стоит дорого.',
    badgeColor: '#f43f5e',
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
  return typeof value === 'string' && value in DIFFICULTY_PRESETS;
}

export function getDifficultyPreset(difficulty?: DifficultyId): DifficultyPreset {
  if (difficulty && difficulty in DIFFICULTY_PRESETS) {
    return DIFFICULTY_PRESETS[difficulty];
  }
  return DIFFICULTY_PRESETS.normal;
}

// =============================================================================
// 2. TIME & SIMULATION PACE (1x = ~60 real min/day, 3x = ~20 real min/day)
// =============================================================================

export const TIME_CONFIG = {
  /** Fixed real-time simulation step (sec) for deterministic vehicle integration */
  fixedDtRealSec: 0.05,
  /** At 1x speed, 1 real second advances 24 sim-seconds (86400 / 24 = 60 min/day) */
  simSecondsPerRealSec: 24,
  /** New games start at 07:30 morning rush */
  startOfDaySec: 7 * 3600 + 30 * 60,
  /** Decouples street vehicle speed from 24h macro clock so buses move smoothly across 1x-3x */
  busPhysicalTimeScale: 0.22,
  /** Decouples stop dwell timer from 24h macro clock */
  busDwellTimeScale: 0.35,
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
  /** Minimum stop-to-stop ride distance (m) below which riders almost always walk instead of paying */
  minUsefulRideMeters: 180,
  /** Average urban trips per resident equivalent per game day (drives baseFlowRateScale) */
  tripsPerResidentPerDay: 2.35,
  /** Base flow rate scalar (sim-sec^-1) calibrated to tripsPerResidentPerDay at 24 sim-s/real-s */
  baseFlowRateScale: 0.0052,
  /** Concave cell origin scaling exponent & factor (prevents stop-spam duplication) */
  cellConcaveExponent: 0.66,
  cellConcaveScale: 0.42,
  cellMaxEffOrig: 28,
  /**
   * Fixed external metropolis demand scale (Hill S-curve half-saturation point):
   * Keeping this independent of unlocked tile count ensures unlocking a new tile
   * NEVER shrinks ridership on already-working lines in Tile 1, while connecting
   * additional lines/stops accelerates networkReachFactor super-linearly (network effect).
   */
  externalMetroDemandScale: 900,
  networkReachExponent: 1.85,
  /** Extra spatial reach synergy per additional distinct transit line reachable from a cell (capped at +3 lines) */
  networkLineSynergyBonus: 0.28,
  /** Maximum waiting queue per stop before overflow */
  stopMaxQueue: 120,
  /** Base passenger patience at stops (sim-sec, matched to 0.22 physical time scale) */
  basePatienceSec: 2700,
  /** Transfer passenger patience at transfer stops (sim-sec) */
  transferPatienceSec: 2300,
  /** Trolleybus comfort patience bonus */
  trolleybusPatienceMult: 1.15,
  /** Satisfaction penalty per abandoned passenger */
  abandonSatisfactionPenalty: 0.35,
  /** Minimum satisfaction floor */
  minSatisfaction: 20,
  /** Load factor (%) above which a segment is flagged as overloaded / crowded */
  overloadPenaltyThresholdPct: 88,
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
    shortHopMinMeters: 90,
    shortRampOffsetMeters: 70,
    shortRampSpanMeters: 280,
    shortRampFloor: 0.14,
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
// 5. VEHICLES, LOANS, CONTRACTS & ECONOMY (calibrated for normal = 1.0)
// =============================================================================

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

export const BUS_MODELS: Record<BusModelId, BusModelSpec> = {
  minibus: {
    id: 'minibus',
    mode: 'bus',
    name: 'Микроавтобус',
    shortName: 'Мини',
    capacity: 22,
    purchaseCostCents: 85_000,
    dailyUpkeepCents: 11_000,
    perKmCostCents: 38,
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
    purchaseCostCents: 165_000,
    dailyUpkeepCents: 21_500,
    perKmCostCents: 60,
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
    purchaseCostCents: 310_000,
    dailyUpkeepCents: 28_000,
    perKmCostCents: 82,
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
    purchaseCostCents: 295_000,
    dailyUpkeepCents: 20_000,
    perKmCostCents: 24,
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
    purchaseCostCents: 195_000,
    dailyUpkeepCents: 18_000,
    perKmCostCents: 22,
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
    purchaseCostCents: 335_000,
    dailyUpkeepCents: 27_000,
    perKmCostCents: 28,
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
    purchaseCostCents: 300_000,
    dailyUpkeepCents: 26_500,
    perKmCostCents: 24,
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
    purchaseCostCents: 560_000,
    dailyUpkeepCents: 38_000,
    perKmCostCents: 30,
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

export const ECONOMY_CONFIG = {
  /** Base starting cash on Normal difficulty (€15,000) */
  startingCashCents: 1_500_000,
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
  return Math.round((ECONOMY_CONFIG.startingCashCents * preset.startingCashMult) / 100) * 100;
}

export function scaleCapexCents(baseCents: number, difficulty?: DifficultyId): number {
  if (baseCents <= 0) return 0;
  const preset = getDifficultyPreset(difficulty);
  if (preset.capexMult === 1.0) return baseCents;
  return Math.round(baseCents * preset.capexMult);
}

export function scaleOpexCents(baseCents: number, difficulty?: DifficultyId): number {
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
export function computeFareDemandFactor(fareCents: number, fareSensitivityMult = 1.0): number {
  const ratio = Math.max(0.2, fareCents / ECONOMY_CONFIG.defaultFareCents);
  if (ratio <= 1.0) {
    return Math.min(1.5, 1 + (1 - ratio) * 0.68);
  }
  return Math.max(0.05, Math.exp(-1.12 * fareSensitivityMult * Math.pow(ratio - 1, 1.28)));
}
