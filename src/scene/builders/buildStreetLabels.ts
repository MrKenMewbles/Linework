import * as THREE from 'three';
import type { NormalizedTileData, RoadClass } from '../../core/types/map';

export interface StreetLabelsHandle {
  group: THREE.Group;
  updateForCameraDistance: (distance: number) => void;
  dispose: () => void;
}

interface PlacedLabel {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  texture: THREE.CanvasTexture;
  roadClass: RoadClass;
  baseWidth: number;
  baseHeight: number;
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

function createStreetLabelTexture(
  text: string,
  roadClass: RoadClass,
  maxAnisotropy: number
): { texture: THREE.CanvasTexture; aspect: number } {
  const isMajor =
    roadClass === 'motorway' || roadClass === 'primary' || roadClass === 'secondary';
  const fontSize = isMajor ? 26 : 22;
  const fontWeight = isMajor ? '700' : '600';
  const font = `${fontWeight} ${fontSize}px "Inter", system-ui, -apple-system, sans-serif`;

  const displayText = text.length > 26 ? `${text.slice(0, 25)}…` : text;

  const probe = document.createElement('canvas');
  const pCtx = probe.getContext('2d')!;
  pCtx.font = font;
  const textWidth = Math.ceil(pCtx.measureText(displayText).width);

  const padX = isMajor ? 20 : 16;
  const height = isMajor ? 48 : 42;
  const width = Math.max(96, Math.min(460, textWidth + padX * 2));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const r = 10;
  ctx.beginPath();
  ctx.moveTo(r, 2);
  ctx.lineTo(width - r, 2);
  ctx.quadraticCurveTo(width - 2, 2, width - 2, r);
  ctx.lineTo(width - 2, height - r);
  ctx.quadraticCurveTo(width - 2, height - 2, width - r, height - 2);
  ctx.lineTo(r, height - 2);
  ctx.quadraticCurveTo(2, height - 2, 2, height - r);
  ctx.lineTo(2, r);
  ctx.quadraticCurveTo(2, 2, r, 2);
  ctx.closePath();

  ctx.fillStyle = isMajor ? 'rgba(11, 19, 36, 0.88)' : 'rgba(13, 21, 38, 0.78)';
  ctx.fill();

  ctx.lineWidth = isMajor ? 2.2 : 1.5;
  ctx.strokeStyle =
    roadClass === 'primary' || roadClass === 'motorway'
      ? 'rgba(125, 211, 252, 0.65)'
      : roadClass === 'secondary'
        ? 'rgba(148, 163, 184, 0.5)'
        : 'rgba(100, 116, 139, 0.36)';
  ctx.stroke();

  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isMajor ? '#F1F5F9' : '#CBD5E1';
  ctx.fillText(displayText, width / 2, height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(4, maxAnisotropy);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  return { texture, aspect: width / height };
}

/**
 * Generates crisp, non-overlapping 3D street name labels for a single MVT tile.
 * Major avenues stay visible from high altitude; side streets smoothly appear on zoom-in.
 */
export function buildTileStreetLabelsGroup(
  tile: NormalizedTileData,
  maxAnisotropy: number
): StreetLabelsHandle {
  const group = new THREE.Group();
  group.name = `street_labels_${tile.tileKey}`;

  // Sort anchors by road importance
  const candidates = [...tile.streetLabels].sort(
    (a, b) => CLASS_PRIORITY[b.roadClass] - CLASS_PRIORITY[a.roadClass]
  );

  const placedCoords: Array<{ x: number; y: number }> = [];
  const placedNames = new Set<string>();
  const labels: PlacedLabel[] = [];
  const MAX_PER_TILE = 24;

  for (const anchor of candidates) {
    if (labels.length >= MAX_PER_TILE) break;
    const key = anchor.name.toLowerCase();
    if (placedNames.has(key)) continue;

    const minDist = CLASS_PRIORITY[anchor.roadClass] >= 4 ? 130 : 100;
    if (placedCoords.some((o) => Math.hypot(o.x - anchor.x, o.y - anchor.y) < minDist)) {
      continue;
    }

    const { texture, aspect } = createStreetLabelTexture(
      anchor.name,
      anchor.roadClass,
      maxAnisotropy
    );
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    const sprite = new THREE.Sprite(material);
    const baseHeight =
      anchor.roadClass === 'motorway' || anchor.roadClass === 'primary'
        ? 12.2
        : anchor.roadClass === 'secondary'
          ? 10.8
          : 9.0;
    const baseWidth = baseHeight * aspect;

    sprite.position.set(anchor.x, 3.2, anchor.y);
    sprite.scale.set(baseWidth, baseHeight, 1);
    sprite.renderOrder = CLASS_PRIORITY[anchor.roadClass] >= 5 ? 14 : 12;
    group.add(sprite);

    placedNames.add(key);
    placedCoords.push({ x: anchor.x, y: anchor.y });
    labels.push({
      sprite,
      material,
      texture,
      roadClass: anchor.roadClass,
      baseWidth,
      baseHeight,
    });
  }

  const updateForCameraDistance = (distance: number) => {
    const scaleFactor = THREE.MathUtils.clamp(distance / 480, 0.52, 1.85);

    for (const item of labels) {
      let opacity = 1.0;
      const prio = CLASS_PRIORITY[item.roadClass];
      if (prio <= 2) {
        opacity = THREE.MathUtils.clamp((430 - distance) / 140, 0, 0.9);
      } else if (prio === 3) {
        opacity = THREE.MathUtils.clamp((650 - distance) / 180, 0, 0.94);
      } else if (prio === 4) {
        opacity = THREE.MathUtils.clamp((1150 - distance) / 240, 0.4, 0.98);
      } else {
        opacity = 0.98;
      }

      item.sprite.visible = opacity > 0.05;
      if (item.sprite.visible) {
        item.material.opacity = opacity;
        item.sprite.scale.set(
          item.baseWidth * scaleFactor,
          item.baseHeight * scaleFactor,
          1
        );
      }
    }
  };

  return {
    group,
    updateForCameraDistance,
    dispose: () => {
      for (const item of labels) {
        item.material.dispose();
        item.texture.dispose();
      }
    },
  };
}
