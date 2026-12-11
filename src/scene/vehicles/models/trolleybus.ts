import * as THREE from 'three';
import {
  LIVERY_SENTINEL,
  addTrolleyPoles,
  addWheelPair,
  buildBusSection,
  buildStandardInterior,
} from '../bakeUtils';
import type { BuilderVehicleDefinition } from '../types';

export const trolleybusDefinition: BuilderVehicleDefinition = {
  id: 'trolleybus',
  source: 'builder',
  cabinCamera: { position: [4.22, 1.76, -0.64] },
  buildExterior(root, { materials, pool }) {
    const width = 2.55;
    const height = 2.72;

    const main = buildBusSection(12.2, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.8,
      hasHvac: true,
      hvacOffsetX: 1.4,
      isElectric: true,
    });
    root.add(main);
    addTrolleyPoles(root, -2.5, 0.45 + height + 0.15, materials);

    addWheelPair(root, 3.65, width * 0.48, pool, materials);
    addWheelPair(root, -3.65, width * 0.48, pool, materials);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(14.4, 1, 4.0);
    shadow.position.y = 0.06;
    root.add(shadow);
  },
  buildInterior(root) {
    buildStandardInterior(root, { xMin: -5.9, xMax: 5.8, width: 2.55, height: 2.72 });
  },
};
