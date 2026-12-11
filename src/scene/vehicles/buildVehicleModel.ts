import * as THREE from 'three';
import type { BusModelId } from '../../core/commands';
import type { SceneMaterialLibrary } from '../materials';
import { createVehicleBadgeSprite } from './badgeSprite';
import type {
  BakedMaterialSlot,
  BuiltVehicleHandle,
  BusGeometryPool,
  DoorLeafRuntimeState,
  VehicleLightsRig,
  VehicleTemplate,
} from './types';

function initDoorInstanceMatrices(
  mesh: THREE.InstancedMesh,
  leaves: DoorLeafRuntimeState[]
): void {
  const arr = mesh.instanceMatrix.array as Float32Array;
  arr.fill(0);
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    const o = i * 16;
    arr[o + 0] = leaf.leafW;
    arr[o + 5] = 1;
    arr[o + 10] = 1;
    arr[o + 12] = leaf.currentX;
    arr[o + 14] = leaf.currentZ;
    arr[o + 15] = 1;
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  if (mesh.boundingSphere) {
    mesh.boundingSphere.radius += 1.0;
  }
}

/**
 * Instantiates a 3D vehicle from the modular registry + shared `BusGeometryPool`.
 *
 * Hierarchy:
 * - `group` (world position)
 *   - `bodyGroup` (yaw + distance scale)
 *     - `chassisGroup` (unsprung wheels/bogies, contact shadow, road headlight beam — stays flat on Y=0)
 *     - `sprungGroup` (suspension roll/pitch: static body, animated doors, signal lights, interiorGroup)
 *       - `interiorGroup` (LOD-culled cabin & seats — 0 draw calls when hidden)
 *   - `badgeSprite`
 *
 * Draw-call budget: <= 8 visible meshes at far LOD (`setInteriorVisible(false)`),
 * <= 12 visible meshes at close LOD (`setInteriorVisible(true)`).
 */
export function buildBusModel(
  modelId: BusModelId,
  lineColorHex: string,
  lineCode: string,
  pool: BusGeometryPool,
  materials: SceneMaterialLibrary
): BuiltVehicleHandle {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  const chassisGroup = new THREE.Group();
  const sprungGroup = new THREE.Group();
  const interiorGroup = new THREE.Group();

  bodyGroup.rotation.order = 'YXZ';
  sprungGroup.rotation.order = 'YXZ';
  interiorGroup.visible = false;

  sprungGroup.add(interiorGroup);
  bodyGroup.add(chassisGroup);
  bodyGroup.add(sprungGroup);
  root.add(bodyGroup);

  const liveryMat = pool.getLiveryMaterial(lineColorHex);
  const chassisMeshes: THREE.Mesh[] = [];
  const exteriorMeshes: THREE.Mesh[] = [];
  const interiorMeshes: THREE.Mesh[] = [];
  const glassMeshes: THREE.Mesh[] = [];
  const doorLeaves: DoorLeafRuntimeState[] = [];
  const lightsRig: VehicleLightsRig = {
    leftBlinker: null,
    rightBlinker: null,
    brakeLights: null,
  };

  let doorFarMesh: THREE.InstancedMesh | null = null;
  let doorCloseFrameMesh: THREE.InstancedMesh | null = null;
  let doorCloseGlassMesh: THREE.InstancedMesh | null = null;
  let headlightBeamMesh: THREE.Mesh | null = null;

  let lastInteriorVisible = false;
  let lastDoorOpen = 0;
  let lastLeftBlinker = false;
  let lastRightBlinker = false;
  let lastBrake = false;

  const resolveMaterial = (slot: BakedMaterialSlot): THREE.Material => {
    if (slot === 'livery') return liveryMat;
    if (slot === 'opaque') return pool.opaqueBodyMat;
    if (slot === 'emissive') return pool.emissiveMat;
    if (slot === 'glass') return lastInteriorVisible ? pool.closeGlassMat : pool.farGlassMat;
    if (slot === 'contactShadow') return materials.contactShadow;
    if (slot === 'headlightBeam') return materials.busHeadlightBeam;
    return slot;
  };

  const clearDoorMeshes = () => {
    if (doorFarMesh) {
      sprungGroup.remove(doorFarMesh);
      doorFarMesh.dispose();
      doorFarMesh = null;
    }
    if (doorCloseFrameMesh) {
      sprungGroup.remove(doorCloseFrameMesh);
      doorCloseFrameMesh.dispose();
      doorCloseFrameMesh = null;
    }
    if (doorCloseGlassMesh) {
      sprungGroup.remove(doorCloseGlassMesh);
      doorCloseGlassMesh.dispose();
      doorCloseGlassMesh = null;
    }
  };

  const clearLightMeshes = () => {
    if (lightsRig.leftBlinker) {
      sprungGroup.remove(lightsRig.leftBlinker);
      lightsRig.leftBlinker = null;
    }
    if (lightsRig.rightBlinker) {
      sprungGroup.remove(lightsRig.rightBlinker);
      lightsRig.rightBlinker = null;
    }
    if (lightsRig.brakeLights) {
      sprungGroup.remove(lightsRig.brakeLights);
      lightsRig.brakeLights = null;
    }
  };

  const applyDoorOpen = (t: number) => {
    const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
    lastDoorOpen = clamped;
    if (doorLeaves.length === 0) return;

    const farArr = doorFarMesh ? (doorFarMesh.instanceMatrix.array as Float32Array) : null;
    const frameArr = doorCloseFrameMesh
      ? (doorCloseFrameMesh.instanceMatrix.array as Float32Array)
      : null;
    const glassArr = doorCloseGlassMesh
      ? (doorCloseGlassMesh.instanceMatrix.array as Float32Array)
      : null;

    for (let i = 0; i < doorLeaves.length; i++) {
      const leaf = doorLeaves[i];
      let plugT: number;
      let slideT: number;
      let outZ: number;
      if (leaf.style === 'plug') {
        plugT = clamped < 0.35 ? clamped / 0.35 : 1;
        slideT = clamped <= 0.2 ? 0 : (clamped - 0.2) / 0.8;
        outZ = 0.09;
      } else {
        plugT = clamped < 0.2 ? clamped / 0.2 : 1;
        slideT = clamped;
        outZ = 0.07;
      }

      const curX = leaf.closedX + leaf.openDir * (leaf.leafW * 0.88) * slideT;
      const curZ = leaf.closedZ + outZ * plugT;
      leaf.currentX = curX;
      leaf.currentZ = curZ;

      const o = i * 16;
      if (farArr) {
        farArr[o + 12] = curX;
        farArr[o + 14] = curZ;
      }
      if (frameArr) {
        frameArr[o + 12] = curX;
        frameArr[o + 14] = curZ;
      }
      if (glassArr) {
        glassArr[o + 12] = curX;
        glassArr[o + 14] = curZ;
      }
    }

    if (doorFarMesh) doorFarMesh.instanceMatrix.needsUpdate = true;
    if (doorCloseFrameMesh) doorCloseFrameMesh.instanceMatrix.needsUpdate = true;
    if (doorCloseGlassMesh) doorCloseGlassMesh.instanceMatrix.needsUpdate = true;
  };

  const populateFromTemplate = (tpl: VehicleTemplate) => {
    for (const m of chassisMeshes) chassisGroup.remove(m);
    for (const m of exteriorMeshes) sprungGroup.remove(m);
    for (const m of interiorMeshes) interiorGroup.remove(m);
    chassisMeshes.length = 0;
    exteriorMeshes.length = 0;
    interiorMeshes.length = 0;
    glassMeshes.length = 0;
    doorLeaves.length = 0;
    clearDoorMeshes();
    clearLightMeshes();
    headlightBeamMesh = null;

    for (const part of tpl.chassisParts) {
      const mesh = new THREE.Mesh(part.geometry, resolveMaterial(part.material));
      mesh.castShadow = false;
      mesh.receiveShadow = part.receiveShadow;
      mesh.renderOrder = part.renderOrder;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      chassisGroup.add(mesh);
      chassisMeshes.push(mesh);
      if (part.isHeadlightBeam) headlightBeamMesh = mesh;
    }

    for (const part of tpl.exteriorParts) {
      const mesh = new THREE.Mesh(part.geometry, resolveMaterial(part.material));
      mesh.castShadow = false;
      mesh.receiveShadow = part.receiveShadow;
      mesh.renderOrder = part.renderOrder;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      sprungGroup.add(mesh);
      exteriorMeshes.push(mesh);
      if (part.isHeadlightBeam) headlightBeamMesh = mesh;
      if (part.isGlass) glassMeshes.push(mesh);
    }

    for (const part of tpl.interiorParts) {
      const mesh = new THREE.Mesh(part.geometry, resolveMaterial(part.material));
      mesh.castShadow = false;
      mesh.receiveShadow = part.receiveShadow;
      mesh.renderOrder = part.renderOrder;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      interiorGroup.add(mesh);
      interiorMeshes.push(mesh);
      if (part.isGlass) glassMeshes.push(mesh);
    }

    // Animated door leaves batched via InstancedMesh (1 draw call far, 2 close)
    if (tpl.doorLeaves.length > 0 && tpl.doorLeafGeos) {
      for (let i = 0; i < tpl.doorLeaves.length; i++) {
        const spec = tpl.doorLeaves[i];
        doorLeaves.push({
          ...spec,
          index: i,
          currentX: spec.closedX,
          currentZ: spec.closedZ,
        });
      }

      const count = doorLeaves.length;
      doorFarMesh = new THREE.InstancedMesh(tpl.doorLeafGeos.farOpaqueGeo, pool.opaqueBodyMat, count);
      doorFarMesh.castShadow = false;
      doorFarMesh.receiveShadow = true;
      doorFarMesh.matrixAutoUpdate = false;
      doorFarMesh.updateMatrix();
      doorFarMesh.visible = !lastInteriorVisible;
      initDoorInstanceMatrices(doorFarMesh, doorLeaves);
      sprungGroup.add(doorFarMesh);

      doorCloseFrameMesh = new THREE.InstancedMesh(
        tpl.doorLeafGeos.closeFrameGeo,
        pool.opaqueBodyMat,
        count
      );
      doorCloseFrameMesh.castShadow = false;
      doorCloseFrameMesh.receiveShadow = true;
      doorCloseFrameMesh.matrixAutoUpdate = false;
      doorCloseFrameMesh.updateMatrix();
      doorCloseFrameMesh.visible = lastInteriorVisible;
      initDoorInstanceMatrices(doorCloseFrameMesh, doorLeaves);
      sprungGroup.add(doorCloseFrameMesh);

      doorCloseGlassMesh = new THREE.InstancedMesh(
        tpl.doorLeafGeos.closeGlassGeo,
        pool.closeGlassMat,
        count
      );
      doorCloseGlassMesh.castShadow = false;
      doorCloseGlassMesh.receiveShadow = false;
      doorCloseGlassMesh.renderOrder = 2;
      doorCloseGlassMesh.matrixAutoUpdate = false;
      doorCloseGlassMesh.updateMatrix();
      doorCloseGlassMesh.visible = lastInteriorVisible;
      initDoorInstanceMatrices(doorCloseGlassMesh, doorLeaves);
      sprungGroup.add(doorCloseGlassMesh);

      if (lastDoorOpen > 0) {
        applyDoorOpen(lastDoorOpen);
      }
    }

    // Dynamic signal light rigs (hidden when off -> 0 draw calls by default)
    if (tpl.lightsRig) {
      if (tpl.lightsRig.leftBlinkerGeo) {
        const m = new THREE.Mesh(tpl.lightsRig.leftBlinkerGeo, pool.blinkerMat);
        m.castShadow = false;
        m.receiveShadow = false;
        m.renderOrder = 3;
        m.matrixAutoUpdate = false;
        m.updateMatrix();
        m.visible = lastLeftBlinker;
        sprungGroup.add(m);
        lightsRig.leftBlinker = m;
      }
      if (tpl.lightsRig.rightBlinkerGeo) {
        const m = new THREE.Mesh(tpl.lightsRig.rightBlinkerGeo, pool.blinkerMat);
        m.castShadow = false;
        m.receiveShadow = false;
        m.renderOrder = 3;
        m.matrixAutoUpdate = false;
        m.updateMatrix();
        m.visible = lastRightBlinker;
        sprungGroup.add(m);
        lightsRig.rightBlinker = m;
      }
      if (tpl.lightsRig.brakeLightsGeo) {
        const m = new THREE.Mesh(tpl.lightsRig.brakeLightsGeo, pool.brakeLightMat);
        m.castShadow = false;
        m.receiveShadow = false;
        m.renderOrder = 3;
        m.matrixAutoUpdate = false;
        m.updateMatrix();
        m.visible = lastBrake;
        sprungGroup.add(m);
        lightsRig.brakeLights = m;
      }
    }

    interiorGroup.visible = lastInteriorVisible && interiorMeshes.length > 0;
  };

  const initialTpl = pool.getTemplate(modelId, materials);
  populateFromTemplate(initialTpl);

  const unsubscribeTemplate = pool.onTemplateReady?.(modelId, populateFromTemplate);

  const badge = createVehicleBadgeSprite(lineCode, lineColorHex, modelId);
  root.add(badge.sprite);

  const setInteriorVisible = (visible: boolean) => {
    if (visible === lastInteriorVisible) return;
    lastInteriorVisible = visible;
    interiorGroup.visible = visible && interiorMeshes.length > 0;
    const targetGlassMat = visible ? pool.closeGlassMat : pool.farGlassMat;
    for (let i = 0; i < glassMeshes.length; i++) {
      glassMeshes[i].material = targetGlassMat;
    }
    if (doorFarMesh) doorFarMesh.visible = !visible;
    if (doorCloseFrameMesh) doorCloseFrameMesh.visible = visible;
    if (doorCloseGlassMesh) doorCloseGlassMesh.visible = visible;
  };

  const setDoorOpen = (t: number) => {
    const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
    if (Math.abs(clamped - lastDoorOpen) <= 1e-4) return;
    applyDoorOpen(clamped);
  };

  const setSignals = (leftBlinker: boolean, rightBlinker: boolean, brake: boolean) => {
    if (leftBlinker !== lastLeftBlinker) {
      lastLeftBlinker = leftBlinker;
      if (lightsRig.leftBlinker) lightsRig.leftBlinker.visible = leftBlinker;
    }
    if (rightBlinker !== lastRightBlinker) {
      lastRightBlinker = rightBlinker;
      if (lightsRig.rightBlinker) lightsRig.rightBlinker.visible = rightBlinker;
    }
    if (brake !== lastBrake) {
      lastBrake = brake;
      if (lightsRig.brakeLights) lightsRig.brakeLights.visible = brake;
    }
  };

  return {
    group: root,
    bodyGroup,
    chassisGroup,
    sprungGroup,
    interiorGroup,
    doorLeaves,
    lightsRig,
    badgeSprite: badge.sprite,
    get headlightBeamMesh() {
      return headlightBeamMesh;
    },
    updateLoad: badge.updateLoad,
    setInteriorVisible,
    setDoorOpen,
    setSignals,
    dispose: () => {
      unsubscribeTemplate?.();
      clearDoorMeshes();
      clearLightMeshes();
      badge.dispose();
    },
  };
}
