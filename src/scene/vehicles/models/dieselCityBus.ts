import * as THREE from 'three';
import {
  GLASS_SENTINEL,
  LIVERY_SENTINEL,
  makeEmissiveTag,
  makeOpaqueTag,
} from '../bakeUtils';
import type { BuilderVehicleDefinition, VehicleBuildContext } from '../types';

/**
 * 1:1 Scale 12m Low-Floor City Bus (12.0 x 2.55 x 3.17 m) ported from `bus.html`.
 * Exterior and Interior are built into separate roots so the interior is completely
 * culled at far camera distances (0 interior draw calls) and exterior glass switches
 * from translucent (close) to opaque dark automotive glass (far).
 */
const BUS_SPEC = {
  length: 12.0,
  halfLen: 6.0,
  width: 2.55,
  halfW: 1.275,
  wallT: 0.068,
  innerHalfW: 1.207,
  baseY: 0.45,
  topY: 3.17,
  sideWallTopY: 3.08,
  ceilingY: 3.04,
  floorY: 0.48,
  podiumY: 0.88,
  cabFloorY: 0.58,
  noseRake: 0.78,
  beltY: 1.35,
  winBottomY: 1.38,
  winTopY: 2.74,
  doorTopY: 2.65,
  frontAxleX: 3.55,
  rearAxleX: -3.55,
  wheelRadius: 0.5,
  halfTrackZ: 2.55 * 0.48,
} as const;

function rakeXAtY(y: number): number {
  if (y <= BUS_SPEC.beltY) return BUS_SPEC.halfLen;
  const t = (y - BUS_SPEC.beltY) / (BUS_SPEC.topY - BUS_SPEC.beltY);
  return BUS_SPEC.halfLen - t * BUS_SPEC.noseRake;
}

// Reusable vertex-color tag materials (baked into merged BufferGeometries once per pool)
const M_BUMPER = makeOpaqueTag(0x1b212c);
const M_DARK_TRIM = makeOpaqueTag(0x111827);
const M_DARK_METAL = makeOpaqueTag(0x27303f);
const M_CHROME = makeOpaqueTag(0xcbd5e1);
const M_ROOF_CAP = makeOpaqueTag(0xe2e8f0);
const M_HVAC = makeOpaqueTag(0xd8e0ea);
const M_INNER_WALL = makeOpaqueTag(0xdce3ec);
const M_TIRE = makeOpaqueTag(0x15181e);
const M_RIM = makeOpaqueTag(0x94a3b8);
const M_DOOR_FRAME = makeOpaqueTag(0x334155);
const M_FLOOR = makeOpaqueTag(0x272d36);
const M_WHEELHOUSE = makeOpaqueTag(0x334155);
const M_CAB_DASH = makeOpaqueTag(0x1e2532);
const M_SEAT_SHELL = makeOpaqueTag(0x334155);
const M_SEAT_FABRIC = makeOpaqueTag(0x2563eb);
const M_YELLOW_POLE = makeOpaqueTag(0xfacc15);
const M_RED_ACCENT = makeOpaqueTag(0xdc2626);
const M_PLATE = makeOpaqueTag(0xf1f5f9);
const M_WC_BLUE = makeOpaqueTag(0x1d4ed8);

const E_HEADLIGHT = makeEmissiveTag(0xfef9c3);
const E_TAILLIGHT = makeEmissiveTag(0xff5252);
const E_BLINKER = makeEmissiveTag(0xf59e0b);
const E_LED_AMBER = makeEmissiveTag(0xfbbf24);
const E_DASH_SCREEN = makeEmissiveTag(0x38bdf8);
const E_CEILING_STRIP = makeEmissiveTag(0xfef3c7);
const E_VALIDATOR = makeEmissiveTag(0x34d399);

function buildSideWallProfile(isRightSide: boolean): THREE.Shape {
  const shape = new THREE.Shape();
  const rArch = 0.61;
  const dxArch = Math.sqrt(rArch * rArch - 0.05 * 0.05);
  const aStart = Math.PI + Math.asin(0.05 / rArch);
  const aEnd = -Math.asin(0.05 / rArch);
  const topY = BUS_SPEC.sideWallTopY;
  const topRakeX = rakeXAtY(topY);

  shape.moveTo(-6.0, BUS_SPEC.baseY);
  shape.lineTo(-3.55 - dxArch, BUS_SPEC.baseY);
  shape.absarc(-3.55, 0.5, rArch, aStart, aEnd, true);

  if (isRightSide) {
    shape.lineTo(-0.6, BUS_SPEC.baseY);
    shape.lineTo(-0.6, BUS_SPEC.doorTopY);
    shape.lineTo(0.7, BUS_SPEC.doorTopY);
    shape.lineTo(0.7, BUS_SPEC.baseY);
  }

  shape.lineTo(3.55 - dxArch, BUS_SPEC.baseY);
  shape.absarc(3.55, 0.5, rArch, aStart, aEnd, true);

  if (isRightSide) {
    shape.lineTo(4.25, BUS_SPEC.baseY);
    shape.lineTo(4.25, BUS_SPEC.doorTopY);
    shape.lineTo(5.32, BUS_SPEC.doorTopY);
    shape.lineTo(5.32, BUS_SPEC.baseY);
  }

  shape.lineTo(5.92, BUS_SPEC.baseY);
  shape.quadraticCurveTo(6.0, BUS_SPEC.baseY, 6.0, 0.54);
  shape.lineTo(6.0, BUS_SPEC.beltY);
  shape.lineTo(topRakeX, topY);
  shape.lineTo(-5.92, topY);
  shape.quadraticCurveTo(-6.0, topY, -6.0, topY - 0.08);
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

  if (isRightSide) {
    addRectHole(0.84, BUS_SPEC.winBottomY, 4.11, BUS_SPEC.winTopY);
    addRectHole(-5.6, BUS_SPEC.winBottomY, -0.74, BUS_SPEC.winTopY);
  } else {
    const frontBotX = rakeXAtY(BUS_SPEC.winBottomY) - 0.16;
    const frontTopX = rakeXAtY(BUS_SPEC.winTopY) - 0.16;
    const p = new THREE.Path();
    p.moveTo(-5.6, BUS_SPEC.winBottomY);
    p.lineTo(-5.6, BUS_SPEC.winTopY);
    p.lineTo(frontTopX, BUS_SPEC.winTopY);
    p.lineTo(frontBotX, BUS_SPEC.winBottomY);
    p.closePath();
    shape.holes.push(p);
  }

  return shape;
}

function addSideWall(parent: THREE.Group, isRightSide: boolean): void {
  const shape = buildSideWallProfile(isRightSide);
  const outerDepth = 0.048;
  const innerDepth = 0.02;

  const outerMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, { depth: outerDepth, bevelEnabled: false, curveSegments: 12 }),
    LIVERY_SENTINEL
  );
  outerMesh.position.z = isRightSide ? BUS_SPEC.halfW - outerDepth : -BUS_SPEC.halfW;
  parent.add(outerMesh);

  const innerMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, { depth: innerDepth, bevelEnabled: false, curveSegments: 10 }),
    M_INNER_WALL
  );
  innerMesh.position.z = isRightSide ? BUS_SPEC.innerHalfW : -(BUS_SPEC.halfW - outerDepth);
  parent.add(innerMesh);

  const glassZ = isRightSide ? 1.246 : -1.246;
  const mullionZ = isRightSide ? 1.252 : -1.252;
  const winH = BUS_SPEC.winTopY - BUS_SPEC.winBottomY;
  const winMidY = (BUS_SPEC.winTopY + BUS_SPEC.winBottomY) / 2;

  const addWindowBay = (xStart: number, xEnd: number) => {
    const w = xEnd - xStart;
    const g = new THREE.Mesh(new THREE.PlaneGeometry(w, winH), GLASS_SENTINEL);
    g.position.set((xStart + xEnd) / 2, winMidY, glassZ);
    if (!isRightSide) g.rotation.y = Math.PI;
    parent.add(g);

    const transom = new THREE.Mesh(new THREE.BoxGeometry(w, 0.032, 0.04), M_DARK_TRIM);
    transom.position.set((xStart + xEnd) / 2, 2.34, mullionZ);
    parent.add(transom);

    const botSeal = new THREE.Mesh(new THREE.BoxGeometry(w, 0.045, 0.056), M_DARK_TRIM);
    botSeal.position.set((xStart + xEnd) / 2, BUS_SPEC.winBottomY - 0.012, mullionZ);
    parent.add(botSeal);

    const topSeal = new THREE.Mesh(new THREE.BoxGeometry(w, 0.045, 0.056), M_DARK_TRIM);
    topSeal.position.set((xStart + xEnd) / 2, BUS_SPEC.winTopY + 0.012, mullionZ);
    parent.add(topSeal);
  };

  const addMullion = (xPos: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.075, winH + 0.06, 0.046), M_DARK_TRIM);
    m.position.set(xPos, winMidY, mullionZ);
    parent.add(m);
  };

  if (isRightSide) {
    addWindowBay(0.84, 4.11);
    addWindowBay(-5.6, -0.74);
    for (const mx of [2.48, -2.36, -3.98]) addMullion(mx);

    for (const [dx1, dx2] of [
      [4.25, 5.32],
      [-0.6, 0.7],
    ]) {
      const header = new THREE.Mesh(
        new THREE.BoxGeometry(dx2 - dx1 + 0.08, 0.06, 0.068),
        M_DARK_TRIM
      );
      header.position.set((dx1 + dx2) / 2, BUS_SPEC.doorTopY + 0.02, 1.241);
      parent.add(header);
    }
  } else {
    addWindowBay(-5.6, 5.24);
    for (const mx of [3.92, 2.35, 0.8, -0.85, -2.45, -4.05]) addMullion(mx);

    const fBot = rakeXAtY(BUS_SPEC.winBottomY) - 0.16;
    const fTop = rakeXAtY(BUS_SPEC.winTopY) - 0.16;
    const triShape = new THREE.Shape();
    triShape.moveTo(5.24, BUS_SPEC.winBottomY);
    triShape.lineTo(fBot, BUS_SPEC.winBottomY);
    triShape.lineTo(fTop, BUS_SPEC.winTopY);
    triShape.lineTo(5.24, BUS_SPEC.winTopY);
    triShape.closePath();

    const triGlass = new THREE.Mesh(new THREE.ShapeGeometry(triShape), GLASS_SENTINEL);
    triGlass.position.z = glassZ;
    parent.add(triGlass);

    const drvSeal = new THREE.Mesh(
      new THREE.BoxGeometry(fBot - 5.24, 0.045, 0.056),
      M_DARK_TRIM
    );
    drvSeal.position.set((5.24 + fBot) / 2, BUS_SPEC.winBottomY - 0.012, mullionZ);
    parent.add(drvSeal);
  }

  const skirtZ = isRightSide ? 1.276 : -1.276;
  const skirtSegments = isRightSide
    ? [
        [-5.95, -4.22],
        [-2.88, -0.64],
        [0.74, 2.88],
        [5.36, 5.95],
      ]
    : [
        [-5.95, -4.22],
        [-2.88, 2.88],
        [4.22, 5.95],
      ];

  for (const [x1, x2] of skirtSegments) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(x2 - x1, 0.06, 0.018), M_BUMPER);
    rail.position.set((x1 + x2) / 2, 0.5, skirtZ);
    parent.add(rail);
  }

  for (const mx of [-4.8, 0.1, 4.75]) {
    if (isRightSide && mx > -0.6 && mx < 0.7) continue;
    if (isRightSide && mx > 4.2 && mx < 5.3) continue;
    const marker = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.032, 0.014), E_BLINKER);
    marker.position.set(mx, 0.62, skirtZ);
    parent.add(marker);
  }
  const rep = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.038, 0.016), E_BLINKER);
  rep.position.set(isRightSide ? 5.65 : 4.55, 0.92, skirtZ);
  parent.add(rep);
}

function buildWheelUnit(): THREE.Group {
  const g = new THREE.Group();
  const tireW = 0.25;
  const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, tireW, 18), M_TIRE);
  tire.rotation.x = Math.PI / 2;
  g.add(tire);

  const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, tireW + 0.016, 14), M_RIM);
  rim.rotation.x = Math.PI / 2;
  g.add(rim);

  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.12, tireW + 0.04, 10),
    M_DARK_METAL
  );
  hub.rotation.x = Math.PI / 2;
  g.add(hub);
  return g;
}

function addClosedDoubleDoor(parent: THREE.Group, xMin: number, xMax: number): void {
  const width = xMax - xMin;
  const leafW = (width - 0.04) / 2;
  const leafH = BUS_SPEC.doorTopY - BUS_SPEC.floorY - 0.01;
  const leafCenterY = BUS_SPEC.floorY + leafH / 2 + 0.005;
  const hingeZ = 1.235;

  for (const isFrontLeaf of [false, true]) {
    const dir = isFrontLeaf ? -1 : 1;
    const pivotX = isFrontLeaf ? xMax - 0.015 : xMin + 0.015;
    const midX = pivotX + dir * (leafW / 2);

    const stileOuter = new THREE.Mesh(new THREE.BoxGeometry(0.045, leafH, 0.04), M_DOOR_FRAME);
    stileOuter.position.set(pivotX + dir * 0.022, leafCenterY, hingeZ);
    parent.add(stileOuter);

    const stileInner = new THREE.Mesh(new THREE.BoxGeometry(0.038, leafH, 0.04), M_DOOR_FRAME);
    stileInner.position.set(pivotX + dir * (leafW - 0.019), leafCenterY, hingeZ);
    parent.add(stileInner);

    for (const [ry, h] of [
      [BUS_SPEC.floorY + 0.055, 0.1],
      [1.38, 0.055],
      [BUS_SPEC.doorTopY - 0.04, 0.055],
    ]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(leafW - 0.05, h, 0.04), M_DOOR_FRAME);
      bar.position.set(midX, ry, hingeZ);
      parent.add(bar);
    }

    const lowerGlass = new THREE.Mesh(new THREE.PlaneGeometry(leafW - 0.08, 0.78), GLASS_SENTINEL);
    lowerGlass.position.set(midX, 0.96, hingeZ + 0.005);
    parent.add(lowerGlass);

    const upperGlass = new THREE.Mesh(new THREE.PlaneGeometry(leafW - 0.08, 1.18), GLASS_SENTINEL);
    upperGlass.position.set(midX, 2.0, hingeZ + 0.005);
    parent.add(upperGlass);
  }

  const doorLed = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.025, 0.025), E_BLINKER);
  doorLed.position.set((xMin + xMax) / 2, BUS_SPEC.doorTopY + 0.07, 1.278);
  parent.add(doorLed);
}

function buildExterior(root: THREE.Group, ctx: VehicleBuildContext): void {
  const { materials, pool } = ctx;

  // A. Side walls (hollow shell with real window & door cutouts)
  addSideWall(root, true);
  addSideWall(root, false);

  // B. Front nose, windshield, wipers, mirrors, headlights (+X)
  const fBumper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.28, 2.53), M_BUMPER);
  fBumper.position.set(5.93, 0.59, 0);
  root.add(fBumper);

  const fMask = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.63, 2.414), LIVERY_SENTINEL);
  fMask.position.set(5.955, 1.045, 0);
  root.add(fMask);

  const fGrille = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.24, 1.15), M_DARK_TRIM);
  fGrille.position.set(5.995, 1.02, 0);
  root.add(fGrille);

  const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.52), M_PLATE);
  fPlate.position.set(6.005, 0.62, 0);
  root.add(fPlate);

  const rakeAngle = Math.atan2(BUS_SPEC.noseRake, BUS_SPEC.topY - BUS_SPEC.beltY);
  const slopeLen = Math.hypot(BUS_SPEC.noseRake, BUS_SPEC.topY - BUS_SPEC.beltY);

  for (const zPos of [-1.18, 1.18]) {
    const pillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.085, slopeLen - 0.14, 0.085),
      M_DARK_TRIM
    );
    pillar.position.set(5.63, 2.21, zPos);
    pillar.rotation.z = rakeAngle;
    root.add(pillar);
  }

  const wsBotY = 1.37;
  const wsTopY = 2.74;
  const wsLen = Math.hypot(rakeXAtY(wsBotY) - rakeXAtY(wsTopY), wsTopY - wsBotY);
  const wsMidX = (rakeXAtY(wsBotY) + rakeXAtY(wsTopY)) / 2 - 0.02;
  const wsMidY = (wsBotY + wsTopY) / 2;

  const windshield = new THREE.Mesh(new THREE.PlaneGeometry(2.34, wsLen), GLASS_SENTINEL);
  windshield.position.set(wsMidX, wsMidY, 0);
  windshield.rotation.order = 'YXZ';
  windshield.rotation.y = Math.PI / 2;
  windshield.rotation.x = -rakeAngle;
  root.add(windshield);

  const hdrBotY = 2.74;
  const hdrTopY = BUS_SPEC.sideWallTopY;
  const hdrLen = Math.hypot(rakeXAtY(hdrBotY) - rakeXAtY(hdrTopY), hdrTopY - hdrBotY);
  const hdrMidX = (rakeXAtY(hdrBotY) + rakeXAtY(hdrTopY)) / 2 - 0.03;
  const hdrMidY = (hdrBotY + hdrTopY) / 2;

  const hdrBox = new THREE.Mesh(new THREE.BoxGeometry(0.11, hdrLen + 0.02, 2.38), M_DARK_TRIM);
  hdrBox.position.set(hdrMidX - 0.04, hdrMidY, 0);
  hdrBox.rotation.z = rakeAngle;
  root.add(hdrBox);

  const ledRouteSign = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.25, 1.72), E_LED_AMBER);
  ledRouteSign.position.set(hdrMidX + 0.02, hdrMidY, 0);
  ledRouteSign.rotation.z = rakeAngle;
  root.add(ledRouteSign);

  // Windshield wipers
  for (const [wz, idx] of [
    [-0.45, 0],
    [0.45, 1],
  ] as const) {
    const wiperPivot = new THREE.Group();
    wiperPivot.position.set(rakeXAtY(1.38) + 0.01, 1.38, wz);
    wiperPivot.rotation.z = rakeAngle;

    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.62, 0.02), M_DARK_METAL);
    arm.position.set(0.02, 0.3, idx === 0 ? 0.14 : -0.14);
    arm.rotation.x = idx === 0 ? -0.45 : 0.45;
    wiperPivot.add(arm);

    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.56, 0.028), M_BUMPER);
    blade.position.set(0.015, 0.55, idx === 0 ? 0.32 : -0.32);
    blade.rotation.x = idx === 0 ? -0.25 : 0.25;
    wiperPivot.add(blade);

    root.add(wiperPivot);
  }

  // Headlights, blinkers & fog lamps
  for (const hz of [-0.92, 0.92]) {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.15, 0.34), M_DARK_TRIM);
    housing.position.set(5.99, 0.8, hz);
    root.add(housing);

    const mainBeam = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.1, 0.22), E_HEADLIGHT);
    mainBeam.position.set(6.002, 0.8, hz > 0 ? hz - 0.04 : hz + 0.04);
    root.add(mainBeam);

    const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.1, 0.08), E_BLINKER);
    blinker.position.set(6.002, 0.8, hz > 0 ? hz + 0.115 : hz - 0.115);
    root.add(blinker);

    const fogLamp = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 10), E_HEADLIGHT);
    fogLamp.rotation.z = Math.PI / 2;
    fogLamp.position.set(5.995, 0.58, hz * 0.96);
    root.add(fogLamp);
  }

  // Side exterior mirrors
  for (const side of [-1, 1]) {
    const mirrorGroup = new THREE.Group();
    mirrorGroup.position.set(5.74, 2.28, side * 1.24);

    const arm1 = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.34, 6), M_DARK_METAL);
    arm1.rotation.x = Math.PI / 2;
    arm1.rotation.z = -0.35;
    arm1.position.set(0.08, 0.1, side * 0.15);
    mirrorGroup.add(arm1);

    const arm2 = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.32, 6), M_DARK_METAL);
    arm2.rotation.x = Math.PI / 2;
    arm2.position.set(0.14, -0.08, side * 0.14);
    mirrorGroup.add(arm2);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.34, 0.18), M_BUMPER);
    head.position.set(0.19, -0.02, side * 0.25);
    head.rotation.y = side * -0.18;
    mirrorGroup.add(head);

    root.add(mirrorGroup);
  }

  // Headlight beam on road
  const beam = new THREE.Mesh(pool.beamGeo, materials.busHeadlightBeam);
  beam.position.set(BUS_SPEC.halfLen + 3.8, 0.14, 0);
  beam.renderOrder = 6;
  root.add(beam);

  // C. Rear wall, engine grilles & taillights (-X)
  const rBumper = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.27, 2.53), M_BUMPER);
  rBumper.position.set(-5.94, 0.585, 0);
  root.add(rBumper);

  const rEngineDoor = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.76, 2.414), LIVERY_SENTINEL);
  rEngineDoor.position.set(-5.962, 1.1, 0);
  root.add(rEngineDoor);

  for (const gz of [-0.68, 0, 0.68]) {
    const grill = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.3, 0.46), M_DARK_TRIM);
    grill.position.set(-5.995, 1.06, gz);
    root.add(grill);
  }

  for (const pz of [-1.08, 1.08]) {
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.075, 1.6, 0.254), LIVERY_SENTINEL);
    col.position.set(-5.962, 2.28, pz);
    root.add(col);
  }

  const rHeader = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.42, 1.91), LIVERY_SENTINEL);
  rHeader.position.set(-5.962, 2.87, 0);
  root.add(rHeader);

  const rWin = new THREE.Mesh(new THREE.PlaneGeometry(1.91, 1.18), GLASS_SENTINEL);
  rWin.position.set(-5.965, 2.07, 0);
  rWin.rotation.y = -Math.PI / 2;
  root.add(rWin);

  const rearLightBar = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.045, 2.1), E_TAILLIGHT);
  rearLightBar.position.set(-6.002, 1.44, 0);
  root.add(rearLightBar);

  const topBrakeLight = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.56), E_TAILLIGHT);
  topBrakeLight.position.set(-6.002, 2.95, 0);
  root.add(topBrakeLight);

  for (const tz of [-1.12, 1.12]) {
    const cluster = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.44, 0.14), M_DARK_TRIM);
    cluster.position.set(-5.995, 1.04, tz);
    root.add(cluster);

    const brake = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.24, 0.1), E_TAILLIGHT);
    brake.position.set(-6.002, 1.12, tz);
    root.add(brake);

    const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.12, 0.1), E_BLINKER);
    blinker.position.set(-6.002, 0.9, tz);
    root.add(blinker);
  }

  const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.52), M_PLATE);
  rPlate.position.set(-6.005, 0.61, 0);
  root.add(rPlate);

  // D. Roof shell, white crown cap, skylight hatches & HVAC unit
  const roofFrontX = rakeXAtY(BUS_SPEC.topY);
  const roofLen = roofFrontX - -6.0;
  const roofMidX = (roofFrontX - 6.0) / 2;

  const roofShape = new THREE.Shape();
  roofShape.moveTo(-6.0, BUS_SPEC.sideWallTopY);
  roofShape.lineTo(rakeXAtY(BUS_SPEC.sideWallTopY), BUS_SPEC.sideWallTopY);
  roofShape.lineTo(roofFrontX, BUS_SPEC.topY);
  roofShape.lineTo(-5.92, BUS_SPEC.topY);
  roofShape.quadraticCurveTo(-6.0, BUS_SPEC.topY, -6.0, BUS_SPEC.sideWallTopY);
  roofShape.closePath();

  const roofSlab = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roofShape, { depth: BUS_SPEC.width, bevelEnabled: false }),
    LIVERY_SENTINEL
  );
  roofSlab.position.z = -BUS_SPEC.halfW;
  root.add(roofSlab);

  const whiteRoofCap = new THREE.Mesh(
    new THREE.BoxGeometry(roofLen - 0.35, 0.024, 2.2),
    M_ROOF_CAP
  );
  whiteRoofCap.position.set(roofMidX - 0.05, BUS_SPEC.topY + 0.012, 0);
  root.add(whiteRoofCap);

  for (const hx of [1.8, -3.7]) {
    const hatchFrame = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.045, 0.76), M_DARK_TRIM);
    hatchFrame.position.set(hx, BUS_SPEC.topY + 0.025, 0);
    root.add(hatchFrame);
  }

  const hvacGroup = new THREE.Group();
  hvacGroup.position.set(-1.8, BUS_SPEC.topY + 0.02, 0);

  const hvacShell = new THREE.Mesh(new THREE.BoxGeometry(2.65, 0.24, 1.72), M_HVAC);
  hvacShell.position.y = 0.12;
  hvacGroup.add(hvacShell);

  const hvacNose = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.18, 1.66), M_HVAC);
  hvacNose.position.set(1.42, 0.08, 0);
  hvacNose.rotation.z = -0.35;
  hvacGroup.add(hvacNose);

  for (const fx of [-0.65, 0.65]) {
    const fanRing = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.03, 14), M_DARK_TRIM);
    fanRing.position.set(fx, 0.245, 0);
    hvacGroup.add(fanRing);
  }

  for (const gz of [-0.865, 0.865]) {
    const sideGrille = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.13, 0.02), M_DARK_TRIM);
    sideGrille.position.set(0, 0.12, gz);
    hvacGroup.add(sideGrille);
  }
  root.add(hvacGroup);

  for (const mz of [-1.08, 1.08]) {
    const fClr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.08), E_HEADLIGHT);
    fClr.position.set(roofFrontX + 0.01, BUS_SPEC.topY - 0.02, mz);
    root.add(fClr);

    const rClr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.08), E_TAILLIGHT);
    rClr.position.set(-6.005, BUS_SPEC.topY - 0.02, mz);
    root.add(rClr);
  }

  // E. Wheels (single front + dual rear), underbody pan & dark wheel wells
  const frontWheelZ = BUS_SPEC.halfTrackZ - 0.13;
  for (const side of [-1, 1]) {
    const w = buildWheelUnit();
    w.position.set(BUS_SPEC.frontAxleX, BUS_SPEC.wheelRadius, side * frontWheelZ);
    root.add(w);
  }

  const rearOuterZ = BUS_SPEC.halfTrackZ - 0.115;
  const rearInnerZ = rearOuterZ - 0.27;
  for (const side of [-1, 1]) {
    const wOuter = buildWheelUnit();
    wOuter.scale.z = 0.88;
    wOuter.position.set(BUS_SPEC.rearAxleX, BUS_SPEC.wheelRadius, side * rearOuterZ);
    root.add(wOuter);

    const wInner = buildWheelUnit();
    wInner.scale.z = 0.88;
    wInner.position.set(BUS_SPEC.rearAxleX, BUS_SPEC.wheelRadius, side * rearInnerZ);
    root.add(wInner);
  }

  const chassisPan = new THREE.Mesh(new THREE.BoxGeometry(11.86, 0.025, 2.42), M_BUMPER);
  chassisPan.position.set(0, BUS_SPEC.baseY + 0.012, 0);
  root.add(chassisPan);

  for (const [ax, depthZ] of [
    [BUS_SPEC.frontAxleX, 0.56],
    [BUS_SPEC.rearAxleX, 0.62],
  ]) {
    for (const side of [-1, 1]) {
      const wellBack = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.62, 0.03), M_BUMPER);
      wellBack.position.set(ax, 0.76, side * (BUS_SPEC.innerHalfW - depthZ));
      root.add(wellBack);

      const wellTop = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.03, depthZ), M_BUMPER);
      wellTop.position.set(ax, 1.055, side * (BUS_SPEC.innerHalfW - depthZ / 2));
      root.add(wellTop);
    }
  }

  // F. Closed double-leaf passenger doors
  addClosedDoubleDoor(root, 4.25, 5.32);
  addClosedDoubleDoor(root, -0.6, 0.7);

  // Contact shadow
  const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
  shadow.scale.set(14.2, 1, 4.0);
  shadow.position.y = 0.06;
  root.add(shadow);
}

function buildInterior(root: THREE.Group): void {
  // G. Low floor, rear podium, steps, wheelhouses, wheelchair bay
  const lowFloor = new THREE.Mesh(new THREE.BoxGeometry(8.62, 0.024, 2.414), M_FLOOR);
  lowFloor.position.set(1.63, BUS_SPEC.floorY - 0.012, 0);
  root.add(lowFloor);

  const step1 = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.21, 0.7), M_FLOOR);
  step1.position.set(-2.82, 0.575, 0);
  root.add(step1);

  const step1Edge = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.018, 0.7), M_YELLOW_POLE);
  step1Edge.position.set(-2.685, 0.68, 0);
  root.add(step1Edge);

  const rearDeck = new THREE.Mesh(new THREE.BoxGeometry(2.98, 0.41, 2.414), M_FLOOR);
  rearDeck.position.set(-4.45, 0.675, 0);
  root.add(rearDeck);

  const step2Edge = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.018, 0.7), M_YELLOW_POLE);
  step2Edge.position.set(-2.965, 0.88, 0);
  root.add(step2Edge);

  for (const pz of [-0.77, 0.77]) {
    const sideStep = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.41, 0.87), M_FLOOR);
    sideStep.position.set(-2.82, 0.675, pz);
    root.add(sideStep);

    const noseStrip = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.018, 0.87), M_YELLOW_POLE);
    noseStrip.position.set(-2.685, 0.88, pz);
    root.add(noseStrip);
  }

  for (const side of [-1, 1]) {
    const fWh = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.57, 0.525), M_WHEELHOUSE);
    fWh.position.set(BUS_SPEC.frontAxleX, 0.765, side * 0.942);
    root.add(fWh);

    const rWh = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.19, 0.525), M_WHEELHOUSE);
    rWh.position.set(BUS_SPEC.rearAxleX, 0.975, side * 0.942);
    root.add(rWh);
  }

  const rearShelf = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.58, 2.414), M_WHEELHOUSE);
  rearShelf.position.set(-5.63, 1.17, 0);
  root.add(rearShelf);

  const wcPad = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.01, 0.72), M_WC_BLUE);
  wcPad.position.set(0.02, BUS_SPEC.floorY + 0.005, -0.76);
  root.add(wcPad);

  const leanPad = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.42, 0.075), M_SEAT_FABRIC);
  leanPad.position.set(0.02, 1.18, -1.16);
  root.add(leanPad);

  const extinguisher = new THREE.Mesh(
    new THREE.CylinderGeometry(0.065, 0.065, 0.42, 8),
    M_RED_ACCENT
  );
  extinguisher.position.set(3.08, 1.26, 1.08);
  root.add(extinguisher);

  // H. Driver's cab, partition, seat, dashboard & steering wheel
  const cabPlatform = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.11, 1.025), M_FLOOR);
  cabPlatform.position.set(4.875, 0.525, -0.692);
  root.add(cabPlatform);

  const cabRearPanel = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.88, 1.025), M_CAB_DASH);
  cabRearPanel.position.set(3.85, 0.96, -0.692);
  root.add(cabRearPanel);

  const cabRearTopBar = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.04, 1.025), M_DARK_METAL);
  cabRearTopBar.position.set(3.85, 2.28, -0.692);
  root.add(cabRearTopBar);

  const cabDoorLower = new THREE.Mesh(new THREE.BoxGeometry(0.77, 0.64, 0.038), M_CAB_DASH);
  cabDoorLower.position.set(4.235, 0.88, -0.18);
  root.add(cabDoorLower);

  const cabFrontPost = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.72, 0.05), M_CAB_DASH);
  cabFrontPost.position.set(4.91, 0.9, -0.18);
  root.add(cabFrontPost);

  // Driver seat
  const drvPedestal = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 0.32), M_DARK_METAL);
  drvPedestal.position.set(4.38, BUS_SPEC.cabFloorY + 0.18, -0.68);
  root.add(drvPedestal);

  const drvCushion = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 0.44), M_SEAT_FABRIC);
  drvCushion.position.set(4.42, BUS_SPEC.cabFloorY + 0.43, -0.68);
  root.add(drvCushion);

  const drvBack = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.7, 0.44), M_SEAT_SHELL);
  drvBack.position.set(4.2, BUS_SPEC.cabFloorY + 0.78, -0.68);
  drvBack.rotation.z = 0.14;
  root.add(drvBack);

  const drvHeadrest = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.2, 0.25), M_SEAT_SHELL);
  drvHeadrest.position.set(4.15, BUS_SPEC.cabFloorY + 1.22, -0.68);
  root.add(drvHeadrest);

  // Dashboard + glowing instrument screen + steering wheel
  const dashBase = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.56, 1.0), M_CAB_DASH);
  dashBase.position.set(5.46, 0.86, -0.68);
  root.add(dashBase);

  const dashTop = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.08, 1.0), M_CAB_DASH);
  dashTop.position.set(5.5, 1.18, -0.68);
  dashTop.rotation.z = -0.14;
  root.add(dashTop);

  const clusterScreen = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.22, 0.46), E_DASH_SCREEN);
  clusterScreen.position.set(5.165, 1.215, -0.68);
  clusterScreen.rotation.z = -0.32;
  root.add(clusterScreen);

  const steeringCol = new THREE.Group();
  steeringCol.position.set(4.96, 1.24, -0.68);
  steeringCol.rotation.z = 0.56;
  const colShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.42, 8), M_CAB_DASH);
  colShaft.position.y = -0.21;
  steeringCol.add(colShaft);
  const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.022, 6, 16), M_TIRE);
  wheelRim.rotation.x = Math.PI / 2;
  steeringCol.add(wheelRim);
  const wheelHub = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.072, 0.042, 8), M_CHROME);
  steeringCol.add(wheelHub);
  root.add(steeringCol);

  // I. 28 Passenger Seats (2+2 layout)
  const seatPlacements: Array<{ x: number; y: number; z: number }> = [];
  for (const rx of [2.2, 1.35, -1.42, -2.24]) {
    for (const sz of [-0.97, -0.55, 0.55, 0.97]) {
      seatPlacements.push({ x: rx, y: BUS_SPEC.floorY, z: sz });
    }
  }
  for (const rx of [-3.35, -4.18, -5.0]) {
    for (const sz of [-0.97, -0.55, 0.55, 0.97]) {
      seatPlacements.push({ x: rx, y: BUS_SPEC.podiumY, z: sz });
    }
  }

  const panShellGeo = new THREE.BoxGeometry(0.41, 0.045, 0.39);
  const panPadGeo = new THREE.BoxGeometry(0.38, 0.04, 0.36);
  const backShellGeo = new THREE.BoxGeometry(0.045, 0.56, 0.39);
  const backPadGeo = new THREE.BoxGeometry(0.04, 0.5, 0.35);
  const legGeo = new THREE.CylinderGeometry(0.02, 0.024, 0.4, 6);
  const topGrabGeo = new THREE.BoxGeometry(0.055, 0.05, 0.22);

  const dummy = new THREE.Object3D();
  const seatCount = seatPlacements.length;
  const imPanShell = new THREE.InstancedMesh(panShellGeo, M_SEAT_SHELL, seatCount);
  const imPanPad = new THREE.InstancedMesh(panPadGeo, M_SEAT_FABRIC, seatCount);
  const imBackShell = new THREE.InstancedMesh(backShellGeo, M_SEAT_SHELL, seatCount);
  const imBackPad = new THREE.InstancedMesh(backPadGeo, M_SEAT_FABRIC, seatCount);
  const imSeatLeg = new THREE.InstancedMesh(legGeo, M_DARK_METAL, seatCount);
  const imTopGrab = new THREE.InstancedMesh(topGrabGeo, M_YELLOW_POLE, seatCount);

  seatPlacements.forEach((s, i) => {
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
  });

  root.add(imPanShell, imPanPad, imBackShell, imBackPad, imSeatLeg, imTopGrab);

  // J. Yellow stanchions, overhead handrails, hanging loops, validators & ceiling light strips
  const stanchionCoords: Array<[number, number, number]> = [
    [4.18, 0.68, BUS_SPEC.floorY],
    [2.88, 0.42, BUS_SPEC.floorY],
    [2.88, -0.42, BUS_SPEC.floorY],
    [0.84, 0.42, BUS_SPEC.floorY],
    [0.84, -0.42, BUS_SPEC.floorY],
    [-0.8, 0.42, BUS_SPEC.floorY],
    [-0.8, -0.42, BUS_SPEC.floorY],
    [-2.68, 0.42, BUS_SPEC.podiumY - 0.2],
    [-2.68, -0.42, BUS_SPEC.podiumY - 0.2],
    [-4.55, 0.42, BUS_SPEC.podiumY],
    [-4.55, -0.42, BUS_SPEC.podiumY],
  ];

  for (const [sx, sz, baseFloorY] of stanchionCoords) {
    const h = BUS_SPEC.ceilingY - baseFloorY;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, h, 6), M_YELLOW_POLE);
    pole.position.set(sx, baseFloorY + h / 2, sz);
    root.add(pole);
  }

  for (const hz of [-0.42, 0.42]) {
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 8.85, 6), M_YELLOW_POLE);
    rail.rotation.z = Math.PI / 2;
    rail.position.set(-0.45, 2.16, hz);
    root.add(rail);
  }

  const frontCrossRail = new THREE.Mesh(
    new THREE.CylinderGeometry(0.018, 0.018, 0.62, 6),
    M_YELLOW_POLE
  );
  frontCrossRail.rotation.x = Math.PI / 2;
  frontCrossRail.position.set(3.85, 2.16, 0.12);
  root.add(frontCrossRail);

  // Ticket validators at Door 1 & Door 2
  for (const vx of [4.18, 0.78]) {
    const vBody = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.24, 0.14), M_CAB_DASH);
    vBody.position.set(vx, 1.32, 1.06);
    root.add(vBody);

    const vScreen = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.16, 0.1), E_VALIDATOR);
    vScreen.position.set(vx - 0.055, 1.32, 1.06);
    root.add(vScreen);
  }

  // Interior overhead LED next-stop display & ceiling light strips
  const intSignHousing = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.2, 0.96), M_CAB_DASH);
  intSignHousing.position.set(3.84, 2.74, 0.05);
  root.add(intSignHousing);

  const intSignFace = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.14, 0.88), E_LED_AMBER);
  intSignFace.position.set(3.775, 2.74, 0.05);
  root.add(intSignFace);

  const ceilingPlate = new THREE.Mesh(new THREE.BoxGeometry(11.15, 0.025, 2.38), M_INNER_WALL);
  ceilingPlate.position.set(-0.4, BUS_SPEC.ceilingY + 0.018, 0);
  root.add(ceilingPlate);

  for (const lz of [-0.58, 0.58]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.025, 0.09), E_CEILING_STRIP);
    strip.position.set(-0.5, BUS_SPEC.ceilingY - 0.006, lz);
    root.add(strip);
  }
}

export const dieselCityBusDefinition: BuilderVehicleDefinition = {
  id: 'diesel',
  source: 'builder',
  interiorLodDistance: 130,
  cabinCamera: { position: [4.36, 1.76, -0.66] },
  buildExterior,
  buildInterior,
};
