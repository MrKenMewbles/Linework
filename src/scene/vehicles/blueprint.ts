import type { BusModelId } from '../../core/commands';

export interface VehicleAxleBlueprint {
  /** Local X coordinate within the section (+X forward). */
  x: number;
  /** Dual rear tires (bus_wheels only). */
  dualRear?: boolean;
  /** Tire or rail wheel radius in meters (default 0.50 for bus, 0.34 for tram). */
  wheelRadius?: number;
}

export interface VehicleDoorBlueprint {
  /** Rear edge of the door cutout in section-local X (+Z right side). */
  xMin: number;
  /** Front edge of the door cutout in section-local X (+Z right side). */
  xMax: number;
  /** Number of animated leaves (1 for minibus single door, 2 for double door). */
  leaves: 1 | 2;
  /** Door mechanism kinematics: plug-out then slide, or inline slide. */
  style: 'slide' | 'plug';
}

export type VehicleRoofModuleKind =
  | 'hvac'
  | 'battery'
  | 'trolley_poles'
  | 'pantograph'
  | 'hatch';

export interface VehicleRoofModuleBlueprint {
  kind: VehicleRoofModuleKind;
  /** Local X coordinate within the section. */
  x: number;
  /** Optional module length along X (meters). */
  length?: number;
}

export interface VehicleSectionBlueprint {
  /** Section exterior length in meters. */
  length: number;
  /** True for the front section housing the driver's cab. */
  hasCab?: boolean;
  /** Driver cab depth measured backward from section front (+halfLen), meters. */
  cabLength?: number;
  /** Adds rear engine deck shelf & rear cooling grilles. */
  hasRearEngineShelf?: boolean;
  /** Section-local X where the floor steps up to `podiumY` toward the rear. */
  podiumStartX?: number;
  axles: VehicleAxleBlueprint[];
  doors: VehicleDoorBlueprint[];
  roofModules: VehicleRoofModuleBlueprint[];
}

export type VehicleFrontStyle =
  | 'van'
  | 'city_classic'
  | 'ev_visor'
  | 'heavy_quad'
  | 'trolley_sleek'
  | 'trolley_heavy'
  | 'tram_retro'
  | 'tram_aero';

export type VehicleRearStyle =
  | 'van'
  | 'diesel_louver'
  | 'ev_clean'
  | 'artic_heavy'
  | 'trolley_reels'
  | 'tram_retro'
  | 'tram_aero';

/**
 * 1:1 real-scale (meters) parametric blueprint for procedural 3D transit vehicles.
 * Coordinate convention: +X forward, +Y up (ground at Y=0), +Z right (boarding curb).
 */
export interface VehicleBlueprint {
  id: BusModelId;
  width: number;
  /** Total roof shell height from ground Y = 0 (meters). */
  height: number;
  wallT: number;
  /** Bottom skirt Y coordinate above ground (meters). */
  baseY: number;
  /** Low-floor passenger deck Y coordinate (meters). */
  floorY: number;
  /** Optional raised rear podium floor Y coordinate (meters). */
  podiumY?: number;
  /** Windshield/window beltline Y coordinate (meters). */
  beltY: number;
  winBottomY: number;
  winTopY: number;
  doorTopY: number;
  /** Horizontal setback of front roof edge relative to front beltline (meters). */
  noseRake: number;
  /** Optional horizontal setback of rear roof edge relative to rear beltline (meters). */
  rearRake?: number;
  /** Distinct exterior front face styling preset. */
  frontStyle?: VehicleFrontStyle;
  /** Distinct exterior rear face styling preset. */
  rearStyle?: VehicleRearStyle;
  /** Adds classic cream lower-body tram stripe. */
  hasCreamTramStripe?: boolean;
  /** Adds subtle green electric accent lighting & trim. */
  isElectricAccent?: boolean;
  runningGear: 'bus_wheels' | 'tram_bogies';
  /** Ordered front-to-rear: sections[0] is front (+X), sections[last] is rear (-X). */
  sections: VehicleSectionBlueprint[];
  /** Longitudinal gap between adjacent sections reserved for rubber bellows (meters). */
  articulationGap?: number;
}

export interface SectionPlacement {
  index: number;
  section: VehicleSectionBlueprint;
  centerX: number;
  frontX: number;
  rearX: number;
  halfLen: number;
  isFront: boolean;
  isRear: boolean;
}

export interface BellowsPlacement {
  centerX: number;
  length: number;
}

export interface BlueprintLayout {
  totalLength: number;
  halfTotalLength: number;
  sections: SectionPlacement[];
  bellows: BellowsPlacement[];
}

export interface SeatBoxMeta {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface DoorIntervalMeta {
  xMin: number;
  xMax: number;
  leaves: 1 | 2;
  style: 'slide' | 'plug';
}

export interface CabBoundsMeta {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  cabFloorY: number;
  seatX: number;
  seatZ: number;
}

/**
 * Computes world-centered X placements for all sections and articulation bellows.
 * Section 0 is placed at the front (+X); subsequent sections extend toward -X.
 */
export function computeBlueprintLayout(bp: VehicleBlueprint): BlueprintLayout {
  const gap = bp.sections.length > 1 ? (bp.articulationGap ?? 0.7) : 0;
  let totalLength = 0;
  for (let i = 0; i < bp.sections.length; i++) {
    totalLength += bp.sections[i].length;
    if (i > 0) totalLength += gap;
  }
  const halfTotalLength = totalLength * 0.5;

  const sections: SectionPlacement[] = [];
  const bellows: BellowsPlacement[] = [];
  let cursorFront = halfTotalLength;

  for (let i = 0; i < bp.sections.length; i++) {
    const section = bp.sections[i];
    const frontX = cursorFront;
    const rearX = cursorFront - section.length;
    const centerX = (frontX + rearX) * 0.5;
    sections.push({
      index: i,
      section,
      centerX,
      frontX,
      rearX,
      halfLen: section.length * 0.5,
      isFront: i === 0,
      isRear: i === bp.sections.length - 1,
    });
    if (i < bp.sections.length - 1) {
      bellows.push({
        centerX: rearX - gap * 0.5,
        length: gap + 0.08,
      });
      cursorFront = rearX - gap;
    }
  }

  return { totalLength, halfTotalLength, sections, bellows };
}

/** Local X of the sloped front face of a front section at elevation `y`. */
export function frontRakeXAtY(bp: VehicleBlueprint, halfLen: number, y: number): number {
  if (y <= bp.beltY) return halfLen;
  const denom = Math.max(0.1, bp.height - bp.beltY);
  const t = Math.min(1, Math.max(0, (y - bp.beltY) / denom));
  return halfLen - t * bp.noseRake;
}

/** Local X of the sloped rear face of a rear section at elevation `y`. */
export function rearRakeXAtY(bp: VehicleBlueprint, halfLen: number, y: number): number {
  const rake = bp.rearRake ?? 0;
  if (rake <= 0 || y <= bp.beltY) return -halfLen;
  const denom = Math.max(0.1, bp.height - bp.beltY);
  const t = Math.min(1, Math.max(0, (y - bp.beltY) / denom));
  return -halfLen + t * rake;
}

/**
 * Computes driver cab bounds and eye-level cabin camera position directly from the blueprint.
 * Guarantees `eyeY = cabFloorY + 1.18` inside the front section's cab, in front of the seat
 * backrest and behind the sloped windshield.
 */
export function computeBlueprintCabMeta(bp: VehicleBlueprint): {
  bounds: CabBoundsMeta;
  cabinCamera: [number, number, number];
} {
  const layout = computeBlueprintLayout(bp);
  const frontPlacement =
    layout.sections.find((s) => s.section.hasCab) ?? layout.sections[0];
  const { centerX, halfLen, section } = frontPlacement;
  const cabLength = section.cabLength ?? 2.15;
  const innerHalfW = bp.width * 0.5 - bp.wallT;
  const innerW = innerHalfW * 2;
  const isTram = bp.runningGear === 'tram_bogies';
  const cabWidth = isTram ? innerW * 0.92 : Math.min(1.02, innerW * 0.44);
  const cabZ = isTram ? 0 : -(innerHalfW - cabWidth * 0.5);
  const cabFloorY = bp.floorY + 0.1;

  // Seat sits ~72% back inside the cab length (matches dieselCityBus.ts: 6.0 - 1.58 = 4.42)
  const seatOffsetFromFront = Math.min(cabLength - 0.52, Math.max(1.32, cabLength * 0.735));
  const localSeatX = halfLen - seatOffsetFromFront;
  const localEyeX = localSeatX - 0.06;
  const eyeY = cabFloorY + 1.18;
  const maxLocalXAtEye = frontRakeXAtY(bp, halfLen, eyeY) - 0.18;
  const clampedLocalEyeX = Math.min(localEyeX, maxLocalXAtEye);

  const localCabMinX = halfLen - cabLength;
  const localCabMaxX = halfLen - 0.08;
  const ceilingY = bp.height - 0.13;

  return {
    bounds: {
      minX: centerX + localCabMinX,
      maxX: centerX + localCabMaxX,
      minY: cabFloorY,
      maxY: ceilingY,
      minZ: isTram ? -innerHalfW : -innerHalfW,
      maxZ: isTram ? innerHalfW : -innerHalfW + cabWidth,
      cabFloorY,
      seatX: centerX + localSeatX,
      seatZ: cabZ,
    },
    cabinCamera: [centerX + clampedLocalEyeX, eyeY, cabZ],
  };
}

export function computeBlueprintCabinCamera(bp: VehicleBlueprint): [number, number, number] {
  return computeBlueprintCabMeta(bp).cabinCamera;
}
