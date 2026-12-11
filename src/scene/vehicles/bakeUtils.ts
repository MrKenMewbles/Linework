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
  pool: Pick<BusGeometryPool, 'wheelGeo' | 'rimGeo' | 'shadowGeo' | 'beamGeo'>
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
      merged.computeBoundingBox();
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
