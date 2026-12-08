import * as THREE from 'three';
import type { NormalizedTileData } from '../../core/types/map';
import type { SceneMaterialLibrary } from '../materials';
import { buildTileLandcoverMesh } from './buildLandcover';
import { buildTileRoadsGroup } from './buildRoads';
import { buildTileBuildingsGroup } from './buildBuildings';
import { buildTileStreetLabelsGroup } from './buildStreetLabels';
import { buildTilePoiIconsGroup } from './buildPoiIcons';

export interface TileSceneHandle {
  tileKey: string;
  group: THREE.Group;
  updateLOD: (
    cameraDistance: number,
    focusX?: number,
    focusZ?: number,
    cameraYaw?: number
  ) => void;
  dispose: () => void;
}

/**
 * Composes one complete self-contained THREE.Group for a single unlocked MVT tile:
 * - Baked 512x512 CanvasTexture landcover (Y=0.00, 1 draw call)
 * - Batched roads + tram rails + junction caps + bridges + tunnels
 * - Windowless 3D architectural buildings with courtyard holes (<=8 draw calls)
 * - Real OSM road-aligned street names & POI icon badges with zoom LOD
 */
export function buildTileGroup(
  tile: NormalizedTileData,
  materials: SceneMaterialLibrary,
  maxAnisotropy: number,
  isMobile = false
): TileSceneHandle {
  const group = new THREE.Group();
  group.name = `tile_${tile.tileKey}`;

  const landcover = buildTileLandcoverMesh(tile, maxAnisotropy);
  const roads = buildTileRoadsGroup(tile, materials);
  const buildings = buildTileBuildingsGroup(tile.buildings, materials);
  const streetLabels = buildTileStreetLabelsGroup(tile, maxAnisotropy, isMobile);
  const poiIcons = buildTilePoiIconsGroup(tile, maxAnisotropy, isMobile);

  group.add(landcover.mesh);
  group.add(roads.group);
  group.add(buildings.group);
  group.add(streetLabels.group);
  group.add(poiIcons.group);

  return {
    tileKey: tile.tileKey,
    group,
    updateLOD: (cameraDistance: number, focusX = 0, focusZ = 0, cameraYaw = -0.32) => {
      streetLabels.updateForCameraDistance(cameraDistance, cameraYaw);
      poiIcons.updateForCameraDistance(cameraDistance, focusX, focusZ);
    },
    dispose: () => {
      landcover.dispose();
      roads.dispose();
      buildings.dispose();
      streetLabels.dispose();
      poiIcons.dispose();
    },
  };
}
