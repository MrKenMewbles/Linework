import type { BusModelId } from '../../core/commands';
import {
  articulatedBusDefinition,
  articulatedTrolleybusDefinition,
} from './models/articulatedBus';
import { dieselCityBusDefinition } from './models/dieselCityBus';
import { electricBusDefinition } from './models/electricBus';
import { minibusDefinition } from './models/minibus';
import { tramClassicDefinition } from './models/tramClassic';
import { tramModernDefinition } from './models/tramModern';
import { trolleybusDefinition } from './models/trolleybus';
import type { VehicleDefinition } from './types';

/**
 * Central registry mapping each `BusModelId` to its modular vehicle definition.
 *
 * Adding a new transport vehicle:
 * 1. Create a file in `src/scene/vehicles/models/<myVehicle>.ts` exporting either:
 *    - a `BuilderVehicleDefinition` (`source: 'builder'`, with `buildExterior` and optional `buildInterior`), OR
 *    - an `AssetVehicleDefinition` (`source: 'asset'`, pointing to a `.glb` / `.gltf` URL with optional
 *      `liveryMaterialNames`, `glassMaterialNames`, `interiorNodeNames`, and `fallbackBuilder`).
 * 2. Register it below (or call `registerVehicleDefinition(myDef)` at runtime).
 */
export const VEHICLE_REGISTRY = new Map<BusModelId, VehicleDefinition>([
  [dieselCityBusDefinition.id, dieselCityBusDefinition],
  [minibusDefinition.id, minibusDefinition],
  [electricBusDefinition.id, electricBusDefinition],
  [articulatedBusDefinition.id, articulatedBusDefinition],
  [trolleybusDefinition.id, trolleybusDefinition],
  [articulatedTrolleybusDefinition.id, articulatedTrolleybusDefinition],
  [tramClassicDefinition.id, tramClassicDefinition],
  [tramModernDefinition.id, tramModernDefinition],
]);

/** Register or override a vehicle definition at runtime (builder or external asset). */
export function registerVehicleDefinition(def: VehicleDefinition): void {
  VEHICLE_REGISTRY.set(def.id, def);
}

/** Look up a vehicle definition by model ID, falling back to the standard 12m city bus. */
export function getVehicleDefinition(modelId: BusModelId): VehicleDefinition {
  return VEHICLE_REGISTRY.get(modelId) ?? dieselCityBusDefinition;
}

const DEFAULT_CABIN_POSITIONS: Record<BusModelId, [number, number, number]> = {
  diesel: [4.56, 2.08, -0.66],
  minibus: [2.25, 1.95, -0.52],
  electric: [4.75, 2.1, -0.65],
  trolleybus: [4.65, 2.1, -0.65],
  articulated: [8.1, 2.1, -0.65],
  trolleybus_artic: [8.1, 2.1, -0.65],
  tram_classic: [5.85, 2.18, 0],
  tram_modern: [10.8, 2.18, 0],
};

/** Returns the local-space driver eye position [x, y, z] for cabin camera view. */
export function getVehicleCabinCamera(modelId: BusModelId): [number, number, number] {
  const def = getVehicleDefinition(modelId);
  return def.cabinCamera?.position ?? DEFAULT_CABIN_POSITIONS[modelId] ?? [4.56, 2.08, -0.66];
}
