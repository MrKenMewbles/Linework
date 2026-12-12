export { buildBusModel } from './buildVehicleModel';
export { createBusGeometryPool } from './pool';
export {
  VEHICLE_REGISTRY,
  getVehicleCabinCamera,
  getVehicleDefinition,
  registerVehicleDefinition,
} from './registry';
export {
  GLASS_SENTINEL,
  LIVERY_SENTINEL,
  bakeGroupToParts,
  makeEmissiveTag,
  makeOpaqueTag,
  normalizeForMerge,
} from './bakeUtils';
export {
  computeBlueprintCabMeta,
  computeBlueprintCabinCamera,
  computeBlueprintLayout,
} from './blueprint';
export {
  buildParametricVehicleTemplate,
  createParametricVehicleDefinition,
} from './parametricBuilder';
export {
  OVERHEAD_CONTACT_WIRE_Y,
  OVERHEAD_MESSENGER_WIRE_DY,
  OVERHEAD_WIRE_Y_ABOVE_BASE,
  TRAM_GAUGE_METERS,
  TROLLEY_WIRE_HALF_SPAN,
  WHEEL_SURFACE_LIFT_M,
} from './parametricParts';
export { ALL_BUS_MODEL_IDS, VEHICLE_BLUEPRINTS } from './models/blueprints';
export type {
  BlueprintLayout,
  CabBoundsMeta,
  DoorIntervalMeta,
  SeatBoxMeta,
  SectionPlacement,
  VehicleAxleBlueprint,
  VehicleBlueprint,
  VehicleDoorBlueprint,
  VehicleRoofModuleBlueprint,
  VehicleRoofModuleKind,
  VehicleSectionBlueprint,
} from './blueprint';
export type {
  AssetVehicleDefinition,
  BakedMaterialSlot,
  BakedMeshPart,
  BuilderVehicleDefinition,
  BuiltVehicleHandle,
  BusGeometryPool,
  DoorLeafRuntimeState,
  DoorLeafTemplateSpec,
  VehicleBuildContext,
  VehicleDefinition,
  VehicleLightsRig,
  VehicleLightsTemplate,
  VehicleTemplate,
} from './types';
