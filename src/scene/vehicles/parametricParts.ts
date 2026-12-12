import * as THREE from 'three';
import {
  GLASS_SENTINEL,
  LIVERY_SENTINEL,
  makeEmissiveTag,
  makeOpaqueTag,
  normalizeForMerge,
} from './bakeUtils';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { VehicleBlueprint, VehicleRoofModuleBlueprint } from './blueprint';

/** Standard 1:1 urban overhead contact wire height (meters above wheel/rail surface y = 0). */
export const OVERHEAD_CONTACT_WIRE_Y = 5.65;
/** Half-spacing between twin +/- trolleybus contact wires (0.76m total spacing). */
export const TROLLEY_WIRE_HALF_SPAN = 0.38;
/** Standard European tram rail gauge (1.435m). */
export const TRAM_GAUGE_METERS = 1.435;
/** Wheel/rail-surface lift baked into city road baseY (0.28m) vs vehicle wheel surface (0.45m). */
export const WHEEL_SURFACE_LIFT_M = 0.17;
/** Contact-wire height above city road baseY: baseY(0.28) + lift(0.17) + contact wire(5.65) = 6.10m world Y. */
export const OVERHEAD_WIRE_Y_ABOVE_BASE = OVERHEAD_CONTACT_WIRE_Y + WHEEL_SURFACE_LIFT_M;
/** Messenger (catenary support) wire offset above the contact wire layer. */
export const OVERHEAD_MESSENGER_WIRE_DY = 0.55;

// Shared reusable vertex-color tag materials (zero per-build allocations; baked once per template)
export const M_BUMPER = makeOpaqueTag(0x1b212c);
export const M_DARK_TRIM = makeOpaqueTag(0x111827);
export const M_DARK_METAL = makeOpaqueTag(0x27303f);
export const M_CHROME = makeOpaqueTag(0xcbd5e1);
export const M_ROOF_CAP = makeOpaqueTag(0xe2e8f0);
export const M_HVAC = makeOpaqueTag(0xd8e0ea);
export const M_BATTERY = makeOpaqueTag(0xdbe4ee);
export const M_INNER_WALL = makeOpaqueTag(0xdce3ec);
export const M_CREAM_STRIPE = makeOpaqueTag(0xf3ebd4);
export const M_TIRE = makeOpaqueTag(0x15181e);
export const M_RIM = makeOpaqueTag(0x94a3b8);
export const M_DOOR_FRAME = makeOpaqueTag(0x334155);
export const M_FAR_GLASS_OPAQUE = makeOpaqueTag(0x162235);
export const M_FLOOR = makeOpaqueTag(0x272d36);
export const M_WHEELHOUSE = makeOpaqueTag(0x334155);
export const M_CAB_DASH = makeOpaqueTag(0x1e2532);
export const M_SEAT_SHELL = makeOpaqueTag(0x334155);
export const M_SEAT_FABRIC = makeOpaqueTag(0x2563eb);
export const M_YELLOW_POLE = makeOpaqueTag(0xfacc15);
export const M_RED_ACCENT = makeOpaqueTag(0xdc2626);
export const M_PLATE = makeOpaqueTag(0xf1f5f9);
export const M_WC_BLUE = makeOpaqueTag(0x1d4ed8);

export const E_HEADLIGHT = makeEmissiveTag(0xfef9c3);
export const E_TAILLIGHT = makeEmissiveTag(0xdc2626);
export const E_MARKER_AMBER = makeEmissiveTag(0xf59e0b);
export const E_LED_AMBER = makeEmissiveTag(0xfbbf24);
export const E_ELECTRIC_GREEN = makeEmissiveTag(0x34d399);
export const E_DASH_SCREEN = makeEmissiveTag(0x38bdf8);
export const E_CEILING_STRIP = makeEmissiveTag(0xfef3c7);
export const E_VALIDATOR = makeEmissiveTag(0x34d399);

/** Builds a detailed bus rubber tire + alloy rim + dark hub touching Y = 0 when placed at y = radius. */
export function buildBusWheelUnit(radius: number, tireW = 0.25): THREE.Group {
  const g = new THREE.Group();
  const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, tireW, 18), M_TIRE);
  tire.rotation.x = Math.PI / 2;
  g.add(tire);

  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, tireW + 0.016, 14),
    M_RIM
  );
  rim.rotation.x = Math.PI / 2;
  g.add(rim);

  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.22, radius * 0.24, tireW + 0.04, 10),
    M_DARK_METAL
  );
  hub.rotation.x = Math.PI / 2;
  g.add(hub);
  return g;
}

/**
 * Builds a realistic 2-axle rail bogie (1435mm gauge) whose steel wheels touch Y = 0 exactly.
 * Placed inside `chassisRoot` so bogies stay level on rails while the body suspends above.
 */
export function addTramBogie(
  chassisRoot: THREE.Group,
  centerX: number,
  wheelRadius: number,
  bodyBaseY: number
): void {
  const halfGauge = 0.72;
  const halfWheelbase = 0.78;

  // 4 flanged steel wheels + 2 solid steel axles
  for (const axOff of [-halfWheelbase, halfWheelbase]) {
    const wx = centerX + axOff;
    const axle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.065, 0.065, halfGauge * 2 + 0.24, 8),
      M_DARK_METAL
    );
    axle.rotation.x = Math.PI / 2;
    axle.position.set(wx, wheelRadius, 0);
    chassisRoot.add(axle);

    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(
        new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.11, 16),
        M_DARK_TRIM
      );
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(wx, wheelRadius, side * halfGauge);
      chassisRoot.add(wheel);

      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(wheelRadius * 0.68, wheelRadius * 0.68, 0.125, 12),
        M_RIM
      );
      disc.rotation.x = Math.PI / 2;
      disc.position.set(wx, wheelRadius, side * halfGauge);
      chassisRoot.add(disc);
    }
  }

  // Bogie side frames & primary spring boxes
  const frameY = Math.min(bodyBaseY - 0.04, wheelRadius + 0.08);
  for (const side of [-1, 1]) {
    const sideFrame = new THREE.Mesh(
      new THREE.BoxGeometry(halfWheelbase * 2 + 0.56, 0.15, 0.11),
      M_DARK_METAL
    );
    sideFrame.position.set(centerX, frameY, side * (halfGauge + 0.12));
    chassisRoot.add(sideFrame);
  }

  // Central bolster & suspension block up to body underside
  const bolsterH = Math.max(0.1, bodyBaseY - frameY + 0.04);
  const bolster = new THREE.Mesh(
    new THREE.BoxGeometry(0.58, bolsterH, halfGauge * 2 + 0.28),
    M_BUMPER
  );
  bolster.position.set(centerX, frameY + bolsterH * 0.5 - 0.02, 0);
  chassisRoot.add(bolster);
}

/**
 * Adds a roof-mounted equipment module (HVAC, battery pack, trolleybus poles, pantograph, or hatch).
 */
export function addRoofModule(
  parent: THREE.Group,
  mod: VehicleRoofModuleBlueprint,
  worldX: number,
  bp: VehicleBlueprint
): void {
  const roofY = bp.height;

  switch (mod.kind) {
    case 'hatch': {
      const len = mod.length ?? 0.76;
      const w = Math.min(0.76, bp.width * 0.34);
      const hatch = new THREE.Mesh(new THREE.BoxGeometry(len, 0.045, w), M_DARK_TRIM);
      hatch.position.set(worldX, roofY + 0.025, 0);
      parent.add(hatch);
      return;
    }

    case 'hvac': {
      const len = mod.length ?? 2.65;
      const podW = Math.min(1.72, bp.width * 0.68);
      const hvacGroup = new THREE.Group();
      hvacGroup.position.set(worldX, roofY + 0.02, 0);

      const shell = new THREE.Mesh(new THREE.BoxGeometry(len, 0.24, podW), M_HVAC);
      shell.position.y = 0.12;
      hvacGroup.add(shell);

      const nose = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.18, podW - 0.06), M_HVAC);
      nose.position.set(len * 0.5 + 0.08, 0.08, 0);
      nose.rotation.z = -0.35;
      hvacGroup.add(nose);

      const fanCount = len >= 2.2 ? 2 : 1;
      for (let i = 0; i < fanCount; i++) {
        const fx = fanCount === 2 ? (i === 0 ? -len * 0.24 : len * 0.24) : 0;
        const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.03, 14), M_DARK_TRIM);
        fan.position.set(fx, 0.245, 0);
        hvacGroup.add(fan);
      }

      for (const side of [-1, 1]) {
        const grille = new THREE.Mesh(
          new THREE.BoxGeometry(len * 0.78, 0.13, 0.02),
          M_DARK_TRIM
        );
        grille.position.set(0, 0.12, side * (podW * 0.5 + 0.005));
        hvacGroup.add(grille);
      }
      parent.add(hvacGroup);
      return;
    }

    case 'battery': {
      const len = mod.length ?? 4.8;
      const podW = Math.min(1.86, bp.width * 0.74);
      const g = new THREE.Group();
      g.position.set(worldX, roofY + 0.02, 0);

      const pack = new THREE.Mesh(new THREE.BoxGeometry(len, 0.3, podW), M_BATTERY);
      pack.position.y = 0.15;
      g.add(pack);

      const frontFairing = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.24, podW - 0.08), M_BATTERY);
      frontFairing.position.set(len * 0.5 + 0.12, 0.1, 0);
      frontFairing.rotation.z = -0.4;
      g.add(frontFairing);

      const topRib = new THREE.Mesh(new THREE.BoxGeometry(len * 0.86, 0.035, podW * 0.64), M_DARK_METAL);
      topRib.position.y = 0.31;
      g.add(topRib);

      if (bp.isElectricAccent) {
        for (const side of [-1, 1]) {
          const strip = new THREE.Mesh(
            new THREE.BoxGeometry(len * 0.84, 0.055, 0.022),
            E_ELECTRIC_GREEN
          );
          strip.position.set(0, 0.17, side * (podW * 0.5 + 0.008));
          g.add(strip);
        }
      }
      parent.add(g);
      return;
    }

    case 'trolley_poles': {
      const basePlate = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.22, 1.42), M_DARK_TRIM);
      basePlate.position.set(worldX, roofY + 0.11, 0);
      parent.add(basePlate);

      const springBox = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.16, 1.1), M_DARK_METAL);
      springBox.position.set(worldX + 0.15, roofY + 0.28, 0);
      parent.add(springBox);

      const pivotY = roofY + 0.3;
      const shoeY = OVERHEAD_CONTACT_WIRE_Y;
      const reachX = 3.55;
      const riseY = Math.max(0.8, shoeY - 0.04 - pivotY);
      const poleLen = Math.hypot(reachX, riseY);
      const poleTilt = Math.atan2(reachX, riseY);

      const poleGeo = new THREE.CylinderGeometry(0.03, 0.046, poleLen, 8);
      const shoeGeo = new THREE.BoxGeometry(0.34, 0.11, 0.14);
      for (const side of [-TROLLEY_WIRE_HALF_SPAN, TROLLEY_WIRE_HALF_SPAN]) {
        const pole = new THREE.Mesh(poleGeo, M_RIM);
        pole.position.set(worldX - reachX * 0.5, pivotY + riseY * 0.5, side);
        pole.rotation.z = poleTilt;
        parent.add(pole);

        const shoe = new THREE.Mesh(shoeGeo, E_LED_AMBER);
        shoe.position.set(worldX - reachX, shoeY - 0.03, side);
        parent.add(shoe);
      }
      return;
    }

    case 'pantograph': {
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.18, 1.25), M_DARK_TRIM);
      base.position.set(worldX, roofY + 0.09, 0);
      parent.add(base);

      // Ceramic insulators
      for (const ix of [-0.55, 0.55]) {
        for (const iz of [-0.45, 0.45]) {
          const ins = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.12, 8), M_HVAC);
          ins.position.set(worldX + ix, roofY + 0.22, iz);
          parent.add(ins);
        }
      }

      const mountY = roofY + 0.26;
      const contactY = OVERHEAD_CONTACT_WIRE_Y;
      const bowY = contactY - 0.06;
      const spanH = Math.max(1.0, bowY - mountY);
      const halfSpanH = spanH * 0.5;
      const kneeX = 0.72;
      const armLen = Math.hypot(kneeX, halfSpanH);
      const armAngle = Math.atan2(kneeX, halfSpanH);

      const armGeo = new THREE.BoxGeometry(0.068, armLen, 0.068);
      for (const side of [-0.34, 0.34]) {
        const lowerFront = new THREE.Mesh(armGeo, M_RIM);
        lowerFront.position.set(worldX + kneeX * 0.5, mountY + halfSpanH * 0.5, side);
        lowerFront.rotation.z = -armAngle;
        parent.add(lowerFront);

        const lowerRear = new THREE.Mesh(armGeo, M_RIM);
        lowerRear.position.set(worldX - kneeX * 0.5, mountY + halfSpanH * 0.5, side);
        lowerRear.rotation.z = armAngle;
        parent.add(lowerRear);

        const upperFront = new THREE.Mesh(armGeo, M_RIM);
        upperFront.position.set(worldX + kneeX * 0.5, mountY + halfSpanH * 1.5, side);
        upperFront.rotation.z = armAngle;
        parent.add(upperFront);

        const upperRear = new THREE.Mesh(armGeo, M_RIM);
        upperRear.position.set(worldX - kneeX * 0.5, mountY + halfSpanH * 1.5, side);
        upperRear.rotation.z = -armAngle;
        parent.add(upperRear);
      }

      const bow = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 1.75), M_DARK_METAL);
      bow.position.set(worldX, bowY, 0);
      parent.add(bow);

      const contactStrip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.045, 1.55), E_LED_AMBER);
      contactStrip.position.set(worldX, contactY - 0.015, 0);
      parent.add(contactStrip);
      return;
    }
  }
}

/**
 * Adds a hollow accordion articulation bellows joint (open interior corridor + ribbed outer rubber)
 * between two adjacent sections.
 */
export function addArticulationBellows(
  exteriorRoot: THREE.Group,
  centerX: number,
  lengthX: number,
  bp: VehicleBlueprint
): void {
  const halfW = bp.width * 0.5 - 0.02;
  const wallT = 0.085;
  const botY = bp.baseY + 0.03;
  const topY = bp.height - 0.08;
  const h = topY - botY;

  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(lengthX, h, wallT), M_BUMPER);
    wall.position.set(centerX, botY + h * 0.5, side * (halfW - wallT * 0.5));
    exteriorRoot.add(wall);

    // Subtle vertical accordion ribs on the outside
    const ribCount = 4;
    for (let r = 0; r < ribCount; r++) {
      const rx = centerX - lengthX * 0.36 + (r / (ribCount - 1)) * (lengthX * 0.72);
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.045, h - 0.04, 0.028), M_DARK_TRIM);
      rib.position.set(rx, botY + h * 0.5, side * (halfW + 0.008));
      exteriorRoot.add(rib);
    }
  }

  const roof = new THREE.Mesh(new THREE.BoxGeometry(lengthX, wallT, halfW * 2), M_BUMPER);
  roof.position.set(centerX, topY - wallT * 0.5, 0);
  exteriorRoot.add(roof);

  const floor = new THREE.Mesh(new THREE.BoxGeometry(lengthX, 0.05, halfW * 2 - 0.08), M_FLOOR);
  floor.position.set(centerX, bp.floorY - 0.025, 0);
  exteriorRoot.add(floor);
}

/**
 * Bakes canonical unit-width (`width = 1.0`, local X in `[-0.5, +0.5]`, local Z = `0`,
 * local Y in `[floorY, doorTopY]`) door leaf geometries once per vehicle blueprint.
 * All leaves on the vehicle share these geometries via `InstancedMesh` (1 draw call far, 2 close).
 */
export function buildUnitDoorLeafGeometries(bp: VehicleBlueprint): {
  farOpaqueGeo: THREE.BufferGeometry;
  closeFrameGeo: THREE.BufferGeometry;
  closeGlassGeo: THREE.BufferGeometry;
} {
  const leafH = bp.doorTopY - bp.floorY - 0.015;
  const leafCenterY = bp.floorY + leafH * 0.5 + 0.005;
  const midRailY = Math.min(bp.doorTopY - 0.45, Math.max(bp.floorY + 0.45, bp.winBottomY));
  const frameDepth = 0.038;
  const stileW = 0.075; // relative to unit width 1.0 (~4.2cm on a 0.56m leaf)

  const frameGeos: THREE.BufferGeometry[] = [];
  const farCombinedGeos: THREE.BufferGeometry[] = [];
  const glassGeos: THREE.BufferGeometry[] = [];

  const frameColor = new THREE.Color(0x334155);
  const darkGlassColor = new THREE.Color(0x162235);
  const tmpMat = new THREE.Matrix4();

  const pushFrameBox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const raw = new THREE.BoxGeometry(w, h, d);
    tmpMat.makeTranslation(x, y, z);
    frameGeos.push(normalizeForMerge(raw, tmpMat, frameColor));
    farCombinedGeos.push(normalizeForMerge(raw, tmpMat, frameColor));
    raw.dispose();
  };

  // Left & right vertical stiles
  pushFrameBox(stileW, leafH, frameDepth, -0.5 + stileW * 0.5, leafCenterY, 0);
  pushFrameBox(stileW, leafH, frameDepth, 0.5 - stileW * 0.5, leafCenterY, 0);

  // Bottom, middle (beltline), and top rails
  const innerSpanW = 1.0 - stileW * 1.9;
  pushFrameBox(innerSpanW, 0.1, frameDepth, 0, bp.floorY + 0.055, 0);
  pushFrameBox(innerSpanW, 0.055, frameDepth, 0, midRailY, 0);
  pushFrameBox(innerSpanW, 0.055, frameDepth, 0, bp.doorTopY - 0.038, 0);

  // Lower & upper glass panes
  const lowerH = Math.max(0.18, midRailY - 0.028 - (bp.floorY + 0.105));
  const lowerY = (midRailY - 0.028 + (bp.floorY + 0.105)) * 0.5;
  const upperH = Math.max(0.35, bp.doorTopY - 0.065 - (midRailY + 0.028));
  const upperY = (bp.doorTopY - 0.065 + (midRailY + 0.028)) * 0.5;
  const paneW = 1.0 - stileW * 2.0;

  for (const [py, ph] of [
    [lowerY, lowerH],
    [upperY, upperH],
  ]) {
    const rawPlane = new THREE.PlaneGeometry(paneW, ph);
    tmpMat.makeTranslation(0, py, 0.004);
    glassGeos.push(normalizeForMerge(rawPlane, tmpMat));
    farCombinedGeos.push(normalizeForMerge(rawPlane, tmpMat, darkGlassColor));
    rawPlane.dispose();
  }

  const closeFrameGeo = mergeGeometries(frameGeos, false)!;
  const closeGlassGeo = mergeGeometries(glassGeos, false)!;
  const farOpaqueGeo = mergeGeometries(farCombinedGeos, false)!;
  for (const g of frameGeos) g.dispose();
  for (const g of glassGeos) g.dispose();
  for (const g of farCombinedGeos) g.dispose();

  closeFrameGeo.computeBoundingBox();
  closeFrameGeo.computeBoundingSphere();
  closeGlassGeo.computeBoundingBox();
  closeGlassGeo.computeBoundingSphere();
  farOpaqueGeo.computeBoundingBox();
  farOpaqueGeo.computeBoundingSphere();

  return { farOpaqueGeo, closeFrameGeo, closeGlassGeo };
}

/**
 * Helper to bake all meshes in a lightweight temporary THREE.Group into a single merged
 * uncolored BufferGeometry (used for dynamic signal light rigs: leftBlinker, rightBlinker, brakeLights).
 */
export function bakeSimpleSignalGroup(root: THREE.Group): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const geos: THREE.BufferGeometry[] = [];
  const rawToDispose = new Set<THREE.BufferGeometry>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    geos.push(normalizeForMerge(obj.geometry, obj.matrixWorld));
    rawToDispose.add(obj.geometry);
  });
  for (const g of rawToDispose) g.dispose();

  if (geos.length === 0) return null;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (merged) {
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
  }
  return merged;
}

export { GLASS_SENTINEL, LIVERY_SENTINEL };
