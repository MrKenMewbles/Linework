import * as THREE from 'three';
import type { NormalizedTileData } from '../../core/types/map';
import type { SceneMaterialLibrary } from '../materials';
import { freezeStaticSubtree, type LabelsDetailMode } from '../sceneUtils';
import { buildTileLandcoverMesh } from './buildLandcover';
import { buildTileRoadsGroup } from './buildRoads';
import { buildTileRailwaysAndBridgesGroup } from './buildRailwaysAndBridges';
import { buildTileBuildingsGroup } from './buildBuildings';
import { buildTileUrbanPropsGroup } from './buildUrbanProps';
import { buildTileRoadSignsGroup } from './buildRoadSigns';
import { buildTileStreetLabelsGroup } from './buildStreetLabels';
import { buildTilePlaceLabelsGroup } from './buildPlaceLabels';
import {
  buildTilePoiIconsGroup,
  type PoiLodFrameBudget,
  type PoiSharedResourcePool,
} from './buildPoiIcons';

export type { PoiLodFrameBudget, PoiSharedResourcePool };

export interface TileSceneHandle {
  tileKey: string;
  centerX: number;
  centerZ: number;
  group: THREE.Group;
  updateLOD: (
    cameraDistance: number,
    focusX?: number,
    focusZ?: number,
    cameraYaw?: number,
    poiBudget?: PoiLodFrameBudget,
    labelsDetail?: LabelsDetailMode
  ) => void;
  dispose: () => void;
}

/**
 * Composes one complete self-contained THREE.Group for a single unlocked MVT tile:
 * - Baked CanvasTexture landcover + waterways + park footpaths/cycleways + crosswalks (1 draw call)
 * - Batched roads + tram rails + junction caps + bridges + tunnels
 * - Static heavy railways & bridge parapets
 * - Windowless 3D architectural buildings with courtyard holes & upper spires/setbacks
 * - Instanced low-poly park trees, avenue street lamps & decorative road signs (strict camera LOD)
 * - Packed-atlas street names, mid/far-zoom district & river labels, and pooled POI icons
 * Entire tile subtree is frozen (`matrixAutoUpdate = false; matrixWorldAutoUpdate = false`).
 */
export function buildTileGroup(
  tile: NormalizedTileData,
  materials: SceneMaterialLibrary,
  maxAnisotropy: number,
  isMobile = false,
  ignoreOneWay = false,
  poiPool?: PoiSharedResourcePool
): TileSceneHandle {
  const group = new THREE.Group();
  group.name = `tile_${tile.tileKey}`;

  const landcover = buildTileLandcoverMesh(tile, maxAnisotropy, isMobile);
  const roads = buildTileRoadsGroup(tile, materials, ignoreOneWay);
  const railwaysAndBridges = buildTileRailwaysAndBridgesGroup(tile);
  const buildings = buildTileBuildingsGroup(tile.buildings, materials);
  const urbanProps = buildTileUrbanPropsGroup(tile, isMobile);
  const roadSigns = buildTileRoadSignsGroup(tile, isMobile);
  const streetLabels = buildTileStreetLabelsGroup(tile, maxAnisotropy, isMobile);
  const placeLabels = buildTilePlaceLabelsGroup(tile, maxAnisotropy, isMobile);
  const poiIcons = buildTilePoiIconsGroup(tile, maxAnisotropy, isMobile, poiPool);

  group.add(landcover.mesh);
  group.add(roads.group);
  group.add(railwaysAndBridges.group);
  group.add(buildings.group);
  group.add(urbanProps.group);
  group.add(roadSigns.group);
  group.add(streetLabels.group);
  group.add(placeLabels.group);
  group.add(poiIcons.group);

  // Bake all static world matrices once and disable per-frame traversal across the entire tile
  freezeStaticSubtree(group);

  const centerX = (tile.boundsMeters.minX + tile.boundsMeters.maxX) * 0.5;
  const centerZ = (tile.boundsMeters.minY + tile.boundsMeters.maxY) * 0.5;

  return {
    tileKey: tile.tileKey,
    centerX,
    centerZ,
    group,
    updateLOD: (
      cameraDistance: number,
      focusX = 0,
      focusZ = 0,
      cameraYaw = -0.32,
      poiBudget?: PoiLodFrameBudget,
      labelsDetail: LabelsDetailMode = 'all'
    ) => {
      roads.setDetailVisible(cameraDistance <= 850);
      urbanProps.updateForCameraDistance(cameraDistance);
      roadSigns.updateForCameraDistance(cameraDistance);
      streetLabels.updateForCameraDistance(cameraDistance, cameraYaw, labelsDetail);
      placeLabels.updateForCameraDistance(cameraDistance, labelsDetail);
      poiIcons.updateForCameraDistance(cameraDistance, focusX, focusZ, poiBudget, labelsDetail);
    },
    dispose: () => {
      landcover.dispose();
      roads.dispose();
      railwaysAndBridges.dispose();
      buildings.dispose();
      urbanProps.dispose();
      roadSigns.dispose();
      streetLabels.dispose();
      placeLabels.dispose();
      poiIcons.dispose();
    },
  };
}
