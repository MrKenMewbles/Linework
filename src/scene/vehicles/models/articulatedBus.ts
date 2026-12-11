import * as THREE from 'three';
import {
  LIVERY_SENTINEL,
  addTrolleyPoles,
  addWheelPair,
  buildBusSection,
  buildStandardInterior,
} from '../bakeUtils';
import type { BuilderVehicleDefinition, VehicleBuildContext } from '../types';

function buildArticulatedExterior(
  root: THREE.Group,
  { materials, pool }: VehicleBuildContext,
  isTrolley: boolean
): void {
  const width = 2.55;
  const height = 2.72;

  const frontSec = buildBusSection(9.4, width, height, LIVERY_SENTINEL, materials, pool, {
    isFront: true,
    isRear: false,
    noseRake: 0.78,
    hasHvac: true,
    hvacOffsetX: -1.0,
    isElectric: isTrolley,
  });
  frontSec.position.x = 4.9;
  root.add(frontSec);

  for (let r = -1; r <= 1; r++) {
    const rib = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, height * 0.9, width - 0.22 - Math.abs(r) * 0.05),
      materials.busBellows
    );
    rib.position.set(-0.4 + r * 0.48, 0.48 + (height * 0.9) / 2, 0);
    rib.castShadow = false;
    root.add(rib);
  }

  const rearSec = buildBusSection(7.4, width, height, LIVERY_SENTINEL, materials, pool, {
    isFront: false,
    isRear: true,
    hasHvac: !isTrolley,
    hvacOffsetX: -0.9,
  });
  rearSec.position.x = -4.75;
  root.add(rearSec);

  if (isTrolley) {
    addTrolleyPoles(root, -4.4, 0.45 + height + 0.15, materials);
  }

  addWheelPair(root, 7.3, width * 0.48, pool, materials);
  addWheelPair(root, 1.7, width * 0.48, pool, materials);
  addWheelPair(root, -5.9, width * 0.48, pool, materials);

  const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
  shadow.scale.set(20.6, 1, 4.0);
  shadow.position.y = 0.06;
  root.add(shadow);
}

function buildArticulatedInterior(root: THREE.Group): void {
  buildStandardInterior(root, { xMin: 0.3, xMax: 9.3, width: 2.55, height: 2.72, hasDriverCab: true });
  buildStandardInterior(root, { xMin: -8.2, xMax: -1.1, width: 2.55, height: 2.72, hasDriverCab: false });
}

export const articulatedBusDefinition: BuilderVehicleDefinition = {
  id: 'articulated',
  source: 'builder',
  cabinCamera: { position: [7.72, 1.76, -0.64] },
  buildExterior(root, ctx) {
    buildArticulatedExterior(root, ctx, false);
  },
  buildInterior: buildArticulatedInterior,
};

export const articulatedTrolleybusDefinition: BuilderVehicleDefinition = {
  id: 'trolleybus_artic',
  source: 'builder',
  cabinCamera: { position: [7.72, 1.76, -0.64] },
  buildExterior(root, ctx) {
    buildArticulatedExterior(root, ctx, true);
  },
  buildInterior: buildArticulatedInterior,
};
