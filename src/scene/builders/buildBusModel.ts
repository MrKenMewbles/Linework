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
}

interface BusModelTemplate {
  parts: BakedMeshPart[];
}

/**
 * Shared procedural vehicle geometry & livery material pool.
 * Bakes each of the 8 vehicle models once into material-grouped merged BufferGeometries
 * (~7-10 meshes per vehicle instead of 20-45), drastically cutting draw calls and matrix updates.
 */
export interface BusGeometryPool {
  wheelGeo: THREE.CylinderGeometry;
  rimGeo: THREE.CylinderGeometry;
  shadowGeo: THREE.PlaneGeometry;
  beamGeo: THREE.PlaneGeometry;
  getTemplate: (modelId: BusModelId, materials: SceneMaterialLibrary) => BusModelTemplate;
  getLiveryMaterial: (hex: string) => THREE.MeshStandardMaterial;
  dispose: () => void;
}

const LIVERY_SENTINEL = new THREE.MeshBasicMaterial();

function normalizeForMerge(
  src: THREE.BufferGeometry,
  matrixWorld: THREE.Matrix4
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
  // Keep only the standard attributes so mergeGeometries never fails on mismatched extra attributes
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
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
    wheel.position.set(xPos, 1.0 * scale, side * halfTrackZ);
    wheel.scale.setScalar(scale);
    wheel.castShadow = true;
    parent.add(wheel);

    const rim = new THREE.Mesh(pool.rimGeo, materials.busRim);
    rim.position.set(xPos, 1.0 * scale, side * halfTrackZ);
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
  const basePlate = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.45, 2.3), materials.busTrim);
  basePlate.position.set(baseX, roofY + 0.25, 0);
  parent.add(basePlate);

  const poleGeo = new THREE.CylinderGeometry(0.11, 0.14, 9.2, 8);
  const shoeGeo = new THREE.BoxGeometry(0.55, 0.28, 0.35);

  for (const side of [-0.72, 0.72]) {
    const pole = new THREE.Mesh(poleGeo, materials.busRim);
    pole.position.set(baseX - 3.3, roofY + 3.1, side);
    pole.rotation.z = 0.78;
    parent.add(pole);

    const shoe = new THREE.Mesh(shoeGeo, materials.busLedDisplay);
    shoe.position.set(baseX - 6.6, roofY + 6.3, side);
    parent.add(shoe);
  }
}

function addTramPantograph(
  parent: THREE.Group,
  xPos: number,
  roofY: number,
  materials: SceneMaterialLibrary
): void {
  const base = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.4, 2.0), materials.busTrim);
  base.position.set(xPos, roofY + 0.2, 0);
  parent.add(base);

  const armGeo = new THREE.BoxGeometry(0.18, 2.8, 0.18);
  for (const side of [-0.6, 0.6]) {
    const lowerFront = new THREE.Mesh(armGeo, materials.busRim);
    lowerFront.position.set(xPos + 0.65, roofY + 1.35, side);
    lowerFront.rotation.z = -0.52;
    parent.add(lowerFront);

    const lowerRear = new THREE.Mesh(armGeo, materials.busRim);
    lowerRear.position.set(xPos - 0.65, roofY + 1.35, side);
    lowerRear.rotation.z = 0.52;
    parent.add(lowerRear);

    const upperFront = new THREE.Mesh(armGeo, materials.busRim);
    upperFront.position.set(xPos + 0.65, roofY + 3.45, side);
    upperFront.rotation.z = 0.52;
    parent.add(upperFront);

    const upperRear = new THREE.Mesh(armGeo, materials.busRim);
    upperRear.position.set(xPos - 0.65, roofY + 3.45, side);
    upperRear.rotation.z = -0.52;
    parent.add(upperRear);
  }

  // Overhead collector pan
  const pan = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.24, 3.1), materials.busLedDisplay);
  pan.position.set(xPos, roofY + 4.55, 0);
  parent.add(pan);
}

function createSculptedHullGeometry(
  length: number,
  width: number,
  height: number,
  isFront: boolean,
  isRear: boolean,
  noseRake = 1.25
): THREE.ExtrudeGeometry {
  const halfL = length * 0.5;
  const baseY = 0.85;
  const topY = baseY + height;
  const frontBottomX = isFront ? halfL + 0.45 : halfL;
  const frontBeltX = isFront ? halfL + 0.35 : halfL;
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
    shape.lineTo(rearX + 0.22, topY);
    shape.lineTo(rearX, topY - 0.35);
  } else {
    shape.lineTo(rearX, topY);
  }
  shape.closePath();

  const extrudeDepth = width - 0.16;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.08,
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
    noseRake = 1.25,
    hasHvac = true,
    hvacOffsetX = -length * 0.16,
    isElectric = false,
    isTram = false,
  } = options;

  const section = new THREE.Group();
  const halfL = length * 0.5;
  const baseY = 0.85;
  const topY = baseY + height;

  // 1. Primary sculpted beveled hull
  const hullGeo = createSculptedHullGeometry(length, width, height, isFront, isRear, noseRake);
  const hull = new THREE.Mesh(hullGeo, liveryMat);
  hull.castShadow = true;
  hull.receiveShadow = true;
  section.add(hull);

  // Cream/white upper stripe on trams for classic European streetcar contrast
  if (isTram) {
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(length * 0.94, 0.52, width + 0.04),
      materials.busRoof
    );
    stripe.position.set(0, baseY + height * 0.38, 0);
    section.add(stripe);
  }

  // 2. Contrasting white/metallic roof crown plate
  const roofStartX = isRear ? -halfL + 0.32 : -halfL + 0.1;
  const roofEndX = isFront ? halfL - noseRake - 0.22 : halfL - 0.1;
  const roofLen = Math.max(1.8, roofEndX - roofStartX);
  const roofCap = new THREE.Mesh(
    new THREE.BoxGeometry(roofLen, 0.24, width - 0.5),
    materials.busRoof
  );
  roofCap.position.set((roofStartX + roofEndX) * 0.5, topY + 0.12, 0);
  roofCap.castShadow = true;
  section.add(roofCap);

  // 3. Asymmetric dark side windows
  const winStartX = isRear && !isTram ? -halfL + Math.min(2.1, length * 0.2) : -halfL + 0.45;
  const winEndX = isFront ? halfL - noseRake - 0.15 : halfL - 0.4;
  const winLen = Math.max(1.4, winEndX - winStartX);
  const winH = height * 0.44;
  const winY = baseY + height * 0.65;

  const sideWindow = new THREE.Mesh(
    new THREE.BoxGeometry(winLen, winH, width + 0.06),
    materials.busGlass
  );
  sideWindow.position.set((winStartX + winEndX) * 0.5, winY, 0);
  section.add(sideWindow);

  const mullionCount = Math.max(2, Math.floor(winLen / 3.0));
  const mullionGeo = new THREE.BoxGeometry(0.2, winH + 0.04, width + 0.1);
  for (let i = 1; i < mullionCount; i++) {
    const mx = winStartX + (i / mullionCount) * winLen;
    const mullion = new THREE.Mesh(mullionGeo, materials.busTrim);
    mullion.position.set(mx, winY, 0);
    section.add(mullion);
  }

  // 4. Rooftop HVAC / electric battery pod
  if (hasHvac) {
    const hvacLen = isElectric ? length * 0.52 : length * 0.34;
    const hvacH = isElectric ? 0.72 : 0.62;
    const hvacPod = new THREE.Mesh(
      new THREE.BoxGeometry(hvacLen, hvacH, width * 0.58),
      isElectric ? materials.busRim : materials.busRoof
    );
    hvacPod.position.set(hvacOffsetX, topY + 0.22 + hvacH * 0.5, 0);
    hvacPod.castShadow = true;
    section.add(hvacPod);

    if (isElectric) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(hvacLen * 0.82, 0.14, width * 0.62),
        materials.busElectricAccent
      );
      rail.position.set(hvacOffsetX, topY + 0.22 + hvacH * 0.5, 0);
      section.add(rail);
    } else {
      const fanGrille = new THREE.Mesh(
        new THREE.BoxGeometry(hvacLen * 0.55, 0.1, width * 0.42),
        materials.busTrim
      );
      fanGrille.position.set(hvacOffsetX - hvacLen * 0.1, topY + 0.24 + hvacH, 0);
      section.add(fanGrille);
    }
  }

  // 5. FRONT (+X): Panoramic windshield, amber LED destination display, headlights + beam
  if (isFront) {
    const rakeDx = noseRake + 0.35;
    const rakeDy = height * 0.66;
    const rakeAngle = Math.atan2(rakeDx, rakeDy);
    const windLen = Math.hypot(rakeDx, rakeDy);

    const windshield = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, windLen * 0.88, width - 0.3),
      materials.busGlass
    );
    windshield.position.set(
      halfL + 0.35 - rakeDx * 0.5 + 0.06,
      baseY + height * 0.34 + rakeDy * 0.5,
      0
    );
    windshield.rotation.z = rakeAngle;
    section.add(windshield);

    const destDisplay = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.5, width * 0.62),
      materials.busLedDisplay
    );
    destDisplay.position.set(halfL - noseRake + 0.25, topY - 0.38, 0);
    destDisplay.rotation.z = rakeAngle;
    section.add(destDisplay);

    const frontBumper = new THREE.Mesh(
      new THREE.BoxGeometry(0.52, 0.74, width + 0.14),
      materials.busTrim
    );
    frontBumper.position.set(halfL + 0.42, baseY + 0.36, 0);
    section.add(frontBumper);

    const headGeo = new THREE.BoxGeometry(0.32, 0.44, 0.78);
    for (const side of [-1, 1]) {
      const hl = new THREE.Mesh(headGeo, materials.busHeadlight);
      hl.position.set(halfL + 0.48, baseY + 1.0, side * (width * 0.34));
      section.add(hl);
    }

    if (!isTram) {
      const armGeo = new THREE.BoxGeometry(0.82, 0.16, 0.64);
      const mirrorGeo = new THREE.BoxGeometry(0.26, 0.74, 0.36);
      for (const side of [-1, 1]) {
        const arm = new THREE.Mesh(armGeo, materials.busTrim);
        arm.position.set(halfL + 0.18, baseY + height * 0.58, side * (width * 0.5 + 0.26));
        section.add(arm);

        const mirror = new THREE.Mesh(mirrorGeo, materials.busTrim);
        mirror.position.set(halfL + 0.5, baseY + height * 0.52, side * (width * 0.5 + 0.54));
        section.add(mirror);
      }
    }

    const beam = new THREE.Mesh(pool.beamGeo, materials.busHeadlightBeam);
    beam.position.set(halfL + 5.1, 0.22, 0);
    beam.renderOrder = 6;
    section.add(beam);
  }

  // 6. REAR (-X): Solid bulkhead, taillights
  if (isRear) {
    const rearBumper = new THREE.Mesh(
      new THREE.BoxGeometry(0.48, 0.78, width + 0.14),
      materials.busTrim
    );
    rearBumper.position.set(-halfL - 0.15, baseY + 0.38, 0);
    section.add(rearBumper);

    if (!isTram) {
      const slatGeo = new THREE.BoxGeometry(0.18, 0.22, width * 0.62);
      for (let s = 0; s < 3; s++) {
        const slat = new THREE.Mesh(slatGeo, materials.busTrim);
        slat.position.set(-halfL - 0.08, baseY + 1.2 + s * 0.42, 0);
        section.add(slat);
      }
    }

    const tailBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.26, 0.34, width * 0.86),
      materials.busTaillight
    );
    tailBar.position.set(-halfL - 0.12, baseY + 0.98, 0);
    section.add(tailBar);

    const cornerTailGeo = new THREE.BoxGeometry(0.42, 1.3, 0.44);
    for (const side of [-1, 1]) {
      const ct = new THREE.Mesh(cornerTailGeo, materials.busTaillight);
      ct.position.set(-halfL - 0.04, baseY + 1.78, side * (width * 0.44));
      section.add(ct);
    }

    const thirdBrake = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.26, width * 0.45),
      materials.busTaillight
    );
    thirdBrake.position.set(-halfL + 0.04, topY - 0.26, 0);
    section.add(thirdBrake);
  }

  return section;
}

function bakeBusTemplate(
  modelId: BusModelId,
  materials: SceneMaterialLibrary,
  pool: Pick<BusGeometryPool, 'wheelGeo' | 'rimGeo' | 'shadowGeo' | 'beamGeo'>
): BusModelTemplate {
  const tempRoot = new THREE.Group();
  const width = modelId === 'minibus' ? 3.85 : modelId.startsWith('tram') ? 4.35 : 4.65;
  const height = modelId === 'minibus' ? 3.9 : 4.65;

  if (modelId === 'minibus') {
    const main = buildBusSection(10.2, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.35,
      hasHvac: true,
      hvacOffsetX: -1.6,
    });
    tempRoot.add(main);
    addWheelPair(tempRoot, 3.0, width * 0.48, pool, materials, 0.84);
    addWheelPair(tempRoot, -3.1, width * 0.48, pool, materials, 0.84);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(13.2, 1, 6.0);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  } else if (modelId === 'articulated' || modelId === 'trolleybus_artic') {
    const isTrolley = modelId === 'trolleybus_artic';
    const frontSec = buildBusSection(12.2, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: false,
      noseRake: 1.25,
      hasHvac: true,
      hvacOffsetX: -1.4,
      isElectric: isTrolley,
    });
    frontSec.position.x = 6.4;
    tempRoot.add(frontSec);

    for (let r = -1; r <= 1; r++) {
      const rib = new THREE.Mesh(
        new THREE.BoxGeometry(0.58, height * 0.9, width - 0.36 - Math.abs(r) * 0.08),
        materials.busBellows
      );
      rib.position.set(-0.55 + r * 0.68, 0.9 + (height * 0.9) / 2, 0);
      rib.castShadow = true;
      tempRoot.add(rib);
    }

    const rearSec = buildBusSection(9.8, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: true,
      hasHvac: !isTrolley,
      hvacOffsetX: -1.2,
    });
    rearSec.position.x = -6.3;
    tempRoot.add(rearSec);

    if (isTrolley) {
      addTrolleyPoles(tempRoot, -5.8, 0.85 + height + 0.24, materials);
    }

    addWheelPair(tempRoot, 9.6, width * 0.48, pool, materials);
    addWheelPair(tempRoot, 2.2, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -7.8, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(27.5, 1, 7.6);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  } else if (modelId === 'trolleybus') {
    const main = buildBusSection(15.6, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.35,
      hasHvac: true,
      hvacOffsetX: 1.8,
      isElectric: true,
    });
    tempRoot.add(main);
    addTrolleyPoles(tempRoot, -3.2, 0.85 + height + 0.24, materials);

    addWheelPair(tempRoot, 4.8, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -4.8, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(19.0, 1, 7.4);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  } else if (modelId === 'tram_classic') {
    const main = buildBusSection(18.2, width, height + 0.1, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.15,
      hasHvac: false,
      isTram: true,
    });
    tempRoot.add(main);
    addTramPantograph(tempRoot, 2.4, 0.85 + height + 0.34, materials);

    for (const bx of [5.4, -5.4]) {
      const bogie = new THREE.Mesh(
        new THREE.BoxGeometry(3.8, 1.15, width * 0.86),
        materials.busTrim
      );
      bogie.position.set(bx, 0.62, 0);
      tempRoot.add(bogie);
    }

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(21.5, 1, 6.8);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  } else if (modelId === 'tram_modern') {
    const frontSec = buildBusSection(9.6, width, height + 0.15, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: false,
      noseRake: 1.8,
      hasHvac: true,
      hvacOffsetX: -1.1,
      isElectric: true,
      isTram: true,
    });
    frontSec.position.x = 10.6;
    tempRoot.add(frontSec);

    const midSec = buildBusSection(8.4, width, height + 0.15, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: false,
      hasHvac: false,
      isTram: true,
    });
    midSec.position.x = 0;
    tempRoot.add(midSec);

    const rearSec = buildBusSection(9.4, width, height + 0.15, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: true,
      hasHvac: true,
      hvacOffsetX: 0.8,
      isElectric: true,
      isTram: true,
    });
    rearSec.position.x = -10.5;
    tempRoot.add(rearSec);

    for (const gx of [5.0, -5.0]) {
      const joint = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, height * 0.92, width - 0.35),
        materials.busBellows
      );
      joint.position.set(gx, 0.9 + (height * 0.92) / 2, 0);
      tempRoot.add(joint);
    }

    addTramPantograph(tempRoot, 0.2, 0.85 + height + 0.38, materials);

    for (const bx of [11.2, 0, -11.2]) {
      const bogie = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 1.05, width * 0.84),
        materials.busTrim
      );
      bogie.position.set(bx, 0.58, 0);
      tempRoot.add(bogie);
    }

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(32.0, 1, 6.8);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  } else if (modelId === 'electric') {
    const main = buildBusSection(16.4, width + 0.1, height + 0.15, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.75,
      hasHvac: true,
      hvacOffsetX: -1.8,
      isElectric: true,
    });
    tempRoot.add(main);

    addWheelPair(tempRoot, 5.1, width * 0.49, pool, materials);
    addWheelPair(tempRoot, -5.0, width * 0.49, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(19.8, 1, 7.5);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  } else {
    const main = buildBusSection(15.2, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.25,
      hasHvac: true,
      hvacOffsetX: -2.4,
    });
    tempRoot.add(main);

    addWheelPair(tempRoot, 4.6, width * 0.48, pool, materials);
    addWheelPair(tempRoot, -4.6, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(18.5, 1, 7.4);
    shadow.position.y = 0.08;
    tempRoot.add(shadow);
  }

  tempRoot.updateMatrixWorld(true);

  const buckets = new Map<
    string,
    {
      material: THREE.Material | 'livery';
      castShadow: boolean;
      receiveShadow: boolean;
      renderOrder: number;
      geos: THREE.BufferGeometry[];
    }
  >();
  const rawGeosToDispose = new Set<THREE.BufferGeometry>();

  tempRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material as THREE.Material;
    const isLivery = mat === LIVERY_SENTINEL;
    const key = `${isLivery ? 'livery' : mat.uuid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${obj.renderOrder}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: isLivery ? 'livery' : mat,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        renderOrder: obj.renderOrder,
        geos: [],
      };
      buckets.set(key, bucket);
    }
    bucket.geos.push(normalizeForMerge(obj.geometry, obj.matrixWorld));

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
  for (const bucket of buckets.values()) {
    const merged = mergeGeometries(bucket.geos, false);
    for (const g of bucket.geos) g.dispose();
    if (merged) {
      merged.computeBoundingSphere();
      parts.push({
        geometry: merged,
        material: bucket.material,
        castShadow: bucket.castShadow,
        receiveShadow: bucket.receiveShadow,
        renderOrder: bucket.renderOrder,
      });
    }
  }

  return { parts };
}

export function createBusGeometryPool(): BusGeometryPool {
  const wheelGeo = new THREE.CylinderGeometry(1.0, 1.0, 0.72, 16);
  wheelGeo.rotateX(Math.PI / 2);

  const rimGeo = new THREE.CylinderGeometry(0.54, 0.54, 0.76, 12);
  rimGeo.rotateX(Math.PI / 2);

  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);

  const beamGeo = new THREE.PlaneGeometry(9.5, 6.2);
  beamGeo.rotateX(-Math.PI / 2);

  const templates = new Map<BusModelId, BusModelTemplate>();
  const liveryMaterials = new Map<string, THREE.MeshStandardMaterial>();
  const basePool = { wheelGeo, rimGeo, shadowGeo, beamGeo };

  return {
    wheelGeo,
    rimGeo,
    shadowGeo,
    beamGeo,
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
  updateLoad: (occupancy: number, capacity: number) => void;
  dispose: () => void;
} {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const tpl = pool.getTemplate(modelId, materials);
  const liveryMat = pool.getLiveryMaterial(lineColorHex);

  for (const part of tpl.parts) {
    const mesh = new THREE.Mesh(
      part.geometry,
      part.material === 'livery' ? liveryMat : part.material
    );
    mesh.castShadow = part.castShadow;
    mesh.receiveShadow = part.receiveShadow;
    mesh.renderOrder = part.renderOrder;
    // Static local identity matrix inside bodyGroup — only bodyGroup/root move
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    bodyGroup.add(mesh);
  }

  const badge = createVehicleBadgeSprite(lineCode, lineColorHex, modelId);
  root.add(badge.sprite);

  return {
    group: root,
    bodyGroup,
    badgeSprite: badge.sprite,
    updateLoad: badge.updateLoad,
    dispose: () => {
      // Template geometries & livery materials are owned and disposed by BusGeometryPool
      badge.dispose();
    },
  };
}
