import type { BusModelId } from '../../../core/commands';
import type { VehicleBlueprint } from '../blueprint';

/**
 * Compact 1:1 real-scale parametric blueprints for all 8 Linework transit vehicle models.
 * Dimensions follow real European/urban transit standards (+X forward, +Y up, +Z right).
 */
export const VEHICLE_BLUEPRINTS: Record<BusModelId, VehicleBlueprint> = {
  /** Compact urban minibus (~7.4 x 2.15 x 2.75 m, 1 plug door, 2+1 seating, 2 axles) */
  minibus: {
    id: 'minibus',
    width: 2.15,
    height: 2.75,
    wallT: 0.06,
    baseY: 0.4,
    floorY: 0.45,
    beltY: 1.18,
    winBottomY: 1.22,
    winTopY: 2.38,
    doorTopY: 2.3,
    noseRake: 0.62,
    frontStyle: 'van',
    rearStyle: 'van',
    runningGear: 'bus_wheels',
    sections: [
      {
        length: 7.4,
        hasCab: true,
        cabLength: 1.85,
        axles: [
          { x: 2.15, wheelRadius: 0.42 },
          { x: -2.15, wheelRadius: 0.42 },
        ],
        doors: [{ xMin: 0.35, xMax: 1.25, leaves: 1, style: 'plug' }],
        roofModules: [
          { kind: 'hvac', x: -0.7, length: 1.8 },
          { kind: 'hatch', x: 1.15 },
        ],
      },
    ],
  },

  /** Standard 12m low-floor diesel city bus (12.0 x 2.55 x 3.17 m — 1:1 dieselCityBus.ts proportions) */
  diesel: {
    id: 'diesel',
    width: 2.55,
    height: 3.17,
    wallT: 0.068,
    baseY: 0.45,
    floorY: 0.48,
    podiumY: 0.88,
    beltY: 1.35,
    winBottomY: 1.38,
    winTopY: 2.74,
    doorTopY: 2.65,
    noseRake: 0.78,
    frontStyle: 'city_classic',
    rearStyle: 'diesel_louver',
    runningGear: 'bus_wheels',
    sections: [
      {
        length: 12.0,
        hasCab: true,
        cabLength: 2.15,
        hasRearEngineShelf: true,
        podiumStartX: -2.82,
        axles: [
          { x: 3.55, wheelRadius: 0.5 },
          { x: -3.55, dualRear: true, wheelRadius: 0.5 },
        ],
        doors: [
          { xMin: 4.25, xMax: 5.32, leaves: 2, style: 'plug' },
          { xMin: -0.6, xMax: 0.7, leaves: 2, style: 'plug' },
        ],
        roofModules: [
          { kind: 'hatch', x: 1.8 },
          { kind: 'hvac', x: -1.8, length: 2.65 },
          { kind: 'hatch', x: -3.7 },
        ],
      },
    ],
  },

  /** Modern 12m battery-electric city bus (12.0 x 2.55 x 3.22 m, aero nose, roof battery pack) */
  electric: {
    id: 'electric',
    width: 2.55,
    height: 3.22,
    wallT: 0.068,
    baseY: 0.45,
    floorY: 0.48,
    podiumY: 0.84,
    beltY: 1.35,
    winBottomY: 1.38,
    winTopY: 2.78,
    doorTopY: 2.68,
    noseRake: 0.96,
    frontStyle: 'ev_visor',
    rearStyle: 'ev_clean',
    isElectricAccent: true,
    runningGear: 'bus_wheels',
    sections: [
      {
        length: 12.0,
        hasCab: true,
        cabLength: 2.15,
        podiumStartX: -3.05,
        axles: [
          { x: 3.55, wheelRadius: 0.5 },
          { x: -3.55, dualRear: true, wheelRadius: 0.5 },
        ],
        doors: [
          { xMin: 4.25, xMax: 5.3, leaves: 2, style: 'plug' },
          { xMin: -0.55, xMax: 0.75, leaves: 2, style: 'plug' },
        ],
        roofModules: [
          { kind: 'battery', x: 0.3, length: 5.2 },
          { kind: 'hvac', x: -3.7, length: 2.0 },
        ],
      },
    ],
  },

  /** 18m articulated accordion bus (10.6 + 6.7 m + 0.7 m bellows, 3 axles, 3 doors, 2 HVAC) */
  articulated: {
    id: 'articulated',
    width: 2.55,
    height: 3.17,
    wallT: 0.068,
    baseY: 0.45,
    floorY: 0.48,
    podiumY: 0.88,
    beltY: 1.35,
    winBottomY: 1.38,
    winTopY: 2.74,
    doorTopY: 2.65,
    noseRake: 0.78,
    frontStyle: 'heavy_quad',
    rearStyle: 'artic_heavy',
    runningGear: 'bus_wheels',
    articulationGap: 0.7,
    sections: [
      {
        length: 10.6,
        hasCab: true,
        cabLength: 2.15,
        axles: [
          { x: 2.85, wheelRadius: 0.5 },
          { x: -3.15, dualRear: true, wheelRadius: 0.5 },
        ],
        doors: [
          { xMin: 3.58, xMax: 4.66, leaves: 2, style: 'plug' },
          { xMin: -1.3, xMax: 0.0, leaves: 2, style: 'plug' },
        ],
        roofModules: [
          { kind: 'hvac', x: -0.5, length: 2.6 },
          { kind: 'hatch', x: 2.0 },
        ],
      },
      {
        length: 6.7,
        hasRearEngineShelf: true,
        podiumStartX: -1.25,
        axles: [{ x: -0.75, dualRear: true, wheelRadius: 0.5 }],
        doors: [{ xMin: 0.75, xMax: 2.05, leaves: 2, style: 'plug' }],
        roofModules: [
          { kind: 'hvac', x: -0.6, length: 2.3 },
          { kind: 'hatch', x: 1.6 },
        ],
      },
    ],
  },

  /** 12m solo trolleybus (12.0 x 2.55 x 3.17 m, 2 doors, twin roof collector poles) */
  trolleybus: {
    id: 'trolleybus',
    width: 2.55,
    height: 3.17,
    wallT: 0.068,
    baseY: 0.45,
    floorY: 0.48,
    podiumY: 0.84,
    beltY: 1.35,
    winBottomY: 1.38,
    winTopY: 2.74,
    doorTopY: 2.65,
    noseRake: 0.78,
    frontStyle: 'trolley_sleek',
    rearStyle: 'trolley_reels',
    runningGear: 'bus_wheels',
    sections: [
      {
        length: 12.0,
        hasCab: true,
        cabLength: 2.15,
        podiumStartX: -3.05,
        axles: [
          { x: 3.55, wheelRadius: 0.5 },
          { x: -3.55, dualRear: true, wheelRadius: 0.5 },
        ],
        doors: [
          { xMin: 4.25, xMax: 5.32, leaves: 2, style: 'plug' },
          { xMin: -0.6, xMax: 0.7, leaves: 2, style: 'plug' },
        ],
        roofModules: [
          { kind: 'hvac', x: 1.6, length: 2.2 },
          { kind: 'trolley_poles', x: -1.4 },
        ],
      },
    ],
  },

  /** 18m articulated trolleybus (10.6 + 6.7 m + 0.7 m bellows, 3 doors, poles on rear section) */
  trolleybus_artic: {
    id: 'trolleybus_artic',
    width: 2.55,
    height: 3.17,
    wallT: 0.068,
    baseY: 0.45,
    floorY: 0.48,
    podiumY: 0.84,
    beltY: 1.35,
    winBottomY: 1.38,
    winTopY: 2.74,
    doorTopY: 2.65,
    noseRake: 0.78,
    frontStyle: 'trolley_heavy',
    rearStyle: 'trolley_reels',
    runningGear: 'bus_wheels',
    articulationGap: 0.7,
    sections: [
      {
        length: 10.6,
        hasCab: true,
        cabLength: 2.15,
        axles: [
          { x: 2.85, wheelRadius: 0.5 },
          { x: -3.15, dualRear: true, wheelRadius: 0.5 },
        ],
        doors: [
          { xMin: 3.58, xMax: 4.66, leaves: 2, style: 'plug' },
          { xMin: -1.3, xMax: 0.0, leaves: 2, style: 'plug' },
        ],
        roofModules: [
          { kind: 'hvac', x: 0.1, length: 2.5 },
          { kind: 'hatch', x: -2.4 },
        ],
      },
      {
        length: 6.7,
        podiumStartX: -1.35,
        axles: [{ x: -0.75, dualRear: true, wheelRadius: 0.5 }],
        doors: [{ xMin: 0.75, xMax: 2.05, leaves: 2, style: 'plug' }],
        roofModules: [
          { kind: 'trolley_poles', x: -0.2 },
          { kind: 'hatch', x: 1.7 },
        ],
      },
    ],
  },

  /** 15m classic single-body streetcar (15.0 x 2.50 x 3.15 m, 2 bogies, 3 doors, pantograph, cream stripe) */
  tram_classic: {
    id: 'tram_classic',
    width: 2.5,
    height: 3.15,
    wallT: 0.065,
    baseY: 0.44,
    floorY: 0.52,
    beltY: 1.34,
    winBottomY: 1.38,
    winTopY: 2.7,
    doorTopY: 2.62,
    noseRake: 0.56,
    rearRake: 0.3,
    frontStyle: 'tram_retro',
    rearStyle: 'tram_retro',
    hasCreamTramStripe: true,
    runningGear: 'tram_bogies',
    sections: [
      {
        length: 15.0,
        hasCab: true,
        cabLength: 2.0,
        axles: [
          { x: 3.9, wheelRadius: 0.34 },
          { x: -3.9, wheelRadius: 0.34 },
        ],
        doors: [
          { xMin: 4.55, xMax: 5.75, leaves: 2, style: 'slide' },
          { xMin: -0.65, xMax: 0.65, leaves: 2, style: 'slide' },
          { xMin: -5.75, xMax: -4.55, leaves: 2, style: 'slide' },
        ],
        roofModules: [
          { kind: 'pantograph', x: 2.6 },
          { kind: 'hvac', x: -2.1, length: 2.8 },
          { kind: 'hatch', x: -4.9 },
        ],
      },
    ],
  },

  /** 22.5m 3-section low-floor modern tram (7.5 + 6.1 + 7.5 m + 2x0.7 m bellows, 3 bogies, 4 doors) */
  tram_modern: {
    id: 'tram_modern',
    width: 2.48,
    height: 3.2,
    wallT: 0.065,
    baseY: 0.38,
    floorY: 0.42,
    beltY: 1.3,
    winBottomY: 1.34,
    winTopY: 2.74,
    doorTopY: 2.66,
    noseRake: 0.92,
    rearRake: 0.72,
    frontStyle: 'tram_aero',
    rearStyle: 'tram_aero',
    isElectricAccent: true,
    runningGear: 'tram_bogies',
    articulationGap: 0.7,
    sections: [
      {
        length: 7.5,
        hasCab: true,
        cabLength: 2.05,
        axles: [{ x: 0.2, wheelRadius: 0.33 }],
        doors: [{ xMin: -1.85, xMax: -0.55, leaves: 2, style: 'plug' }],
        roofModules: [
          { kind: 'pantograph', x: 0.3 },
          { kind: 'hatch', x: -2.2 },
        ],
      },
      {
        length: 6.1,
        axles: [{ x: 0.0, wheelRadius: 0.33 }],
        doors: [
          { xMin: 0.95, xMax: 2.25, leaves: 2, style: 'plug' },
          { xMin: -2.25, xMax: -0.95, leaves: 2, style: 'plug' },
        ],
        roofModules: [{ kind: 'battery', x: 0.0, length: 4.2 }],
      },
      {
        length: 7.5,
        axles: [{ x: -0.2, wheelRadius: 0.33 }],
        doors: [{ xMin: 0.55, xMax: 1.85, leaves: 2, style: 'plug' }],
        roofModules: [
          { kind: 'hvac', x: -0.3, length: 3.2 },
          { kind: 'hatch', x: 2.2 },
        ],
      },
    ],
  },
};

export const ALL_BUS_MODEL_IDS: BusModelId[] = [
  'minibus',
  'diesel',
  'electric',
  'articulated',
  'trolleybus',
  'trolleybus_artic',
  'tram_classic',
  'tram_modern',
];
