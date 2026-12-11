import * as THREE from 'three';
import {
  LIVERY_SENTINEL,
  addTramPantograph,
  buildBusSection,
  buildStandardInterior,
} from '../bakeUtils';
import type { BuilderVehicleDefinition } from '../types';

export const tramClassicDefinition: BuilderVehicleDefinition = {
  id: 'tram_classic',
  source: 'builder',
  cabinCamera: { position: [5.42, 1.82, 0] },
  buildExterior(root, { materials, pool }) {
    const width = 2.45;
    const height = 2.72;

    const main = buildBusSection(14.6, width, height + 0.1, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: true,
      noseRake: 0.72,
      hasHvac: false,
      isTram: true,
    });
    root.add(main);
    addTramPantograph(root, 1.8, 0.45 + height + 0.25, materials);

    for (const bx of [4.2, -4.2]) {
      const bogie = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.65, width * 0.84),
        materials.busTrim
      );
      bogie.position.set(bx, 0.34, 0);
      root.add(bogie);
    }

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(16.8, 1, 3.7);
    shadow.position.y = 0.06;
    root.add(shadow);
  },
  buildInterior(root) {
    buildStandardInterior(root, {
      xMin: -7.1,
      xMax: 7.0,
      width: 2.45,
      height: 2.82,
      isTram: true,
    });
  },
};
