import * as THREE from 'three';
import {
  LIVERY_SENTINEL,
  addWheelPair,
  buildBusSection,
  buildStandardInterior,
} from '../bakeUtils';
import type { BuilderVehicleDefinition } from '../types';

export const minibusDefinition: BuilderVehicleDefinition = {
  id: 'minibus',
  source: 'builder',
  cabinCamera: { position: [1.85, 1.66, -0.52] },
  buildExterior(root, { materials, pool }) {
    const width = 2.1;
    const height = 2.4;

    const main = buildBusSection(7.4, width, height, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.85,
      hasHvac: true,
      hvacOffsetX: -1.1,
    });
    root.add(main);
    addWheelPair(root, 2.2, width * 0.48, pool, materials, 0.82);
    addWheelPair(root, -2.25, width * 0.48, pool, materials, 0.82);

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(9.2, 1, 3.4);
    shadow.position.y = 0.06;
    root.add(shadow);
  },
  buildInterior(root) {
    buildStandardInterior(root, { xMin: -3.5, xMax: 3.4, width: 2.1, height: 2.4 });
  },
};
