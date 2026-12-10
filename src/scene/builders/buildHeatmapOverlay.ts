import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  STOP_CATCHMENT_RADIUS_M,
  getEdgeCongestion,
  normalizeHexColor,
  type BlueprintLineForecast,
  type DemandCellAnalytics,
  type LineDetailedAnalytics,
  type LineEditDemandOverlay,
  type OverlayMapMode,
  type PlannedStopDraft,
  type RoadGraph,
  type TransitMode,
} from '../../core';
import {
  buildDirectionalChevronGeometry,
  buildFlatTransitRibbonGeometry,
} from './buildRoads';

export interface OverlayMeshHandle {
  group: THREE.Group;
  dispose: () => void;
}

interface ColorStop {
  t: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

interface OverlayBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  worldW: number;
  worldH: number;
}

interface GaussianGridContext {
  res: number;
  pxPerMeterX: number;
  pxPerMeterY: number;
  wtGrid: Float32Array;
  splatCells: <T extends { x: number; y: number }>(
    cells: T[],
    onSample: (cell: T, idx: number, k: number) => void
  ) => void;
}

function sampleRamp(ramp: ColorStop[], t: number): [number, number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < ramp.length - 1; i++) {
    const a = ramp[i];
    const b = ramp[i + 1];
    if (clamped >= a.t && clamped <= b.t) {
      const f = (clamped - a.t) / Math.max(0.0001, b.t - a.t);
      return [
        Math.round(a.r + (b.r - a.r) * f),
        Math.round(a.g + (b.g - a.g) * f),
        Math.round(a.b + (b.b - a.b) * f),
        Math.round(a.a + (b.a - a.a) * f),
      ];
    }
  }
  const last = ramp[ramp.length - 1];
  return [last.r, last.g, last.b, last.a];
}

const POTENTIAL_RAMP: ColorStop[] = [
  { t: 0.0, r: 15, g: 23, b: 42, a: 0 },
  { t: 0.16, r: 14, g: 116, b: 144, a: 52 },
  { t: 0.36, r: 14, g: 165, b: 233, a: 110 },
  { t: 0.56, r: 245, g: 158, b: 11, a: 160 },
  { t: 0.78, r: 244, g: 63, b: 94, a: 205 },
  { t: 1.0, r: 251, g: 113, b: 133, a: 235 },
];

const ACCESSIBILITY_RAMP: ColorStop[] = [
  { t: 0.0, r: 159, g: 18, b: 57, a: 160 },
  { t: 0.22, r: 245, g: 158, b: 11, a: 150 },
  { t: 0.52, r: 56, g: 189, b: 248, a: 155 },
  { t: 0.8, r: 16, g: 185, b: 129, a: 175 },
  { t: 1.0, r: 52, g: 211, b: 153, a: 200 },
];

const DESIRE_RAMP: ColorStop[] = [
  { t: 0.0, r: 15, g: 23, b: 42, a: 0 },
  { t: 0.18, r: 56, g: 189, b: 248, a: 55 },
  { t: 0.42, r: 245, g: 158, b: 11, a: 148 },
  { t: 0.72, r: 244, g: 63, b: 94, a: 200 },
  { t: 1.0, r: 255, g: 75, b: 110, a: 235 },
];

function computeCellsBounds(cells: ReadonlyArray<{ x: number; y: number }>, pad: number): OverlayBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of cells) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  minX -= pad;
  maxX += pad;
  minY -= pad;
  maxY += pad;
  return {
    minX,
    maxX,
    minY,
    maxY,
    worldW: Math.max(400, maxX - minX),
    worldH: Math.max(400, maxY - minY),
  };
}

function createGaussianGrid(
  bounds: OverlayBounds,
  res: number,
  sigmaMeters: number,
  radiusScale: number
): GaussianGridContext {
  const wtGrid = new Float32Array(res * res);
  const radiusMeters = sigmaMeters * radiusScale;
  const radiusSq = radiusMeters * radiusMeters;
  const invTwoSigma2 = 1 / (2 * sigmaMeters * sigmaMeters);
  const pxPerMeterX = (res - 1) / bounds.worldW;
  const pxPerMeterY = (res - 1) / bounds.worldH;
  const rx = Math.ceil(radiusMeters * pxPerMeterX);
  const ry = Math.ceil(radiusMeters * pxPerMeterY);

  const splatCells = <T extends { x: number; y: number }>(
    cells: T[],
    onSample: (cell: T, idx: number, k: number) => void
  ): void => {
    for (const cell of cells) {
      const cx = Math.round((cell.x - bounds.minX) * pxPerMeterX);
      const cy = Math.round((cell.y - bounds.minY) * pxPerMeterY);
      const x0 = Math.max(0, cx - rx);
      const x1 = Math.min(res - 1, cx + rx);
      const y0 = Math.max(0, cy - ry);
      const y1 = Math.min(res - 1, cy + ry);

      for (let gy = y0; gy <= y1; gy++) {
        const wy = bounds.minY + gy / pxPerMeterY;
        const dy = wy - cell.y;
        const dy2 = dy * dy;
        const row = gy * res;
        for (let gx = x0; gx <= x1; gx++) {
          const wx = bounds.minX + gx / pxPerMeterX;
          const dx = wx - cell.x;
          const d2 = dx * dx + dy2;
          if (d2 > radiusSq) continue;
          const k = Math.exp(-d2 * invTwoSigma2);
          const idx = row + gx;
          onSample(cell, idx, k);
          wtGrid[idx] += k;
        }
      }
    }
  };

  return { res, pxPerMeterX, pxPerMeterY, wtGrid, splatCells };
}

function rasterizeAndUpscaleField(
  res: number,
  outSize: number,
  writePixel: (idx: number, data: Uint8ClampedArray, offset: number) => void
): { outCanvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const fieldCanvas = document.createElement('canvas');
  fieldCanvas.width = res;
  fieldCanvas.height = res;
  const fCtx = fieldCanvas.getContext('2d')!;
  const imgData = fCtx.createImageData(res, res);
  const data = imgData.data;

  const total = res * res;
  for (let i = 0; i < total; i++) {
    writePixel(i, data, i * 4);
  }
  fCtx.putImageData(imgData, 0, 0);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outSize;
  outCanvas.height = outSize;
  const ctx = outCanvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(fieldCanvas, 0, 0, outSize, outSize);
  return { outCanvas, ctx };
}

function strokeHighlightedRoads(
  ctx: CanvasRenderingContext2D,
  roadGraph: RoadGraph | null,
  bounds: OverlayBounds,
  grid: GaussianGridContext,
  outSize: number,
  majorWidth: number,
  minorWidth: number,
  resolveStrokeStyle: (idx: number) => string | null
): void {
  if (!roadGraph) return;
  const sx = outSize / bounds.worldW;
  const sy = outSize / bounds.worldH;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const edge of Object.values(roadGraph.edges)) {
    if (edge.points.length < 2) continue;
    const mid = edge.points[Math.floor(edge.points.length * 0.5)];
    const gx = Math.round((mid.x - bounds.minX) * grid.pxPerMeterX);
    const gy = Math.round((mid.y - bounds.minY) * grid.pxPerMeterY);
    if (gx < 0 || gx >= grid.res || gy < 0 || gy >= grid.res) continue;

    const strokeStyle = resolveStrokeStyle(gy * grid.res + gx);
    if (!strokeStyle) continue;

    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth =
      edge.roadClass === 'primary' || edge.roadClass === 'secondary' ? majorWidth : minorWidth;
    ctx.beginPath();
    for (let k = 0; k < edge.points.length; k++) {
      const px = (edge.points[k].x - bounds.minX) * sx;
      const py = (edge.points[k].y - bounds.minY) * sy;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
}

function createOverlayPlane(
  canvas: HTMLCanvasElement,
  bounds: OverlayBounds,
  yPos: number,
  opacity: number,
  renderOrder: number,
  maxAnisotropy: number,
  group: THREE.Group,
  disposables: Array<() => void>
): void {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;

  const geo = new THREE.PlaneGeometry(bounds.worldW, bounds.worldH);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((bounds.minX + bounds.maxX) * 0.5, yPos, (bounds.minY + bounds.maxY) * 0.5);
  mesh.renderOrder = renderOrder;
  group.add(mesh);
  disposables.push(() => {
    geo.dispose();
    mat.dispose();
    tex.dispose();
  });
}

/**
 * Renders a smooth organic Gaussian field + street-corridor highlight canvas for
 * Potential, Coverage, and Accessibility maps — completely replacing blocky square tiles.
 */
export function buildOrganicOverlayHeatmap(
  analytics: DemandCellAnalytics[],
  mode: Exclude<OverlayMapMode, 'none' | 'traffic'>,
  roadGraph: RoadGraph | null,
  maxAnisotropy: number,
  isMobile = false
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (analytics.length === 0) {
    return { group, dispose: () => {} };
  }

  const bounds = computeCellsBounds(analytics, 240);
  const res = isMobile ? 128 : 224;
  const grid = createGaussianGrid(bounds, res, mode === 'coverage' ? 115 : 138, 2.15);

  const valGrid = new Float32Array(res * res);
  const covR = new Float32Array(res * res);
  const covG = new Float32Array(res * res);
  const covB = new Float32Array(res * res);
  const covA = new Float32Array(res * res);

  grid.splatCells(analytics, (cell, idx, k) => {
    if (mode === 'coverage') {
      let r = 225;
      let g = 29;
      let b = 72;
      let a = 155;
      if (cell.coverageStatus === 'served') {
        r = 16;
        g = 185;
        b = 129;
        a = 175;
      } else if (cell.coverageStatus === 'unserved_stop') {
        r = 245;
        g = 158;
        b = 11;
        a = 165;
      }
      covR[idx] += r * k;
      covG[idx] += g * k;
      covB[idx] += b * k;
      covA[idx] += a * k;
    } else {
      const scalar =
        mode === 'potential'
          ? cell.potentialScore
          : Math.min(1, Math.max(0, cell.accessibilityPct / 100));
      valGrid[idx] += scalar * k;
    }
  });

  const outSize = isMobile ? 256 : 512;
  const { outCanvas, ctx } = rasterizeAndUpscaleField(res, outSize, (i, data, o) => {
    const w = grid.wtGrid[i];
    if (w < 0.04) return;
    const edgeFade = Math.min(1, w / 0.55);

    if (mode === 'coverage') {
      data[o] = Math.round(covR[i] / w);
      data[o + 1] = Math.round(covG[i] / w);
      data[o + 2] = Math.round(covB[i] / w);
      data[o + 3] = Math.round((covA[i] / w) * edgeFade);
    } else {
      const avg = valGrid[i] / w;
      const ramp = mode === 'potential' ? POTENTIAL_RAMP : ACCESSIBILITY_RAMP;
      const [r, g, b, a] = sampleRamp(ramp, avg);
      const isoBoost =
        Math.abs(avg - 0.62) < 0.016 || Math.abs(avg - 0.82) < 0.016 ? 26 : 0;
      data[o] = Math.min(255, r + isoBoost);
      data[o + 1] = Math.min(255, g + isoBoost);
      data[o + 2] = Math.min(255, b + isoBoost);
      data[o + 3] = Math.round(a * edgeFade);
    }
  });

  if (mode === 'potential') {
    strokeHighlightedRoads(ctx, roadGraph, bounds, grid, outSize, 4.2, 2.6, (idx) => {
      const w = grid.wtGrid[idx];
      if (w < 0.1) return null;
      const score = valGrid[idx] / w;
      if (score < 0.34) return null;
      const [r, g, b] = sampleRamp(POTENTIAL_RAMP, Math.min(1, score + 0.14));
      const alpha = Math.min(0.88, 0.24 + (score - 0.34) * 0.95);
      return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
    });
  }

  createOverlayPlane(outCanvas, bounds, 0.26, 0.72, 3, maxAnisotropy, group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

/**
 * Renders the live Blueprint Line Planning 3D visualization:
 *  - Organic cumulative destination-demand heatmap from the planned stops
 *  - Numbered 3D translucent draft stations + 280m walking catchment rings
 *  - Glowing planned road-snapped route ribbons between consecutive stops
 *  - Floating per-segment passenger forecast badges ("~260 пас/д") right above each planned leg
 */
export function buildBlueprintPreviewGroup(
  plannedStops: PlannedStopDraft[],
  forecast: BlueprintLineForecast | null,
  mode: TransitMode,
  roadGraph: RoadGraph | null,
  maxAnisotropy: number,
  isMobile = false,
  previewColor?: string
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (plannedStops.length === 0) {
    return { group, dispose: () => {} };
  }

  const defaultCss = mode === 'tram' ? '#f59e0b' : mode === 'trolleybus' ? '#10b981' : '#38bdf8';
  const accentCss = normalizeHexColor(previewColor) ?? defaultCss;
  const accentHex = new THREE.Color(accentCss).getHex();

  // 1. Smooth organic cumulative destination-demand heatmap from the planned stops
  if (forecast && forecast.cells.length > 0) {
    const bounds = computeCellsBounds(forecast.cells, 220);
    const res = isMobile ? 128 : 200;
    const grid = createGaussianGrid(bounds, res, 132, 2.1);
    const desireGrid = new Float32Array(res * res);
    const coverGrid = new Float32Array(res * res);

    grid.splatCells(forecast.cells, (c, idx, k) => {
      if (c.coveredByPlan) {
        coverGrid[idx] += k;
      } else {
        desireGrid[idx] += c.desireScore * k;
      }
    });

    const outSize = isMobile ? 256 : 512;
    const { outCanvas, ctx } = rasterizeAndUpscaleField(res, outSize, (i, data, o) => {
      const w = grid.wtGrid[i];
      if (w < 0.05) return;
      const edgeFade = Math.min(1, w / 0.5);
      const covRatio = coverGrid[i] / w;

      if (covRatio > 0.45) {
        data[o] = 16;
        data[o + 1] = 185;
        data[o + 2] = 129;
        data[o + 3] = Math.round(135 * covRatio * edgeFade);
      } else {
        const dScore = desireGrid[i] / Math.max(0.01, w - coverGrid[i]);
        const [r, g, b, a] = sampleRamp(DESIRE_RAMP, dScore);
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = Math.round(a * edgeFade);
      }
    });

    strokeHighlightedRoads(ctx, roadGraph, bounds, grid, outSize, 4.0, 2.4, (idx) => {
      const w = grid.wtGrid[idx];
      if (w < 0.1 || coverGrid[idx] / w > 0.45) return null;
      const score = desireGrid[idx] / Math.max(0.01, w - coverGrid[idx]);
      if (score < 0.42) return null;
      const [r, g, b] = sampleRamp(DESIRE_RAMP, Math.min(1, score + 0.15));
      return `rgba(${r}, ${g}, ${b}, ${Math.min(0.85, 0.3 + score * 0.6).toFixed(2)})`;
    });

    createOverlayPlane(outCanvas, bounds, 0.3, 0.78, 4, maxAnisotropy, group, disposables);
  }

  // 2. Planned road-snapped route ribbons + per-segment passenger forecast badges
  if (forecast && forecast.legs.length > 0) {
    for (const leg of forecast.legs) {
      if (leg.polyline.length < 2) continue;
      const ribGeo = buildFlatTransitRibbonGeometry(leg.polyline, 4.4, 0.56, 0);
      if (ribGeo) {
        const ribMat = new THREE.MeshBasicMaterial({
          color: accentHex,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        });
        const ribMesh = new THREE.Mesh(ribGeo, ribMat);
        ribMesh.renderOrder = 19;
        group.add(ribMesh);
        disposables.push(() => {
          ribGeo.dispose();
          ribMat.dispose();
        });
      }

      const halfDist = leg.lengthMeters * 0.5;
      let midX = (leg.fromX + leg.toX) * 0.5;
      let midY = (leg.fromY + leg.toY) * 0.5;
      let acc = 0;
      for (let i = 0; i < leg.polyline.length - 1; i++) {
        const a = leg.polyline[i];
        const b = leg.polyline[i + 1];
        const seg = Math.hypot(b.x - a.x, b.y - a.y);
        if (acc + seg >= halfDist && seg > 0.01) {
          const t = (halfDist - acc) / seg;
          midX = a.x + (b.x - a.x) * t;
          midY = a.y + (b.y - a.y) * t;
          break;
        }
        acc += seg;
      }

      const hourlyRiders = Math.round(leg.estimatedDailyRiders / 24);
      const canvas = document.createElement('canvas');
      canvas.width = 304;
      canvas.height = 76;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'rgba(10, 17, 32, 0.94)';
      ctx.strokeStyle = accentCss;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(4, 4, 296, 68, 12);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 22px "JetBrains Mono", monospace';
      ctx.fillStyle =
        leg.estimatedDailyRiders >= 220
          ? '#34d399'
          : leg.estimatedDailyRiders >= 100
            ? '#fbbf24'
            : '#f8fafc';
      ctx.fillText(`~${hourlyRiders} пас/ч · ~${leg.estimatedDailyRiders}/д`, 152, 28);

      ctx.font = '600 17px "Inter", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(
        `${(leg.lengthMeters / 1000).toFixed(2)} км · ~${leg.estimatedRidersPerTrip}/рейс`,
        152,
        54
      );

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const spMat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(spMat);
      sp.position.set(midX, 24, midY);
      sp.scale.set(48, 12.5, 1);
      sp.renderOrder = 27;
      group.add(sp);
      disposables.push(() => {
        tex.dispose();
        spMat.dispose();
      });
    }
  }

  // 3. Numbered 3D draft station beacons + subtle 280m catchment rings
  plannedStops.forEach((s, idx) => {
    const ringGeo = new THREE.RingGeometry(
      STOP_CATCHMENT_RADIUS_M - 3.5,
      STOP_CATCHMENT_RADIUS_M,
      48
    );
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(s.snapX, 0.58, s.snapY);
    ring.renderOrder = 16;
    group.add(ring);

    const padGeo = new THREE.BoxGeometry(s.stopKind === 'tram' ? 18 : 13.5, 1.0, 4.4);
    const padMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(s.curbX, 0.75, s.curbY);
    pad.rotation.y = -s.headingRad;
    pad.renderOrder = 21;
    group.add(pad);

    const isBidir = Boolean(
      s.bidirectional &&
        !s.isOneWay &&
        s.oppositeCurbX !== undefined &&
        s.oppositeCurbY !== undefined
    );
    let oppPadGeo: THREE.BoxGeometry | null = null;
    let oppPadMat: THREE.MeshBasicMaterial | null = null;
    if (isBidir) {
      oppPadGeo = new THREE.BoxGeometry(s.stopKind === 'tram' ? 18 : 13.5, 1.0, 4.4);
      oppPadMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      const oppPad = new THREE.Mesh(oppPadGeo, oppPadMat);
      oppPad.position.set(s.oppositeCurbX!, 0.75, s.oppositeCurbY!);
      oppPad.rotation.y = -(s.oppositeHeadingRad ?? s.headingRad + Math.PI);
      oppPad.renderOrder = 21;
      group.add(oppPad);
    }

    const c = document.createElement('canvas');
    c.width = isBidir ? 148 : 96;
    c.height = 96;
    const ctx = c.getContext('2d')!;
    const badgeFill = isBidir ? '#10b981' : s.existingStopId ? '#10b981' : accentCss;
    ctx.fillStyle = badgeFill;
    ctx.beginPath();
    if (isBidir) {
      ctx.roundRect(10, 12, 128, 72, 36);
    } else {
      ctx.arc(48, 48, 36, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#0b1221';
    ctx.stroke();
    ctx.font = '900 36px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const badgeColor = new THREE.Color(badgeFill);
    const luma = 0.299 * badgeColor.r + 0.587 * badgeColor.g + 0.114 * badgeColor.b;
    ctx.fillStyle = luma < 0.42 ? '#f8fafc' : '#0b1221';
    ctx.fillText(isBidir ? `${idx + 1} ⇄` : String(idx + 1), c.width * 0.5, 50);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const spMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sp = new THREE.Sprite(spMat);
    sp.position.set(isBidir ? s.snapX : s.curbX, 17, isBidir ? s.snapY : s.curbY);
    sp.scale.set(isBidir ? 24 : 16, 16, 1);
    sp.renderOrder = 28;
    group.add(sp);

    disposables.push(() => {
      ringGeo.dispose();
      ringMat.dispose();
      padGeo.dispose();
      padMat.dispose();
      oppPadGeo?.dispose();
      oppPadMat?.dispose();
      tex.dispose();
      spMat.dispose();
    });
  });

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

/**
 * Renders an interactive 3D Line Load Map overlay showing color-coded directional passenger load ribbons
 * separated into right-hand travel lanes, crisp V-chevrons pointing fromStop -> toStop, numbered stop
 * sequence badges, colored leader stems, and deconflicted floating "XX пас/ч · YY% → Destination" badges.
 */
export function buildLineLoadOverlayGroup(
  analytics: LineDetailedAnalytics
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (analytics.legs.length === 0) {
    return { group, dispose: () => {} };
  }

  const getLoadColor = (pct: number): { hex: number; css: string } => {
    if (pct >= 85) return { hex: 0xf43f5e, css: '#fb7185' };
    if (pct >= 60) return { hex: 0xf59e0b, css: '#fbbf24' };
    if (pct >= 28) return { hex: 0x10b981, css: '#34d399' };
    return { hex: 0x38bdf8, css: '#38bdf8' };
  };

  const truncate = (s: string, max: number): string =>
    s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s;

  const placedBadges: Array<{ x: number; z: number; y: number }> = [];
  const seenStartMarkers = new Set<string>();

  analytics.legs.forEach((leg, idx) => {
    if (leg.polyline.length < 2) return;
    const { hex, css } = getLoadColor(leg.loadFactorPct);
    const width = 1.7 + Math.min(0.9, (leg.loadFactorPct / 100) * 0.9);

    const lateralOffset = 1.85;
    const ribbonY = 0.62 + (leg.direction === 'return' ? 0.04 : 0) + (idx % 3) * 0.006;

    const backingGeo = buildFlatTransitRibbonGeometry(
      leg.polyline,
      width + 0.55,
      ribbonY - 0.03,
      lateralOffset
    );
    if (backingGeo) {
      const backingMat = new THREE.MeshBasicMaterial({
        color: 0x090f1d,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
      });
      const backingMesh = new THREE.Mesh(backingGeo, backingMat);
      backingMesh.renderOrder = 21;
      group.add(backingMesh);
      disposables.push(() => {
        backingGeo.dispose();
        backingMat.dispose();
      });
    }

    const ribGeo = buildFlatTransitRibbonGeometry(
      leg.polyline,
      width,
      ribbonY,
      lateralOffset
    );
    if (ribGeo) {
      const ribMat = new THREE.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ribGeo, ribMat);
      mesh.renderOrder = 22;
      group.add(mesh);
      disposables.push(() => {
        ribGeo.dispose();
        ribMat.dispose();
      });
    }

    const chevGeo = buildDirectionalChevronGeometry(
      leg.polyline,
      ribbonY + 0.045,
      lateralOffset,
      20,
      Math.max(0.65, width * 0.3),
      Math.max(1.6, width * 0.72)
    );
    if (chevGeo) {
      const chevMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      });
      const chevMesh = new THREE.Mesh(chevGeo, chevMat);
      chevMesh.renderOrder = 23;
      group.add(chevMesh);
      disposables.push(() => {
        chevGeo.dispose();
        chevMat.dispose();
      });
    }

    const startKey = `${leg.fromStopId}:${leg.direction}`;
    if (!seenStartMarkers.has(startKey)) {
      seenStartMarkers.add(startKey);
      const p0 = leg.polyline[0];
      const p1 = leg.polyline[1];
      const sdx = p1.x - p0.x;
      const sdy = p1.y - p0.y;
      const sLen = Math.hypot(sdx, sdy) || 1;
      const snx = -sdy / sLen;
      const sny = sdx / sLen;

      const orderCanvas = document.createElement('canvas');
      orderCanvas.width = 72;
      orderCanvas.height = 72;
      const octx = orderCanvas.getContext('2d')!;
      octx.beginPath();
      octx.arc(36, 36, 28, 0, Math.PI * 2);
      octx.fillStyle = '#0b1221';
      octx.fill();
      octx.lineWidth = 5;
      octx.strokeStyle = analytics.color;
      octx.stroke();
      octx.font = '800 30px "JetBrains Mono", monospace';
      octx.textAlign = 'center';
      octx.textBaseline = 'middle';
      octx.fillStyle = '#f8fafc';
      octx.fillText(String(leg.legIndex + 1), 36, 37);

      const oTex = new THREE.CanvasTexture(orderCanvas);
      oTex.colorSpace = THREE.SRGBColorSpace;
      const oMat = new THREE.SpriteMaterial({
        map: oTex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const oSprite = new THREE.Sprite(oMat);
      oSprite.position.set(p0.x + snx * 3.8, 10.5, p0.y + sny * 3.8);
      oSprite.scale.set(7.5, 7.5, 1);
      oSprite.renderOrder = 27;
      group.add(oSprite);
      disposables.push(() => {
        oTex.dispose();
        oMat.dispose();
      });
    }

    const halfDist = leg.lengthMeters * 0.5;
    let midX = leg.polyline[0].x;
    let midY = leg.polyline[0].y;
    let segAngle = 0;
    let acc = 0;
    for (let i = 0; i < leg.polyline.length - 1; i++) {
      const a = leg.polyline[i];
      const b = leg.polyline[i + 1];
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      if (acc + seg >= halfDist && seg > 0.01) {
        const t = (halfDist - acc) / seg;
        midX = a.x + (b.x - a.x) * t;
        midY = a.y + (b.y - a.y) * t;
        segAngle = Math.atan2(b.y - a.y, b.x - a.x);
        break;
      }
      acc += seg;
    }

    const nx = -Math.sin(segAngle);
    const ny = Math.cos(segAngle);
    const anchorX = midX + nx * lateralOffset;
    const anchorZ = midY + ny * lateralOffset;

    let bx = midX + nx * 17;
    let bz = midY + ny * 17;
    let by = 24 + (idx % 2) * 4;
    for (let attempt = 0; attempt < 4; attempt++) {
      const collides = placedBadges.some(
        (pb) => Math.hypot(pb.x - bx, pb.z - bz) < 34 && Math.abs(pb.y - by) < 10
      );
      if (!collides) break;
      bx += nx * 11;
      bz += ny * 11;
      by += 8.5;
    }
    placedBadges.push({ x: bx, z: bz, y: by });

    const dotGeo = new THREE.CircleGeometry(1.3, 14);
    dotGeo.rotateX(-Math.PI / 2);
    const dotMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const dotMesh = new THREE.Mesh(dotGeo, dotMat);
    dotMesh.position.set(anchorX, ribbonY + 0.08, anchorZ);
    dotMesh.renderOrder = 25;
    group.add(dotMesh);

    const stemGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(anchorX, ribbonY + 0.1, anchorZ),
      new THREE.Vector3(bx, by - 6.5, bz),
    ]);
    const stemMat = new THREE.LineBasicMaterial({
      color: hex,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const stemLine = new THREE.Line(stemGeo, stemMat);
    stemLine.renderOrder = 26;
    group.add(stemLine);

    disposables.push(() => {
      dotGeo.dispose();
      dotMat.dispose();
      stemGeo.dispose();
      stemMat.dispose();
    });

    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 108;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = 'rgba(10, 17, 32, 0.96)';
    ctx.strokeStyle = css;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(4, 4, 312, 100, 14);
    ctx.fill();
    ctx.stroke();

    const dirLabel = analytics.isLoop
      ? `#${leg.legIndex + 1}`
      : leg.direction === 'outbound'
        ? `Туда #${leg.legIndex + 1}`
        : `Обр #${leg.legIndex + 1}`;
    const dirBg = analytics.isLoop
      ? 'rgba(56, 189, 248, 0.24)'
      : leg.direction === 'outbound'
        ? 'rgba(56, 189, 248, 0.24)'
        : 'rgba(245, 158, 11, 0.24)';
    const dirFg = analytics.isLoop
      ? '#7dd3fc'
      : leg.direction === 'outbound'
        ? '#7dd3fc'
        : '#fcd34d';

    ctx.font = '700 16px "JetBrains Mono", monospace';
    const dirW = Math.ceil(ctx.measureText(dirLabel).width) + 14;
    ctx.fillStyle = dirBg;
    ctx.beginPath();
    ctx.roundRect(14, 12, dirW, 24, 6);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = dirFg;
    ctx.fillText(dirLabel, 21, 24);

    ctx.font = '600 17px "Inter", system-ui, sans-serif';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(`→ ${truncate(leg.toStopName, 17)}`, 20 + dirW, 24);

    ctx.font = '800 30px "JetBrains Mono", monospace';
    ctx.fillStyle = css;
    ctx.fillText(`${leg.paxPerHour} пас/ч`, 16, 60);

    const pctText = `${leg.loadFactorPct}%`;
    ctx.font = '800 20px "JetBrains Mono", monospace';
    const pctW = Math.ceil(ctx.measureText(pctText).width) + 14;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.strokeStyle = css;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(304 - pctW, 44, pctW, 30, 8);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = css;
    ctx.fillText(pctText, 304 - pctW * 0.5, 59);

    ctx.textAlign = 'left';
    ctx.font = '600 16px "Inter", system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    const distStr =
      leg.lengthMeters >= 1000
        ? `${(leg.lengthMeters / 1000).toFixed(2)} км`
        : `${leg.lengthMeters} м`;
    ctx.fillText(`${leg.travelTimeMin.toFixed(1)} мин · ${distStr} · ${analytics.code}`, 16, 89);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const spMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sp = new THREE.Sprite(spMat);
    sp.position.set(bx, by, bz);
    sp.scale.set(44, 14.8, 1);
    sp.renderOrder = 29;
    group.add(sp);
    disposables.push(() => {
      tex.dispose();
      spMat.dispose();
    });
  });

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

/**
 * Renders the transfer-aware destination demand heatmap while editing an existing transit line:
 *  - Emerald green = already directly covered by this line (280m)
 *  - Sky blue/cyan = reachable via transfers on other lines
 *  - Amber -> Crimson = high-desire unserved destinations where riders from this line want to go!
 */
export function buildLineEditDemandGroup(
  overlay: LineEditDemandOverlay,
  roadGraph: RoadGraph | null,
  maxAnisotropy: number,
  isMobile = false
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (overlay.cells.length === 0) {
    return { group, dispose: () => {} };
  }

  const bounds = computeCellsBounds(overlay.cells, 220);
  const res = isMobile ? 128 : 200;
  const grid = createGaussianGrid(bounds, res, 130, 2.1);
  const desireGrid = new Float32Array(res * res);
  const directGrid = new Float32Array(res * res);
  const transferGrid = new Float32Array(res * res);

  grid.splatCells(overlay.cells, (c, idx, k) => {
    if (c.status === 'covered_direct') {
      directGrid[idx] += k;
    } else if (c.status === 'covered_transfer') {
      transferGrid[idx] += k;
      desireGrid[idx] += c.desireScore * k;
    } else {
      desireGrid[idx] += c.desireScore * k;
    }
  });

  const outSize = isMobile ? 256 : 512;
  const { outCanvas, ctx } = rasterizeAndUpscaleField(res, outSize, (i, data, o) => {
    const w = grid.wtGrid[i];
    if (w < 0.05) return;
    const edgeFade = Math.min(1, w / 0.5);
    const directRatio = directGrid[i] / w;
    const transferRatio = transferGrid[i] / w;

    if (directRatio > 0.45) {
      data[o] = 16;
      data[o + 1] = 185;
      data[o + 2] = 129;
      data[o + 3] = Math.round(125 * directRatio * edgeFade);
    } else if (transferRatio > 0.45) {
      data[o] = 56;
      data[o + 1] = 189;
      data[o + 2] = 248;
      data[o + 3] = Math.round(135 * transferRatio * edgeFade);
    } else {
      const dScore = desireGrid[i] / Math.max(0.01, w - directGrid[i]);
      const [r, g, b, a] = sampleRamp(DESIRE_RAMP, dScore);
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = Math.round(a * edgeFade);
    }
  });

  strokeHighlightedRoads(ctx, roadGraph, bounds, grid, outSize, 4.0, 2.4, (idx) => {
    const w = grid.wtGrid[idx];
    if (w < 0.1 || directGrid[idx] / w > 0.45 || transferGrid[idx] / w > 0.45) return null;
    const score = desireGrid[idx] / Math.max(0.01, w - directGrid[idx]);
    if (score < 0.4) return null;
    const [r, g, b] = sampleRamp(DESIRE_RAMP, Math.min(1, score + 0.15));
    return `rgba(${r}, ${g}, ${b}, ${Math.min(0.86, 0.3 + score * 0.6).toFixed(2)})`;
  });

  createOverlayPlane(outCanvas, bounds, 0.29, 0.78, 4, maxAnisotropy, group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

/**
 * Renders live 3D road-level traffic congestion ribbons across the city street network:
 *  - Dedicated bus lanes & tram corridors -> bright emerald / cyan (free-flow)
 *  - Moderate rush-hour congestion (0.22..0.48) -> amber
 *  - Heavy congestion (>= 0.48) -> bright crimson
 * Merged into <= 4 draw calls for 60 FPS mobile WebKit performance.
 */
export function buildTrafficOverlayGroup(
  roadGraph: RoadGraph | null,
  simTimeSec: number
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (!roadGraph) {
    return { group, dispose: () => {} };
  }

  const busLaneGeos: THREE.BufferGeometry[] = [];
  const freeGeos: THREE.BufferGeometry[] = [];
  const moderateGeos: THREE.BufferGeometry[] = [];
  const heavyGeos: THREE.BufferGeometry[] = [];

  for (const edge of Object.values(roadGraph.edges)) {
    if (edge.points.length < 2) continue;
    const yPos = edge.layer > 0 ? 0.34 + edge.layer * 0.4 : 0.38;
    const width = Math.max(2.6, Math.min(7.5, edge.widthMeters * 0.62));

    if (edge.busLane) {
      const g = buildFlatTransitRibbonGeometry(edge.points, width + 0.8, yPos + 0.04, 0);
      if (g) busLaneGeos.push(g);
      continue;
    }

    if (edge.roadClass === 'tram') {
      const g = buildFlatTransitRibbonGeometry(edge.points, width * 0.75, yPos + 0.02, 0);
      if (g) freeGeos.push(g);
      continue;
    }

    const congestion = getEdgeCongestion(edge, simTimeSec);
    if (congestion >= 0.46) {
      const g = buildFlatTransitRibbonGeometry(edge.points, width, yPos + 0.03, 0);
      if (g) heavyGeos.push(g);
    } else if (congestion >= 0.22) {
      const g = buildFlatTransitRibbonGeometry(edge.points, width * 0.9, yPos + 0.02, 0);
      if (g) moderateGeos.push(g);
    } else if (edge.roadClass === 'primary' || edge.roadClass === 'secondary') {
      const g = buildFlatTransitRibbonGeometry(edge.points, width * 0.72, yPos + 0.01, 0);
      if (g) freeGeos.push(g);
    }
  }

  const addLayer = (
    geos: THREE.BufferGeometry[],
    color: number,
    opacity: number,
    renderOrder: number
  ) => {
    if (geos.length === 0) return;
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) return;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.renderOrder = renderOrder;
    group.add(mesh);
    disposables.push(() => {
      merged.dispose();
      mat.dispose();
    });
  };

  addLayer(freeGeos, 0x10b981, 0.42, 4);
  addLayer(moderateGeos, 0xf59e0b, 0.68, 5);
  addLayer(heavyGeos, 0xf43f5e, 0.84, 6);
  addLayer(busLaneGeos, 0x22d3ee, 0.9, 7);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}
