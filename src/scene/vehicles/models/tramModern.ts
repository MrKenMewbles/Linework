import * as THREE from 'three';
import {
  LIVERY_SENTINEL,
  addTramPantograph,
  buildBusSection,
  buildStandardInterior,
} from '../bakeUtils';
import type { BuilderVehicleDefinition } from '../types';

export const tramModernDefinition: BuilderVehicleDefinition = {
  id: 'tram_modern',
  source: 'builder',
  cabinCamera: { position: [10.42, 1.82, 0] },
  buildExterior(root, { materials, pool }) {
    const width = 2.45;
    const height = 2.72;

    const frontSec = buildBusSection(7.8, width, height + 0.12, LIVERY_SENTINEL, materials, pool, {
      isFront: true,
      isRear: false,
      noseRake: 1.1,
      hasHvac: true,
      hvacOffsetX: -0.9,
      isElectric: true,
      isTram: true,
    });
    frontSec.position.x = 8.4;
    root.add(frontSec);

    const midSec = buildBusSection(6.8, width, height + 0.12, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: false,
      hasHvac: false,
      isTram: true,
    });
    midSec.position.x = 0;
    root.add(midSec);

    const rearSec = buildBusSection(7.6, width, height + 0.12, LIVERY_SENTINEL, materials, pool, {
      isFront: false,
      isRear: true,
      hasHvac: true,
      hvacOffsetX: 0.6,
      isElectric: true,
      isTram: true,
    });
    rearSec.position.x = -8.3;
    root.add(rearSec);

    for (const gx of [3.95, -3.95]) {
      const joint = new THREE.Mesh(
        new THREE.BoxGeometry(1.15, height * 0.92, width - 0.22),
        materials.busBellows
      );
      joint.position.set(gx, 0.48 + (height * 0.92) / 2, 0);
      root.add(joint);
    }

    addTramPantograph(root, 0.15, 0.45 + height + 0.28, materials);

    for (const bx of [8.8, 0, -8.8]) {
      const bogie = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 0.62, width * 0.82),
        materials.busTrim
      );
      bogie.position.set(bx, 0.32, 0);
      root.add(bogie);
    }

    const shadow = new THREE.Mesh(pool.shadowGeo, materials.contactShadow);
    shadow.scale.set(26.2, 1, 3.7);
    shadow.position.y = 0.06;
    root.add(shadow);
  },
  buildInterior(root) {
    buildStandardInterior(root, { xMin: 4.6, xMax: 12.0, width: 2.45, height: 2.84, isTram: true, hasDriverCab: true });
    buildStandardInterior(root, { xMin: -3.2, xMax: 3.2, width: 2.45, height: 2.84, isTram: true, hasDriverCab: false });
    buildStandardInterior(root, { xMin: -11.9, xMax: -4.6, width: 2.45, height: 2.84, isTram: true, hasDriverCab: false });
  },
};
