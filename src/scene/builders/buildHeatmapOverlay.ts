import * as THREE from 'three';
import {
  STOP_CATCHMENT_RADIUS_M,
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

/**
 * Renders a smooth organic Gaussian field + street-corridor highlight canvas for
 * Potential, Coverage, and Accessibility maps — completely replacing blocky square tiles.
 */
export function buildOrganicOverlayHeatmap(
  analytics: DemandCellAnalytics[],
  mode: Exclude<OverlayMapMode, 'none'>,
  roadGraph: RoadGraph | null,
  maxAnisotropy: number
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (analytics.length === 0) {
    return { group, dispose: () => {} };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const a of analytics) {
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;
  }

  const pad = 240;
  minX -= pad;
  maxX += pad;
  minY -= pad;
  maxY += pad;

  const worldW = Math.max(400, maxX - minX);
  const worldH = Math.max(400, maxY - minY);
  const res = 224;

  // Scalar grid interpolation using smooth radial Gaussian weights (zero square artifacts)
  const valGrid = new Float32Array(res * res);
  const wtGrid = new Float32Array(res * res);
  const covR = new Float32Array(res * res);
  const covG = new Float32Array(res * res);
  const covB = new Float32Array(res * res);
  const covA = new Float32Array(res * res);

  const sigmaMeters = mode === 'coverage' ? 115 : 138;
  const radiusMeters = sigmaMeters * 2.15;
  const invTwoSigma2 = 1 / (2 * sigmaMeters * sigmaMeters);

  const pxPerMeterX = (res - 1) / worldW;
  const pxPerMeterY = (res - 1) / worldH;
  const rx = Math.ceil(radiusMeters * pxPerMeterX);
  const ry = Math.ceil(radiusMeters * pxPerMeterY);

  for (const cell of analytics) {
    const cx = Math.round((cell.x - minX) * pxPerMeterX);
    const cy = Math.round((cell.y - minY) * pxPerMeterY);
    const x0 = Math.max(0, cx - rx);
    const x1 = Math.min(res - 1, cx + rx);
    const y0 = Math.max(0, cy - ry);
    const y1 = Math.min(res - 1, cy + ry);

    for (let gy = y0; gy <= y1; gy++) {
      const wy = minY + gy / pxPerMeterY;
      const dy = wy - cell.y;
      const dy2 = dy * dy;
      const row = gy * res;
      for (let gx = x0; gx <= x1; gx++) {
        const wx = minX + gx / pxPerMeterX;
        const dx = wx - cell.x;
        const d2 = dx * dx + dy2;
        if (d2 > radiusMeters * radiusMeters) continue;
        const k = Math.exp(-d2 * invTwoSigma2);
        const idx = row + gx;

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
          wtGrid[idx] += k;
        } else {
          const scalar =
            mode === 'potential'
              ? cell.potentialScore
              : Math.min(1, Math.max(0, cell.accessibilityPct / 100));
          valGrid[idx] += scalar * k;
          wtGrid[idx] += k;
        }
      }
    }
  }

  const fieldCanvas = document.createElement('canvas');
  fieldCanvas.width = res;
  fieldCanvas.height = res;
  const fCtx = fieldCanvas.getContext('2d')!;
  const imgData = fCtx.createImageData(res, res);
  const data = imgData.data;

  for (let i = 0; i < res * res; i++) {
    const w = wtGrid[i];
    if (w < 0.04) continue;
    const edgeFade = Math.min(1, w / 0.55);
    const o = i * 4;

    if (mode === 'coverage') {
      data[o] = Math.round(covR[i] / w);
      data[o + 1] = Math.round(covG[i] / w);
      data[o + 2] = Math.round(covB[i] / w);
      data[o + 3] = Math.round((covA[i] / w) * edgeFade);
    } else {
      const avg = valGrid[i] / w;
      const ramp = mode === 'potential' ? POTENTIAL_RAMP : ACCESSIBILITY_RAMP;
      const [r, g, b, a] = sampleRamp(ramp, avg);
      // Add subtle smooth contour isolines at 0.35 / 0.62 / 0.82 so gradients read like a topographic map
      const isoBoost =
        Math.abs(avg - 0.62) < 0.016 || Math.abs(avg - 0.82) < 0.016 ? 26 : 0;
      data[o] = Math.min(255, r + isoBoost);
      data[o + 1] = Math.min(255, g + isoBoost);
      data[o + 2] = Math.min(255, b + isoBoost);
      data[o + 3] = Math.round(a * edgeFade);
    }
  }
  fCtx.putImageData(imgData, 0, 0);

  // Upscale smoothly to 512x512 and paint glowing demand corridors directly along real streets!
  const outSize = 512;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outSize;
  outCanvas.height = outSize;
  const ctx = outCanvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(fieldCanvas, 0, 0, outSize, outSize);

  // Street-aware demand highlight: illuminate roads passing through high-potential corridors
  if (roadGraph && mode === 'potential') {
    const sx = outSize / worldW;
    const sy = outSize / worldH;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const edge of Object.values(roadGraph.edges)) {
      if (edge.points.length < 2) continue;
      const mid = edge.points[Math.floor(edge.points.length * 0.5)];
      const gx = Math.round((mid.x - minX) * pxPerMeterX);
      const gy = Math.round((mid.y - minY) * pxPerMeterY);
      if (gx < 0 || gx >= res || gy < 0 || gy >= res) continue;
      const idx = gy * res + gx;
      const w = wtGrid[idx];
      if (w < 0.1) continue;
      const score = valGrid[idx] / w;
      if (score < 0.34) continue;

      const [r, g, b] = sampleRamp(POTENTIAL_RAMP, Math.min(1, score + 0.14));
      const alpha = Math.min(0.88, 0.24 + (score - 0.34) * 0.95);
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
      ctx.lineWidth = edge.roadClass === 'primary' || edge.roadClass === 'secondary' ? 4.2 : 2.6;

      ctx.beginPath();
      for (let k = 0; k < edge.points.length; k++) {
        const px = (edge.points[k].x - minX) * sx;
        const py = (edge.points[k].y - minY) * sy;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(outCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;

  const planeGeo = new THREE.PlaneGeometry(worldW, worldH);
  planeGeo.rotateX(-Math.PI / 2);
  const planeMat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(planeGeo, planeMat);
  mesh.position.set((minX + maxX) * 0.5, 0.26, (minY + maxY) * 0.5);
  mesh.renderOrder = 3;
  group.add(mesh);

  disposables.push(() => {
    planeGeo.dispose();
    planeMat.dispose();
    tex.dispose();
  });

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

/**
 * Renders the live Blueprint Line Planning 3D visualization:
 *  - Organic cumulative destination-demand heatmap from the planned stops (green = covered by plan, amber/red = high desired destinations)
 *  - Numbered 3D translucent draft stations + 280m walking catchment rings
 *  - Glowing planned road-snapped route ribbons between consecutive stops
 *  - Floating per-segment passenger forecast badges ("~260 пас/д") right above each planned leg
 */
export function buildBlueprintPreviewGroup(
  plannedStops: PlannedStopDraft[],
  forecast: BlueprintLineForecast | null,
  mode: TransitMode,
  roadGraph: RoadGraph | null,
  maxAnisotropy: number
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (plannedStops.length === 0) {
    return { group, dispose: () => {} };
  }

  const accentHex = mode === 'tram' ? 0xf59e0b : mode === 'trolleybus' ? 0x10b981 : 0x38bdf8;
  const accentCss = mode === 'tram' ? '#f59e0b' : mode === 'trolleybus' ? '#10b981' : '#38bdf8';

  // 1. Smooth organic cumulative destination-demand heatmap from the planned stops
  if (forecast && forecast.cells.length > 0) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of forecast.cells) {
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
    const pad = 220;
    minX -= pad;
    maxX += pad;
    minY -= pad;
    maxY += pad;

    const worldW = Math.max(400, maxX - minX);
    const worldH = Math.max(400, maxY - minY);
    const res = 200;
    const desireGrid = new Float32Array(res * res);
    const coverGrid = new Float32Array(res * res);
    const wtGrid = new Float32Array(res * res);

    const sigma = 132;
    const rad = sigma * 2.1;
    const inv2s2 = 1 / (2 * sigma * sigma);
    const pxX = (res - 1) / worldW;
    const pxY = (res - 1) / worldH;
    const rx = Math.ceil(rad * pxX);
    const ry = Math.ceil(rad * pxY);

    for (const c of forecast.cells) {
      const cx = Math.round((c.x - minX) * pxX);
      const cy = Math.round((c.y - minY) * pxY);
      const x0 = Math.max(0, cx - rx);
      const x1 = Math.min(res - 1, cx + rx);
      const y0 = Math.max(0, cy - ry);
      const y1 = Math.min(res - 1, cy + ry);

      for (let gy = y0; gy <= y1; gy++) {
        const wy = minY + gy / pxY;
        const dy = wy - c.y;
        const dy2 = dy * dy;
        const row = gy * res;
        for (let gx = x0; gx <= x1; gx++) {
          const wx = minX + gx / pxX;
          const dx = wx - c.x;
          const d2 = dx * dx + dy2;
          if (d2 > rad * rad) continue;
          const k = Math.exp(-d2 * inv2s2);
          const idx = row + gx;
          if (c.coveredByPlan) {
            coverGrid[idx] += k;
          } else {
            desireGrid[idx] += c.desireScore * k;
          }
          wtGrid[idx] += k;
        }
      }
    }

    const fCanvas = document.createElement('canvas');
    fCanvas.width = res;
    fCanvas.height = res;
    const fCtx = fCanvas.getContext('2d')!;
    const imgData = fCtx.createImageData(res, res);
    const data = imgData.data;

    for (let i = 0; i < res * res; i++) {
      const w = wtGrid[i];
      if (w < 0.05) continue;
      const edgeFade = Math.min(1, w / 0.5);
      const covRatio = coverGrid[i] / w;
      const o = i * 4;

      if (covRatio > 0.45) {
        // Already covered by planned stops -> crisp soft emerald tint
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
    }
    fCtx.putImageData(imgData, 0, 0);

    const outSize = 512;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = outSize;
    outCanvas.height = outSize;
    const ctx = outCanvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(fCanvas, 0, 0, outSize, outSize);

    // Highlight roads leading through high-desire destination streets
    if (roadGraph) {
      const sx = outSize / worldW;
      const sy = outSize / worldH;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const edge of Object.values(roadGraph.edges)) {
        if (edge.points.length < 2) continue;
        const mid = edge.points[Math.floor(edge.points.length * 0.5)];
        const gx = Math.round((mid.x - minX) * pxX);
        const gy = Math.round((mid.y - minY) * pxY);
        if (gx < 0 || gx >= res || gy < 0 || gy >= res) continue;
        const idx = gy * res + gx;
        const w = wtGrid[idx];
        if (w < 0.1 || coverGrid[idx] / w > 0.45) continue;
        const score = desireGrid[idx] / Math.max(0.01, w - coverGrid[idx]);
        if (score < 0.42) continue;
        const [r, g, b] = sampleRamp(DESIRE_RAMP, Math.min(1, score + 0.15));
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.85, 0.3 + score * 0.6).toFixed(2)})`;
        ctx.lineWidth = edge.roadClass === 'primary' || edge.roadClass === 'secondary' ? 4.0 : 2.4;
        ctx.beginPath();
        for (let k = 0; k < edge.points.length; k++) {
          const px = (edge.points[k].x - minX) * sx;
          const py = (edge.points[k].y - minY) * sy;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(outCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;

    const pGeo = new THREE.PlaneGeometry(worldW, worldH);
    pGeo.rotateX(-Math.PI / 2);
    const pMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const pMesh = new THREE.Mesh(pGeo, pMat);
    pMesh.position.set((minX + maxX) * 0.5, 0.3, (minY + maxY) * 0.5);
    pMesh.renderOrder = 4;
    group.add(pMesh);
    disposables.push(() => {
      pGeo.dispose();
      pMat.dispose();
      tex.dispose();
    });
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

      // Compute midpoint along polyline for the floating forecast badge
      let halfDist = leg.lengthMeters * 0.5;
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

      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 76;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'rgba(10, 17, 32, 0.94)';
      ctx.strokeStyle = accentCss;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(4, 4, 248, 68, 12);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 24px "JetBrains Mono", monospace';
      ctx.fillStyle = leg.estimatedDailyRiders >= 220 ? '#34d399' : leg.estimatedDailyRiders >= 100 ? '#fbbf24' : '#f8fafc';
      ctx.fillText(`~${leg.estimatedDailyRiders} пас/д`, 128, 28);

      ctx.font = '600 17px "Inter", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(
        `${(leg.lengthMeters / 1000).toFixed(2)} км · ~${leg.estimatedRidersPerTrip}/рейс`,
        128,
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
      sp.scale.set(42, 12.5, 1);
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

    // If bidirectional (two-way paired stop), also render the opposite-curb shelter pad!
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

    // Numbered floating pin sprite ("1" or "1 ⇄" for bidirectional)
    const c = document.createElement('canvas');
    c.width = isBidir ? 148 : 96;
    c.height = 96;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = isBidir ? '#10b981' : s.existingStopId ? '#10b981' : accentCss;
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
    ctx.fillStyle = '#0b1221';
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
 * separated into right-hand travel lanes (works cleanly for both loops and non-loop routes!),
 * crisp V-chevrons pointing fromStop -> toStop, numbered stop sequence badges, colored leader stems,
 * and deconflicted floating "XX пас/ч · YY% → Destination" badges.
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
    const width = 3.8 + Math.min(2.6, (leg.loadFactorPct / 100) * 2.4);

    // ALWAYS offset along each leg's own right-hand travel normal (+3.1m) so opposite directions
    // on ANY street (including loop return avenues!) separate cleanly into right-hand lanes!
    const lateralOffset = 3.1;
    const ribbonY = 0.62 + (leg.direction === 'return' ? 0.04 : 0) + (idx % 3) * 0.006;

    // 1. Dark contrast backing strip beneath the load ribbon so colors pop clearly against roads
    const backingGeo = buildFlatTransitRibbonGeometry(
      leg.polyline,
      width + 1.5,
      ribbonY - 0.03,
      lateralOffset
    );
    if (backingGeo) {
      const backingMat = new THREE.MeshBasicMaterial({
        color: 0x090f1d,
        transparent: true,
        opacity: 0.62,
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

    // 2. Color-coded directional load ribbon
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
        opacity: 0.9,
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

    // 3. Crisp white directional V-chevrons pointing strictly fromStop -> toStop
    const chevGeo = buildDirectionalChevronGeometry(
      leg.polyline,
      ribbonY + 0.045,
      lateralOffset,
      20,
      Math.max(0.95, width * 0.33),
      Math.max(2.3, width * 0.8)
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

    // 4. Compact numbered stop sequence marker at the start of each leg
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
      oSprite.position.set(p0.x + snx * 5.2, 13.5, p0.y + sny * 5.2);
      oSprite.scale.set(11.5, 11.5, 1);
      oSprite.renderOrder = 27;
      group.add(oSprite);
      disposables.push(() => {
        oTex.dispose();
        oMat.dispose();
      });
    }

    // 5. Locate midpoint + tangent normal along the segment polyline for the directional pax/h badge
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
    // Exact anchor directly on this leg's right-hand lane ribbon
    const anchorX = midX + nx * lateralOffset;
    const anchorZ = midY + ny * lateralOffset;

    // Position badge further out on the leg's right-hand side + deconflict against nearby badges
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

    // Anchor dot on the ribbon + leader stem linking ribbon midpoint to floating badge
    const dotGeo = new THREE.CircleGeometry(2.1, 14);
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

    // Crisp directional badge showing direction tag, target stop name, pax/h, load %, and travel time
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

    // Top row: direction badge + destination stop name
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
    const destLabel = `→ ${truncate(leg.toStopName, 17)}`;
    ctx.fillText(destLabel, 20 + dirW, 24);

    // Middle row: pax/h + load %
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

    // Bottom row: travel time + distance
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
    sp.scale.set(54, 18.2, 1);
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
  maxAnisotropy: number
): OverlayMeshHandle {
  const group = new THREE.Group();
  const disposables: Array<() => void> = [];

  if (overlay.cells.length === 0) {
    return { group, dispose: () => {} };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of overlay.cells) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  const pad = 220;
  minX -= pad;
  maxX += pad;
  minY -= pad;
  maxY += pad;

  const worldW = Math.max(400, maxX - minX);
  const worldH = Math.max(400, maxY - minY);
  const res = 200;
  const desireGrid = new Float32Array(res * res);
  const directGrid = new Float32Array(res * res);
  const transferGrid = new Float32Array(res * res);
  const wtGrid = new Float32Array(res * res);

  const sigma = 130;
  const rad = sigma * 2.1;
  const inv2s2 = 1 / (2 * sigma * sigma);
  const pxX = (res - 1) / worldW;
  const pxY = (res - 1) / worldH;
  const rx = Math.ceil(rad * pxX);
  const ry = Math.ceil(rad * pxY);

  for (const c of overlay.cells) {
    const cx = Math.round((c.x - minX) * pxX);
    const cy = Math.round((c.y - minY) * pxY);
    const x0 = Math.max(0, cx - rx);
    const x1 = Math.min(res - 1, cx + rx);
    const y0 = Math.max(0, cy - ry);
    const y1 = Math.min(res - 1, cy + ry);

    for (let gy = y0; gy <= y1; gy++) {
      const wy = minY + gy / pxY;
      const dy = wy - c.y;
      const dy2 = dy * dy;
      const row = gy * res;
      for (let gx = x0; gx <= x1; gx++) {
        const wx = minX + gx / pxX;
        const dx = wx - c.x;
        const d2 = dx * dx + dy2;
        if (d2 > rad * rad) continue;
        const k = Math.exp(-d2 * inv2s2);
        const idx = row + gx;
        if (c.status === 'covered_direct') {
          directGrid[idx] += k;
        } else if (c.status === 'covered_transfer') {
          transferGrid[idx] += k;
          desireGrid[idx] += c.desireScore * k;
        } else {
          desireGrid[idx] += c.desireScore * k;
        }
        wtGrid[idx] += k;
      }
    }
  }

  const fCanvas = document.createElement('canvas');
  fCanvas.width = res;
  fCanvas.height = res;
  const fCtx = fCanvas.getContext('2d')!;
  const imgData = fCtx.createImageData(res, res);
  const data = imgData.data;

  for (let i = 0; i < res * res; i++) {
    const w = wtGrid[i];
    if (w < 0.05) continue;
    const edgeFade = Math.min(1, w / 0.5);
    const directRatio = directGrid[i] / w;
    const transferRatio = transferGrid[i] / w;
    const o = i * 4;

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
  }
  fCtx.putImageData(imgData, 0, 0);

  const outSize = 512;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outSize;
  outCanvas.height = outSize;
  const ctx = outCanvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(fCanvas, 0, 0, outSize, outSize);

  // Highlight high-desire unserved streets
  if (roadGraph) {
    const sx = outSize / worldW;
    const sy = outSize / worldH;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const edge of Object.values(roadGraph.edges)) {
      if (edge.points.length < 2) continue;
      const mid = edge.points[Math.floor(edge.points.length * 0.5)];
      const gx = Math.round((mid.x - minX) * pxX);
      const gy = Math.round((mid.y - minY) * pxY);
      if (gx < 0 || gx >= res || gy < 0 || gy >= res) continue;
      const idx = gy * res + gx;
      const w = wtGrid[idx];
      if (w < 0.1 || directGrid[idx] / w > 0.45 || transferGrid[idx] / w > 0.45) continue;
      const score = desireGrid[idx] / Math.max(0.01, w - directGrid[idx]);
      if (score < 0.4) continue;
      const [r, g, b] = sampleRamp(DESIRE_RAMP, Math.min(1, score + 0.15));
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.86, 0.3 + score * 0.6).toFixed(2)})`;
      ctx.lineWidth = edge.roadClass === 'primary' || edge.roadClass === 'secondary' ? 4.0 : 2.4;
      ctx.beginPath();
      for (let k = 0; k < edge.points.length; k++) {
        const px = (edge.points[k].x - minX) * sx;
        const py = (edge.points[k].y - minY) * sy;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(outCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;

  const pGeo = new THREE.PlaneGeometry(worldW, worldH);
  pGeo.rotateX(-Math.PI / 2);
  const pMat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  const pMesh = new THREE.Mesh(pGeo, pMat);
  pMesh.position.set((minX + maxX) * 0.5, 0.29, (minY + maxY) * 0.5);
  pMesh.renderOrder = 4;
  group.add(pMesh);
  disposables.push(() => {
    pGeo.dispose();
    pMat.dispose();
    tex.dispose();
  });

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

