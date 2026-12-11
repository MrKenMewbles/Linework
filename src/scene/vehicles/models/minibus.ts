import * as THREE from 'three';
import { LIVERY_SENTINEL, addWheelPair, buildBusSection } from '../bakeUtils';
import type { BuilderVehicleDefinition } from '../types';

export const minibusDefinition: BuilderVehicleDefinition = {
  id: 'minibus',
  source: 'builder',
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
};
