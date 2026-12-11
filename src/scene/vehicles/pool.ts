import * as THREE from 'three';
import type { BusModelId } from '../../core/commands';
import type { SceneMaterialLibrary } from '../materials';
import { loadAssetVehicleTemplate } from './assetLoader';
import { bakeGroupToParts } from './bakeUtils';
import { getVehicleDefinition } from './registry';
import type { BusGeometryPool, VehicleTemplate } from './types';

function disposeTemplate(tpl: VehicleTemplate): void {
  for (const part of tpl.exteriorParts) part.geometry.dispose();
  for (const part of tpl.interiorParts) part.geometry.dispose();
}

/**
 * Shared geometry & material pool for all transit vehicles.
 * Bakes each vehicle definition once (both procedural builders and async `.glb`/`.gltf` assets)
 * and provides shared close-up translucent glass vs far-LOD opaque glass materials.
 */
export function createBusGeometryPool(): BusGeometryPool {
  const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.34, 12);
  wheelGeo.rotateX(Math.PI / 2);

  const rimGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.36, 10);
  rimGeo.rotateX(Math.PI / 2);

  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);

  const beamGeo = new THREE.PlaneGeometry(9.5, 4.4);
  beamGeo.rotateX(-Math.PI / 2);

  const opaqueBodyMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
  });

  const emissiveMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
  });

  // Translucent tinted automotive glass shown when camera is close enough to inspect interiors
  const closeGlassMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    transparent: true,
    opacity: 0.34,
    roughness: 0.12,
    metalness: 0.25,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  // Opaque dark automotive glass shown at medium/far camera distances (hides interior & saves overdraw)
  const farGlassMat = new THREE.MeshLambertMaterial({
    color: 0x162235,
    side: THREE.DoubleSide,
  });

  const templates = new Map<BusModelId, VehicleTemplate>();
  const liveryMaterials = new Map<string, THREE.MeshStandardMaterial>();
  const loadingAssets = new Set<BusModelId>();
  const listeners = new Map<BusModelId, Set<(tpl: VehicleTemplate) => void>>();
  let disposed = false;

  const poolRef: BusGeometryPool = {
    wheelGeo,
    rimGeo,
    shadowGeo,
    beamGeo,
    opaqueBodyMat,
    emissiveMat,
    closeGlassMat,
    farGlassMat,
    getTemplate(modelId, materials) {
      const existing = templates.get(modelId);
      if (existing) return existing;

      const def = getVehicleDefinition(modelId);

      if (def.source === 'builder') {
        const extRoot = new THREE.Group();
        def.buildExterior(extRoot, { materials, pool: poolRef });
        const exteriorParts = bakeGroupToParts(extRoot, materials, poolRef);

        let interiorParts: VehicleTemplate['interiorParts'] = [];
        if (def.buildInterior) {
          const intRoot = new THREE.Group();
          def.buildInterior(intRoot, { materials, pool: poolRef });
          interiorParts = bakeGroupToParts(intRoot, materials, poolRef);
        }

        const tpl: VehicleTemplate = { exteriorParts, interiorParts };
        templates.set(modelId, tpl);
        return tpl;
      }

      // External asset definition (.glb / .gltf): build optional fallback immediately, load async
      let fallbackTpl: VehicleTemplate = { exteriorParts: [], interiorParts: [] };
      if (def.fallbackBuilder) {
        const fbRoot = new THREE.Group();
        def.fallbackBuilder(fbRoot, { materials, pool: poolRef });
        fallbackTpl = {
          exteriorParts: bakeGroupToParts(fbRoot, materials, poolRef),
          interiorParts: [],
        };
      }
      templates.set(modelId, fallbackTpl);

      if (!loadingAssets.has(modelId)) {
        loadingAssets.add(modelId);
        loadAssetVehicleTemplate(def, materials, poolRef)
          .then((loadedTpl) => {
            loadingAssets.delete(modelId);
            if (disposed) {
              disposeTemplate(loadedTpl);
              return;
            }
            const prev = templates.get(modelId);
            templates.set(modelId, loadedTpl);
            const cbs = listeners.get(modelId);
            if (cbs) {
              for (const cb of cbs) cb(loadedTpl);
            }
            if (prev && prev !== loadedTpl) {
              disposeTemplate(prev);
            }
          })
          .catch((err) => {
            loadingAssets.delete(modelId);
            console.warn(`[VehiclePool] Failed to load asset "${def.url}" for "${modelId}":`, err);
          });
      }

      return fallbackTpl;
    },
    onTemplateReady(modelId, cb) {
      let set = listeners.get(modelId);
      if (!set) {
        set = new Set();
        listeners.set(modelId, set);
      }
      set.add(cb);
      return () => {
        set?.delete(cb);
        if (set && set.size === 0) listeners.delete(modelId);
      };
    },
    getLiveryMaterial(hex) {
      let mat = liveryMaterials.get(hex);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          roughness: 0.36,
          metalness: 0.14,
        });
        liveryMaterials.set(hex, mat);
      }
      return mat;
    },
    dispose() {
      disposed = true;
      wheelGeo.dispose();
      rimGeo.dispose();
      shadowGeo.dispose();
      beamGeo.dispose();
      opaqueBodyMat.dispose();
      emissiveMat.dispose();
      closeGlassMat.dispose();
      farGlassMat.dispose();
      for (const tpl of templates.values()) disposeTemplate(tpl);
      templates.clear();
      for (const mat of liveryMaterials.values()) mat.dispose();
      liveryMaterials.clear();
      listeners.clear();
    },
  };

  return poolRef;
}
