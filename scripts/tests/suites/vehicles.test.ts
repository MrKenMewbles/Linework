import * as THREE from 'three';
import type { SceneMaterialLibrary } from '../../../src/scene/materials';
import {
  ALL_BUS_MODEL_IDS,
  VEHICLE_BLUEPRINTS,
  buildBusModel,
  buildParametricVehicleTemplate,
  createBusGeometryPool,
  getVehicleCabinCamera,
} from '../../../src/scene/vehicles';
import { assert, assertFinite, type SuiteRegistrar } from '../runner';

function createHeadlessMaterials(): SceneMaterialLibrary {
  const basic = (color: number) => new THREE.MeshBasicMaterial({ color });
  const std = (color: number) => new THREE.MeshStandardMaterial({ color });
  const lambert = (color: number) => new THREE.MeshLambertMaterial({ color });

  const mats: THREE.Material[] = [];
  const track = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  return {
    baseVoid: track(basic(0x0d1524)),
    roadCasing: track(lambert(0x0f1726)),
    roadSurfaceVertexColor: track(lambert(0xffffff)),
    roadFootpath: track(lambert(0x4f4b42)),
    roadOneWayArrow: track(basic(0xe0f2fe)),
    roadBridgeSurface: track(lambert(0x6f87aa)),
    roadTunnelDashed: track(basic(0x94a3b8)),
    roadTramRail: track(std(0xe2e8f0)),
    roadTramSleeper: track(lambert(0x1e293b)),
    trolleyWire: track(basic(0xa5f3fc)),
    tramWire: track(basic(0xfef08a)),
    catenaryPole: track(std(0x475569)),
    catenaryArm: track(std(0x94a3b8)),
    buildingVertexColor: track(lambert(0xffffff)),
    busGlass: track(std(0x162436)),
    busRoof: track(std(0xe2e8f0)),
    busTire: track(std(0x111827)),
    busRim: track(std(0x94a3b8)),
    busTrim: track(std(0x1f2937)),
    busHeadlight: track(std(0xfef9c3)),
    busTaillight: track(std(0xff5252)),
    busLedDisplay: track(std(0xfbbf24)),
    busHeadlightBeam: track(basic(0xfef9c3)),
    busBellows: track(std(0x1b212c)),
    busElectricAccent: track(std(0x34d399)),
    contactShadow: track(basic(0x030710)),
    textures: [],
    dispose: () => {
      for (const m of mats) m.dispose();
    },
  };
}

function countVisibleMeshes(root: THREE.Object3D): number {
  let count = 0;
  const walk = (obj: THREE.Object3D) => {
    if (!obj.visible) return;
    if (obj instanceof THREE.Mesh) count++;
    for (const child of obj.children) walk(child);
  };
  walk(root);
  return count;
}

function computeGroupBox(root: THREE.Object3D, exclude?: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const tmpBox = new THREE.Box3();
  const walk = (obj: THREE.Object3D) => {
    if (obj === exclude || !obj.visible) return;
    if (obj instanceof THREE.Mesh) {
      if (obj instanceof THREE.InstancedMesh) {
        obj.computeBoundingBox();
        if (obj.boundingBox) {
          tmpBox.copy(obj.boundingBox).applyMatrix4(obj.matrixWorld);
          box.union(tmpBox);
        }
      } else {
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        if (obj.geometry.boundingBox) {
          tmpBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
          box.union(tmpBox);
        }
      }
    }
    for (const child of obj.children) walk(child);
  };
  walk(root);
  return box;
}

export const vehiclesSuite: SuiteRegistrar = {
  id: 'vehicles',
  label: 'Procedural 3D Vehicle Geometry, Rigs & Draw-Call Budget (Box3)',
  register(test) {
    test('all 8 models sit cleanly on Y=0 (chassis) with sprung body clearance >= 0.20m', () => {
      const materials = createHeadlessMaterials();
      const pool = createBusGeometryPool();
      try {
        for (const modelId of ALL_BUS_MODEL_IDS) {
          const handle = buildBusModel(modelId, '#2563eb', '101', pool, materials);
          handle.group.updateMatrixWorld(true);

          const chassisBox = computeGroupBox(handle.chassisGroup);
          const sprungBox = computeGroupBox(handle.sprungGroup);

          assertFinite(chassisBox.min.y, `${modelId} chassisBox.min.y`);
          assertFinite(sprungBox.min.y, `${modelId} sprungBox.min.y`);
          assert(
            chassisBox.min.y >= -0.03 && chassisBox.min.y <= 0.03,
            `${modelId}: chassis min.y (${chassisBox.min.y.toFixed(4)}) must be within [-0.03, 0.03]`
          );
          assert(
            sprungBox.min.y >= 0.2,
            `${modelId}: sprung body min.y (${sprungBox.min.y.toFixed(4)}) must be >= 0.20m`
          );

          handle.dispose();
        }
      } finally {
        pool.dispose();
        materials.dispose();
      }
    });

    test('all 8 models keep entire interior Box3 strictly inside exterior body Box3 (0.02m tol)', () => {
      const materials = createHeadlessMaterials();
      const pool = createBusGeometryPool();
      try {
        const tol = 0.02;
        for (const modelId of ALL_BUS_MODEL_IDS) {
          const handle = buildBusModel(modelId, '#10b981', '42', pool, materials);
          handle.setInteriorVisible(true);
          handle.group.updateMatrixWorld(true);

          const exteriorBox = computeGroupBox(handle.sprungGroup, handle.interiorGroup);
          const interiorBox = computeGroupBox(handle.interiorGroup);

          assert(!interiorBox.isEmpty(), `${modelId}: interior Box3 must not be empty`);
          assert(
            interiorBox.min.x >= exteriorBox.min.x - tol &&
              interiorBox.max.x <= exteriorBox.max.x + tol,
            `${modelId}: interior X [${interiorBox.min.x.toFixed(3)}, ${interiorBox.max.x.toFixed(3)}] exceeds exterior [${exteriorBox.min.x.toFixed(3)}, ${exteriorBox.max.x.toFixed(3)}]`
          );
          assert(
            interiorBox.min.y >= exteriorBox.min.y - tol &&
              interiorBox.max.y <= exteriorBox.max.y + tol,
            `${modelId}: interior Y [${interiorBox.min.y.toFixed(3)}, ${interiorBox.max.y.toFixed(3)}] exceeds exterior [${exteriorBox.min.y.toFixed(3)}, ${exteriorBox.max.y.toFixed(3)}]`
          );
          assert(
            interiorBox.min.z >= exteriorBox.min.z - tol &&
              interiorBox.max.z <= exteriorBox.max.z + tol,
            `${modelId}: interior Z [${interiorBox.min.z.toFixed(3)}, ${interiorBox.max.z.toFixed(3)}] exceeds exterior [${exteriorBox.min.z.toFixed(3)}, ${exteriorBox.max.z.toFixed(3)}]`
          );

          handle.dispose();
        }
      } finally {
        pool.dispose();
        materials.dispose();
      }
    });

    test('no generated passenger seat intersects any right-side (+Z) door X-interval', () => {
      const materials = createHeadlessMaterials();
      const pool = createBusGeometryPool();
      try {
        for (const modelId of ALL_BUS_MODEL_IDS) {
          const bp = VEHICLE_BLUEPRINTS[modelId];
          const { template, meta } = buildParametricVehicleTemplate(bp, { materials, pool });
          assert(meta.seatBoxes.length > 0, `${modelId}: expected generated seats`);
          assert(meta.doors.length > 0, `${modelId}: expected doors`);

          for (const seat of meta.seatBoxes) {
            if (seat.maxZ <= 0) continue; // Only check right-side (+Z) seats against right-side doors
            for (const door of meta.doors) {
              const overlaps = seat.maxX > door.xMin && seat.minX < door.xMax;
              assert(
                !overlaps,
                `${modelId}: right-side seat X [${seat.minX.toFixed(2)}, ${seat.maxX.toFixed(2)}] overlaps door [${door.xMin.toFixed(2)}, ${door.xMax.toFixed(2)}]`
              );
            }
          }

          // Dispose directly-built temporary template geometries
          for (const p of template.chassisParts) p.geometry.dispose();
          for (const p of template.exteriorParts) p.geometry.dispose();
          for (const p of template.interiorParts) p.geometry.dispose();
          if (template.doorLeafGeos) {
            template.doorLeafGeos.farOpaqueGeo.dispose();
            template.doorLeafGeos.closeFrameGeo.dispose();
            template.doorLeafGeos.closeGlassGeo.dispose();
          }
          template.lightsRig?.leftBlinkerGeo?.dispose();
          template.lightsRig?.rightBlinkerGeo?.dispose();
          template.lightsRig?.brakeLightsGeo?.dispose();
        }
      } finally {
        pool.dispose();
        materials.dispose();
      }
    });

    test('cabinCamera position lies strictly inside front cab and +0.8..+1.8m above cab floor', () => {
      const materials = createHeadlessMaterials();
      const pool = createBusGeometryPool();
      try {
        for (const modelId of ALL_BUS_MODEL_IDS) {
          const bp = VEHICLE_BLUEPRINTS[modelId];
          const { template, meta } = buildParametricVehicleTemplate(bp, { materials, pool });
          const [cx, cy, cz] = getVehicleCabinCamera(modelId);
          const cab = meta.cabBounds;

          assert(
            cx > cab.minX && cx < cab.maxX,
            `${modelId}: cabinCamera X (${cx.toFixed(3)}) outside cab [${cab.minX.toFixed(3)}, ${cab.maxX.toFixed(3)}]`
          );
          const eyeAboveFloor = cy - cab.cabFloorY;
          assert(
            eyeAboveFloor >= 0.8 && eyeAboveFloor <= 1.8 && cy < cab.maxY,
            `${modelId}: cabinCamera Y (${cy.toFixed(3)}, +${eyeAboveFloor.toFixed(2)}m above floor) invalid for cab ceiling ${cab.maxY.toFixed(2)}m`
          );
          assert(
            cz > cab.minZ && cz < cab.maxZ,
            `${modelId}: cabinCamera Z (${cz.toFixed(3)}) outside cab [${cab.minZ.toFixed(3)}, ${cab.maxZ.toFixed(3)}]`
          );

          for (const p of template.chassisParts) p.geometry.dispose();
          for (const p of template.exteriorParts) p.geometry.dispose();
          for (const p of template.interiorParts) p.geometry.dispose();
          if (template.doorLeafGeos) {
            template.doorLeafGeos.farOpaqueGeo.dispose();
            template.doorLeafGeos.closeFrameGeo.dispose();
            template.doorLeafGeos.closeGlassGeo.dispose();
          }
          template.lightsRig?.leftBlinkerGeo?.dispose();
          template.lightsRig?.rightBlinkerGeo?.dispose();
          template.lightsRig?.brakeLightsGeo?.dispose();
        }
      } finally {
        pool.dispose();
        materials.dispose();
      }
    });

    test('all 8 models expose working doorLeaves, leftBlinker, rightBlinker, brakeLights rigs', () => {
      const materials = createHeadlessMaterials();
      const pool = createBusGeometryPool();
      const matBefore = new THREE.Matrix4();
      const matAfter = new THREE.Matrix4();

      try {
        for (const modelId of ALL_BUS_MODEL_IDS) {
          const handle = buildBusModel(modelId, '#f59e0b', '7', pool, materials);
          assert(
            handle.doorLeaves.length >= 1,
            `${modelId}: expected doorLeaves.length >= 1, got ${handle.doorLeaves.length}`
          );
          assert(handle.lightsRig.leftBlinker !== null, `${modelId}: missing leftBlinker mesh`);
          assert(handle.lightsRig.rightBlinker !== null, `${modelId}: missing rightBlinker mesh`);
          assert(handle.lightsRig.brakeLights !== null, `${modelId}: missing brakeLights mesh`);

          // Find first door InstancedMesh to verify real GPU matrix mutation
          const doorInstList: THREE.InstancedMesh[] = [];
          handle.sprungGroup.traverse((o) => {
            if (o instanceof THREE.InstancedMesh) doorInstList.push(o);
          });
          assert(doorInstList.length > 0, `${modelId}: expected InstancedMesh for animated doors`);
          const doorInst = doorInstList[0];

          const leaf0 = handle.doorLeaves[0];
          const closedX = leaf0.currentX;
          const closedZ = leaf0.currentZ;
          doorInst.getMatrixAt(0, matBefore);

          handle.setDoorOpen(1);
          doorInst.getMatrixAt(0, matAfter);

          assert(
            Math.abs(leaf0.currentX - closedX) > 0.25 && leaf0.currentZ > closedZ + 0.04,
            `${modelId}: setDoorOpen(1) did not translate door leaf (dx=${(leaf0.currentX - closedX).toFixed(3)}, dz=${(leaf0.currentZ - closedZ).toFixed(3)})`
          );
          assert(
            !matBefore.equals(matAfter),
            `${modelId}: setDoorOpen(1) did not update InstancedMesh matrix`
          );

          handle.setSignals(true, false, true);
          assert(handle.lightsRig.leftBlinker!.visible === true, `${modelId}: leftBlinker should be visible`);
          assert(handle.lightsRig.rightBlinker!.visible === false, `${modelId}: rightBlinker should be hidden`);
          assert(handle.lightsRig.brakeLights!.visible === true, `${modelId}: brakeLights should be visible`);

          handle.setSignals(false, true, false);
          assert(handle.lightsRig.leftBlinker!.visible === false, `${modelId}: leftBlinker should be hidden`);
          assert(handle.lightsRig.rightBlinker!.visible === true, `${modelId}: rightBlinker should be visible`);
          assert(handle.lightsRig.brakeLights!.visible === false, `${modelId}: brakeLights should be hidden`);

          handle.dispose();
        }
      } finally {
        pool.dispose();
        materials.dispose();
      }
    });

    test('draw-call budget: <= 8 visible meshes at far LOD, <= 12 visible meshes with interior enabled', () => {
      const materials = createHeadlessMaterials();
      const pool = createBusGeometryPool();
      try {
        for (const modelId of ALL_BUS_MODEL_IDS) {
          const handle = buildBusModel(modelId, '#ec4899', '99', pool, materials);

          handle.setInteriorVisible(false);
          const farCount = countVisibleMeshes(handle.bodyGroup);
          assert(
            farCount <= 8,
            `${modelId}: far LOD visible mesh count (${farCount}) exceeds budget of 8`
          );

          handle.setInteriorVisible(true);
          const closeCount = countVisibleMeshes(handle.bodyGroup);
          assert(
            closeCount <= 12,
            `${modelId}: close LOD visible mesh count (${closeCount}) exceeds budget of 12`
          );

          handle.dispose();
        }
      } finally {
        pool.dispose();
        materials.dispose();
      }
    });
  },
};
