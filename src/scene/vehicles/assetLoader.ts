import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { SceneMaterialLibrary } from '../materials';
import {
  GLASS_SENTINEL,
  LIVERY_SENTINEL,
  bakeGroupToParts,
  makeOpaqueTag,
} from './bakeUtils';
import type { AssetVehicleDefinition, BusGeometryPool, VehicleTemplate } from './types';

let sharedGltfLoader: GLTFLoader | null = null;
function getLoader(): GLTFLoader {
  if (!sharedGltfLoader) sharedGltfLoader = new GLTFLoader();
  return sharedGltfLoader;
}

function matchesAny(name: string, patterns?: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  const lower = name.toLowerCase();
  return patterns.some((p) => lower.includes(p.toLowerCase()));
}

function isInteriorNode(obj: THREE.Object3D, patterns?: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur.name && matchesAny(cur.name, patterns)) return true;
    cur = cur.parent;
  }
  return false;
}

/**
 * Loads an external `.glb`/`.gltf` vehicle model and bakes it into the exact same
 * `VehicleTemplate` (exteriorParts + interiorParts) used by procedural builders,
 * with automatic livery/glass tagging and interior LOD separation.
 */
export async function loadAssetVehicleTemplate(
  def: AssetVehicleDefinition,
  materials: SceneMaterialLibrary,
  pool: Pick<BusGeometryPool, 'wheelGeo' | 'rimGeo' | 'shadowGeo' | 'beamGeo'>
): Promise<VehicleTemplate> {
  const gltf = await getLoader().loadAsync(def.url);
  const root = gltf.scene;

  if (def.scale !== undefined) root.scale.setScalar(def.scale);
  if (def.rotationY !== undefined) root.rotation.y = def.rotationY;
  if (def.offset) root.position.set(def.offset[0], def.offset[1], def.offset[2]);
  root.updateMatrixWorld(true);

  const exteriorRoot = new THREE.Group();
  const interiorRoot = new THREE.Group();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matName = rawMat?.name ?? '';
    const meshName = obj.name ?? '';

    let taggedMat: THREE.Material;
    if (matchesAny(matName, def.liveryMaterialNames) || matchesAny(meshName, def.liveryMaterialNames)) {
      taggedMat = LIVERY_SENTINEL;
    } else if (
      matchesAny(matName, def.glassMaterialNames) ||
      matchesAny(meshName, def.glassMaterialNames)
    ) {
      taggedMat = GLASS_SENTINEL;
    } else {
      const col = (rawMat as THREE.MeshStandardMaterial | undefined)?.color;
      taggedMat = makeOpaqueTag(col ? col.getHex() : 0x475569);
    }

    const cloned = new THREE.Mesh(obj.geometry.clone(), taggedMat);
    cloned.applyMatrix4(obj.matrixWorld);
    if (isInteriorNode(obj, def.interiorNodeNames)) {
      interiorRoot.add(cloned);
    } else {
      exteriorRoot.add(cloned);
    }
  });

  // Dispose original GLTF geometries & materials after cloning into bake roots
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) m?.dispose();
  });

  return {
    chassisParts: [],
    exteriorParts: bakeGroupToParts(exteriorRoot, materials, pool),
    interiorParts: bakeGroupToParts(interiorRoot, materials, pool),
    doorLeaves: [],
  };
}
