import * as THREE from 'three';
import type { BusModelId } from '../../core/commands';
import type { SceneMaterialLibrary } from '../materials';
import { createVehicleBadgeSprite } from './badgeSprite';
import type {
  BakedMaterialSlot,
  BuiltVehicleHandle,
  BusGeometryPool,
  VehicleTemplate,
} from './types';

/**
 * Instantiates a 3D vehicle from the modular registry + shared `BusGeometryPool`.
 *
 * Interior LOD optimization:
 * - `interiorGroup` starts hidden (`visible = false`) and exterior windows start with opaque `farGlassMat`.
 * - Calling `setInteriorVisible(true)` reveals `interiorGroup` and swaps window glass to translucent
 *   `closeGlassMat` in O(1); calling `setInteriorVisible(false)` hides all interior meshes (0 draw calls)
 *   and restores opaque glass so nothing inside is visible or rendered from afar.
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
  const interiorGroup = new THREE.Group();
  interiorGroup.visible = false;
  bodyGroup.add(interiorGroup);
  root.add(bodyGroup);

  const liveryMat = pool.getLiveryMaterial(lineColorHex);
  const exteriorMeshes: THREE.Mesh[] = [];
  const interiorMeshes: THREE.Mesh[] = [];
  const glassMeshes: THREE.Mesh[] = [];
  let headlightBeamMesh: THREE.Mesh | null = null;
  let lastInteriorVisible = false;

  const resolveMaterial = (slot: BakedMaterialSlot): THREE.Material => {
    if (slot === 'livery') return liveryMat;
    if (slot === 'opaque') return pool.opaqueBodyMat;
    if (slot === 'emissive') return pool.emissiveMat;
    if (slot === 'glass') return lastInteriorVisible ? pool.closeGlassMat : pool.farGlassMat;
    if (slot === 'contactShadow') return materials.contactShadow;
    if (slot === 'headlightBeam') return materials.busHeadlightBeam;
    return slot;
  };

  const populateFromTemplate = (tpl: VehicleTemplate) => {
    for (const m of exteriorMeshes) bodyGroup.remove(m);
    for (const m of interiorMeshes) interiorGroup.remove(m);
    exteriorMeshes.length = 0;
    interiorMeshes.length = 0;
    glassMeshes.length = 0;
    headlightBeamMesh = null;

    for (const part of tpl.exteriorParts) {
      const mesh = new THREE.Mesh(part.geometry, resolveMaterial(part.material));
      mesh.castShadow = false;
      mesh.receiveShadow = part.receiveShadow;
      mesh.renderOrder = part.renderOrder;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      bodyGroup.add(mesh);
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
  };

  return {
    group: root,
    bodyGroup,
    interiorGroup,
    badgeSprite: badge.sprite,
    get headlightBeamMesh() {
      return headlightBeamMesh;
    },
    updateLoad: badge.updateLoad,
    setInteriorVisible,
    dispose: () => {
      unsubscribeTemplate?.();
      badge.dispose();
    },
  };
}
