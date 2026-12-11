import * as THREE from 'three';
import type { BusModelId } from '../../core/commands';
import type { SceneMaterialLibrary } from '../materials';

export type BakedMaterialSlot =
  | 'livery'
  | 'opaque'
  | 'emissive'
  | 'glass'
  | 'contactShadow'
  | 'headlightBeam'
  | THREE.Material;

export interface BakedMeshPart {
  geometry: THREE.BufferGeometry;
  material: BakedMaterialSlot;
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
  isHeadlightBeam?: boolean;
  isGlass?: boolean;
}

export interface VehicleTemplate {
  exteriorParts: BakedMeshPart[];
  interiorParts: BakedMeshPart[];
}

export interface VehicleBuildContext {
  materials: SceneMaterialLibrary;
  pool: Pick<
    BusGeometryPool,
    'wheelGeo' | 'rimGeo' | 'shadowGeo' | 'beamGeo'
  >;
}

/**
 * Procedural TypeScript vehicle definition.
 * Implement `buildExterior` (required) and optionally `buildInterior` (hidden automatically at far LOD).
 */
export interface BuilderVehicleDefinition {
  id: BusModelId;
  source: 'builder';
  /** Optional custom close-up LOD distance (meters) where interior becomes visible (default 130m). */
  interiorLodDistance?: number;
  /** Optional driver's eye position [x, y, z] in local vehicle coordinates (+X forward, +Y up, +Z right). */
  cabinCamera?: { position: [number, number, number] };
  buildExterior: (root: THREE.Group, ctx: VehicleBuildContext) => void;
  buildInterior?: (root: THREE.Group, ctx: VehicleBuildContext) => void;
}

/**
 * External 3D asset (.glb / .gltf) vehicle definition.
 * Loads asynchronously via GLTFLoader, caches baked geometry in BusGeometryPool,
 * and renders `fallbackBuilder` seamlessly until the asset finishes loading.
 */
export interface AssetVehicleDefinition {
  id: BusModelId;
  source: 'asset';
  /** URL to .glb or .gltf asset (e.g. '/assets/vehicles/my_bus.glb'). */
  url: string;
  /** Uniform scale applied to the loaded asset (default 1). */
  scale?: number;
  /** Optional local position offset [x, y, z]. */
  offset?: [number, number, number];
  /** Optional Y-axis rotation in radians so the vehicle nose points toward +X. */
  rotationY?: number;
  /** Material or mesh name substrings that should receive the dynamic line livery color. */
  liveryMaterialNames?: string[];
  /** Material or mesh name substrings treated as switchable close/far window glass. */
  glassMaterialNames?: string[];
  /** Node name substrings belonging to the interior (culled automatically at far LOD). */
  interiorNodeNames?: string[];
  /** Optional custom close-up LOD distance (meters) where interior becomes visible (default 130m). */
  interiorLodDistance?: number;
  /** Optional driver's eye position [x, y, z] in local vehicle coordinates (+X forward, +Y up, +Z right). */
  cabinCamera?: { position: [number, number, number] };
  /** Optional procedural fallback used while the asset is loading or if loading fails. */
  fallbackBuilder?: (root: THREE.Group, ctx: VehicleBuildContext) => void;
}

export type VehicleDefinition = BuilderVehicleDefinition | AssetVehicleDefinition;

export interface BusGeometryPool {
  wheelGeo: THREE.CylinderGeometry;
  rimGeo: THREE.CylinderGeometry;
  shadowGeo: THREE.PlaneGeometry;
  beamGeo: THREE.PlaneGeometry;
  opaqueBodyMat: THREE.MeshLambertMaterial;
  emissiveMat: THREE.MeshBasicMaterial;
  closeGlassMat: THREE.MeshStandardMaterial;
  farGlassMat: THREE.MeshLambertMaterial;
  getTemplate: (modelId: BusModelId, materials: SceneMaterialLibrary) => VehicleTemplate;
  /** Subscribe to async asset template upgrades (for `source: 'asset'` definitions). */
  onTemplateReady?: (modelId: BusModelId, cb: (tpl: VehicleTemplate) => void) => () => void;
  getLiveryMaterial: (hex: string) => THREE.MeshStandardMaterial;
  dispose: () => void;
}

export interface BuiltVehicleHandle {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  interiorGroup: THREE.Group;
  badgeSprite: THREE.Sprite;
  headlightBeamMesh: THREE.Mesh | null;
  updateLoad: (occupancy: number, capacity: number) => void;
  /** Toggles interior visibility and switches exterior glass between translucent (close) and opaque (far). */
  setInteriorVisible: (visible: boolean) => void;
  dispose: () => void;
}
