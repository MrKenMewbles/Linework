import * as THREE from 'three';
import type { LandcoverKind, NormalizedTileData } from '../../core/types/map';

const LANDCOVER_FILL: Record<LandcoverKind, string> = {
  residential: '#192436',
  commercial: '#1D293D',
  industrial: '#1E2534',
  parking: '#232D3F',
  plaza: '#2A3446',
  grass: '#1C3936',
  park: '#1F443A',
  pitch: '#1F5642',
  forest: '#173A32',
  water: '#15385C',
};

const PAINT_ORDER: LandcoverKind[] = [
  'industrial',
  'residential',
  'commercial',
  'parking',
  'plaza',
  'grass',
  'park',
  'pitch',
  'forest',
  'water',
];

/**
 * Bakes all landuse, parks, sports pitches, plazas, waterways, footpaths/cycleways,
 * and procedural crosswalks of a single MVT tile onto ONE CanvasTexture (1 draw call at Y=0.00).
 */
export function buildTileLandcoverMesh(
  tile: NormalizedTileData,
  maxAnisotropy: number,
  isMobile = false
): { mesh: THREE.Mesh; dispose: () => void } {
  const { minX, maxX, minY, maxY } = tile.boundsMeters;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const canvasSize = isMobile ? 512 : 768;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext('2d')!;

  // Base urban ground tone
  ctx.fillStyle = '#141E2F';
  ctx.fillRect(0, 0, canvasSize, canvasSize);

  // Subtle architectural tile-grid undertone
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.04)';
  ctx.lineWidth = 1;
  const gridStep = canvasSize / 8;
  for (let i = gridStep; i < canvasSize; i += gridStep) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, canvasSize);
    ctx.moveTo(0, i);
    ctx.lineTo(canvasSize, i);
    ctx.stroke();
  }

  const pxPerMeter = canvasSize / Math.max(width, height);
  const toCanvasX = (wx: number) => ((wx - minX) / width) * canvasSize;
  const toCanvasY = (wy: number) => ((wy - minY) / height) * canvasSize;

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
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.2)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else if (kind === 'pitch') {
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.24)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else if (kind === 'plaza') {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }

  // Narrow rivers, canals, streams from OSM waterway layer
  if (tile.waterways && tile.waterways.length > 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ww of tile.waterways) {
      if (ww.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toCanvasX(ww.points[0].x), toCanvasY(ww.points[0].y));
      for (let i = 1; i < ww.points.length; i++) {
        ctx.lineTo(toCanvasX(ww.points[i].x), toCanvasY(ww.points[i].y));
      }
      const strokePx = Math.max(1.8, ww.widthMeters * pxPerMeter);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = strokePx + 1.4;
      ctx.stroke();
      ctx.strokeStyle = LANDCOVER_FILL.water;
      ctx.lineWidth = strokePx;
      ctx.stroke();
    }
  }

  // Park footpaths & cycleways from OSM transportation layer
  if (tile.footpaths && tile.footpaths.length > 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const fp of tile.footpaths) {
      if (fp.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toCanvasX(fp.points[0].x), toCanvasY(fp.points[0].y));
      for (let i = 1; i < fp.points.length; i++) {
        ctx.lineTo(toCanvasX(fp.points[i].x), toCanvasY(fp.points[i].y));
      }
      ctx.strokeStyle =
        fp.kind === 'cycleway' ? 'rgba(45, 212, 191, 0.24)' : 'rgba(203, 213, 225, 0.17)';
      ctx.lineWidth = Math.max(1.0, (fp.kind === 'cycleway' ? 1.8 : 1.4) * pxPerMeter);
      ctx.stroke();
    }
  }

  // Procedural intersection crosswalk hints ("зебры") at major junctions (degree >= 3)
  const junctionCounts = new Map<string, { x: number; y: number; count: number; angle: number }>();
  for (const r of tile.roads) {
    if (
      r.layer !== 0 ||
      r.roadClass === 'motorway' ||
      r.roadClass === 'tram' ||
      r.roadClass === 'service' ||
      r.points.length < 2
    ) {
      continue;
    }
    const p0 = r.points[0];
    const p1 = r.points[1];
    const pLast = r.points[r.points.length - 1];
    const pPrev = r.points[r.points.length - 2];
    const ends: Array<[number, number, number]> = [
      [p0.x, p0.y, Math.atan2(p1.y - p0.y, p1.x - p0.x)],
      [pLast.x, pLast.y, Math.atan2(pPrev.y - pLast.y, pPrev.x - pLast.x)],
    ];
    for (const [ex, ey, ang] of ends) {
      const k = `${Math.round(ex / 3)}_${Math.round(ey / 3)}`;
      const entry = junctionCounts.get(k);
      if (entry) entry.count += 1;
      else junctionCounts.set(k, { x: ex, y: ey, count: 1, angle: ang });
    }
  }
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)';
  ctx.lineWidth = Math.max(1, 0.8 * pxPerMeter);
  for (const j of junctionCounts.values()) {
    if (j.count < 3) continue;
    const cx = toCanvasX(j.x);
    const cy = toCanvasY(j.y);
    const rPx = Math.max(2.2, 4.2 * pxPerMeter);
    ctx.beginPath();
    ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
    ctx.stroke();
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
