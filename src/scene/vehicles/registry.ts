import type { BusModelId } from '../../core/commands';
import { computeBlueprintCabinCamera } from './blueprint';
import { ALL_BUS_MODEL_IDS, VEHICLE_BLUEPRINTS } from './models/blueprints';
import { createParametricVehicleDefinition } from './parametricBuilder';
import type { VehicleDefinition } from './types';

/**
 * Central registry mapping each `BusModelId` to its modular vehicle definition.
 *
 * All 8 built-in transit models are generated from compact 1:1 `VehicleBlueprint` configs
 * via the unified parametric section builder (`parametricBuilder.ts`). External `.glb`/`.gltf`
 * assets can still override any model ID via `registerVehicleDefinition(assetDef)`.
 */
const defaultDefinitions: Array<[BusModelId, VehicleDefinition]> = ALL_BUS_MODEL_IDS.map((id) => [
  id,
  createParametricVehicleDefinition(VEHICLE_BLUEPRINTS[id]),
]);

export const VEHICLE_REGISTRY = new Map<BusModelId, VehicleDefinition>(defaultDefinitions);

const fallbackDefinition = VEHICLE_REGISTRY.get('diesel')!;

/** Register or override a vehicle definition at runtime (builder or external asset). */
export function registerVehicleDefinition(def: VehicleDefinition): void {
  VEHICLE_REGISTRY.set(def.id, def);
}

/** Look up a vehicle definition by model ID, falling back to the standard 12m city bus. */
export function getVehicleDefinition(modelId: BusModelId): VehicleDefinition {
  return VEHICLE_REGISTRY.get(modelId) ?? fallbackDefinition;
}

/** Returns the local-space driver eye position [x, y, z] for cabin camera view. */
export function getVehicleCabinCamera(modelId: BusModelId): [number, number, number] {
  const def = getVehicleDefinition(modelId);
  if (def.cabinCamera?.position) return def.cabinCamera.position;
  const bp = VEHICLE_BLUEPRINTS[modelId] ?? VEHICLE_BLUEPRINTS.diesel;
  return computeBlueprintCabinCamera(bp);
}
