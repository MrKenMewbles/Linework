import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BusModelId } from '../../core/commands';
import type { SceneMaterialLibrary } from '../materials';

interface BakedMeshPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | 'livery';
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
  isHeadlightBeam?: boolean;
}

interface BusModelTemplate {
  parts: BakedMeshPart[];
}

/**
 * Shared procedural vehicle geometry & livery material pool.
 * Bakes each of the 8 vehicle models once into 5 batched BufferGeometries
 * (livery hull, vertex-colored opaque body, vertex-colored unlit lights/displays,
 * contact shadow, and headlight beam) to minimize draw calls and CPU submission overhead.
 */
export interface BusGeometryPool {
  wheelGeo: THREE.CylinderGeometry;
  rimGeo: THREE.CylinderGeometry;
  shadowGeo: THREE.PlaneGeometry;
  beamGeo: THREE.PlaneGeometry;
  opaqueBodyMat: THREE.MeshLambertMaterial;
  emissiveMat: THREE.MeshBasicMaterial;
  getTemplate: (modelId: BusModelId, materials: SceneMaterialLibrary) => BusModelTemplate;
  getLiveryMaterial: (hex: string) => THREE.MeshStandardMaterial;
  dispose: () => void;
}

const LIVERY_SENTINEL = new THREE.MeshBasicMaterial();

function normalizeForMerge(
  src: THREE.BufferGeometry,
  matrixWorld: THREE.Matrix4,
  fallbackColor?: THREE.Color
): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone();
  g.applyMatrix4(matrixWorld);
  if (!g.getAttribute('normal')) {
    g.computeVertexNormals();
  }
  const posAttr = g.getAttribute('position');
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count * 2), 2));
  }
  if (fallbackColor) {
    const existingColor = g.getAttribute('color');
    if (
      !existingColor ||
      existingColor.itemSize !== 3 ||
      existingColor.count !== posAttr.count
    ) {
      const count = posAttr.count;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const o = i * 3;
        colors[o] = fallbackColor.r;
        colors[o + 1] = fallbackColor.g;
        colors[o + 2] = fallbackColor.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
  }
  // Keep only the standard attributes so mergeGeometries never fails on mismatched extra attributes
  for (const attrName of Object.keys(g.attributes)) {
    if (
      attrName !== 'position' &&
      attrName !== 'normal' &&
      attrName !== 'uv' &&
      (!fallbackColor || attrName !== 'color')
    ) {
      g.deleteAttribute(attrName);
    }
  }
  return g;
}

function addWheelPair(
  parent: THREE.Group,
  xPos: number,
  halfTrackZ: number,
  pool: Pick<BusGeometryPool, 'wheelGeo' | 'rimGeo'>,
  materials: SceneMaterialLibrary,
  scale = 1
): void {
  for (const side of [-1, 1]) {
    const wheel = new THREE.Mesh(pool.wheelGeo, materials.busTire);
    wheel.position.set(xPos, 0.5 * scale, side * halfTrackZ);
    wheel.scale.setScalar(scale);
    wheel.castShadow = false;
    parent.add(wheel);

    const rim = new THREE.Mesh(pool.rimGeo, materials.busRim);
    rim.position.set(xPos, 0.5 * scale, side * halfTrackZ);
    rim.scale.setScalar(scale);
    parent.add(rim);
  }
}

function addTrolleyPoles(
  parent: THREE.Group,
  baseX: number,
  roofY: number,
  materials: SceneMaterialLibrary
): void {
  const basePlate = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.28, 1.45), materials.busTrim);
  basePlate.position.set(baseX, roofY + 0.14, 0);
  parent.add(basePlate);

  const poleGeo = new THREE.CylinderGeometry(0.06, 0.08, 6.2, 8);
  const shoeGeo = new THREE.BoxGeometry(0.36, 0.18, 0.22);

  for (const side of [-0.45, 0.45]) {
    const pole = new THREE.Mesh(poleGeo, materials.busRim);
    pole.position.set(baseX - 2.2, roofY + 2.1, side);
    pole.rotation.z = 0.78;
    parent.add(pole);

    const shoe = new THREE.Mesh(shoeGeo, materials.busLedDisplay);
    shoe.position.set(baseX - 4.4, roofY + 4.25, side);
    parent.add(shoe);
  }
}

function addTramPantograph(
  parent: THREE.Group,
  xPos: number,
  roofY: number,
  materials: SceneMaterialLibrary
): void {
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.25, 1.3), materials.busTrim);
  base.position.set(xPos, roofY + 0.12, 0);
  parent.add(base);

  const armGeo = new THREE.BoxGeometry(0.11, 1.85, 0.11);
  for (const side of [-0.38, 0.38]) {
    const lowerFront = new THREE.Mesh(armGeo, materials.busRim);
    lowerFront.position.set(xPos + 0.42, roofY + 0.9, side);
    lowerFront.rotation.z = -0.52;
    parent.add(lowerFront);

    const lowerRear = new THREE.Mesh(armGeo, materials.busRim);
    lowerRear.position.set(xPos - 0.42, roofY + 0.9, side);
    lowerRear.rotation.z = 0.52;
    parent.add(lowerRear);

    const upperFront = new THREE.Mesh(armGeo, materials.busRim);
    upperFront.position.set(xPos + 0.42, roofY + 2.3, side);
    upperFront.rotation.z = 0.52;
    parent.add(upperFront);

    const upperRear = new THREE.Mesh(armGeo, materials.busRim);
    upperRear.position.set(xPos - 0.42, roofY + 2.3, side);
    upperRear.rotation.z = -0.52;
    parent.add(upperRear);
  }

  // Overhead collector pan
  const pan = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.15, 1.9), materials.busLedDisplay);
  pan.position.set(xPos, roofY + 3.0, 0);
  parent.add(pan);
}

function createSculptedHullGeometry(
  length: number,
  width: number,
  height: number,
  isFront: boolean,
  isRear: boolean,
  noseRake = 0.78
): THREE.ExtrudeGeometry {
  const halfL = length * 0.5;
  const baseY = 0.45;
  const topY = baseY + height;
  const frontBottomX = isFront ? halfL + 0.25 : halfL;
  const frontBeltX = isFront ? halfL + 0.2 : halfL;
  const frontRoofX = isFront ? halfL - noseRake : halfL;
  const rearX = -halfL;

  const shape = new THREE.Shape();
  shape.moveTo(rearX, baseY);
  shape.lineTo(frontBottomX, baseY);
  if (isFront) {
    shape.lineTo(frontBeltX, baseY + height * 0.34);
    shape.lineTo(frontRoofX, topY);
  } else {
    shape.lineTo(frontBottomX, topY);
  }
  if (isRear) {
    shape.lineTo(rearX + 0.14, topY);
    shape.lineTo(rearX, topY - 0.22);
  } else {
    shape.lineTo(rearX, topY);
  }
  shape.closePath();

  const extrudeDepth = width - 0.1;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.05,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.translate(0, 0, -extrudeDepth * 0.5);
  return geo;
}

function buildBusSection(
  length: number,
  width: number,
  height: number,
  liveryMat: THREE.Material,
  materials: SceneMaterialLibrary,
  pool: Pick<BusGeometryPool, 'beamGeo'>,
  options: {
    isFront: boolean;
    isRear: boolean;
    noseRake?: number;
    hasHvac?: boolean;
    hvacOffsetX?: number;
    isElectric?: boolean;
    isTram?: boolean;
  }
): THREE.Group {
  const {
    isFront,
    isRear,
    noseRake = 0.78,
    hasHvac = true,
    hvacOffsetX = -length * 0.16,
    isElectric = false,
    isTram = false,
  } = options;

  const section = new THREE.Group();
  const halfL = length * 0.5;
  const baseY = 0.45;
  const topY = baseY + height;

  // 1. Primary sculpted beveled hull
  const hullGeo = createSculptedHullGeometry(length, width, height, isFront, isRear, noseRake);
  const hull = new THREE.Mesh(hullGeo, liveryMat);
  hull.castShadow = false;
  hull.receiveShadow = true;
  section.add(hull);

  // Cream/white upper stripe on trams for classic European streetcar contrast
  if (isTram) {
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(length * 0.94, 0.32, width + 0.03),
      materials.busRoof
    );
    stripe.position.set(0, baseY + height * 0.38, 0);
    section.add(stripe);
  }

  // 2. Contrasting white/metallic roof crown plate
  const roofStartX = isRear ? -halfL + 0.2 : -halfL + 0.08;
  const roofEndX = isFront ? halfL - noseRake - 0.14 : halfL - 0.08;
  const roofLen = Math.max(1.2, roofEndX - roofStartX);
  const roofCap = new THREE.Mesh(
    new THREE.BoxGeometry(roofLen, 0.15, width - 0.32),
    materials.busRoof
  );
  roofCap.position.set((roofStartX + roofEndX) * 0.5, topY + 0.075, 0);
  roofCap.castShadow = false;
  section.add(roofCap);

  // 3. Asymmetric dark side windows
  const winStartX = isRear && !isTram ? -halfL + Math.min(1.4, length * 0.2) : -halfL + 0.32;
  const winEndX = isFront ? halfL - noseRake - 0.1 : halfL - 0.26;
  const winLen = Math.max(1.0, winEndX - winStartX);
  const winH = height * 0.44;
  const winY = baseY + height * 0.65;

  const sideWindow = new THREE.Mesh(
    new THREE.BoxGeometry(winLen, winH, width + 0.04),
    materials.busGlass
  );
  sideWindow.position.set((winStartX + winEndX) * 0.5, winY, 0);
  section.add(sideWindow);

  const mullionCount = Math.max(2, Math.floor(winLen / 2.3));
  const mullionGeo = new THREE.BoxGeometry(0.13, winH + 0.03, width + 0.07);
  for (let i = 1; i < mullionCount; i++) {
    const mx = winStartX + (i / mullionCount) * winLen;
    const mullion = new THREE.Mesh(mullionGeo, materials.busTrim);
    mullion.position.set(mx, winY, 0);
    section.add(mullion);
  }

  // 4. Rooftop HVAC / electric battery pod
  if (hasHvac) {
    const hvacLen = isElectric ? length * 0.5 : length * 0.32;
    const hvacH = isElectric ? 0.42 : 0.36;
    const hvacPod = new THREE.Mesh(
      new THREE.BoxGeometry(hvacLen, hvacH, width * 0.58),
      isElectric ? materials.busRim : materials.busRoof
    );
    hvacPod.position.set(hvacOffsetX, topY + 0.14 + hvacH * 0.5, 0);
    hvacPod.castShadow = false;
    section.add(hvacPod);

    if (isElectric) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(hvacLen * 0.82, 0.09, width * 0.62),
        materials.busElectricAccent
      );
      rail.position.set(hvacOffsetX, topY + 0.14 + hvacH * 0.5, 0);
      section.add(rail);
    } else {
      const fanGrille = new THREE.Mesh(
        new THREE.BoxGeometry(hvacLen * 0.55, 0.07, width * 0.42),
        materials.busTrim
      );
      fanGrille.position.set(hvacOffsetX - hvacLen * 0.1, topY + 0.15 + hvacH, 0);
      section.add(fanGrille);
    }
  }

  // 5. FRONT (+X): Panoramic windshield, amber LED destination display, headlights + beam
  if (isFront) {
    const rakeDx = noseRake + 0.2;
    const rakeDy = height * 0.66;
    const rakeAngle = Math.atan2(rakeDx, rakeDy);
    const windLen = Math.hypot(rakeDx, rakeDy);

    const windshield = new THREE.Mesh(
      new THREE.BoxGeometry(0.15, windLen * 0.88, width - 0.2),
      materials.busGlass
    );
    windshield.position.set(
      halfL + 0.2 - rakeDx * 0.5 + 0.04,
      baseY + height * 0.34 + rakeDy * 0.5,
      0
    );
    windshield.rotation.z = rakeAngle;
    section.add(windshield);

    const destDisplay = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.3, width * 0.62),
      materials.busLedDisplay
    );
    destDisplay.position.set(halfL - noseRake + 0.15, topY - 0.24, 0);
    destDisplay.rotation.z = rakeAngle;
    section.add(destDisplay);

    const frontBumper = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.44, width + 0.08),
      materials.busTrim
    );
    frontBumper.position.set(halfL + 0.24, baseY + 0.22, 0);
    section.add(frontBumper);

    const headGeo = new THREE.BoxGeometry(0.2, 0.26, 0.44);
    for (const side of [-1, 1]) {
      const hl = new THREE.Mesh(headGeo, materials.busHeadlight);
      hl.position.set(halfL + 0.28, baseY + 0.6, side * (width * 0.34));
      section.add(hl);
    }

    if (!isTram) {
      const armGeo = new THREE.BoxGeometry(0.45, 0.1, 0.32);
      const mirrorGeo = new THREE.BoxGeometry(0.15, 0.42, 0.18);
      for (const side of [-1, 1]) {
        const arm = new THREE.Mesh(armGeo, materials.busTrim);
        arm.position.set(halfL + 0.1, baseY + height * 0.58, side * (width * 0.5 + 0.12));
        section.add(arm);

        const mirror = new THREE.Mesh(mirrorGeo, materials.busTrim);
        mirror.position.set(halfL + 0.28, baseY + height * 0.52, side * (width * 0.5 + 0.26));
        section.add(mirror);
      }
    }

    const beam = new THREE.Mesh(pool.beamGeo, materials.busHeadlightBeam);
    beam.position.set(halfL + 3.8, 0.14, 0);
    beam.renderOrder = 6;
    section.add(beam);
  }

  // 6. REAR (-X): Solid bulkhead, taillights
  if (isRear) {
    const rearBumper = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.46, width + 0.08),
      materials.busTrim
    );
    rearBumper.position.set(-halfL - 0.1, baseY + 0.22, 0);
    section.add(rearBumper);

    if (!isTram) {
      const slatGeo = new THREE.BoxGeometry(0.12, 0.14, width * 0.62);
      for (let s = 0; s < 3; s++) {
        const slat = new THREE.Mesh(slatGeo, materials.busTrim);
        slat.position.set(-halfL - 0.05, baseY + 0.72 + s * 0.26, 0);
        section.add(slat);
      }
    }

    const tailBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.2, width * 0.86),
      materials.busTaillight
    );
    tailBar.position.set(-halfL - 0.08, baseY + 0.58, 0);
    section.add(tailBar);

    const cornerTailGeo = new THREE.BoxGeometry(0.24, 0.78, 0.26);
    for (const side of [-1, 1]) {
      const ct = new THREE.Mesh(cornerTailGeo, materials.busTaillight);
      ct.position.set(-halfL - 0.02, baseY + 1.05, side * (width * 0.44));
      section.add(ct);
    }

    const thirdBrake = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.16, width * 0.45),
      materials.busTaillight
    );
    thirdBrake.position.set(-halfL + 0.03, topY - 0.16, 0);
    section.add(thirdBrake);
  }

  return section;
}

function bakeBusTemplate(
  modelId: BusModelId,
  materials: SceneMaterialLibrary,
  pool: Pick<
    BusGeometryPool,
    'wheelGeo' | 'rimGeo' | 'shadowGeo' | 'beamGeo' | 'opaqueBodyMat' | 'emissiveMat'
  >
): BusModelTemplate {
  const tempRoot = new THREE.Group();
  const width = modelId === 'minibus' ? 2.1 : modelId.startsWith('tram') ? 2.45 : 2.55;
  const height = modelId === 'minibus' ? 2.4 : 2.72;

  if (modelId === 'minibus') {
    const main = buildBusSection(7.4, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.85,
      hasHvac: true,
      hvacOffsetX: -1.1,
    });
    tempRoot.add(main);
    addWheelPair(tempRoot, 2.2, width * 0.48, pool, materials, 0.82);
    addWheelPair(tempRoot, -2.25, width * 0.48, pool, materials, 0.82);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(9.2, 1, 3.4);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  } else if (modelId === 'articulated' || modelId === 'trolleybus_artic') {
    const isTrolley = modelId === 'trolleybus_artic';
    const frontSec = buildBusSection(9.4, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: false,
      noseRake: 0.78,
      hasHvac: true,
      hvacOffsetX: -1.0,
      isElectric: isTrolley,
    });
    frontSec.position.x = 4.9;
    tempRoot.add(frontSec);

    for (let r = -1; r <= 1; r++) {
      const rib = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, height * 0.9, width - 0.22 - Math.abs(r) * 0.05),
        materials.busBellows
      );
      rib.position.set(-0.4 + r * 0.48, 0.48 + (height * 0.9) / 2, 0);
      rib.castShadow = false;
      tempRoot.add(rib);
    }

    const rearSec = buildBusSection(7.4, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: true,
      hasHvac: !isTrolley,
      hvacOffsetX: -0.9,
    });
    rearSec.position.x = -4.75;
    tempRoot.add(rearSec);

    if (isTrolley) {
      addTrolleyPoles(tempRoot, -4.4, 0.45 + height + 0.15, materials);
    }

    addWheelPair(tempRoot, 7.3, width * 0.48, pool, materials);
    addWheelPair(tempRoot, 1.7, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -5.9, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(20.6, 1, 4.0);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  } else if (modelId === 'trolleybus') {
    const main = buildBusSection(12.2, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.8,
      hasHvac: true,
      hvacOffsetX: 1.4,
      isElectric: true,
    });
    tempRoot.add(main);
    addTrolleyPoles(tempRoot, -2.5, 0.45 + height + 0.15, materials);

    addWheelPair(tempRoot, 3.65, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -3.65, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(14.4, 1, 4.0);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  } else if (modelId === 'tram_classic') {
    const main = buildBusSection(14.6, width, height + 0.1, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.72,
      hasHvac: false,
      isTram: true,
    });
    tempRoot.add(main);
    addTramPantograph(tempRoot, 1.8, 0.45 + height + 0.25, materials);

    for (const bx of [4.2, -4.2]) {
      const bogie = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.65, width * 0.84),
        materials.busTrim
      );
      bogie.position.set(bx, 0.34, 0);
      tempRoot.add(bogie);
    }

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(16.8, 1, 3.7);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  } else if (modelId === 'tram_modern') {
    const frontSec = buildBusSection(7.8, width, height + 0.12, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: false,
      noseRake: 1.1,
      hasHvac: true,
      hvacOffsetX: -0.9,
      isElectric: true,
      isTram: true,
    });
    frontSec.position.x = 8.4;
    tempRoot.add(frontSec);

    const midSec = buildBusSection(6.8, width, height + 0.12, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: false,
      hasHvac: false,
      isTram: true,
    });
    midSec.position.x = 0;
    tempRoot.add(midSec);

    const rearSec = buildBusSection(7.6, width, height + 0.12, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: true,
      hasHvac: true,
      hvacOffsetX: 0.6,
      isElectric: true,
      isTram: true,
    });
    rearSec.position.x = -8.3;
    tempRoot.add(rearSec);

    for (const gx of [3.95, -3.95]) {
      const joint = new THREE.Mesh(
        new THREE.BoxGeometry(1.15, height * 0.92, width - 0.22),
        materials.busBellows
      );
      joint.position.set(gx, 0.48 + (height * 0.92) / 2, 0);
      tempRoot.add(joint);
    }

    addTramPantograph(tempRoot, 0.15, 0.45 + height + 0.28, materials);

    for (const bx of [8.8, 0, -8.8]) {
      const bogie = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 0.62, width * 0.82),
        materials.busTrim
      );
      bogie.position.set(bx, 0.32, 0);
      tempRoot.add(bogie);
    }

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(26.2, 1, 3.7);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  } else if (modelId === 'electric') {
    const main = buildBusSection(12.5, width, height + 0.1, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.05,
      hasHvac: true,
      hvacOffsetX: -1.3,
      isElectric: true,
    });
    tempRoot.add(main);

    addWheelPair(tempRoot, 3.8, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -3.75, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(14.8, 1, 4.0);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  } else {
    const main = buildBusSection(12.0, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.78,
      hasHvac: true,
      hvacOffsetX: -1.8,
    });
    tempRoot.add(main);

    addWheelPair(tempRoot, 3.55, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -3.55, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(14.2, 1, 4.0);
    shadow.position.y = 0.06;
    tempRoot.add(shadow);
  }

  tempRoot.updateMatrixWorld(true);

  const liveryGeos: THREE.BufferGeometry[] = [];
  const opaqueBodyGeos: THREE.BufferGeometry[] = [];
  const emissiveGeos: THREE.BufferGeometry[] = [];
  const contactShadowGeos: THREE.BufferGeometry[] = [];
  const beamGeos: THREE.BufferGeometry[] = [];
  const rawGeosToDispose = new Set<THREE.BufferGeometry>();

  const ledBrightColor = new THREE.Color(0xfbbf24);
  const tailBrightColor = new THREE.Color(0xff5252);
  const headBrightColor = new THREE.Color(0xfef9c3);
  const electricBrightColor = new THREE.Color(0x34d399);

  tempRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material as THREE.Material;

    if (mat === LIVERY_SENTINEL) {
      liveryGeos.push(normalizeForMerge(obj.geometry, obj.matrixWorld));
    } else if (mat === materials.contactShadow) {
      contactShadowGeos.push(normalizeForMerge(obj.geometry, obj.matrixWorld));
    } else if (mat === materials.busHeadlightBeam) {
      beamGeos.push(normalizeForMerge(obj.geometry, obj.matrixWorld));
    } else if (
      mat === materials.busHeadlight ||
      mat === materials.busTaillight ||
      mat === materials.busLedDisplay ||
      mat === materials.busElectricAccent
    ) {
      const col =
        mat === materials.busHeadlight
          ? headBrightColor
          : mat === materials.busTaillight
            ? tailBrightColor
            : mat === materials.busLedDisplay
              ? ledBrightColor
              : electricBrightColor;
      emissiveGeos.push(normalizeForMerge(obj.geometry, obj.matrixWorld, col));
    } else {
      const col = (mat as THREE.MeshStandardMaterial).color;
      opaqueBodyGeos.push(normalizeForMerge(obj.geometry, obj.matrixWorld, col));
    }

    if (
      obj.geometry !== pool.wheelGeo &&
      obj.geometry !== pool.rimGeo &&
      obj.geometry !== pool.shadowGeo &&
      obj.geometry !== pool.beamGeo
    ) {
      rawGeosToDispose.add(obj.geometry);
    }
  });

  for (const g of rawGeosToDispose) g.dispose();

  const parts: BakedMeshPart[] = [];
  const pushMerged = (
    geos: THREE.BufferGeometry[],
    material: THREE.Material | 'livery',
    receiveShadow: boolean,
    renderOrder: number,
    isHeadlightBeam = false
  ) => {
    if (geos.length === 0) return;
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (merged) {
      merged.computeBoundingSphere();
      parts.push({
        geometry: merged,
        material,
        castShadow: false,
        receiveShadow,
        renderOrder,
        isHeadlightBeam,
      });
    }
  };

  pushMerged(liveryGeos, 'livery', true, 0);
  pushMerged(opaqueBodyGeos, pool.opaqueBodyMat, true, 0);
  pushMerged(emissiveGeos, pool.emissiveMat, false, 0);
  pushMerged(contactShadowGeos, materials.contactShadow, false, 0);
  pushMerged(beamGeos, materials.busHeadlightBeam, false, 6, true);

  return { parts };
}

export function createBusGeometryPool(): BusGeometryPool {
  const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.36, 16);
  wheelGeo.rotateX(Math.PI / 2);

  const rimGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.39, 12);
  rimGeo.rotateX(Math.PI / 2);

  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);

  const beamGeo = new THREE.PlaneGeometry(6.8, 3.8);
  beamGeo.rotateX(-Math.PI / 2);

  const opaqueBodyMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const emissiveMat = new THREE.MeshBasicMaterial({ vertexColors: true });

  const templates = new Map<BusModelId, BusModelTemplate>();
  const liveryMaterials = new Map<string, THREE.MeshStandardMaterial>();
  const basePool = { wheelGeo, rimGeo, shadowGeo, beamGeo, opaqueBodyMat, emissiveMat };

  return {
    wheelGeo,
    rimGeo,
    shadowGeo,
    beamGeo,
    opaqueBodyMat,
    emissiveMat,
    getTemplate: (modelId: BusModelId, materials: SceneMaterialLibrary): BusModelTemplate => {
      let tpl = templates.get(modelId);
      if (!tpl) {
        tpl = bakeBusTemplate(modelId, materials, basePool);
        templates.set(modelId, tpl);
      }
      return tpl;
    },
    getLiveryMaterial: (hex: string): THREE.MeshStandardMaterial => {
      const key = hex.toLowerCase();
      let mat = liveryMaterials.get(key);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          roughness: 0.34,
          metalness: 0.24,
        });
        liveryMaterials.set(key, mat);
      }
      return mat;
    },
    dispose: () => {
      wheelGeo.dispose();
      rimGeo.dispose();
      shadowGeo.dispose();
      beamGeo.dispose();
      opaqueBodyMat.dispose();
      emissiveMat.dispose();
      for (const tpl of templates.values()) {
        for (const p of tpl.parts) p.geometry.dispose();
      }
      templates.clear();
      for (const m of liveryMaterials.values()) m.dispose();
      liveryMaterials.clear();
    },
  };
}

function createVehicleBadgeSprite(
  lineCode: string,
  lineColorHex: string,
  modelId: BusModelId
): {
  sprite: THREE.Sprite;
  updateLoad: (occupancy: number, capacity: number) => void;
  dispose: () => void;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 248;
  canvas.height = 84;
  const ctx = canvas.getContext('2d')!;

  const isTram = modelId.startsWith('tram');
  const isTrolley = modelId.startsWith('trolleybus');
  const modeGlyph = isTram ? 'Тр' : isTrolley ? 'Тб' : 'А';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    alphaTest: 0.1,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(0, 12.2, 0);
  sprite.scale.set(22, 7.5, 1);
  sprite.renderOrder = 24;

  let lastOcc = -1;
  let lastCap = -1;

  const updateLoad = (occupancy: number, capacity: number) => {
    if (occupancy === lastOcc && capacity === lastCap) return;
    lastOcc = occupancy;
    lastCap = capacity;

    const ratio = capacity > 0 ? Math.min(1, occupancy / capacity) : 0;
    const loadColor =
      ratio >= 0.85 ? '#fb7185' : ratio >= 0.5 ? '#fbbf24' : '#34d399';

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Card background
    ctx.fillStyle = 'rgba(11, 18, 33, 0.95)';
    ctx.strokeStyle = lineColorHex;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(6, 6, 236, 72, 14);
    ctx.fill();
    ctx.stroke();

    // Left colored mode tab
    ctx.fillStyle = lineColorHex;
    ctx.beginPath();
    ctx.roundRect(12, 12, 42, 60, 8);
    ctx.fill();

    ctx.font = '900 22px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#0B1221';
    ctx.fillText(modeGlyph, 33, 43);

    // Top row: lineCode + live passenger occupancy/capacity
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '800 26px "JetBrains Mono", monospace';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(lineCode, 64, 33);

    ctx.textAlign = 'right';
    ctx.font = '800 24px "JetBrains Mono", monospace';
    ctx.fillStyle = occupancy > 0 ? loadColor : '#94A3B8';
    ctx.fillText(`${occupancy}/${capacity}`, 230, 33);

    // Bottom occupancy progress bar
    const barX = 64;
    const barY = 54;
    const barW = 166;
    const barH = 12;
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 6);
    ctx.fill();

    if (ratio > 0) {
      ctx.fillStyle = loadColor;
      ctx.beginPath();
      ctx.roundRect(barX, barY, Math.max(8, barW * ratio), barH, 6);
      ctx.fill();
    }

    tex.needsUpdate = true;
  };

  updateLoad(0, 50);

  return {
    sprite,
    updateLoad,
    dispose: () => {
      tex.dispose();
      mat.dispose();
    },
  };
}

/**
 * Builds sculpted 3D models for all 8 fleet vehicles from baked shared-buffer templates
 * plus a camera-zoom-scaled floating route + live passenger load badge sprite.
 */
export function buildBusModel(
  modelId: BusModelId,
  lineColorHex: string,
  lineCode: string,
  pool: BusGeometryPool,
  materials: SceneMaterialLibrary
): {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  badgeSprite: THREE.Sprite;
  headlightBeamMesh: THREE.Mesh | null;
  updateLoad: (occupancy: number, capacity: number) => void;
  dispose: () => void;
} {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const tpl = pool.getTemplate(modelId, materials);
  const liveryMat = pool.getLiveryMaterial(lineColorHex);
  let headlightBeamMesh: THREE.Mesh | null = null;

  for (const part of tpl.parts) {
    const mesh = new THREE.Mesh(
      part.geometry,
      part.material === 'livery' ? liveryMat : part.material
    );
    mesh.castShadow = false;
    mesh.receiveShadow = part.receiveShadow;
    mesh.renderOrder = part.renderOrder;
    // Static local identity matrix inside bodyGroup — only bodyGroup/root move
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    bodyGroup.add(mesh);
    if (part.isHeadlightBeam) {
      headlightBeamMesh = mesh;
    }
  }

  const badge = createVehicleBadgeSprite(lineCode, lineColorHex, modelId);
  root.add(badge.sprite);

  return {
    group: root,
    bodyGroup,
    badgeSprite: badge.sprite,
    headlightBeamMesh,
    updateLoad: badge.updateLoad,
    dispose: () => {
      // Template geometries & livery materials are owned and disposed by BusGeometryPool
      badge.dispose();
    },
  };
}
