import * as THREE from 'three';
import type { NormalizedTileData, RawRoadSegment, RoadClass } from '../../core/types/map';

export interface StreetLabelsHandle {
  group: THREE.Group;
  updateForCameraDistance: (distance: number, cameraYaw?: number) => void;
  dispose: () => void;
}

interface PlacedRoadLabel {
  mesh: THREE.Mesh;
  geometry: THREE.PlaneGeometry;
  material: THREE.MeshBasicMaterial;
  texture: THREE.CanvasTexture;
  roadClass: RoadClass;
  baseAngleRad: number;
  baseWidth: number;
  baseHeight: number;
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

function createRoadSurfaceLabelTexture(
  text: string,
  roadClass: RoadClass,
  maxAnisotropy: number
): { texture: THREE.CanvasTexture; aspect: number } {
  const isMajor =
    roadClass === 'motorway' || roadClass === 'primary' || roadClass === 'secondary';
  const fontSize = isMajor ? 42 : 36;
  const fontWeight = isMajor ? '700' : '600';
  const font = `${fontWeight} ${fontSize}px "Inter", system-ui, -apple-system, sans-serif`;

  const displayText = text.length > 28 ? `${text.slice(0, 27)}…` : text;

  const probe = document.createElement('canvas');
  const pCtx = probe.getContext('2d')!;
  pCtx.font = font;
  const textWidth = Math.ceil(pCtx.measureText(displayText).width);

  const padX = 24;
  const height = isMajor ? 66 : 58;
  const width = Math.max(128, Math.min(820, textWidth + padX * 2));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, width, height);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const cx = width / 2;
  const cy = height / 2 + 1;

  // Crisp dark road-asphalt halo so lettering pops directly on any road surface without bulky boxes
  ctx.lineWidth = isMajor ? 12 : 10;
  ctx.strokeStyle = 'rgba(10, 16, 30, 0.94)';
  ctx.strokeText(displayText, cx, cy);

  // Subtle accent rim for major avenues
  if (roadClass === 'primary' || roadClass === 'motorway') {
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.strokeText(displayText, cx, cy);
  }

  ctx.fillStyle =
    roadClass === 'motorway' || roadClass === 'primary'
      ? '#F8FAFC'
      : roadClass === 'secondary'
        ? '#E2E8F0'
        : '#CBD5E1';
  ctx.fillText(displayText, cx, cy);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;

  return { texture, aspect: width / height };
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

    // Pick the longest straight segment on this road so text sits cleanly without bending over corners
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

  // Sort by road importance so major boulevards always win placement
  candidates.sort((a, b) => CLASS_PRIORITY[b.roadClass] - CLASS_PRIORITY[a.roadClass]);
  return candidates;
}

/**
 * Renders crisp road-aligned street names directly along the asphalt surface of each tile.
 * Labels lie flat on the street aligned with road direction, auto-flip to stay readable as the camera orbits,
 * and progressively reveal side streets on zoom-in.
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
  const labels: PlacedRoadLabel[] = [];
  const MAX_PER_TILE = isMobile ? 28 : 48;

  for (const anchor of candidates) {
    if (labels.length >= MAX_PER_TILE) break;
    const nameKey = anchor.name.toLowerCase();

    // Allow the same long avenue to repeat every >= 260m, while preventing overlap with any other label
    const sameNameTooClose = placedCoords.some(
      (o) => o.nameKey === nameKey && Math.hypot(o.x - anchor.x, o.y - anchor.y) < 260
    );
    if (sameNameTooClose) continue;

    const minDist = CLASS_PRIORITY[anchor.roadClass] >= 4 ? 85 : 68;
    if (placedCoords.some((o) => Math.hypot(o.x - anchor.x, o.y - anchor.y) < minDist)) {
      continue;
    }

    const { texture, aspect } = createRoadSurfaceLabelTexture(
      anchor.name,
      anchor.roadClass,
      maxAnisotropy
    );

    const baseHeight =
      anchor.roadClass === 'motorway' || anchor.roadClass === 'primary'
        ? Math.max(7.2, Math.min(9.6, anchor.roadWidthMeters * 0.85))
        : anchor.roadClass === 'secondary'
          ? Math.max(6.2, Math.min(8.4, anchor.roadWidthMeters * 0.82))
          : Math.max(5.0, Math.min(7.0, anchor.roadWidthMeters * 0.78));
    const baseWidth = baseHeight * aspect;

    const geometry = new THREE.PlaneGeometry(baseWidth, baseHeight);
    geometry.rotateX(-Math.PI / 2);

    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: 0.94,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    const mesh = new THREE.Mesh(geometry, material);
    // Sit right above road surface markings (Y ~ 0.14..0.22) and cleanly beneath vehicles (Y ~ 0.45+)
    mesh.position.set(anchor.x, 0.28, anchor.y);
    mesh.rotation.y = -anchor.angleRad;
    mesh.renderOrder = CLASS_PRIORITY[anchor.roadClass] >= 5 ? 7 : 6;
    group.add(mesh);

    placedCoords.push({ x: anchor.x, y: anchor.y, nameKey });
    labels.push({
      mesh,
      geometry,
      material,
      texture,
      roadClass: anchor.roadClass,
      baseAngleRad: anchor.angleRad,
      baseWidth,
      baseHeight,
      isFlipped: false,
    });
  }

  const updateForCameraDistance = (distance: number, cameraYaw = -0.32) => {
    // Gentle world-space growth when zoomed out so major boulevards stay legible from overview height
    const zoomScale = THREE.MathUtils.clamp(0.86 + distance / 760, 0.92, 2.15);

    for (const item of labels) {
      let opacity = 0.96;
      const prio = CLASS_PRIORITY[item.roadClass];
      if (prio <= 2) {
        opacity = THREE.MathUtils.clamp((480 - distance) / 150, 0, 0.88);
      } else if (prio === 3) {
        opacity = THREE.MathUtils.clamp((740 - distance) / 190, 0, 0.92);
      } else if (prio === 4) {
        opacity = THREE.MathUtils.clamp((1180 - distance) / 260, 0.35, 0.95);
      } else {
        opacity = THREE.MathUtils.clamp((1650 - distance) / 340, 0.55, 0.98);
      }

      item.mesh.visible = opacity > 0.05;
      if (item.mesh.visible) {
        item.material.opacity = opacity;
        item.mesh.scale.set(zoomScale, 1, zoomScale);

        // Auto-flip 180 degrees with slight hysteresis so street text is never upside-down on camera orbit
        const screenRightDot = Math.cos(item.baseAngleRad + cameraYaw);
        if (!item.isFlipped && screenRightDot < -0.08) {
          item.isFlipped = true;
        } else if (item.isFlipped && screenRightDot > 0.08) {
          item.isFlipped = false;
        }
        item.mesh.rotation.y = item.isFlipped ? -item.baseAngleRad + Math.PI : -item.baseAngleRad;
      }
    }
  };

  return {
    group,
    updateForCameraDistance,
    dispose: () => {
      for (const item of labels) {
        item.geometry.dispose();
        item.material.dispose();
        item.texture.dispose();
      }
    },
  };
}
