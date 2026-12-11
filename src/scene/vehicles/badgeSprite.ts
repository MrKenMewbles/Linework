import * as THREE from 'three';
import type { BusModelId } from '../../core/commands';

export function createVehicleBadgeSprite(
  lineCode: string,
  lineColorHex: string,
  modelId: BusModelId
): {
  sprite: THREE.Sprite;
  updateLoad: (occupancy: number, capacity: number) => void;
  dispose: () => void;
} {
  if (typeof document === 'undefined') {
    const mat = new THREE.SpriteMaterial({ transparent: true });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(0, 12.2, 0);
    sprite.scale.set(22, 7.5, 1);
    return {
      sprite,
      updateLoad: () => {},
      dispose: () => {
        mat.dispose();
      },
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = 248;
  canvas.height = 84;
  const ctx = canvas.getContext('2d')!;

  const isTram = modelId.startsWith('tram');
  const isTrolley = modelId.startsWith('trolleybus');
  const modeGlyph = isTram ? 'Тр' : isTrolley ? 'Тб' : 'А';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    alphaTest: 0.1,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(0, 12.2, 0);
  sprite.scale.set(22, 7.5, 1);
  sprite.renderOrder = 24;

  let lastOcc = -1;
  let lastCap = -1;

  const updateLoad = (occupancy: number, capacity: number) => {
    if (occupancy === lastOcc && capacity === lastCap) return;
    lastOcc = occupancy;
    lastCap = capacity;

    const ratio = capacity > 0 ? Math.min(1, occupancy / capacity) : 0;
    const loadColor =
      ratio >= 0.85 ? '#fb7185' : ratio >= 0.5 ? '#fbbf24' : '#34d399';

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Card background
    ctx.fillStyle = 'rgba(11, 18, 33, 0.95)';
    ctx.strokeStyle = lineColorHex;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(6, 6, 236, 72, 14);
    ctx.fill();
    ctx.stroke();

    // Left colored mode tab
    ctx.fillStyle = lineColorHex;
    ctx.beginPath();
    ctx.roundRect(12, 12, 42, 60, 8);
    ctx.fill();

    ctx.font = '900 22px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#0B1221';
    ctx.fillText(modeGlyph, 33, 43);

    // Top row: lineCode + live passenger occupancy/capacity
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '800 26px "JetBrains Mono", monospace';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(lineCode, 64, 33);

    ctx.textAlign = 'right';
    ctx.font = '800 24px "JetBrains Mono", monospace';
    ctx.fillStyle = occupancy > 0 ? loadColor : '#94A3B8';
    ctx.fillText(`${occupancy}/${capacity}`, 230, 33);

    // Bottom occupancy progress bar
    const barX = 64;
    const barY = 54;
    const barW = 166;
    const barH = 12;
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 6);
    ctx.fill();

    if (ratio > 0) {
      ctx.fillStyle = loadColor;
      ctx.beginPath();
      ctx.roundRect(barX, barY, Math.max(8, barW * ratio), barH, 6);
      ctx.fill();
    }

    tex.needsUpdate = true;
  };

  updateLoad(0, 50);

  return {
    sprite,
    updateLoad,
    dispose: () => {
      tex.dispose();
      mat.dispose();
    },
  };
}
