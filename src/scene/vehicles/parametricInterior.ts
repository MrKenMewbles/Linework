import * as THREE from 'three';
import {
  computeBlueprintCabMeta,
  frontRakeXAtY,
  rearRakeXAtY,
  type BlueprintLayout,
  type SeatBoxMeta,
  type SectionPlacement,
  type VehicleBlueprint,
} from './blueprint';
import {
  E_CEILING_STRIP,
  E_DASH_SCREEN,
  E_LED_AMBER,
  E_VALIDATOR,
  M_CAB_DASH,
  M_CHROME,
  M_DARK_METAL,
  M_FLOOR,
  M_INNER_WALL,
  M_RED_ACCENT,
  M_SEAT_FABRIC,
  M_SEAT_SHELL,
  M_TIRE,
  M_WC_BLUE,
  M_WHEELHOUSE,
  M_YELLOW_POLE,
} from './parametricParts';

interface Interval1D {
  min: number;
  max: number;
}

function isBlocked(xMin: number, xMax: number, blocked: Interval1D[]): boolean {
  for (let i = 0; i < blocked.length; i++) {
    if (xMax > blocked[i].min && xMin < blocked[i].max) return true;
  }
  return false;
}

/**
 * Algorithmically builds the full LOD-culled passenger & driver interior for any `VehicleBlueprint`.
 * Zero hardcoded seat coordinates: computes cab zone, podium steps, wheelhouses, wheelchair bay,
 * and collision-free 2+2 (width >= 2.4m) or 2+1 (minibus) passenger seating from section parameters.
 *
 * Returns exact world-space `SeatBoxMeta[]` so headless tests can verify zero door overlap.
 */
export function buildParametricInterior(
  root: THREE.Group,
  bp: VehicleBlueprint,
  layout: BlueprintLayout
): { seatBoxes: SeatBoxMeta[] } {
  const halfW = bp.width * 0.5;
  const innerHalfW = halfW - bp.wallT;
  const innerW = innerHalfW * 2;
  const ceilingY = bp.height - 0.13;
  const isTram = bp.runningGear === 'tram_bogies';
  const cabMeta = computeBlueprintCabMeta(bp);

  const seatPlacements: Array<{ x: number; y: number; z: number }> = [];
  const seatBoxes: SeatBoxMeta[] = [];

  for (const placement of layout.sections) {
    buildSectionInterior(
      root,
      bp,
      placement,
      innerHalfW,
      innerW,
      ceilingY,
      isTram,
      cabMeta.bounds.cabFloorY,
      seatPlacements,
      seatBoxes
    );
  }

  // Render all passenger seats across all sections using InstancedMesh (baked to 1 opaque buffer)
  if (seatPlacements.length > 0) {
    const panShellGeo = new THREE.BoxGeometry(0.41, 0.045, 0.39);
    const panPadGeo = new THREE.BoxGeometry(0.38, 0.04, 0.36);
    const backShellGeo = new THREE.BoxGeometry(0.045, 0.56, 0.39);
    const backPadGeo = new THREE.BoxGeometry(0.04, 0.5, 0.35);
    const legGeo = new THREE.CylinderGeometry(0.02, 0.024, 0.4, 6);
    const topGrabGeo = new THREE.BoxGeometry(0.055, 0.05, 0.22);

    const dummy = new THREE.Object3D();
    const count = seatPlacements.length;
    const imPanShell = new THREE.InstancedMesh(panShellGeo, M_SEAT_SHELL, count);
    const imPanPad = new THREE.InstancedMesh(panPadGeo, M_SEAT_FABRIC, count);
    const imBackShell = new THREE.InstancedMesh(backShellGeo, M_SEAT_SHELL, count);
    const imBackPad = new THREE.InstancedMesh(backPadGeo, M_SEAT_FABRIC, count);
    const imSeatLeg = new THREE.InstancedMesh(legGeo, M_DARK_METAL, count);
    const imTopGrab = new THREE.InstancedMesh(topGrabGeo, M_YELLOW_POLE, count);

    for (let i = 0; i < count; i++) {
      const s = seatPlacements[i];
      dummy.position.set(s.x + 0.02, s.y + 0.41, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      imPanShell.setMatrixAt(i, dummy.matrix);

      dummy.position.set(s.x + 0.03, s.y + 0.445, s.z);
      dummy.updateMatrix();
      imPanPad.setMatrixAt(i, dummy.matrix);

      dummy.position.set(s.x - 0.18, s.y + 0.69, s.z);
      dummy.rotation.set(0, 0, 0.16);
      dummy.updateMatrix();
      imBackShell.setMatrixAt(i, dummy.matrix);

      dummy.position.set(s.x - 0.15, s.y + 0.69, s.z);
      dummy.updateMatrix();
      imBackPad.setMatrixAt(i, dummy.matrix);

      dummy.position.set(s.x - 0.02, s.y + 0.2, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      imSeatLeg.setMatrixAt(i, dummy.matrix);

      const grabZOff = Math.abs(s.z) < 0.7 ? (s.z > 0 ? -0.06 : 0.06) : 0;
      dummy.position.set(s.x - 0.22, s.y + 0.985, s.z + grabZOff);
      dummy.rotation.set(0, 0, 0.16);
      dummy.updateMatrix();
      imTopGrab.setMatrixAt(i, dummy.matrix);
    }

    root.add(imPanShell, imPanPad, imBackShell, imBackPad, imSeatLeg, imTopGrab);
  }

  return { seatBoxes };
}

function buildSectionInterior(
  root: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement,
  innerHalfW: number,
  innerW: number,
  ceilingY: number,
  isTram: boolean,
  cabFloorY: number,
  seatPlacements: Array<{ x: number; y: number; z: number }>,
  seatBoxes: SeatBoxMeta[]
): void {
  const { section, centerX, halfLen, isFront, isRear } = placement;
  const localMinX = -halfLen + (isRear ? 0.1 : 0.02);
  const localMaxX = halfLen - (isFront ? 0.12 : 0.02);
  const safeInnerW = innerW - 0.02;

  const hasPodium =
    section.podiumStartX !== undefined &&
    bp.podiumY !== undefined &&
    bp.podiumY > bp.floorY + 0.05;
  const podiumX = section.podiumStartX ?? -halfLen;
  const podiumY = bp.podiumY ?? bp.floorY;

  const floorYAt = (localX: number): number =>
    hasPodium && localX <= podiumX ? podiumY : bp.floorY;

  // 1. Floor deck & rear podium with yellow-edged steps
  if (hasPodium) {
    const lowStart = Math.min(localMaxX - 0.5, podiumX + 0.14);
    const lowLen = Math.max(0.4, localMaxX - lowStart);
    const lowFloor = new THREE.Mesh(new THREE.BoxGeometry(lowLen, 0.024, safeInnerW), M_FLOOR);
    lowFloor.position.set(centerX + (lowStart + localMaxX) * 0.5, bp.floorY - 0.012, 0);
    root.add(lowFloor);

    const podiumEnd = Math.max(localMinX + 0.4, podiumX - 0.14);
    const podiumLen = Math.max(0.4, podiumEnd - localMinX);
    const podiumH = podiumY - bp.floorY + 0.01;
    const rearDeck = new THREE.Mesh(
      new THREE.BoxGeometry(podiumLen, podiumH, safeInnerW),
      M_FLOOR
    );
    rearDeck.position.set(
      centerX + (localMinX + podiumEnd) * 0.5,
      bp.floorY + podiumH * 0.5 - 0.01,
      0
    );
    root.add(rearDeck);

    // Center 2-step rise + side podium transitions with yellow safety nosing
    const aisleW = Math.min(0.7, safeInnerW * 0.3);
    const sideW = (safeInnerW - aisleW) * 0.5;
    const midStepH = podiumH * 0.52;
    const step1 = new THREE.Mesh(new THREE.BoxGeometry(0.28, midStepH, aisleW), M_FLOOR);
    step1.position.set(centerX + podiumX, bp.floorY + midStepH * 0.5 - 0.01, 0);
    root.add(step1);

    const edge1 = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.018, aisleW), M_YELLOW_POLE);
    edge1.position.set(centerX + podiumX + 0.135, bp.floorY + midStepH - 0.005, 0);
    root.add(edge1);

    const edge2 = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.018, aisleW), M_YELLOW_POLE);
    edge2.position.set(centerX + podiumX - 0.14, podiumY, 0);
    root.add(edge2);

    for (const side of [-1, 1]) {
      const sz = side * (aisleW * 0.5 + sideW * 0.5);
      const sideStep = new THREE.Mesh(new THREE.BoxGeometry(0.28, podiumH, sideW), M_FLOOR);
      sideStep.position.set(centerX + podiumX, bp.floorY + podiumH * 0.5 - 0.01, sz);
      root.add(sideStep);

      const nose = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.018, sideW), M_YELLOW_POLE);
      nose.position.set(centerX + podiumX + 0.135, podiumY, sz);
      root.add(nose);
    }
  } else {
    const fullLen = localMaxX - localMinX;
    const floor = new THREE.Mesh(new THREE.BoxGeometry(fullLen, 0.024, safeInnerW), M_FLOOR);
    floor.position.set(centerX + (localMinX + localMaxX) * 0.5, bp.floorY - 0.012, 0);
    root.add(floor);
  }

  // 2. Interior wheelhouses (bus_wheels only)
  const wheelhouseBlocked: Interval1D[] = [];
  if (!isTram) {
    const whWidth = Math.min(0.51, safeInnerW * 0.22);
    for (const axle of section.axles) {
      const wheelR = axle.wheelRadius ?? 0.5;
      const whTopY = wheelR + 0.55;
      const baseDeckY = floorYAt(axle.x);
      const whH = whTopY - baseDeckY;
      if (whH > 0.06) {
        const whLen = wheelR * 2 + 0.26;
        for (const side of [-1, 1]) {
          const box = new THREE.Mesh(new THREE.BoxGeometry(whLen, whH, whWidth), M_WHEELHOUSE);
          box.position.set(
            centerX + axle.x,
            baseDeckY + whH * 0.5,
            side * (innerHalfW - whWidth * 0.5 - 0.01)
          );
          root.add(box);
        }
        // Only block low-floor front wheelhouses that protrude tall into cabin seating height
        if (whH > 0.34) {
          wheelhouseBlocked.push({
            min: axle.x - whLen * 0.5 - 0.1,
            max: axle.x + whLen * 0.5 + 0.1,
          });
        }
      }
    }
  }

  // 3. Rear engine shelf (rear section when enabled)
  if (isRear && section.hasRearEngineShelf) {
    const shelfLen = 0.58;
    const shelfTopY = Math.min(bp.winBottomY - 0.04, floorYAt(localMinX) + 0.58);
    const shelfBaseY = floorYAt(localMinX);
    const shelfH = Math.max(0.25, shelfTopY - shelfBaseY);
    const shelf = new THREE.Mesh(
      new THREE.BoxGeometry(shelfLen, shelfH, safeInnerW),
      M_WHEELHOUSE
    );
    shelf.position.set(
      centerX + localMinX + shelfLen * 0.5,
      shelfBaseY + shelfH * 0.5,
      0
    );
    root.add(shelf);
  }

  // 4. Driver's cab (front section with hasCab)
  const cabLength = section.cabLength ?? 2.15;
  const cabRearLocalX = halfLen - cabLength;
  if (section.hasCab) {
    buildDriverCab(
      root,
      bp,
      centerX,
      halfLen,
      localMaxX,
      cabRearLocalX,
      cabFloorY,
      innerHalfW,
      innerW,
      ceilingY,
      isTram
    );
  }

  // 5. Wheelchair / stroller bay opposite a non-front door (when space allows on left side)
  const wcBlockedLeft: Interval1D[] = [];
  const wcDoor =
    section.doors.find((d) => !section.hasCab || d.xMax < cabRearLocalX - 0.5) ?? null;
  if (wcDoor && bp.width >= 2.4 && section.length >= 6.0) {
    const wcCenterLocalX = (wcDoor.xMin + wcDoor.xMax) * 0.5;
    const wcDeckY = floorYAt(wcCenterLocalX);
    if (wcDeckY <= bp.floorY + 0.05) {
      const wcPad = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.01, 0.72), M_WC_BLUE);
      wcPad.position.set(centerX + wcCenterLocalX, wcDeckY + 0.005, -(innerHalfW - 0.44));
      root.add(wcPad);

      const leanLen = Math.min(1.32, wcDoor.xMax - wcDoor.xMin + 0.1);
      const leanPad = new THREE.Mesh(new THREE.BoxGeometry(leanLen, 0.42, 0.075), M_SEAT_FABRIC);
      leanPad.position.set(centerX + wcCenterLocalX, wcDeckY + 0.7, -(innerHalfW - 0.05));
      root.add(leanPad);

      wcBlockedLeft.push({
        min: wcCenterLocalX - leanLen * 0.5 - 0.16,
        max: wcCenterLocalX + leanLen * 0.5 + 0.16,
      });
    }
  }

  // Small safety extinguisher near front bulkhead
  if (isFront && section.hasCab) {
    const ext = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.38, 8), M_RED_ACCENT);
    ext.position.set(
      centerX + Math.max(localMinX + 0.4, cabRearLocalX - 0.6),
      floorYAt(cabRearLocalX - 0.6) + 0.72,
      innerHalfW - 0.12
    );
    root.add(ext);
  }

  // 6. Algorithmic collision-free passenger seating (2+2 for width >= 2.4m, 2+1 for minibus)
  const outerZ = innerHalfW - 0.23;
  const innerZ = outerZ - 0.41;
  const leftSlots = [-outerZ, -innerZ];
  const rightSlots = bp.width >= 2.4 ? [innerZ, outerZ] : [outerZ];

  const seatHalfX = 0.24;
  const seatHalfZ = 0.195;

  const commonBlocked: Interval1D[] = [];
  if (hasPodium) {
    commonBlocked.push({ min: podiumX - 0.36, max: podiumX + 0.36 });
  }

  const leftBlocked: Interval1D[] = [...commonBlocked, ...wheelhouseBlocked, ...wcBlockedLeft];
  const rightBlocked: Interval1D[] = [...commonBlocked, ...wheelhouseBlocked];

  if (section.hasCab) {
    leftBlocked.push({ min: cabRearLocalX - 0.32, max: halfLen + 1 });
    if (isTram) {
      // Full-width / center tram cab clears both sides
      rightBlocked.push({ min: cabRearLocalX - 0.32, max: halfLen + 1 });
    }
  }

  // Every right-side door excludes seats with a +/-0.25m buffer around the door opening
  for (const door of section.doors) {
    rightBlocked.push({
      min: door.xMin - 0.25,
      max: door.xMax + 0.25,
    });
  }

  const rearSeatLimit = localMinX + (isRear && section.hasRearEngineShelf ? 0.92 : 0.46);
  const frontSeatLimit = localMaxX - (isFront ? 0.56 : 0.46);
  const rowStep = 0.84;

  // Step rows from front to rear in local section coordinates
  for (let rx = frontSeatLimit; rx >= rearSeatLimit; rx -= rowStep) {
    const sMinX = rx - seatHalfX;
    const sMaxX = rx + seatHalfX;
    const baseY = floorYAt(rx);
    if (baseY + 1.04 > ceilingY - 0.12) continue;

    if (!isBlocked(sMinX, sMaxX, leftBlocked)) {
      for (const sz of leftSlots) {
        const wx = centerX + rx;
        seatPlacements.push({ x: wx, y: baseY, z: sz });
        seatBoxes.push({
          minX: wx - seatHalfX,
          maxX: wx + seatHalfX,
          minY: baseY,
          maxY: baseY + 1.02,
          minZ: sz - seatHalfZ,
          maxZ: sz + seatHalfZ,
        });
      }
    }

    if (!isBlocked(sMinX, sMaxX, rightBlocked)) {
      for (const sz of rightSlots) {
        const wx = centerX + rx;
        seatPlacements.push({ x: wx, y: baseY, z: sz });
        seatBoxes.push({
          minX: wx - seatHalfX,
          maxX: wx + seatHalfX,
          minY: baseY,
          maxY: baseY + 1.02,
          minZ: sz - seatHalfZ,
          maxZ: sz + seatHalfZ,
        });
      }
    }
  }

  // 7. Stanchions, overhead handrails & ticket validators tied to doors and aisle
  const aisleRailZ = Math.min(0.42, Math.max(0.26, innerHalfW - (bp.width >= 2.4 ? 0.78 : 0.52)));
  const railY = Math.min(ceilingY - 0.54, 2.16);
  const railStartLocalX = localMinX + (isRear && section.hasRearEngineShelf ? 0.9 : 0.35);
  const railEndLocalX = section.hasCab ? cabRearLocalX - 0.05 : localMaxX - 0.35;

  if (railEndLocalX - railStartLocalX > 1.0) {
    const railLen = railEndLocalX - railStartLocalX;
    const railMidX = centerX + (railStartLocalX + railEndLocalX) * 0.5;
    for (const rz of [-aisleRailZ, aisleRailZ]) {
      const rail = new THREE.Mesh(
        new THREE.CylinderGeometry(0.018, 0.018, railLen, 6),
        M_YELLOW_POLE
      );
      rail.rotation.z = Math.PI / 2;
      rail.position.set(railMidX, railY, rz);
      root.add(rail);
    }

    // Evenly spaced vertical stanchions along aisle (skipping inside door openings)
    const poleCount = Math.max(2, Math.round(railLen / 2.3));
    for (let i = 0; i <= poleCount; i++) {
      const px = railStartLocalX + (i / poleCount) * railLen;
      const baseFloorY = floorYAt(px);
      const poleH = Math.max(0.8, ceilingY - baseFloorY);
      for (const pz of [-aisleRailZ, aisleRailZ]) {
        const pole = new THREE.Mesh(
          new THREE.CylinderGeometry(0.018, 0.018, poleH, 6),
          M_YELLOW_POLE
        );
        pole.position.set(centerX + px, baseFloorY + poleH * 0.5, pz);
        root.add(pole);
      }
    }
  }

  // Door-side ticket validators & grab poles
  for (const door of section.doors) {
    const vx = Math.max(localMinX + 0.25, door.xMin - 0.12);
    const valY = floorYAt(vx) + 0.84;
    const vBody = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.24, 0.14), M_CAB_DASH);
    vBody.position.set(centerX + vx, valY, innerHalfW - 0.15);
    root.add(vBody);

    const vScreen = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.16, 0.1), E_VALIDATOR);
    vScreen.position.set(centerX + vx - 0.056, valY, innerHalfW - 0.15);
    root.add(vScreen);
  }

  // Overhead interior next-stop LED display in front section
  if (isFront && section.hasCab) {
    const signX = centerX + cabRearLocalX - 0.02;
    const signY = Math.min(ceilingY - 0.26, bp.winTopY);
    const signW = Math.min(0.96, safeInnerW * 0.44);
    const signHousing = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.19, signW), M_CAB_DASH);
    signHousing.position.set(signX, signY, 0.04);
    root.add(signHousing);

    const signFace = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.13, signW - 0.08), E_LED_AMBER);
    signFace.position.set(signX - 0.065, signY, 0.04);
    root.add(signFace);
  }

  // 8. Ceiling plate & warm overhead light strips (strictly clipped to front/rear nose rake)
  const ceilMinLocalX = isRear
    ? Math.max(localMinX, rearRakeXAtY(bp, halfLen, ceilingY) + 0.12)
    : localMinX;
  const ceilMaxLocalX = isFront
    ? Math.min(localMaxX, frontRakeXAtY(bp, halfLen, ceilingY) - 0.14)
    : localMaxX;
  const ceilLen = Math.max(0.8, ceilMaxLocalX - ceilMinLocalX);
  const ceilMidX = centerX + (ceilMinLocalX + ceilMaxLocalX) * 0.5;

  const ceilingPlate = new THREE.Mesh(
    new THREE.BoxGeometry(ceilLen, 0.025, safeInnerW - 0.02),
    M_INNER_WALL
  );
  ceilingPlate.position.set(ceilMidX, ceilingY + 0.015, 0);
  root.add(ceilingPlate);

  const stripLen = Math.max(0.6, ceilLen - 0.9);
  const stripZ = innerHalfW * 0.48;
  for (const lz of [-stripZ, stripZ]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(stripLen, 0.022, 0.085), E_CEILING_STRIP);
    strip.position.set(ceilMidX - 0.08, ceilingY - 0.006, lz);
    root.add(strip);
  }
}

function buildDriverCab(
  root: THREE.Group,
  bp: VehicleBlueprint,
  centerX: number,
  halfLen: number,
  localMaxX: number,
  cabRearLocalX: number,
  cabFloorY: number,
  innerHalfW: number,
  innerW: number,
  ceilingY: number,
  isTram: boolean
): void {
  const cabWidth = isTram ? innerW - 0.04 : Math.min(1.02, innerW * 0.44);
  const cabZ = isTram ? 0 : -(innerHalfW - cabWidth * 0.5 - 0.01);
  const platLen = Math.max(1.2, localMaxX - cabRearLocalX);
  const platH = cabFloorY - bp.floorY;

  const cabPlatform = new THREE.Mesh(
    new THREE.BoxGeometry(platLen, Math.max(0.06, platH), cabWidth),
    M_FLOOR
  );
  cabPlatform.position.set(
    centerX + (cabRearLocalX + localMaxX) * 0.5,
    bp.floorY + Math.max(0.03, platH * 0.5),
    cabZ
  );
  root.add(cabPlatform);

  // Rear cab partition wall
  const rearWallH = Math.min(0.92, ceilingY - cabFloorY - 0.4);
  const cabRearPanel = new THREE.Mesh(
    new THREE.BoxGeometry(0.045, rearWallH, cabWidth),
    M_CAB_DASH
  );
  cabRearPanel.position.set(centerX + cabRearLocalX, cabFloorY + rearWallH * 0.5, cabZ);
  root.add(cabRearPanel);

  const cabTopBarY = Math.min(ceilingY - 0.25, cabFloorY + 1.68);
  const cabRearTopBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.035, 0.04, cabWidth),
    M_DARK_METAL
  );
  cabRearTopBar.position.set(centerX + cabRearLocalX, cabTopBarY, cabZ);
  root.add(cabRearTopBar);

  if (!isTram) {
    const sideWallZ = cabZ + cabWidth * 0.5;
    const doorLen = platLen * 0.42;
    const cabDoorLower = new THREE.Mesh(new THREE.BoxGeometry(doorLen, 0.64, 0.038), M_CAB_DASH);
    cabDoorLower.position.set(centerX + cabRearLocalX + doorLen * 0.5, cabFloorY + 0.34, sideWallZ);
    root.add(cabDoorLower);

    const postLen = platLen * 0.28;
    const cabFrontPost = new THREE.Mesh(new THREE.BoxGeometry(postLen, 0.72, 0.05), M_CAB_DASH);
    cabFrontPost.position.set(
      centerX + cabRearLocalX + doorLen + postLen * 0.5 + 0.05,
      cabFloorY + 0.36,
      sideWallZ
    );
    root.add(cabFrontPost);
  }

  // Seat coordinates match computeBlueprintCabMeta exactly
  const cabLength = halfLen - cabRearLocalX;
  const seatOffsetFromFront = Math.min(cabLength - 0.52, Math.max(1.32, cabLength * 0.735));
  const seatLocalX = halfLen - seatOffsetFromFront;

  const drvPedestal = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 0.32), M_DARK_METAL);
  drvPedestal.position.set(centerX + seatLocalX - 0.04, cabFloorY + 0.18, cabZ);
  root.add(drvPedestal);

  const drvCushion = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 0.44), M_SEAT_FABRIC);
  drvCushion.position.set(centerX + seatLocalX, cabFloorY + 0.43, cabZ);
  root.add(drvCushion);

  const drvBack = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.68, 0.44), M_SEAT_SHELL);
  drvBack.position.set(centerX + seatLocalX - 0.22, cabFloorY + 0.77, cabZ);
  drvBack.rotation.z = 0.14;
  root.add(drvBack);

  const drvHeadrest = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.2, 0.25), M_SEAT_SHELL);
  drvHeadrest.position.set(centerX + seatLocalX - 0.27, cabFloorY + 1.2, cabZ);
  root.add(drvHeadrest);

  // Dashboard + glowing blue instrument cluster (clamped strictly inside nose & below beltline)
  const dashDepth = Math.min(0.64, Math.max(0.44, localMaxX - seatLocalX - 0.74));
  const dashLocalX = localMaxX - dashDepth * 0.5 - 0.04;
  const dashW = isTram ? Math.min(1.55, cabWidth * 0.72) : Math.min(0.96, cabWidth - 0.04);
  const dashTopY = Math.min(bp.beltY - 0.05, cabFloorY + 0.6);
  const dashBaseH = Math.max(0.36, dashTopY - cabFloorY - 0.04);

  const dashBase = new THREE.Mesh(new THREE.BoxGeometry(dashDepth, dashBaseH, dashW), M_CAB_DASH);
  dashBase.position.set(centerX + dashLocalX, cabFloorY + dashBaseH * 0.5, cabZ);
  root.add(dashBase);

  const dashTop = new THREE.Mesh(
    new THREE.BoxGeometry(dashDepth + 0.06, 0.07, dashW),
    M_CAB_DASH
  );
  dashTop.position.set(centerX + dashLocalX, dashTopY, cabZ);
  dashTop.rotation.z = -0.14;
  root.add(dashTop);

  const clusterW = Math.min(0.46, dashW * 0.52);
  const clusterScreen = new THREE.Mesh(
    new THREE.BoxGeometry(0.022, 0.2, clusterW),
    E_DASH_SCREEN
  );
  clusterScreen.position.set(
    centerX + dashLocalX - dashDepth * 0.5 + 0.02,
    dashTopY + 0.04,
    cabZ
  );
  clusterScreen.rotation.z = -0.32;
  root.add(clusterScreen);

  // Steering column + wheel (buses) OR master traction lever (trams)
  if (!isTram) {
    const steerLocalX = (seatLocalX + dashLocalX) * 0.5 + 0.04;
    const steeringCol = new THREE.Group();
    steeringCol.position.set(centerX + steerLocalX, dashTopY + 0.05, cabZ);
    steeringCol.rotation.z = 0.56;

    const colShaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.044, 0.4, 8),
      M_CAB_DASH
    );
    colShaft.position.y = -0.2;
    steeringCol.add(colShaft);

    const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.022, 6, 16), M_TIRE);
    wheelRim.rotation.x = Math.PI / 2;
    steeringCol.add(wheelRim);

    const wheelHub = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.07, 0.04, 8), M_CHROME);
    steeringCol.add(wheelHub);
    root.add(steeringCol);
  } else {
    const lever = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 8), M_CHROME);
    lever.position.set(centerX + dashLocalX - dashDepth * 0.4, dashTopY + 0.14, cabZ - 0.32);
    lever.rotation.z = 0.24;
    root.add(lever);

    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.05, 0.14), M_RED_ACCENT);
    handle.position.set(centerX + dashLocalX - dashDepth * 0.44, dashTopY + 0.3, cabZ - 0.32);
    root.add(handle);
  }
}
