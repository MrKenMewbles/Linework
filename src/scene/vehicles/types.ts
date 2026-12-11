import * as THREE from 'three';
import type { BusModelId } from '../../core/commands';
import type { SceneMaterialLibrary } from '../materials';
import type { VehicleBlueprint } from './blueprint';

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

export interface DoorLeafTemplateSpec {
  doorIndex: number;
  closedX: number;
  closedZ: number;
  leafW: number;
  openDir: 1 | -1;
  style: 'slide' | 'plug';
}

export interface DoorLeafRuntimeState extends DoorLeafTemplateSpec {
  index: number;
  currentX: number;
  currentZ: number;
}

export interface VehicleLightsTemplate {
  leftBlinkerGeo: THREE.BufferGeometry | null;
  rightBlinkerGeo: THREE.BufferGeometry | null;
  brakeLightsGeo: THREE.BufferGeometry | null;
}

export interface VehicleLightsRig {
  leftBlinker: THREE.Mesh | null;
  rightBlinker: THREE.Mesh | null;
  brakeLights: THREE.Mesh | null;
}

export interface VehicleTemplate {
  /** Unsprung running gear (wheels/bogies, contact shadow, road headlight beam) placed in chassisGroup. */
  chassisParts: BakedMeshPart[];
  /** Sprung static exterior shell (livery, opaque trim, fixed emissive lights, glass) placed in sprungGroup. */
  exteriorParts: BakedMeshPart[];
  /** LOD-culled passenger & driver interior placed in interiorGroup (child of sprungGroup). */
  interiorParts: BakedMeshPart[];
  /** Animated door leaf layout specs (on right/+Z side). */
  doorLeaves: DoorLeafTemplateSpec[];
  /** Canonical unit-width door leaf geometries shared via InstancedMesh (1 draw call far, 2 close). */
  doorLeafGeos?: {
    farOpaqueGeo: THREE.BufferGeometry;
    closeFrameGeo: THREE.BufferGeometry;
    closeGlassGeo: THREE.BufferGeometry;
  };
  /** Independent toggleable signal light geometries (left/right blinkers & brake lights). */
  lightsRig?: VehicleLightsTemplate;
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
 * Supports either the parametric blueprint pipeline (`buildTemplate`) or legacy `buildExterior` + `buildInterior`.
 */
export interface BuilderVehicleDefinition {
  id: BusModelId;
  source: 'builder';
  /** Parametric blueprint driving geometry, cabin camera, and headless verification. */
  blueprint?: VehicleBlueprint;
  /** Optional custom close-up LOD distance (meters) where interior becomes visible (default 130m). */
  interiorLodDistance?: number;
  /** Optional driver's eye position [x, y, z] in local vehicle coordinates (+X forward, +Y up, +Z right). */
  cabinCamera?: { position: [number, number, number] };
  /** Full-rig template builder producing separate chassis, exterior, interior, doors, and signal lights. */
  buildTemplate?: (ctx: VehicleBuildContext) => VehicleTemplate;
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
  blinkerMat: THREE.MeshBasicMaterial;
  brakeLightMat: THREE.MeshBasicMaterial;
  getTemplate: (modelId: BusModelId, materials: SceneMaterialLibrary) => VehicleTemplate;
  /** Subscribe to async asset template upgrades (for `source: 'asset'` definitions). */
  onTemplateReady?: (modelId: BusModelId, cb: (tpl: VehicleTemplate) => void) => () => void;
  getLiveryMaterial: (hex: string) => THREE.MeshStandardMaterial;
  dispose: () => void;
}

export interface BuiltVehicleHandle {
  group: THREE.Group;
  /** Yaw + scale parent holding both `chassisGroup` and `sprungGroup`. */
  bodyGroup: THREE.Group;
  /** Unsprung wheels/bogies, contact shadow & headlight road beam (stays level on Y = 0). */
  chassisGroup: THREE.Group;
  /** Sprung body shell, animated doors, signal lights & interior (receives roll & pitch). */
  sprungGroup: THREE.Group;
  /** LOD-culled interior group (child of `sprungGroup`). */
  interiorGroup: THREE.Group;
  /** Runtime state for all animated door leaves on this vehicle. */
  doorLeaves: DoorLeafRuntimeState[];
  /** Independent toggleable turn-signal and brake-light meshes. */
  lightsRig: VehicleLightsRig;
  badgeSprite: THREE.Sprite;
  headlightBeamMesh: THREE.Mesh | null;
  updateLoad: (occupancy: number, capacity: number) => void;
  /** Toggles interior visibility and switches exterior/door glass between translucent (close) and opaque (far). */
  setInteriorVisible: (visible: boolean) => void;
  /** Smoothly animates all door leaves from closed (0) to open (1) with zero per-frame allocations. */
  setDoorOpen: (t: number) => void;
  /** Toggles left turn signal, right turn signal, and brake lights with zero per-frame allocations. */
  setSignals: (leftBlinker: boolean, rightBlinker: boolean, brake: boolean) => void;
  dispose: () => void;
}
