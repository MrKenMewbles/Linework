import * as THREE from 'three';
import type { NormalizedTileData, RawRoadSegment, RoadClass } from '../../core/types/map';
import {
  freezeStaticSubtree,
  refreshObjectMatrix,
  type LabelsDetailMode,
} from '../sceneUtils';

export interface StreetLabelsHandle {
  group: THREE.Group;
  updateForCameraDistance: (
    distance: number,
    cameraYaw?: number,
    detailMode?: LabelsDetailMode
  ) => void;
  dispose: () => void;
}

type LabelTier = 'major' | 'secondary' | 'tertiary' | 'minor';

interface PlacedRoadLabel {
  mesh: THREE.Mesh;
  geometry: THREE.PlaneGeometry;
  tier: LabelTier;
  roadClass: RoadClass;
  baseAngleRad: number;
  isFlipped: boolean;
}

interface LabelCandidate {
  name: string;
  roadClass: RoadClass;
  x: number;
  y: number;
  angleRad: number;
  roadWidthMeters: number;
}

interface PackedLabelSpec {
  anchor: LabelCandidate;
  displayText: string;
  tier: LabelTier;
  isMajor: boolean;
  font: string;
  pxW: number;
  pxH: number;
  atlasX: number;
  atlasY: number;
}

const CLASS_PRIORITY: Record<RoadClass, number> = {
  motorway: 6,
  primary: 5,
  secondary: 4,
  tertiary: 3,
  minor: 2,
  service: 1,
  pedestrian: 0,
  tram: 2,
};

const DEFAULT_WIDTH_BY_CLASS: Record<RoadClass, number> = {
  motorway: 12.0,
  primary: 10.2,
  secondary: 8.6,
  tertiary: 7.4,
  minor: 6.2,
  service: 4.8,
  pedestrian: 4.4,
  tram: 6.5,
};

function getLabelTier(roadClass: RoadClass): LabelTier {
  const prio = CLASS_PRIORITY[roadClass];
  if (prio >= 5) return 'major';
  if (prio === 4) return 'secondary';
  if (prio === 3) return 'tertiary';
  return 'minor';
}

function findNearestRoadAlignment(
  x: number,
  y: number,
  roads: RawRoadSegment[]
): { angleRad: number; widthMeters: number; dist: number } | null {
  let bestDistSq = 28 * 28;
  let bestAngle = 0;
  let bestWidth = 7.0;
  let found = false;

  for (const road of roads) {
    const pts = road.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 16) continue;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lenSq));
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      const dSq = (x - px) * (x - px) + (y - py) * (y - py);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestAngle = Math.atan2(dy, dx);
        bestWidth = road.widthMeters;
        found = true;
      }
    }
  }

  return found ? { angleRad: bestAngle, widthMeters: bestWidth, dist: Math.sqrt(bestDistSq) } : null;
}

function extractRoadCandidates(tile: NormalizedTileData): LabelCandidate[] {
  const candidates: LabelCandidate[] = [];

  // 1. Anchors from OSM transportation_name layer
  for (const anchor of tile.streetLabels) {
    if (!anchor.name || anchor.name.trim().length < 2) continue;
    let angleRad = anchor.angleRad;
    let roadWidth = DEFAULT_WIDTH_BY_CLASS[anchor.roadClass] ?? 7.0;

    if (angleRad === undefined || !Number.isFinite(angleRad)) {
      const match = findNearestRoadAlignment(anchor.x, anchor.y, tile.roads);
      if (match) {
        angleRad = match.angleRad;
        roadWidth = match.widthMeters;
      } else {
        angleRad = 0;
      }
    } else {
      const match = findNearestRoadAlignment(anchor.x, anchor.y, tile.roads);
      if (match && match.dist < 14) {
        roadWidth = match.widthMeters;
      }
    }

    candidates.push({
      name: anchor.name.trim(),
      roadClass: anchor.roadClass,
      x: anchor.x,
      y: anchor.y,
      angleRad,
      roadWidthMeters: roadWidth,
    });
  }

  // 2. Also harvest named road segments directly from tile.roads (fills gaps & works on Overpass/fallback tiles)
  for (const road of tile.roads) {
    if (!road.name || road.name.trim().length < 2) continue;
    if (road.roadClass === 'pedestrian' || road.roadClass === 'service' || road.roadClass === 'tram') {
      continue;
    }
    const pts = road.points;
    if (pts.length < 2) continue;

    let bestSegIdx = -1;
    let bestSegLen = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const segLen = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      if (segLen > bestSegLen) {
        bestSegLen = segLen;
        bestSegIdx = i;
      }
    }
    if (bestSegIdx < 0 || bestSegLen < 28) continue;

    const a = pts[bestSegIdx];
    const b = pts[bestSegIdx + 1];
    candidates.push({
      name: road.name.trim(),
      roadClass: road.roadClass,
      x: (a.x + b.x) * 0.5,
      y: (a.y + b.y) * 0.5,
      angleRad: Math.atan2(b.y - a.y, b.x - a.x),
      roadWidthMeters: road.widthMeters,
    });
  }

  candidates.sort((a, b) => CLASS_PRIORITY[b.roadClass] - CLASS_PRIORITY[a.roadClass]);
  return candidates;
}

function nextPowerOfTwo(v: number): number {
  let p = 128;
  while (p < v && p < 2048) p <<= 1;
  return p;
}

/**
 * Renders road-aligned street names directly along the asphalt surface of each tile
 * using ONE packed CanvasTexture atlas per tile and 4 shared tier materials (instead of ~48 textures/materials per tile).
 * Matrices are frozen and refreshed only when camera zoom/yaw or detail level actually changes.
 */
export function buildTileStreetLabelsGroup(
  tile: NormalizedTileData,
  maxAnisotropy: number,
  isMobile = false
): StreetLabelsHandle {
  const group = new THREE.Group();
  group.name = `street_labels_${tile.tileKey}`;

  const candidates = extractRoadCandidates(tile);
  const placedCoords: Array<{ x: number; y: number; nameKey: string }> = [];
  const MAX_PER_TILE = isMobile ? 28 : 48;

  const probeCanvas = document.createElement('canvas');
  const probeCtx = probeCanvas.getContext('2d')!;

  const ATLAS_WIDTH = 1024;
  const ATLAS_MAX_HEIGHT = 2048;
  const CELL_PAD = 4;

  const packed: PackedLabelSpec[] = [];
  let cursorX = CELL_PAD;
  let cursorY = CELL_PAD;
  let rowHeight = 0;

  for (const anchor of candidates) {
    if (packed.length >= MAX_PER_TILE) break;
    const nameKey = anchor.name.toLowerCase();

    const sameNameTooClose = placedCoords.some(
      (o) => o.nameKey === nameKey && Math.hypot(o.x - anchor.x, o.y - anchor.y) < 260
    );
    if (sameNameTooClose) continue;

    const minDist = CLASS_PRIORITY[anchor.roadClass] >= 4 ? 85 : 68;
    if (placedCoords.some((o) => Math.hypot(o.x - anchor.x, o.y - anchor.y) < minDist)) {
      continue;
    }

    const isMajor =
      anchor.roadClass === 'motorway' ||
      anchor.roadClass === 'primary' ||
      anchor.roadClass === 'secondary';
    const fontSize = isMajor ? 40 : 34;
    const fontWeight = isMajor ? '700' : '600';
    const font = `${fontWeight} ${fontSize}px "Inter", system-ui, -apple-system, sans-serif`;
    const displayText = anchor.name.length > 28 ? `${anchor.name.slice(0, 27)}…` : anchor.name;

    probeCtx.font = font;
    const textWidth = Math.ceil(probeCtx.measureText(displayText).width);
    const pxH = isMajor ? 62 : 54;
    const pxW = Math.max(116, Math.min(ATLAS_WIDTH - CELL_PAD * 2, textWidth + 40));

    if (cursorX + pxW + CELL_PAD > ATLAS_WIDTH) {
      cursorX = CELL_PAD;
      cursorY += rowHeight + CELL_PAD;
      rowHeight = 0;
    }
    if (cursorY + pxH + CELL_PAD > ATLAS_MAX_HEIGHT) {
      break;
    }

    packed.push({
      anchor,
      displayText,
      tier: getLabelTier(anchor.roadClass),
      isMajor,
      font,
      pxW,
      pxH,
      atlasX: cursorX,
      atlasY: cursorY,
    });

    cursorX += pxW + CELL_PAD;
    if (pxH > rowHeight) rowHeight = pxH;
    placedCoords.push({ x: anchor.x, y: anchor.y, nameKey });
  }

  let atlasTexture: THREE.CanvasTexture | null = null;
  const tierMaterials: Record<LabelTier, THREE.MeshBasicMaterial> | null =
    packed.length > 0
      ? (() => {
          const atlasHeight = nextPowerOfTwo(cursorY + rowHeight + CELL_PAD);
          const atlasCanvas = document.createElement('canvas');
          atlasCanvas.width = ATLAS_WIDTH;
          atlasCanvas.height = atlasHeight;
          const ctx = atlasCanvas.getContext('2d')!;
          ctx.clearRect(0, 0, ATLAS_WIDTH, atlasHeight);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineJoin = 'round';
          ctx.miterLimit = 2;

          for (const spec of packed) {
            const cx = spec.atlasX + spec.pxW * 0.5;
            const cy = spec.atlasY + spec.pxH * 0.5 + 1;

            ctx.save();
            ctx.beginPath();
            ctx.rect(spec.atlasX, spec.atlasY, spec.pxW, spec.pxH);
            ctx.clip();

            ctx.font = spec.font;
            ctx.lineWidth = spec.isMajor ? 11 : 9;
            ctx.strokeStyle = 'rgba(10, 16, 30, 0.94)';
            ctx.strokeText(spec.displayText, cx, cy);

            if (spec.anchor.roadClass === 'primary' || spec.anchor.roadClass === 'motorway') {
              ctx.lineWidth = 3;
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
              ctx.strokeText(spec.displayText, cx, cy);
            }

            ctx.fillStyle =
              spec.anchor.roadClass === 'motorway' || spec.anchor.roadClass === 'primary'
                ? '#F8FAFC'
                : spec.anchor.roadClass === 'secondary'
                  ? '#E2E8F0'
                  : '#CBD5E1';
            ctx.fillText(spec.displayText, cx, cy);
            ctx.restore();
          }

          atlasTexture = new THREE.CanvasTexture(atlasCanvas);
          atlasTexture.colorSpace = THREE.SRGBColorSpace;
          atlasTexture.anisotropy = Math.min(8, maxAnisotropy);
          atlasTexture.minFilter = THREE.LinearMipmapLinearFilter;
          atlasTexture.magFilter = THREE.LinearFilter;
          atlasTexture.generateMipmaps = true;

          const makeTierMat = () =>
            new THREE.MeshBasicMaterial({
              map: atlasTexture,
              transparent: true,
              opacity: 0.94,
              depthTest: true,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -3,
              polygonOffsetUnits: -3,
            });

          return {
            major: makeTierMat(),
            secondary: makeTierMat(),
            tertiary: makeTierMat(),
            minor: makeTierMat(),
          };
        })()
      : null;

  const labels: PlacedRoadLabel[] = [];
  if (atlasTexture && tierMaterials) {
    const atlasH = (atlasTexture.image as HTMLCanvasElement).height;
    for (const spec of packed) {
      const { anchor } = spec;
      const aspect = spec.pxW / spec.pxH;
      const baseHeight =
        anchor.roadClass === 'motorway' || anchor.roadClass === 'primary'
          ? Math.max(7.2, Math.min(9.6, anchor.roadWidthMeters * 0.85))
          : anchor.roadClass === 'secondary'
            ? Math.max(6.2, Math.min(8.4, anchor.roadWidthMeters * 0.82))
            : Math.max(5.0, Math.min(7.0, anchor.roadWidthMeters * 0.78));
      const baseWidth = baseHeight * aspect;

      const geometry = new THREE.PlaneGeometry(baseWidth, baseHeight);
      // Remap UVs to this label's shelf cell in the shared tile atlas (accounting for flipY=true)
      const uvAttr = geometry.getAttribute('uv');
      const u0 = spec.atlasX / ATLAS_WIDTH;
      const u1 = (spec.atlasX + spec.pxW) / ATLAS_WIDTH;
      const vTop = 1 - spec.atlasY / atlasH;
      const vBot = 1 - (spec.atlasY + spec.pxH) / atlasH;
      for (let i = 0; i < uvAttr.count; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        uvAttr.setXY(i, u0 + u * (u1 - u0), vBot + v * (vTop - vBot));
      }
      uvAttr.needsUpdate = true;
      geometry.rotateX(-Math.PI / 2);

      const mesh = new THREE.Mesh(geometry, tierMaterials[spec.tier]);
      mesh.position.set(anchor.x, 0.28, anchor.y);
      mesh.rotation.y = -anchor.angleRad;
      mesh.renderOrder = CLASS_PRIORITY[anchor.roadClass] >= 5 ? 7 : 6;
      group.add(mesh);

      labels.push({
        mesh,
        geometry,
        tier: spec.tier,
        roadClass: anchor.roadClass,
        baseAngleRad: anchor.angleRad,
        isFlipped: false,
      });
    }
  }

  freezeStaticSubtree(group);

  let lastDist = -999;
  let lastYaw = -999;
  let lastDetail: LabelsDetailMode | null = null;
  let lastZoomScale = -1;

  const updateForCameraDistance = (
    distance: number,
    cameraYaw = -0.32,
    detailMode: LabelsDetailMode = 'all'
  ) => {
    if (!tierMaterials || labels.length === 0) {
      group.visible = false;
      return;
    }

    if (detailMode === 'hidden') {
      if (lastDetail !== 'hidden') {
        lastDetail = 'hidden';
        group.visible = false;
      }
      return;
    }

    const detailChanged = detailMode !== lastDetail;
    const distDelta = Math.abs(distance - lastDist);
    const yawDelta = Math.abs(cameraYaw - lastYaw);
    if (!detailChanged && distDelta < 1.5 && yawDelta < 0.03) {
      return;
    }

    group.visible = true;
    lastDetail = detailMode;
    lastDist = distance;
    lastYaw = cameraYaw;

    const opMajor = THREE.MathUtils.clamp((1650 - distance) / 340, 0.55, 0.98);
    const opSecondary = THREE.MathUtils.clamp((1180 - distance) / 260, 0.35, 0.95);
    const opTertiary =
      detailMode === 'major' ? 0 : THREE.MathUtils.clamp((740 - distance) / 190, 0, 0.92);
    const opMinor =
      detailMode === 'major' ? 0 : THREE.MathUtils.clamp((480 - distance) / 150, 0, 0.88);

    tierMaterials.major.opacity = opMajor;
    tierMaterials.secondary.opacity = opSecondary;
    tierMaterials.tertiary.opacity = opTertiary;
    tierMaterials.minor.opacity = opMinor;

    const tierVisible: Record<LabelTier, boolean> = {
      major: opMajor > 0.05,
      secondary: opSecondary > 0.05,
      tertiary: opTertiary > 0.05,
      minor: opMinor > 0.05,
    };

    const zoomScale = THREE.MathUtils.clamp(0.86 + distance / 760, 0.92, 2.15);
    const scaleChanged = Math.abs(zoomScale - lastZoomScale) > 0.004;
    if (scaleChanged) {
      lastZoomScale = zoomScale;
    }

    for (let i = 0; i < labels.length; i++) {
      const item = labels[i];
      const vis = tierVisible[item.tier];
      item.mesh.visible = vis;
      if (!vis) continue;

      let matrixDirty = scaleChanged;
      if (scaleChanged) {
        item.mesh.scale.set(zoomScale, 1, zoomScale);
      }

      const screenRightDot = Math.cos(item.baseAngleRad + cameraYaw);
      let nextFlipped = item.isFlipped;
      if (!item.isFlipped && screenRightDot < -0.08) {
        nextFlipped = true;
      } else if (item.isFlipped && screenRightDot > 0.08) {
        nextFlipped = false;
      }
      if (nextFlipped !== item.isFlipped) {
        item.isFlipped = nextFlipped;
        item.mesh.rotation.y = item.isFlipped ? -item.baseAngleRad + Math.PI : -item.baseAngleRad;
        matrixDirty = true;
      }

      if (matrixDirty) {
        refreshObjectMatrix(item.mesh);
      }
    }
  };

  return {
    group,
    updateForCameraDistance,
    dispose: () => {
      for (const item of labels) {
        item.geometry.dispose();
      }
      if (tierMaterials) {
        tierMaterials.major.dispose();
        tierMaterials.secondary.dispose();
        tierMaterials.tertiary.dispose();
        tierMaterials.minor.dispose();
      }
      atlasTexture?.dispose();
    },
  };
}
