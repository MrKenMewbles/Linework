import * as THREE from 'three';
import {
  LIVERY_SENTINEL,
  addWheelPair,
  buildBusSection,
  buildStandardInterior,
} from '../bakeUtils';
import type { BuilderVehicleDefinition } from '../types';

export const electricBusDefinition: BuilderVehicleDefinition = {
  id: 'electric',
  source: 'builder',
  cabinCamera: { position: [4.32, 1.76, -0.64] },
  buildExterior(root, { materials, pool }) {
    const width = 2.55;
    const height = 2.72;

    const main = buildBusSection(12.5, width, height + 0.1, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 1.05,
      hasHvac: true,
      hvacOffsetX: -1.3,
      isElectric: true,
    });
    root.add(main);

    addWheelPair(root, 3.8, width * 0.48, pool, materials);
    addWheelPair(root, -3.75, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(14.8, 1, 4.0);
    shadow.position.y = 0.06;
    root.add(shadow);
  },
  buildInterior(root) {
    buildStandardInterior(root, { xMin: -6.0, xMax: 5.9, width: 2.55, height: 2.82 });
  },
};
