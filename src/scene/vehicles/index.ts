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
  addTramPantograph,
  addTrolleyPoles,
  addWheelPair,
  bakeGroupToParts,
  buildBusSection,
  buildStandardInterior,
  makeEmissiveTag,
  makeOpaqueTag,
} from './bakeUtils';
export type {
  AssetVehicleDefinition,
  BakedMaterialSlot,
  BakedMeshPart,
  BuilderVehicleDefinition,
  BuiltVehicleHandle,
  BusGeometryPool,
  VehicleBuildContext,
  VehicleDefinition,
  VehicleTemplate,
} from './types';
