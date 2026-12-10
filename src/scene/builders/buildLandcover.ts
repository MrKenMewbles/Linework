import * as THREE from 'three';
import type { LandcoverKind, NormalizedTileData } from '../../core/types/map';

const CANVAS_SIZE = 512;

const LANDCOVER_FILL: Record<LandcoverKind, string> = {
  residential: '#192436',
  commercial: '#1D293D',
  industrial: '#1E2534',
  grass: '#1C3936',
  park: '#1F443A',
  forest: '#173A32',
  water: '#15385C',
};

const PAINT_ORDER: LandcoverKind[] = [
  'industrial',
  'residential',
  'commercial',
  'grass',
  'park',
  'forest',
  'water',
];

/**
 * Bakes all landuse, parks, forests, and water polygons of a single MVT tile onto a 512x512 CanvasTexture
 * using `ctx.fill('evenodd')` so river islands and courtyard holes cut cleanly with 1 draw call per tile at Y=0.00.
 */
export function buildTileLandcoverMesh(
  tile: NormalizedTileData,
  maxAnisotropy: number
): { mesh: THREE.Mesh; dispose: () => void } {
  const { minX, maxX, minY, maxY } = tile.boundsMeters;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_SIZE;
  canvas.height = CANVAS_SIZE;
  const ctx = canvas.getContext('2d')!;

  // Base urban ground tone
  ctx.fillStyle = '#141E2F';
  ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

  // Subtle architectural tile-grid undertone
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.04)';
  ctx.lineWidth = 1;
  for (let i = 64; i < CANVAS_SIZE; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, CANVAS_SIZE);
    ctx.moveTo(0, i);
    ctx.lineTo(CANVAS_SIZE, i);
    ctx.stroke();
  }

  const toCanvasX = (wx: number) => ((wx - minX) / width) * CANVAS_SIZE;
  const toCanvasY = (wy: number) => ((wy - minY) / height) * CANVAS_SIZE;

  for (const kind of PAINT_ORDER) {
    const polys = tile.landcover.filter((p) => p.kind === kind);
    if (polys.length === 0) continue;

    ctx.fillStyle = LANDCOVER_FILL[kind];
    for (const poly of polys) {
      if (poly.points.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(toCanvasX(poly.points[0].x), toCanvasY(poly.points[0].y));
      for (let i = 1; i < poly.points.length; i++) {
        ctx.lineTo(toCanvasX(poly.points[i].x), toCanvasY(poly.points[i].y));
      }
      ctx.closePath();

      if (poly.holes) {
        for (const hole of poly.holes) {
          if (hole.length < 3) continue;
          ctx.moveTo(toCanvasX(hole[0].x), toCanvasY(hole[0].y));
          for (let i = 1; i < hole.length; i++) {
            ctx.lineTo(toCanvasX(hole[i].x), toCanvasY(hole[i].y));
          }
          ctx.closePath();
        }
      }
      ctx.fill('evenodd');

      if (kind === 'water') {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(4, maxAnisotropy);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;

  const geo = new THREE.PlaneGeometry(width, height);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshLambertMaterial({
    map: texture,
    polygonOffset: true,
    polygonOffsetFactor: 3,
    polygonOffsetUnits: 3,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((minX + maxX) * 0.5, 0.0, (minY + maxY) * 0.5);
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  mesh.name = `landcover_${tile.tileKey}`;

  return {
    mesh,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      texture.dispose();
    },
  };
}
