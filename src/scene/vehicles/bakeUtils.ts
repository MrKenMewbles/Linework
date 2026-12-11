import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SceneMaterialLibrary } from '../materials';
import type { BakedMeshPart, BusGeometryPool } from './types';

/** Sentinel material: meshes tagged with this receive the dynamic line livery material. */
export const LIVERY_SENTINEL = new THREE.MeshBasicMaterial();

/** Sentinel material: meshes tagged with this become LOD-switchable glass (translucent close, opaque far). */
export const GLASS_SENTINEL = new THREE.MeshBasicMaterial({ color: 0x162235 });

/** Helper to create an emissive color-tagged sentinel material for baking unlit lights/displays. */
export function makeEmissiveTag(hex: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: hex });
  m.userData = { bakeEmissive: true };
  return m;
}

/** Helper to create an opaque vertex-color-tagged material for baking body/interior parts. */
export function makeOpaqueTag(hex: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color: hex });
}

export function normalizeForMerge(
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

/**
 * Bakes any Three.js Group (supporting both Mesh and InstancedMesh) into minimal merged
 * BufferGeometries grouped by livery, opaque vertex-colored body, emissive lights, glass,
 * contact shadow, and headlight beam. Disposes all temporary non-shared geometries.
 */
export function bakeGroupToParts(
  root: THREE.Group,
  materials: SceneMaterialLibrary,
  pool: Pick<
    BusGeometryPool,
    'wheelGeo' | 'rimGeo' | 'shadowGeo' | 'beamGeo'
  >
): BakedMeshPart[] {
  root.updateMatrixWorld(true);

  const liveryGeos: THREE.BufferGeometry[] = [];
  const opaqueBodyGeos: THREE.BufferGeometry[] = [];
  const emissiveGeos: THREE.BufferGeometry[] = [];
  const glassGeos: THREE.BufferGeometry[] = [];
  const contactShadowGeos: THREE.BufferGeometry[] = [];
  const beamGeos: THREE.BufferGeometry[] = [];
  const rawGeosToDispose = new Set<THREE.BufferGeometry>();

  const ledBrightColor = new THREE.Color(0xfbbf24);
  const tailBrightColor = new THREE.Color(0xff5252);
  const headBrightColor = new THREE.Color(0xfef9c3);
  const electricBrightColor = new THREE.Color(0x34d399);
  const fallbackOpaqueColor = new THREE.Color(0x334155);
  const tmpInstMatrix = new THREE.Matrix4();
  const tmpCombinedMatrix = new THREE.Matrix4();

  const collectGeometry = (
    geometry: THREE.BufferGeometry,
    mat: THREE.Material,
    worldMatrix: THREE.Matrix4
  ) => {
    if (mat === LIVERY_SENTINEL) {
      liveryGeos.push(normalizeForMerge(geometry, worldMatrix));
    } else if (mat === GLASS_SENTINEL) {
      glassGeos.push(normalizeForMerge(geometry, worldMatrix));
    } else if (mat === materials.contactShadow) {
      contactShadowGeos.push(normalizeForMerge(geometry, worldMatrix));
    } else if (mat === materials.busHeadlightBeam) {
      beamGeos.push(normalizeForMerge(geometry, worldMatrix));
    } else if (mat.userData?.bakeEmissive) {
      const col = (mat as THREE.MeshBasicMaterial).color ?? headBrightColor;
      emissiveGeos.push(normalizeForMerge(geometry, worldMatrix, col));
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
      emissiveGeos.push(normalizeForMerge(geometry, worldMatrix, col));
    } else {
      const col = (mat as THREE.MeshStandardMaterial).color ?? fallbackOpaqueColor;
      opaqueBodyGeos.push(normalizeForMerge(geometry, worldMatrix, col));
    }
  };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;

    if (obj instanceof THREE.InstancedMesh) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, tmpInstMatrix);
        tmpCombinedMatrix.multiplyMatrices(obj.matrixWorld, tmpInstMatrix);
        collectGeometry(obj.geometry, mat, tmpCombinedMatrix);
      }
    } else {
      collectGeometry(obj.geometry, mat, obj.matrixWorld);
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
    material: BakedMeshPart['material'],
    receiveShadow: boolean,
    renderOrder: number,
    isHeadlightBeam = false,
    isGlass = false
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
        isGlass,
      });
    }
  };

  pushMerged(liveryGeos, 'livery', true, 0);
  pushMerged(opaqueBodyGeos, 'opaque', true, 0);
  pushMerged(emissiveGeos, 'emissive', false, 0);
  pushMerged(glassGeos, 'glass', false, 2, false, true);
  pushMerged(contactShadowGeos, 'contactShadow', false, 0);
  pushMerged(beamGeos, 'headlightBeam', false, 6, true);

  return parts;
}

export function addWheelPair(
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

export function addTrolleyPoles(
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

export function addTramPantograph(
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

  const pan = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.15, 1.9), materials.busLedDisplay);
  pan.position.set(xPos, roofY + 3.0, 0);
  parent.add(pan);
}

function buildHollowSideWallShape(
  length: number,
  height: number,
  isFront: boolean,
  isRear: boolean,
  noseRake: number,
  isTram: boolean
): {
  shape: THREE.Shape;
  winStartX: number;
  winEndX: number;
  winBotY: number;
  winTopY: number;
  frontBeltX: number;
  frontRoofX: number;
  beltY: number;
} {
  const halfL = length * 0.5;
  const baseY = 0.45;
  const topY = baseY + height;
  const beltY = baseY + height * 0.34;
  const frontBottomX = isFront ? halfL + 0.2 : halfL;
  const frontBeltX = isFront ? halfL + 0.18 : halfL;
  const frontRoofX = isFront ? halfL - noseRake : halfL;
  const rearX = -halfL;

  const shape = new THREE.Shape();
  shape.moveTo(rearX, baseY);
  shape.lineTo(frontBottomX, baseY);
  if (isFront) {
    shape.lineTo(frontBeltX, beltY);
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

  const winStartX = isRear && !isTram ? -halfL + Math.min(1.3, length * 0.18) : -halfL + 0.32;
  const winEndX = isFront ? halfL - noseRake - 0.12 : halfL - 0.26;
  const winH = height * 0.46;
  const winBotY = beltY + 0.04;
  const winTopY = Math.min(topY - 0.2, winBotY + winH);

  if (winEndX - winStartX > 0.6 && winTopY - winBotY > 0.4) {
    const hole = new THREE.Path();
    hole.moveTo(winStartX, winBotY);
    hole.lineTo(winStartX, winTopY);
    hole.lineTo(winEndX, winTopY);
    hole.lineTo(winEndX, winBotY);
    hole.closePath();
    shape.holes.push(hole);
  }

  return { shape, winStartX, winEndX, winBotY, winTopY, frontBeltX, frontRoofX, beltY };
}

export function buildBusSection(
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
  const halfW = width * 0.5;
  const baseY = 0.45;
  const topY = baseY + height;
  const outerT = 0.05;
  const innerT = 0.025;
  const innerHalfW = halfW - outerT - innerT;

  const { shape, winStartX, winEndX, winBotY, winTopY, frontBeltX, frontRoofX, beltY } =
    buildHollowSideWallShape(length, height, isFront, isRear, noseRake, isTram);

  // True hollow left & right side walls (outer livery + inner light cabin lining)
  const outerWallGeo = new THREE.ExtrudeGeometry(shape, {
    depth: outerT,
    bevelEnabled: false,
    curveSegments: 1,
  });
  const innerWallGeo = new THREE.ExtrudeGeometry(shape, {
    depth: innerT,
    bevelEnabled: false,
    curveSegments: 1,
  });

  for (const isRight of [true, false]) {
    const outerMesh = new THREE.Mesh(outerWallGeo, liveryMat);
    outerMesh.position.z = isRight ? halfW - outerT : -halfW;
    outerMesh.receiveShadow = true;
    section.add(outerMesh);

    const innerMesh = new THREE.Mesh(innerWallGeo, STD_INT_WALL);
    innerMesh.position.z = isRight ? innerHalfW : -(halfW - outerT);
    section.add(innerMesh);
  }

  // Roof skin & underbody chassis pan
  const roofStartX = isRear ? -halfL + 0.14 : -halfL;
  const roofEndX = isFront ? frontRoofX : halfL;
  const roofSkinLen = Math.max(1.2, roofEndX - roofStartX);
  const roofSkin = new THREE.Mesh(
    new THREE.BoxGeometry(roofSkinLen, 0.07, width - 0.02),
    liveryMat
  );
  roofSkin.position.set((roofStartX + roofEndX) * 0.5, topY - 0.035, 0);
  section.add(roofSkin);

  const roofCapLen = Math.max(1.0, roofSkinLen - 0.2);
  const roofCap = new THREE.Mesh(
    new THREE.BoxGeometry(roofCapLen, 0.14, width - 0.3),
    materials.busRoof
  );
  roofCap.position.set((roofStartX + roofEndX) * 0.5, topY + 0.07, 0);
  section.add(roofCap);

  const underbody = new THREE.Mesh(
    new THREE.BoxGeometry(length, 0.04, width - 0.06),
    materials.busTrim
  );
  underbody.position.set(0, baseY + 0.02, 0);
  section.add(underbody);

  if (isTram) {
    const stripeGeo = new THREE.BoxGeometry(length * 0.94, 0.3, 0.02);
    for (const side of [-1, 1]) {
      const stripe = new THREE.Mesh(stripeGeo, materials.busRoof);
      stripe.position.set(0, baseY + height * 0.24, side * (halfW + 0.008));
      section.add(stripe);
    }
  }

  // Thin left & right side window panes (GLASS_SENTINEL: translucent close, opaque far)
  const winLen = Math.max(1.0, winEndX - winStartX);
  const winH = Math.max(0.4, winTopY - winBotY);
  const winMidX = (winStartX + winEndX) * 0.5;
  const winMidY = (winBotY + winTopY) * 0.5;

  const sidePaneGeo = new THREE.PlaneGeometry(winLen, winH);
  for (const isRight of [true, false]) {
    const pane = new THREE.Mesh(sidePaneGeo, GLASS_SENTINEL);
    pane.position.set(winMidX, winMidY, isRight ? halfW - 0.03 : -(halfW - 0.03));
    if (!isRight) pane.rotation.y = Math.PI;
    section.add(pane);
  }

  // Side-only window mullions (never slice across the cabin aisle)
  const mullionCount = Math.max(2, Math.floor(winLen / 2.3));
  const mullionGeo = new THREE.BoxGeometry(0.11, winH + 0.03, 0.065);
  for (let i = 1; i < mullionCount; i++) {
    const mx = winStartX + (i / mullionCount) * winLen;
    for (const side of [-1, 1]) {
      const mullion = new THREE.Mesh(mullionGeo, materials.busTrim);
      mullion.position.set(mx, winMidY, side * (halfW - 0.025));
      section.add(mullion);
    }
  }

  if (hasHvac) {
    const hvacLen = isElectric ? length * 0.5 : length * 0.32;
    const hvacH = isElectric ? 0.42 : 0.36;
    const hvacPod = new THREE.Mesh(
      new THREE.BoxGeometry(hvacLen, hvacH, width * 0.58),
      isElectric ? materials.busRim : materials.busRoof
    );
    hvacPod.position.set(hvacOffsetX, topY + 0.14 + hvacH * 0.5, 0);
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

  if (isFront) {
    const rakeDx = frontBeltX - frontRoofX;
    const rakeDy = topY - beltY;
    const rakeAngle = Math.atan2(rakeDx, rakeDy);
    const windTotalLen = Math.hypot(rakeDx, rakeDy);

    // Lower front apron (below windshield beltline)
    const apronH = beltY - baseY;
    const apron = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, apronH, width - 0.06),
      liveryMat
    );
    apron.position.set(frontBeltX - 0.05, baseY + apronH * 0.5, 0);
    section.add(apron);

    const apronInner = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, apronH - 0.04, width - 0.15),
      STD_INT_WALL
    );
    apronInner.position.set(frontBeltX - 0.13, baseY + apronH * 0.5, 0);
    section.add(apronInner);

    // Thin sloped PlaneGeometry windshield (clear to see through in cabin view!)
    const hdrFrac = 0.2;
    const wsLen = windTotalLen * (1 - hdrFrac);
    const wsMidFrac = (1 - hdrFrac) * 0.5;
    const wsMidX = frontBeltX - rakeDx * wsMidFrac;
    const wsMidY = beltY + rakeDy * wsMidFrac;

    const windshield = new THREE.Mesh(
      new THREE.PlaneGeometry(width - 0.18, wsLen),
      GLASS_SENTINEL
    );
    windshield.position.set(wsMidX, wsMidY, 0);
    windshield.rotation.order = 'YXZ';
    windshield.rotation.y = Math.PI / 2;
    windshield.rotation.x = -rakeAngle;
    section.add(windshield);

    // Upper destination header box above windshield
    const hdrLen = windTotalLen * hdrFrac + 0.04;
    const hdrMidFrac = 1 - hdrFrac * 0.5;
    const hdrMidX = frontBeltX - rakeDx * hdrMidFrac;
    const hdrMidY = beltY + rakeDy * hdrMidFrac;
    const hdrBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, hdrLen, width - 0.1),
      materials.busTrim
    );
    hdrBox.position.set(hdrMidX - 0.03, hdrMidY, 0);
    hdrBox.rotation.z = rakeAngle;
    section.add(hdrBox);

    const destDisplay = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, Math.min(0.28, hdrLen * 0.7), width * 0.62),
      materials.busLedDisplay
    );
    destDisplay.position.set(hdrMidX + 0.04, hdrMidY, 0);
    destDisplay.rotation.z = rakeAngle;
    section.add(destDisplay);

    // Left & right sloped A-pillars framing the windshield
    const pillarGeo = new THREE.BoxGeometry(0.09, windTotalLen, 0.09);
    const pilMidX = (frontBeltX + frontRoofX) * 0.5;
    const pilMidY = (beltY + topY) * 0.5;
    for (const side of [-1, 1]) {
      const pillar = new THREE.Mesh(pillarGeo, materials.busTrim);
      pillar.position.set(pilMidX, pilMidY, side * (halfW - 0.055));
      pillar.rotation.z = rakeAngle;
      section.add(pillar);
    }

    const frontBumper = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.42, width + 0.08),
      materials.busTrim
    );
    frontBumper.position.set(frontBeltX + 0.06, baseY + 0.21, 0);
    section.add(frontBumper);

    const headGeo = new THREE.BoxGeometry(0.18, 0.24, 0.42);
    for (const side of [-1, 1]) {
      const hl = new THREE.Mesh(headGeo, materials.busHeadlight);
      hl.position.set(frontBeltX + 0.08, baseY + 0.56, side * (width * 0.34));
      section.add(hl);
    }

    if (!isTram) {
      const armGeo = new THREE.BoxGeometry(0.45, 0.08, 0.3);
      const mirrorGeo = new THREE.BoxGeometry(0.12, 0.42, 0.16);
      for (const side of [-1, 1]) {
        const arm = new THREE.Mesh(armGeo, materials.busTrim);
        arm.position.set(frontBeltX - 0.05, baseY + height * 0.58, side * (halfW + 0.12));
        section.add(arm);

        const mirror = new THREE.Mesh(mirrorGeo, materials.busTrim);
        mirror.position.set(frontBeltX + 0.14, baseY + height * 0.52, side * (halfW + 0.25));
        section.add(mirror);
      }
    }

    const beam = new THREE.Mesh(pool.beamGeo, materials.busHeadlightBeam);
    beam.position.set(halfL + 3.8, 0.14, 0);
    beam.renderOrder = 6;
    section.add(beam);
  }

  if (isRear) {
    const rearWallH = height - 0.08;
    const rearOuter = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, rearWallH, width - 0.06),
      liveryMat
    );
    rearOuter.position.set(-halfL + 0.04, baseY + rearWallH * 0.5, 0);
    section.add(rearOuter);

    const rearInner = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, rearWallH - 0.06, width - 0.15),
      STD_INT_WALL
    );
    rearInner.position.set(-halfL + 0.095, baseY + rearWallH * 0.5, 0);
    section.add(rearInner);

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

/**
 * Adds a hollow accordion bellows joint (left/right walls + roof + floor, open aisle inside)
 * so articulated buses and multi-section trams have an unobstructed interior passageway.
 */
export function addHollowBellowsJoint(
  parent: THREE.Group,
  xCenter: number,
  lengthX: number,
  height: number,
  width: number,
  mat: THREE.Material
): void {
  const baseY = 0.48;
  const wallT = 0.09;
  const halfW = width * 0.5;
  const h = height * 0.92;

  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(lengthX, h, wallT), mat);
    wall.position.set(xCenter, baseY + h * 0.5, side * (halfW - wallT * 0.5));
    parent.add(wall);
  }

  const roof = new THREE.Mesh(new THREE.BoxGeometry(lengthX, wallT, width), mat);
  roof.position.set(xCenter, baseY + h - wallT * 0.5, 0);
  parent.add(roof);

  const floor = new THREE.Mesh(new THREE.BoxGeometry(lengthX, wallT, width), mat);
  floor.position.set(xCenter, baseY + wallT * 0.5, 0);
  parent.add(floor);
}

const STD_INT_FLOOR = makeOpaqueTag(0x2f3744);
const STD_INT_WALL = makeOpaqueTag(0xdce3ec);
const STD_INT_DASH = makeOpaqueTag(0x1f2735);
const STD_INT_SEAT_SHELL = makeOpaqueTag(0x334155);
const STD_INT_SEAT_FABRIC = makeOpaqueTag(0x2563eb);
const STD_INT_POLE = makeOpaqueTag(0xfacc15);
const STD_INT_WHEEL = makeOpaqueTag(0x15181e);
const STD_INT_CHROME = makeOpaqueTag(0xcbd5e1);
const STD_INT_SCREEN = makeEmissiveTag(0x38bdf8);
const STD_INT_CEILING_LIGHT = makeEmissiveTag(0xfef3c7);

/**
 * Builds a clean, lightweight, LOD-culled vehicle interior (floor, driver cab with
 * dashboard + glowing cluster + steering wheel, passenger seats, yellow stanchions &
 * handrails, and ceiling light strips) for procedural bus/trolleybus/tram models.
 */
export function buildStandardInterior(
  root: THREE.Group,
  opts: {
    xMin: number;
    xMax: number;
    width: number;
    height: number;
    isTram?: boolean;
    hasDriverCab?: boolean;
  }
): void {
  const { xMin, xMax, width, height, isTram = false, hasDriverCab = true } = opts;
  const len = Math.max(2, xMax - xMin);
  const cx = (xMin + xMax) * 0.5;
  const floorY = 0.5;
  const ceilingY = 0.45 + height - 0.12;
  const innerW = width - 0.22;
  const halfInnerW = innerW * 0.5;

  const floor = new THREE.Mesh(new THREE.BoxGeometry(len, 0.04, innerW), STD_INT_FLOOR);
  floor.position.set(cx, floorY, 0);
  root.add(floor);

  const ceiling = new THREE.Mesh(new THREE.BoxGeometry(len - 0.2, 0.03, innerW), STD_INT_WALL);
  ceiling.position.set(cx, ceilingY, 0);
  root.add(ceiling);

  for (const lz of [-halfInnerW * 0.45, halfInnerW * 0.45]) {
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(1.5, len - 1.2), 0.025, 0.09),
      STD_INT_CEILING_LIGHT
    );
    strip.position.set(cx - 0.2, ceilingY - 0.02, lz);
    root.add(strip);
  }

  if (hasDriverCab) {
    const cabZ = isTram ? 0 : -halfInnerW * 0.55;
    const dashX = xMax - 0.58;
    const dashW = isTram ? innerW * 0.72 : innerW * 0.44;

    const dashBase = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.58, dashW), STD_INT_DASH);
    dashBase.position.set(dashX, floorY + 0.32, cabZ);
    root.add(dashBase);

    const dashTop = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.07, dashW), STD_INT_DASH);
    dashTop.position.set(dashX + 0.04, floorY + 0.64, cabZ);
    dashTop.rotation.z = -0.14;
    root.add(dashTop);

    const cluster = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.2, Math.min(0.46, dashW * 0.5)),
      STD_INT_SCREEN
    );
    cluster.position.set(dashX - 0.26, floorY + 0.68, cabZ);
    cluster.rotation.z = -0.32;
    root.add(cluster);

    if (!isTram) {
      const col = new THREE.Group();
      col.position.set(dashX - 0.45, floorY + 0.72, cabZ);
      col.rotation.z = 0.55;
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.042, 0.42, 8), STD_INT_DASH);
      shaft.position.y = -0.21;
      col.add(shaft);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.022, 6, 14), STD_INT_WHEEL);
      rim.rotation.x = Math.PI / 2;
      col.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.07, 0.04, 8), STD_INT_CHROME);
      col.add(hub);
      root.add(col);
    } else {
      const lever = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.34, 6), STD_INT_CHROME);
      lever.position.set(dashX - 0.2, floorY + 0.74, -0.32);
      lever.rotation.z = 0.22;
      root.add(lever);
    }

    const drvSeat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.1, 0.44), STD_INT_SEAT_FABRIC);
    drvSeat.position.set(dashX - 0.96, floorY + 0.45, cabZ);
    root.add(drvSeat);

    const drvBack = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.68, 0.44), STD_INT_SEAT_SHELL);
    drvBack.position.set(dashX - 1.18, floorY + 0.78, cabZ);
    drvBack.rotation.z = 0.14;
    root.add(drvBack);

    const cabWall = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.92, dashW), STD_INT_DASH);
    cabWall.position.set(dashX - 1.48, floorY + 0.48, cabZ);
    root.add(cabWall);
  }

  const seatStartX = xMin + 0.65;
  const seatEndX = hasDriverCab ? xMax - 2.45 : xMax - 0.65;
  const zOffsets =
    width < 2.25
      ? [-halfInnerW + 0.28, halfInnerW - 0.28]
      : [-halfInnerW + 0.25, -halfInnerW + 0.66, halfInnerW - 0.66, halfInnerW - 0.25];

  const rowCount = Math.max(1, Math.floor((seatEndX - seatStartX) / 0.92));
  const seatPositions: Array<{ x: number; z: number }> = [];
  for (let r = 0; r <= rowCount; r++) {
    const sx = seatStartX + r * 0.92;
    if (sx > seatEndX) break;
    for (const sz of zOffsets) {
      seatPositions.push({ x: sx, z: sz });
    }
  }

  if (seatPositions.length > 0) {
    const panGeo = new THREE.BoxGeometry(0.38, 0.06, 0.36);
    const backGeo = new THREE.BoxGeometry(0.05, 0.52, 0.36);
    const grabGeo = new THREE.BoxGeometry(0.05, 0.045, 0.2);
    const imPan = new THREE.InstancedMesh(panGeo, STD_INT_SEAT_FABRIC, seatPositions.length);
    const imBack = new THREE.InstancedMesh(backGeo, STD_INT_SEAT_SHELL, seatPositions.length);
    const imGrab = new THREE.InstancedMesh(grabGeo, STD_INT_POLE, seatPositions.length);
    const dummy = new THREE.Object3D();

    seatPositions.forEach((s, i) => {
      dummy.position.set(s.x, floorY + 0.42, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      imPan.setMatrixAt(i, dummy.matrix);

      dummy.position.set(s.x - 0.17, floorY + 0.68, s.z);
      dummy.rotation.set(0, 0, 0.14);
      dummy.updateMatrix();
      imBack.setMatrixAt(i, dummy.matrix);

      dummy.position.set(s.x - 0.21, floorY + 0.96, s.z);
      dummy.updateMatrix();
      imGrab.setMatrixAt(i, dummy.matrix);
    });
    root.add(imPan, imBack, imGrab);
  }

  const railLen = Math.max(1.2, (hasDriverCab ? xMax - 2.1 : xMax - 0.5) - (xMin + 0.6));
  const railCenterX = (xMin + 0.6 + (hasDriverCab ? xMax - 2.1 : xMax - 0.5)) * 0.5;
  const railY = Math.min(ceilingY - 0.42, 2.16);
  for (const rz of [-0.38, 0.38]) {
    const rail = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.018, railLen, 6),
      STD_INT_POLE
    );
    rail.rotation.z = Math.PI / 2;
    rail.position.set(railCenterX, railY, rz);
    root.add(rail);
  }

  const poleH = ceilingY - floorY;
  const poleCount = Math.max(2, Math.floor(railLen / 2.2));
  for (let i = 0; i <= poleCount; i++) {
    const px = xMin + 0.8 + (i / poleCount) * Math.max(0.5, railLen - 0.4);
    for (const pz of [-0.38, 0.38]) {
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.018, 0.018, poleH, 6),
        STD_INT_POLE
      );
      pole.position.set(px, floorY + poleH * 0.5, pz);
      root.add(pole);
    }
  }
}
