import * as THREE from 'three';
import type { NormalizedTileData } from '../../core/types/map';
import { freezeStaticSubtree, type LabelsDetailMode } from '../sceneUtils';

interface PlaceLabelEntry {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  baseWidth: number;
  baseHeight: number;
  kind: 'district' | 'water';
}

function createPlaceLabelTexture(
  text: string,
  kind: 'district' | 'water',
  maxAnisotropy: number
): { texture: THREE.CanvasTexture; aspect: number } {
  const display = kind === 'district' ? text.toUpperCase() : text;
  const fontSize = kind === 'district' ? 30 : 28;
  const font =
    kind === 'district'
      ? `700 ${fontSize}px "Inter", "Segoe UI", system-ui, sans-serif`
      : `italic 600 ${fontSize}px "Inter", "Segoe UI", system-ui, sans-serif`;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = font;
  const padX = 24;
  const padY = 14;
  const measuredW = Math.ceil(ctx.measureText(display).width);
  canvas.width = Math.min(512, Math.max(96, measuredW + padX * 2));
  canvas.height = fontSize + padY * 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Crisp dark halo for readability over roofs and rivers
  ctx.lineJoin = 'round';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(11, 18, 33, 0.85)';
  ctx.strokeText(display, canvas.width * 0.5, canvas.height * 0.5, canvas.width - 12);

  ctx.fillStyle = kind === 'water' ? 'rgba(125, 211, 252, 0.92)' : 'rgba(226, 232, 240, 0.86)';
  ctx.fillText(display, canvas.width * 0.5, canvas.height * 0.5, canvas.width - 12);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(4, maxAnisotropy);
  texture.needsUpdate = true;

  return { texture, aspect: canvas.width / canvas.height };
}

/**
 * Renders subtle district/neighbourhood (`place`) and river/lake (`water_name`) labels
 * visible on mid-to-far zoom (`260..1450m`), smoothly fading out at street level.
 */
export function buildTilePlaceLabelsGroup(
  tile: NormalizedTileData,
  maxAnisotropy: number,
  isMobile = false
): {
  group: THREE.Group;
  updateForCameraDistance: (cameraDistance: number, labelsDetail?: LabelsDetailMode) => void;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.name = `place_labels_${tile.tileKey}`;

  const raw = tile.placeLabels ?? [];
  const maxPerTile = isMobile ? 5 : 9;
  const picked: typeof raw = [];
  for (const item of raw) {
    if (picked.length >= maxPerTile) break;
    // Keep spatial separation (>= 140m) so district badges never overlap
    if (picked.some((p) => Math.hypot(p.x - item.x, p.y - item.y) < 140)) continue;
    picked.push(item);
  }

  const entries: PlaceLabelEntry[] = [];
  const textures: THREE.CanvasTexture[] = [];

  for (const item of picked) {
    const { texture, aspect } = createPlaceLabelTexture(item.name, item.kind, maxAnisotropy);
    textures.push(texture);
    const mat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    const baseHeight = item.kind === 'district' ? 16 : 13;
    const baseWidth = baseHeight * aspect;
    sprite.position.set(item.x, item.kind === 'district' ? 28 : 4, item.y);
    sprite.scale.set(baseWidth, baseHeight, 1);
    sprite.renderOrder = 14;
    sprite.visible = false;
    group.add(sprite);
    entries.push({ sprite, mat, baseWidth, baseHeight, kind: item.kind });
  }

  freezeStaticSubtree(group);

  return {
    group,
    updateForCameraDistance: (
      cameraDistance: number,
      labelsDetail: LabelsDetailMode = 'all'
    ) => {
      if (entries.length === 0) return;
      if (labelsDetail === 'hidden') {
        if (group.visible) group.visible = false;
        return;
      }

      // Smooth fade-in from 240m..360m, full visibility 360m..1050m, gentle fade-out 1050m..1600m
      const fadeIn = THREE.MathUtils.clamp((cameraDistance - 240) / 120, 0, 1);
      const fadeOut = THREE.MathUtils.clamp((1600 - cameraDistance) / 450, 0, 1);
      const alpha = fadeIn * fadeOut * 0.85;

      const visible = alpha > 0.03;
      if (group.visible !== visible) group.visible = visible;
      if (!visible) return;

      const scaleMult = THREE.MathUtils.clamp(cameraDistance / 420, 0.85, 2.3);
      for (const e of entries) {
        e.sprite.visible = true;
        e.mat.opacity = e.kind === 'water' ? alpha * 0.9 : alpha;
        e.sprite.scale.set(e.baseWidth * scaleMult, e.baseHeight * scaleMult, 1);
        e.sprite.updateMatrix();
        e.sprite.updateMatrixWorld(true);
      }
    },
    dispose: () => {
      for (const e of entries) e.mat.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
