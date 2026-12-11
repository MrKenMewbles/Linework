import * as THREE from 'three';
import { bakeGroupToParts } from './bakeUtils';
import {
  computeBlueprintCabMeta,
  computeBlueprintLayout,
  frontRakeXAtY,
  rearRakeXAtY,
  type DoorIntervalMeta,
  type SeatBoxMeta,
  type SectionPlacement,
  type VehicleBlueprint,
} from './blueprint';
import { buildParametricInterior } from './parametricInterior';
import {
  E_ELECTRIC_GREEN,
  E_HEADLIGHT,
  E_LED_AMBER,
  E_MARKER_AMBER,
  E_TAILLIGHT,
  GLASS_SENTINEL,
  LIVERY_SENTINEL,
  M_BUMPER,
  M_CREAM_STRIPE,
  M_DARK_METAL,
  M_DARK_TRIM,
  M_INNER_WALL,
  M_PLATE,
  M_ROOF_CAP,
  addArticulationBellows,
  addRoofModule,
  addTramBogie,
  bakeSimpleSignalGroup,
  buildBusWheelUnit,
  buildUnitDoorLeafGeometries,
} from './parametricParts';
import type {
  BuilderVehicleDefinition,
  DoorLeafTemplateSpec,
  VehicleBuildContext,
  VehicleTemplate,
} from './types';

interface BottomFeature {
  xStart: number;
  xEnd: number;
  kind: 'arch' | 'door';
  axleX?: number;
  wheelR?: number;
  rArch?: number;
  aStart?: number;
  aEnd?: number;
}

interface Span1D {
  x1: number;
  x2: number;
}

function subtractSpans(base: Span1D, cuts: Span1D[], minWidth: number): Span1D[] {
  let result: Span1D[] = [base];
  for (const cut of cuts) {
    const next: Span1D[] = [];
    for (const seg of result) {
      if (cut.x2 <= seg.x1 || cut.x1 >= seg.x2) {
        next.push(seg);
      } else {
        if (cut.x1 > seg.x1) next.push({ x1: seg.x1, x2: cut.x1 });
        if (cut.x2 < seg.x2) next.push({ x1: cut.x2, x2: seg.x2 });
      }
    }
    result = next;
  }
  return result.filter((s) => s.x2 - s.x1 >= minWidth);
}

/**
 * Builds the 2D `THREE.Shape` side-wall profile for a section:
 * - Automatically cuts wheel arches (`bus_wheels`) and full-height door openings (`isRightSide`)
 * - Automatically punches window cutouts (`shape.holes`) in free spans between doors and ends
 */
function buildSectionSideWallProfile(
  bp: VehicleBlueprint,
  placement: SectionPlacement,
  isRightSide: boolean
): {
  shape: THREE.Shape;
  rightWindowBays: Span1D[];
  leftWindowSpan: { startX: number; endBotX: number; endTopX: number; startTopX: number };
} {
  const { section, halfLen, isFront, isRear } = placement;
  const topY = bp.height - 0.09;
  const frontTopX = isFront ? frontRakeXAtY(bp, halfLen, topY) : halfLen;
  const rearTopX = isRear ? rearRakeXAtY(bp, halfLen, topY) : -halfLen;
  const isTram = bp.runningGear === 'tram_bogies';

  const features: BottomFeature[] = [];
  if (!isTram) {
    for (const axle of section.axles) {
      const wheelR = axle.wheelRadius ?? 0.5;
      const rArch = wheelR + 0.11;
      const dy = wheelR - bp.baseY;
      const clampedSin = THREE.MathUtils.clamp(dy / rArch, -0.92, 0.92);
      const dxArch = Math.sqrt(Math.max(0.01, rArch * rArch - dy * dy));
      const aStart = Math.PI + Math.asin(clampedSin);
      const aEnd = -Math.asin(clampedSin);
      features.push({
        kind: 'arch',
        xStart: axle.x - dxArch,
        xEnd: axle.x + dxArch,
        axleX: axle.x,
        wheelR,
        rArch,
        aStart,
        aEnd,
      });
    }
  }
  if (isRightSide) {
    for (const door of section.doors) {
      features.push({
        kind: 'door',
        xStart: door.xMin,
        xEnd: door.xMax,
      });
    }
  }
  features.sort((a, b) => a.xStart - b.xStart);

  const shape = new THREE.Shape();
  shape.moveTo(-halfLen, bp.baseY);

  let cursorX = -halfLen;
  for (const f of features) {
    const xStart = Math.max(cursorX + 0.01, f.xStart);
    if (f.kind === 'arch') {
      shape.lineTo(xStart, bp.baseY);
      shape.absarc(f.axleX!, f.wheelR!, f.rArch!, f.aStart!, f.aEnd!, true);
      cursorX = Math.max(cursorX, f.xEnd);
    } else {
      shape.lineTo(xStart, bp.baseY);
      shape.lineTo(xStart, bp.doorTopY);
      shape.lineTo(f.xEnd, bp.doorTopY);
      shape.lineTo(f.xEnd, bp.baseY);
      cursorX = Math.max(cursorX, f.xEnd);
    }
  }

  // Front edge (rounded bottom corner + beltline + optional nose rake)
  if (isFront) {
    const cornerR = 0.08;
    if (halfLen - cornerR > cursorX) {
      shape.lineTo(halfLen - cornerR, bp.baseY);
      shape.quadraticCurveTo(halfLen, bp.baseY, halfLen, bp.baseY + cornerR);
    } else {
      shape.lineTo(halfLen, bp.baseY);
    }
    shape.lineTo(halfLen, bp.beltY);
    shape.lineTo(frontTopX, topY);
  } else {
    shape.lineTo(halfLen, bp.baseY);
    shape.lineTo(halfLen, topY);
  }

  // Top edge + rear edge (optional rear rake or rounded rear upper corner)
  if (isRear) {
    if ((bp.rearRake ?? 0) > 0.02) {
      shape.lineTo(rearTopX, topY);
      shape.lineTo(-halfLen, bp.beltY);
    } else {
      shape.lineTo(-halfLen + 0.08, topY);
      shape.quadraticCurveTo(-halfLen, topY, -halfLen, topY - 0.08);
    }
  } else {
    shape.lineTo(-halfLen, topY);
  }
  shape.closePath();

  const addRectHole = (x1: number, y1: number, x2: number, y2: number) => {
    const p = new THREE.Path();
    p.moveTo(x1, y1);
    p.lineTo(x1, y2);
    p.lineTo(x2, y2);
    p.lineTo(x2, y1);
    p.closePath();
    shape.holes.push(p);
  };

  const rearWinBotX = isRear
    ? rearRakeXAtY(bp, halfLen, bp.winBottomY) + (section.hasRearEngineShelf ? 0.4 : 0.28)
    : -halfLen + 0.16;
  const rearWinTopX = isRear
    ? rearRakeXAtY(bp, halfLen, bp.winTopY) + (section.hasRearEngineShelf ? 0.4 : 0.28)
    : -halfLen + 0.16;
  const frontWinBotX = isFront
    ? frontRakeXAtY(bp, halfLen, bp.winBottomY) - 0.16
    : halfLen - 0.16;
  const frontWinTopX = isFront
    ? frontRakeXAtY(bp, halfLen, bp.winTopY) - 0.16
    : halfLen - 0.16;

  let rightWindowBays: Span1D[] = [];
  if (isRightSide) {
    const doorCuts: Span1D[] = section.doors.map((d) => ({
      x1: d.xMin - 0.14,
      x2: d.xMax + 0.14,
    }));
    rightWindowBays = subtractSpans(
      { x1: Math.max(rearWinBotX, rearWinTopX), x2: Math.min(frontWinBotX, frontWinTopX) },
      doorCuts,
      0.45
    );
    for (const bay of rightWindowBays) {
      addRectHole(bay.x1, bp.winBottomY, bay.x2, bp.winTopY);
    }
  } else {
    const p = new THREE.Path();
    p.moveTo(rearWinBotX, bp.winBottomY);
    p.lineTo(rearWinTopX, bp.winTopY);
    p.lineTo(frontWinTopX, bp.winTopY);
    p.lineTo(frontWinBotX, bp.winBottomY);
    p.closePath();
    shape.holes.push(p);
  }

  return {
    shape,
    rightWindowBays,
    leftWindowSpan: {
      startX: rearWinBotX,
      startTopX: rearWinTopX,
      endBotX: frontWinBotX,
      endTopX: frontWinTopX,
    },
  };
}

function addSectionSideWall(
  exteriorRoot: THREE.Group,
  blinkerRoot: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement,
  isRightSide: boolean
): void {
  const { section, centerX, halfLen, isFront, isRear } = placement;
  const halfW = bp.width * 0.5;
  const outerDepth = bp.wallT * 0.7;
  const innerDepth = bp.wallT * 0.3;
  const innerHalfW = halfW - bp.wallT;
  const sideSign = isRightSide ? 1 : -1;

  const { shape, rightWindowBays, leftWindowSpan } = buildSectionSideWallProfile(
    bp,
    placement,
    isRightSide
  );

  const outerMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, { depth: outerDepth, bevelEnabled: false, curveSegments: 12 }),
    LIVERY_SENTINEL
  );
  outerMesh.position.set(centerX, 0, isRightSide ? halfW - outerDepth : -halfW);
  exteriorRoot.add(outerMesh);

  const innerMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, { depth: innerDepth, bevelEnabled: false, curveSegments: 10 }),
    M_INNER_WALL
  );
  innerMesh.position.set(centerX, 0, isRightSide ? innerHalfW : -(halfW - outerDepth));
  exteriorRoot.add(innerMesh);

  const glassZ = sideSign * (halfW - outerDepth * 0.6);
  const mullionZ = sideSign * (halfW - outerDepth * 0.48);
  const winH = bp.winTopY - bp.winBottomY;
  const winMidY = (bp.winTopY + bp.winBottomY) * 0.5;
  const transomY = bp.winBottomY + winH * 0.7;

  const addWindowBay = (x1: number, x2: number) => {
    const w = x2 - x1;
    if (w < 0.2) return;
    const midX = centerX + (x1 + x2) * 0.5;

    const glass = new THREE.Mesh(new THREE.PlaneGeometry(w, winH), GLASS_SENTINEL);
    glass.position.set(midX, winMidY, glassZ);
    if (!isRightSide) glass.rotation.y = Math.PI;
    exteriorRoot.add(glass);

    const transom = new THREE.Mesh(new THREE.BoxGeometry(w, 0.032, 0.04), M_DARK_TRIM);
    transom.position.set(midX, transomY, mullionZ);
    exteriorRoot.add(transom);

    const botSeal = new THREE.Mesh(new THREE.BoxGeometry(w, 0.045, 0.054), M_DARK_TRIM);
    botSeal.position.set(midX, bp.winBottomY - 0.012, mullionZ);
    exteriorRoot.add(botSeal);

    const topSeal = new THREE.Mesh(new THREE.BoxGeometry(w, 0.045, 0.054), M_DARK_TRIM);
    topSeal.position.set(midX, bp.winTopY + 0.012, mullionZ);
    exteriorRoot.add(topSeal);

    // Automatic vertical mullions every ~1.60m
    const paneCount = Math.max(1, Math.round(w / 1.6));
    for (let i = 1; i < paneCount; i++) {
      const mx = centerX + x1 + (i / paneCount) * w;
      const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.072, winH + 0.05, 0.046), M_DARK_TRIM);
      mullion.position.set(mx, winMidY, mullionZ);
      exteriorRoot.add(mullion);
    }
  };

  if (isRightSide) {
    for (const bay of rightWindowBays) {
      addWindowBay(bay.x1, bay.x2);
    }
    for (const door of section.doors) {
      const dMidX = centerX + (door.xMin + door.xMax) * 0.5;
      const dW = door.xMax - door.xMin;
      const header = new THREE.Mesh(new THREE.BoxGeometry(dW + 0.08, 0.06, bp.wallT), M_DARK_TRIM);
      header.position.set(dMidX, bp.doorTopY + 0.02, halfW - bp.wallT * 0.5);
      exteriorRoot.add(header);

      const doorLed = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.024, 0.022), E_MARKER_AMBER);
      doorLed.position.set(dMidX, bp.doorTopY + 0.07, halfW + 0.004);
      exteriorRoot.add(doorLed);
    }
  } else {
    const rectStart = Math.max(leftWindowSpan.startX, leftWindowSpan.startTopX);
    const rectEnd = Math.min(leftWindowSpan.endBotX, leftWindowSpan.endTopX);
    addWindowBay(rectStart, rectEnd);

    // Front sloped driver window trapezoid/triangle
    if (leftWindowSpan.endBotX - rectEnd > 0.05) {
      const fShape = new THREE.Shape();
      fShape.moveTo(rectEnd, bp.winBottomY);
      fShape.lineTo(leftWindowSpan.endBotX, bp.winBottomY);
      fShape.lineTo(leftWindowSpan.endTopX, bp.winTopY);
      fShape.lineTo(rectEnd, bp.winTopY);
      fShape.closePath();
      const fGlass = new THREE.Mesh(new THREE.ShapeGeometry(fShape), GLASS_SENTINEL);
      fGlass.position.set(centerX, 0, glassZ);
      exteriorRoot.add(fGlass);

      const drvSealW = leftWindowSpan.endBotX - rectEnd;
      const drvSeal = new THREE.Mesh(new THREE.BoxGeometry(drvSealW, 0.045, 0.054), M_DARK_TRIM);
      drvSeal.position.set(centerX + (rectEnd + leftWindowSpan.endBotX) * 0.5, bp.winBottomY - 0.012, mullionZ);
      exteriorRoot.add(drvSeal);
    }

    // Rear sloped triangle if rearRake > 0
    if (rectStart - leftWindowSpan.startX > 0.05) {
      const rShape = new THREE.Shape();
      rShape.moveTo(leftWindowSpan.startX, bp.winBottomY);
      rShape.lineTo(rectStart, bp.winBottomY);
      rShape.lineTo(rectStart, bp.winTopY);
      rShape.lineTo(leftWindowSpan.startTopX, bp.winTopY);
      rShape.closePath();
      const rGlass = new THREE.Mesh(new THREE.ShapeGeometry(rShape), GLASS_SENTINEL);
      rGlass.position.set(centerX, 0, glassZ);
      exteriorRoot.add(rGlass);
    }
  }

  // Lower rub-rail skirt segments (auto-split around wheel arches & doors)
  const skirtCuts: Span1D[] = [];
  if (bp.runningGear === 'bus_wheels') {
    for (const axle of section.axles) {
      const r = (axle.wheelRadius ?? 0.5) + 0.16;
      skirtCuts.push({ x1: axle.x - r, x2: axle.x + r });
    }
  }
  if (isRightSide) {
    for (const door of section.doors) {
      skirtCuts.push({ x1: door.xMin - 0.04, x2: door.xMax + 0.04 });
    }
  }
  const skirtZ = sideSign * (halfW + 0.004);
  const skirtSegments = subtractSpans({ x1: -halfLen + 0.06, x2: halfLen - 0.06 }, skirtCuts, 0.22);
  for (const seg of skirtSegments) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(seg.x2 - seg.x1, 0.058, 0.018), M_BUMPER);
    rail.position.set(centerX + (seg.x1 + seg.x2) * 0.5, bp.baseY + 0.05, skirtZ);
    exteriorRoot.add(rail);
  }

  // Optional classic tram cream stripe along side body (split around doors)
  if (bp.hasCreamTramStripe) {
    const stripeCuts: Span1D[] = isRightSide
      ? section.doors.map((d) => ({ x1: d.xMin - 0.04, x2: d.xMax + 0.04 }))
      : [];
    const stripeSegs = subtractSpans({ x1: -halfLen + 0.08, x2: halfLen - 0.08 }, stripeCuts, 0.25);
    const stripeY = (bp.baseY + bp.beltY) * 0.52;
    for (const seg of stripeSegs) {
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(seg.x2 - seg.x1, 0.26, 0.016),
        M_CREAM_STRIPE
      );
      stripe.position.set(centerX + (seg.x1 + seg.x2) * 0.5, stripeY, skirtZ);
      exteriorRoot.add(stripe);
    }
  }

  // Fixed side marker lamps along lower skirt
  for (const seg of skirtSegments) {
    if (seg.x2 - seg.x1 < 1.2) continue;
    const mx = centerX + (seg.x1 + seg.x2) * 0.5;
    const marker = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.03, 0.014), E_MARKER_AMBER);
    marker.position.set(mx, bp.baseY + 0.16, skirtZ);
    exteriorRoot.add(marker);
  }

  // Dynamic side turn-signal repeater (front section -> leftBlinker or rightBlinker rig)
  if (isFront) {
    const repLocalX = isRightSide ? halfLen - 0.34 : halfLen - 1.25;
    const rep = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.044, 0.022), E_MARKER_AMBER);
    rep.position.set(centerX + repLocalX, bp.baseY + 0.46, sideSign * (halfW + 0.008));
    blinkerRoot.add(rep);
  }
}

function addFrontNose(
  exteriorRoot: THREE.Group,
  chassisRoot: THREE.Group,
  leftBlinkerRoot: THREE.Group,
  rightBlinkerRoot: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement,
  ctx: VehicleBuildContext
): void {
  const { centerX, halfLen } = placement;
  const frontX = centerX + halfLen;
  const halfW = bp.width * 0.5;
  const sideWallTopY = bp.height - 0.09;
  const isTram = bp.runningGear === 'tram_bogies';

  // Bumper & lower front mask
  const bumperH = Math.min(0.28, (bp.beltY - bp.baseY) * 0.34);
  const fBumper = new THREE.Mesh(new THREE.BoxGeometry(0.14, bumperH, bp.width - 0.02), M_BUMPER);
  fBumper.position.set(frontX - 0.07, bp.baseY + bumperH * 0.5, 0);
  exteriorRoot.add(fBumper);

  const maskH = Math.max(0.3, bp.beltY - (bp.baseY + bumperH) + 0.02);
  const fMask = new THREE.Mesh(
    new THREE.BoxGeometry(0.09, maskH, bp.width - bp.wallT * 2),
    LIVERY_SENTINEL
  );
  fMask.position.set(frontX - 0.045, bp.baseY + bumperH + maskH * 0.5 - 0.01, 0);
  exteriorRoot.add(fMask);

  const fInner = new THREE.Mesh(
    new THREE.BoxGeometry(0.025, bp.beltY - bp.baseY - 0.04, bp.width - bp.wallT * 2 - 0.02),
    M_INNER_WALL
  );
  fInner.position.set(frontX - 0.1, (bp.baseY + bp.beltY) * 0.5, 0);
  exteriorRoot.add(fInner);

  const fGrille = new THREE.Mesh(
    new THREE.BoxGeometry(0.025, Math.min(0.24, maskH * 0.42), bp.width * 0.45),
    M_DARK_TRIM
  );
  fGrille.position.set(frontX - 0.005, bp.baseY + bumperH + maskH * 0.45, 0);
  exteriorRoot.add(fGrille);

  if (!isTram) {
    const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
    fPlate.position.set(frontX + 0.006, bp.baseY + bumperH * 0.62, 0);
    exteriorRoot.add(fPlate);
  } else {
    // Tram front coupler housing
    const coupler = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.34), M_DARK_METAL);
    coupler.position.set(frontX + 0.06, bp.baseY + 0.14, 0);
    exteriorRoot.add(coupler);
  }

  if (bp.isElectricAccent) {
    const ecoLine = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.036, bp.width * 0.68),
      E_ELECTRIC_GREEN
    );
    ecoLine.position.set(frontX + 0.006, bp.beltY - 0.04, 0);
    exteriorRoot.add(ecoLine);
  }

  // Sloped windshield, A-pillars, destination LED header & wipers
  const rakeAngle = Math.atan2(bp.noseRake, bp.height - bp.beltY);
  const slopeLen = Math.hypot(bp.noseRake, bp.height - bp.beltY);
  const pilMidX = centerX + (frontRakeXAtY(bp, halfLen, bp.beltY) + frontRakeXAtY(bp, halfLen, sideWallTopY)) * 0.5;
  const pilMidY = (bp.beltY + sideWallTopY) * 0.5;

  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.085, slopeLen - 0.12, 0.085),
      M_DARK_TRIM
    );
    pillar.position.set(pilMidX, pilMidY, side * (halfW - 0.095));
    pillar.rotation.z = rakeAngle;
    exteriorRoot.add(pillar);
  }

  const wsBotY = bp.winBottomY - 0.01;
  const wsTopY = bp.winTopY;
  const wsBotX = centerX + frontRakeXAtY(bp, halfLen, wsBotY);
  const wsTopX = centerX + frontRakeXAtY(bp, halfLen, wsTopY);
  const wsLen = Math.hypot(wsBotX - wsTopX, wsTopY - wsBotY);

  const windshield = new THREE.Mesh(
    new THREE.PlaneGeometry(bp.width - 0.21, wsLen),
    GLASS_SENTINEL
  );
  windshield.position.set((wsBotX + wsTopX) * 0.5 - 0.02, (wsBotY + wsTopY) * 0.5, 0);
  windshield.rotation.order = 'YXZ';
  windshield.rotation.y = Math.PI / 2;
  windshield.rotation.x = -rakeAngle;
  exteriorRoot.add(windshield);

  const hdrBotY = wsTopY;
  const hdrTopY = sideWallTopY;
  const hdrBotX = centerX + frontRakeXAtY(bp, halfLen, hdrBotY);
  const hdrTopX = centerX + frontRakeXAtY(bp, halfLen, hdrTopY);
  const hdrLen = Math.hypot(hdrBotX - hdrTopX, hdrTopY - hdrBotY);
  const hdrMidX = (hdrBotX + hdrTopX) * 0.5 - 0.03;
  const hdrMidY = (hdrBotY + hdrTopY) * 0.5;

  const hdrBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, hdrLen + 0.02, bp.width - 0.17),
    M_DARK_TRIM
  );
  hdrBox.position.set(hdrMidX - 0.04, hdrMidY, 0);
  hdrBox.rotation.z = rakeAngle;
  exteriorRoot.add(hdrBox);

  const ledRouteSign = new THREE.Mesh(
    new THREE.BoxGeometry(0.03, Math.min(0.25, hdrLen * 0.72), bp.width * 0.66),
    E_LED_AMBER
  );
  ledRouteSign.position.set(hdrMidX + 0.02, hdrMidY, 0);
  ledRouteSign.rotation.z = rakeAngle;
  exteriorRoot.add(ledRouteSign);

  // Dual windshield wipers
  for (const [wz, idx] of [
    [-bp.width * 0.18, 0],
    [bp.width * 0.18, 1],
  ] as const) {
    const wiperPivot = new THREE.Group();
    wiperPivot.position.set(wsBotX + 0.01, wsBotY, wz);
    wiperPivot.rotation.z = rakeAngle;

    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.58, 0.02), M_DARK_METAL);
    arm.position.set(0.02, 0.28, idx === 0 ? 0.13 : -0.13);
    arm.rotation.x = idx === 0 ? -0.45 : 0.45;
    wiperPivot.add(arm);

    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.52, 0.026), M_BUMPER);
    blade.position.set(0.015, 0.52, idx === 0 ? 0.3 : -0.3);
    blade.rotation.x = idx === 0 ? -0.25 : 0.25;
    wiperPivot.add(blade);
    exteriorRoot.add(wiperPivot);
  }

  // Headlights, fog lamps & dynamic front turn signals
  const hlY = bp.baseY + bumperH + maskH * 0.16;
  const hlZ = bp.width * 0.36;
  for (const side of [-1, 1]) {
    const hz = side * hlZ;
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.15, 0.34), M_DARK_TRIM);
    housing.position.set(frontX - 0.01, hlY, hz);
    exteriorRoot.add(housing);

    const mainBeam = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.1, 0.21), E_HEADLIGHT);
    mainBeam.position.set(frontX + 0.002, hlY, hz - side * 0.045);
    exteriorRoot.add(mainBeam);

    // Dynamic front blinker placed in leftBlinkerRoot (side < 0) or rightBlinkerRoot (side > 0)
    const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 0.095), E_MARKER_AMBER);
    blinker.position.set(frontX + 0.006, hlY, hz + side * 0.115);
    (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);

    const fogLamp = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.03, 10), E_HEADLIGHT);
    fogLamp.rotation.z = Math.PI / 2;
    fogLamp.position.set(frontX - 0.005, bp.baseY + bumperH * 0.5, hz * 0.96);
    exteriorRoot.add(fogLamp);
  }

  // Side exterior mirrors (full bus mirrors or compact tram mirrors)
  const mirrorY = bp.winBottomY + (bp.winTopY - bp.winBottomY) * 0.66;
  const mirrorX = centerX + frontRakeXAtY(bp, halfLen, mirrorY) + 0.16;
  const armReach = isTram ? 0.22 : 0.32;
  for (const side of [-1, 1]) {
    const mirrorGroup = new THREE.Group();
    mirrorGroup.position.set(mirrorX, mirrorY, side * (halfW - 0.03));

    const arm1 = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.014, armReach, 6),
      M_DARK_METAL
    );
    arm1.rotation.x = Math.PI / 2;
    arm1.rotation.z = -0.32;
    arm1.position.set(0.07, 0.09, side * (armReach * 0.45));
    mirrorGroup.add(arm1);

    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.095, isTram ? 0.24 : 0.34, 0.16),
      M_BUMPER
    );
    head.position.set(0.16, -0.02, side * (armReach * 0.78));
    head.rotation.y = side * -0.18;
    mirrorGroup.add(head);
    exteriorRoot.add(mirrorGroup);
  }

  // Front roof clearance lights
  const roofFrontX = centerX + frontRakeXAtY(bp, halfLen, bp.height);
  for (const side of [-1, 1]) {
    const fClr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.08), E_HEADLIGHT);
    fClr.position.set(roofFrontX + 0.01, bp.height - 0.02, side * (halfW - 0.18));
    exteriorRoot.add(fClr);
  }

  // Headlight beam sits on the road plane inside chassisRoot (never dips below asphalt on pitch!)
  const beam = new THREE.Mesh(ctx.pool.beamGeo, ctx.materials.busHeadlightBeam);
  beam.position.set(frontX + 3.8, 0.14, 0);
  beam.renderOrder = 6;
  chassisRoot.add(beam);
}

function addRearWall(
  exteriorRoot: THREE.Group,
  leftBlinkerRoot: THREE.Group,
  rightBlinkerRoot: THREE.Group,
  brakeLightsRoot: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement
): void {
  const { centerX, halfLen, section } = placement;
  const rearX = centerX - halfLen;
  const halfW = bp.width * 0.5;
  const sideWallTopY = bp.height - 0.09;
  const isTram = bp.runningGear === 'tram_bogies';
  const rearRake = bp.rearRake ?? 0;

  // Rear bumper & lower rear deck
  const bumperH = Math.min(0.27, (bp.beltY - bp.baseY) * 0.33);
  const rBumper = new THREE.Mesh(new THREE.BoxGeometry(0.12, bumperH, bp.width - 0.02), M_BUMPER);
  rBumper.position.set(rearX + 0.06, bp.baseY + bumperH * 0.5, 0);
  exteriorRoot.add(rBumper);

  const lowerPanelTopY = bp.winBottomY + 0.1;
  const lowerH = Math.max(0.35, lowerPanelTopY - (bp.baseY + bumperH));
  const rLower = new THREE.Mesh(
    new THREE.BoxGeometry(0.075, lowerH, bp.width - bp.wallT * 2),
    LIVERY_SENTINEL
  );
  rLower.position.set(rearX + 0.038, bp.baseY + bumperH + lowerH * 0.5, 0);
  exteriorRoot.add(rLower);

  const rInner = new THREE.Mesh(
    new THREE.BoxGeometry(0.025, lowerH - 0.04, bp.width - bp.wallT * 2 - 0.02),
    M_INNER_WALL
  );
  rInner.position.set(rearX + 0.088, bp.baseY + bumperH + lowerH * 0.5, 0);
  exteriorRoot.add(rInner);

  if (section.hasRearEngineShelf) {
    for (const gz of [-0.66, 0, 0.66]) {
      const grill = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.28, 0.44), M_DARK_TRIM);
      grill.position.set(rearX + 0.005, bp.baseY + bumperH + lowerH * 0.45, gz);
      exteriorRoot.add(grill);
    }
  }

  // Rear upper pillars, header & rear window (handles optional rearRake smoothly)
  const rWinBotY = lowerPanelTopY;
  const rWinTopY = Math.min(bp.winTopY - 0.08, sideWallTopY - 0.34);
  const rWinH = Math.max(0.5, rWinTopY - rWinBotY);
  const rWinW = bp.width - 0.62;
  const rearAngle = rearRake > 0.02 ? Math.atan2(rearRake, bp.height - bp.beltY) : 0;

  const rWinBotX = centerX + rearRakeXAtY(bp, halfLen, rWinBotY);
  const rWinTopX = centerX + rearRakeXAtY(bp, halfLen, rWinTopY);
  const rWinSlopeLen = Math.hypot(rWinTopX - rWinBotX, rWinH);

  const rWin = new THREE.Mesh(new THREE.PlaneGeometry(rWinW, rWinSlopeLen), GLASS_SENTINEL);
  rWin.position.set((rWinBotX + rWinTopX) * 0.5 + 0.035, (rWinBotY + rWinTopY) * 0.5, 0);
  rWin.rotation.order = 'YXZ';
  rWin.rotation.y = -Math.PI / 2;
  rWin.rotation.x = -rearAngle;
  exteriorRoot.add(rWin);

  const upperSpanH = sideWallTopY - rWinBotY;
  const upperBotX = centerX + rearRakeXAtY(bp, halfLen, rWinBotY);
  const upperTopX = centerX + rearRakeXAtY(bp, halfLen, sideWallTopY);
  const upperSlopeLen = Math.hypot(upperTopX - upperBotX, upperSpanH);
  const colW = (bp.width - bp.wallT * 2 - rWinW) * 0.5 + 0.02;

  for (const side of [-1, 1]) {
    const col = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, upperSlopeLen, colW),
      LIVERY_SENTINEL
    );
    col.position.set(
      (upperBotX + upperTopX) * 0.5 + 0.038,
      (rWinBotY + sideWallTopY) * 0.5,
      side * (halfW - bp.wallT - colW * 0.5)
    );
    col.rotation.z = -rearAngle;
    exteriorRoot.add(col);
  }

  const hdrH = sideWallTopY - rWinTopY;
  const hdrBotX = rWinTopX;
  const hdrTopX = upperTopX;
  const hdrSlopeLen = Math.hypot(hdrTopX - hdrBotX, hdrH);
  const rHeader = new THREE.Mesh(
    new THREE.BoxGeometry(0.075, hdrSlopeLen + 0.02, rWinW + 0.04),
    LIVERY_SENTINEL
  );
  rHeader.position.set((hdrBotX + hdrTopX) * 0.5 + 0.038, (rWinTopY + sideWallTopY) * 0.5, 0);
  rHeader.rotation.z = -rearAngle;
  exteriorRoot.add(rHeader);

  // Constant position taillight bar & roof clearance lights
  const tailBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.024, 0.04, bp.width * 0.8),
    E_TAILLIGHT
  );
  tailBar.position.set(rearX - 0.002, lowerPanelTopY - 0.04, 0);
  exteriorRoot.add(tailBar);

  const roofRearX = centerX + rearRakeXAtY(bp, halfLen, bp.height);
  for (const side of [-1, 1]) {
    const rClr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.08), E_TAILLIGHT);
    rClr.position.set(roofRearX - 0.005, bp.height - 0.02, side * (halfW - 0.18));
    exteriorRoot.add(rClr);
  }

  // Dynamic top 3rd brake light -> brakeLightsRoot
  const topBrakeX = centerX + rearRakeXAtY(bp, halfLen, sideWallTopY - 0.12);
  const topBrake = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.62), E_TAILLIGHT);
  topBrake.position.set(topBrakeX - 0.008, sideWallTopY - 0.12, 0);
  topBrake.rotation.z = -rearAngle;
  brakeLightsRoot.add(topBrake);

  // Rear left/right clusters: dark housing (exterior) + dynamic brake + dynamic blinkers
  const clusterY = bp.baseY + bumperH + lowerH * 0.42;
  const clusterZ = halfW - 0.16;
  for (const side of [-1, 1]) {
    const tz = side * clusterZ;
    const cluster = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.44, 0.14), M_DARK_TRIM);
    cluster.position.set(rearX + 0.004, clusterY, tz);
    exteriorRoot.add(cluster);

    // Dim baseline tail lamp in static exterior
    const tailPos = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.1, 0.095), E_TAILLIGHT);
    tailPos.position.set(rearX - 0.002, clusterY + 0.14, tz);
    exteriorRoot.add(tailPos);

    // Dynamic bright brake lamp -> brakeLightsRoot
    const brake = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.24, 0.11), E_TAILLIGHT);
    brake.position.set(rearX - 0.008, clusterY + 0.06, tz);
    brakeLightsRoot.add(brake);

    // Dynamic rear blinker -> leftBlinkerRoot (side < 0) or rightBlinkerRoot (side > 0)
    const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.13, 0.11), E_MARKER_AMBER);
    blinker.position.set(rearX - 0.008, clusterY - 0.13, tz);
    (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
  }

  if (!isTram) {
    const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
    rPlate.position.set(rearX - 0.006, bp.baseY + bumperH * 0.6, 0);
    exteriorRoot.add(rPlate);
  }
}

function addSectionRoofAndUnderbody(
  exteriorRoot: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement
): void {
  const { section, centerX, halfLen, isFront, isRear } = placement;
  const halfW = bp.width * 0.5;
  const sideWallTopY = bp.height - 0.09;

  const frontBotX = isFront ? frontRakeXAtY(bp, halfLen, sideWallTopY) : halfLen;
  const frontTopX = isFront ? frontRakeXAtY(bp, halfLen, bp.height) : halfLen;
  const rearBotX = isRear ? rearRakeXAtY(bp, halfLen, sideWallTopY) : -halfLen;
  const rearTopX = isRear ? rearRakeXAtY(bp, halfLen, bp.height) : -halfLen;

  const roofShape = new THREE.Shape();
  roofShape.moveTo(rearBotX, sideWallTopY);
  roofShape.lineTo(frontBotX, sideWallTopY);
  roofShape.lineTo(frontTopX, bp.height);
  if (isRear && (bp.rearRake ?? 0) <= 0.02) {
    roofShape.lineTo(-halfLen + 0.08, bp.height);
    roofShape.quadraticCurveTo(-halfLen, bp.height, -halfLen, sideWallTopY);
  } else {
    roofShape.lineTo(rearTopX, bp.height);
  }
  roofShape.closePath();

  const roofSlab = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roofShape, { depth: bp.width, bevelEnabled: false }),
    LIVERY_SENTINEL
  );
  roofSlab.position.set(centerX, 0, -halfW);
  exteriorRoot.add(roofSlab);

  const capStartX = rearTopX + 0.16;
  const capEndX = frontTopX - 0.16;
  const capLen = Math.max(0.6, capEndX - capStartX);
  const whiteRoofCap = new THREE.Mesh(
    new THREE.BoxGeometry(capLen, 0.024, bp.width - 0.34),
    M_ROOF_CAP
  );
  whiteRoofCap.position.set(centerX + (capStartX + capEndX) * 0.5, bp.height + 0.012, 0);
  exteriorRoot.add(whiteRoofCap);

  // Underbody chassis pan (stays at baseY >= 0.20 inside sprungGroup)
  const pan = new THREE.Mesh(
    new THREE.BoxGeometry(section.length - 0.12, 0.025, bp.width - 0.12),
    M_BUMPER
  );
  pan.position.set(centerX, bp.baseY + 0.012, 0);
  exteriorRoot.add(pan);

  // Dark inner wheel well liners (bus_wheels only, strictly >= baseY)
  if (bp.runningGear === 'bus_wheels') {
    const innerHalfW = halfW - bp.wallT;
    for (const axle of section.axles) {
      const wheelR = axle.wheelRadius ?? 0.5;
      const wellLen = wheelR * 2 + 0.24;
      const wellTopY = wheelR + 0.55;
      const wellH = Math.max(0.2, wellTopY - bp.baseY);
      const depthZ = axle.dualRear ? 0.6 : 0.54;
      for (const side of [-1, 1]) {
        const wellBack = new THREE.Mesh(new THREE.BoxGeometry(wellLen, wellH, 0.03), M_BUMPER);
        wellBack.position.set(
          centerX + axle.x,
          bp.baseY + wellH * 0.5,
          side * (innerHalfW - depthZ)
        );
        exteriorRoot.add(wellBack);

        const wellTop = new THREE.Mesh(new THREE.BoxGeometry(wellLen, 0.03, depthZ), M_BUMPER);
        wellTop.position.set(
          centerX + axle.x,
          wellTopY,
          side * (innerHalfW - depthZ * 0.5)
        );
        exteriorRoot.add(wellTop);
      }
    }
  }

  // Roof modules (HVAC, batteries, trolley poles, pantograph, hatches)
  for (const mod of section.roofModules) {
    addRoofModule(exteriorRoot, mod, centerX + mod.x, bp);
  }
}

export interface ParametricBuildMetadata {
  seatBoxes: SeatBoxMeta[];
  doors: DoorIntervalMeta[];
  cabBounds: ReturnType<typeof computeBlueprintCabMeta>['bounds'];
  cabinCamera: [number, number, number];
}

/**
 * Full parametric template builder: generates chassis (unsprung running gear), static exterior,
 * LOD-culled algorithmic interior, animated door leaf rig, and independent signal light rigs
 * from a single compact `VehicleBlueprint`.
 */
export function buildParametricVehicleTemplate(
  bp: VehicleBlueprint,
  ctx: VehicleBuildContext
): { template: VehicleTemplate; meta: ParametricBuildMetadata } {
  const layout = computeBlueprintLayout(bp);
  const cabMeta = computeBlueprintCabMeta(bp);

  const chassisRoot = new THREE.Group();
  const exteriorRoot = new THREE.Group();
  const interiorRoot = new THREE.Group();
  const leftBlinkerRoot = new THREE.Group();
  const rightBlinkerRoot = new THREE.Group();
  const brakeLightsRoot = new THREE.Group();

  const doorLeaves: DoorLeafTemplateSpec[] = [];
  const doorMetas: DoorIntervalMeta[] = [];
  const halfW = bp.width * 0.5;
  const closedDoorZ = halfW - bp.wallT * 0.52;

  for (const placement of layout.sections) {
    const { section, centerX, isFront, isRear } = placement;

    // 1. Hollow side walls (auto arches, auto doors, auto windows & mullions)
    addSectionSideWall(exteriorRoot, rightBlinkerRoot, bp, placement, true);
    addSectionSideWall(exteriorRoot, leftBlinkerRoot, bp, placement, false);

    // 2. Roof shell, underbody pan, wheel wells & roof modules
    addSectionRoofAndUnderbody(exteriorRoot, bp, placement);

    // 3. Front nose & rear wall
    if (isFront) {
      addFrontNose(
        exteriorRoot,
        chassisRoot,
        leftBlinkerRoot,
        rightBlinkerRoot,
        bp,
        placement,
        ctx
      );
    }
    if (isRear) {
      addRearWall(
        exteriorRoot,
        leftBlinkerRoot,
        rightBlinkerRoot,
        brakeLightsRoot,
        bp,
        placement
      );
    }

    // 4. Unsprung running gear (wheels or tram bogies touching Y = 0)
    if (bp.runningGear === 'bus_wheels') {
      const halfTrackZ = bp.width * 0.48;
      for (const axle of section.axles) {
        const wheelR = axle.wheelRadius ?? 0.5;
        const wx = centerX + axle.x;
        if (axle.dualRear) {
          const outerZ = halfTrackZ - 0.115;
          const innerZ = outerZ - 0.27;
          for (const side of [-1, 1]) {
            const wOuter = buildBusWheelUnit(wheelR, 0.22);
            wOuter.position.set(wx, wheelR, side * outerZ);
            chassisRoot.add(wOuter);

            const wInner = buildBusWheelUnit(wheelR, 0.22);
            wInner.position.set(wx, wheelR, side * innerZ);
            chassisRoot.add(wInner);
          }
        } else {
          const wheelZ = halfTrackZ - 0.13;
          for (const side of [-1, 1]) {
            const w = buildBusWheelUnit(wheelR, 0.25);
            w.position.set(wx, wheelR, side * wheelZ);
            chassisRoot.add(w);
          }
        }
      }
    } else {
      for (const axle of section.axles) {
        addTramBogie(chassisRoot, centerX + axle.x, axle.wheelRadius ?? 0.34, bp.baseY);
      }
    }

    // 5. Door leaf rig specs (+Z right side)
    for (let dIdx = 0; dIdx < section.doors.length; dIdx++) {
      const door = section.doors[dIdx];
      const wMin = centerX + door.xMin;
      const wMax = centerX + door.xMax;
      const doorW = wMax - wMin;
      doorMetas.push({
        xMin: wMin,
        xMax: wMax,
        leaves: door.leaves,
        style: door.style,
      });

      const globalDoorIdx = doorMetas.length - 1;
      if (door.leaves === 2) {
        const leafW = (doorW - 0.04) * 0.5;
        // Rear leaf opens backward (-X), front leaf opens forward (+X)
        doorLeaves.push({
          doorIndex: globalDoorIdx,
          closedX: wMin + 0.015 + leafW * 0.5,
          closedZ: closedDoorZ,
          leafW,
          openDir: -1,
          style: door.style,
        });
        doorLeaves.push({
          doorIndex: globalDoorIdx,
          closedX: wMax - 0.015 - leafW * 0.5,
          closedZ: closedDoorZ,
          leafW,
          openDir: 1,
          style: door.style,
        });
      } else {
        const leafW = doorW - 0.03;
        doorLeaves.push({
          doorIndex: globalDoorIdx,
          closedX: (wMin + wMax) * 0.5,
          closedZ: closedDoorZ,
          leafW,
          openDir: -1,
          style: door.style,
        });
      }
    }
  }

  // 6. Articulation bellows joints (multi-section models)
  for (const b of layout.bellows) {
    addArticulationBellows(exteriorRoot, b.centerX, b.length, bp);
  }

  // 7. Contact shadow in chassisRoot (stays flat on road at y = 0.06)
  const shadow = new THREE.Mesh(ctx.pool.shadowGeo, ctx.materials.contactShadow);
  shadow.scale.set(layout.totalLength + 2.2, 1, bp.width + 1.45);
  shadow.position.y = 0.06;
  chassisRoot.add(shadow);

  // 8. Algorithmic passenger & driver interior
  const { seatBoxes } = buildParametricInterior(interiorRoot, bp, layout);

  // 9. Bake all static & dynamic template parts with minimal draw calls
  const chassisParts = bakeGroupToParts(chassisRoot, ctx.materials, ctx.pool);
  const exteriorParts = bakeGroupToParts(exteriorRoot, ctx.materials, ctx.pool);
  const interiorParts = bakeGroupToParts(interiorRoot, ctx.materials, ctx.pool);
  const doorLeafGeos = doorLeaves.length > 0 ? buildUnitDoorLeafGeometries(bp) : undefined;

  const template: VehicleTemplate = {
    chassisParts,
    exteriorParts,
    interiorParts,
    doorLeaves,
    doorLeafGeos,
    lightsRig: {
      leftBlinkerGeo: bakeSimpleSignalGroup(leftBlinkerRoot),
      rightBlinkerGeo: bakeSimpleSignalGroup(rightBlinkerRoot),
      brakeLightsGeo: bakeSimpleSignalGroup(brakeLightsRoot),
    },
  };

  return {
    template,
    meta: {
      seatBoxes,
      doors: doorMetas,
      cabBounds: cabMeta.bounds,
      cabinCamera: cabMeta.cabinCamera,
    },
  };
}

/**
 * Wraps a `VehicleBlueprint` into a standard `BuilderVehicleDefinition` compatible with
 * `VEHICLE_REGISTRY` and `BusGeometryPool`.
 */
export function createParametricVehicleDefinition(bp: VehicleBlueprint): BuilderVehicleDefinition {
  const { cabinCamera } = computeBlueprintCabMeta(bp);
  return {
    id: bp.id,
    source: 'builder',
    blueprint: bp,
    interiorLodDistance: 130,
    cabinCamera: { position: cabinCamera },
    buildTemplate: (ctx) => buildParametricVehicleTemplate(bp, ctx).template,
    buildExterior: () => {
      // Handled via `buildTemplate` (split into chassis, exterior, doors, lights)
    },
  };
}
