import * as THREE from 'three';
import type { Vec2 } from '../core/types/map';

export type LabelsDetailMode = 'all' | 'major' | 'hidden';
export type RenderScaleOption = 0.75 | 1 | 1.25 | 1.5 | 'max';
export type ShadowQuality = 'off' | 'medium' | 'high';

export interface GraphicsSettings {
  renderScale: RenderScaleOption;
  shadows: ShadowQuality;
  labelsDetail: LabelsDetailMode;
  desireArcsAndEffects: boolean;
}

export interface CpuStageTiming {
  avg: number;
  p95: number;
}

export interface SceneCpuBreakdown {
  cameraMs: CpuStageTiming;
  shadowFrustumMs: CpuStageTiming;
  lodMs: CpuStageTiming;
  overlaysMs: CpuStageTiming;
  stopsMs: CpuStageTiming;
  busesMs: CpuStageTiming;
  popupsMs: CpuStageTiming;
  renderSubmitMs: CpuStageTiming;
  totalCpuMs: CpuStageTiming;
}

export interface ScenePerfStats {
  fps: number;
  minFps10s: number;
  maxFps: number;
  avgFps: number;
  frameMs: number;
  renderMs: number;
  gpuMs: number | null;
  frameP50Ms: number;
  frameP95Ms: number;
  frameP99Ms: number;
  spikesOver33ms: number;
  cpuBreakdown: SceneCpuBreakdown;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  pixelRatio: number;
}

export interface LayerBreakdownEntry {
  visibleMeshes: number;
  instancedMeshes: number;
  sprites: number;
  triangles: number;
  shadowCasters: number;
  transparentCount: number;
}

export interface ScenePerfReport {
  timestamp: string;
  env: {
    gpuRenderer: string;
    viewport: { w: number; h: number };
    canvas: { w: number; h: number };
    nativeDpr: number;
    effectiveDpr: number;
    antialias: boolean;
    shadowQuality: ShadowQuality;
    shadowMapSize: number;
    shadowAutoUpdate: boolean;
    isMobile: boolean;
    isIntegratedGpu: boolean;
    cameraDist: number;
    cameraPitch: number;
  };
  timings: {
    fps: number;
    avgFps: number;
    minFps10s: number;
    frameMs: number;
    frameP50Ms: number;
    frameP95Ms: number;
    frameP99Ms: number;
    spikesOver33ms: number;
    gpuMs: number | null;
    totalCpuMs: number;
    totalCpuP95Ms: number;
    cameraMs: CpuStageTiming;
    shadowFrustumMs: CpuStageTiming;
    lodMs: CpuStageTiming;
    overlaysMs: CpuStageTiming;
    stopsMs: CpuStageTiming;
    busesMs: CpuStageTiming;
    popupsMs: CpuStageTiming;
    renderSubmitMs: CpuStageTiming;
  };
  rendererInfo: {
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
    jsHeapMb: number | null;
  };
  layerBreakdown: {
    tilesRoot: LayerBreakdownEntry;
    stopsRoot: LayerBreakdownEntry;
    busesRoot: LayerBreakdownEntry;
    lineLayer: LayerBreakdownEntry;
    overlaysLayer: LayerBreakdownEntry;
    popupLayer: LayerBreakdownEntry;
    voidMesh: LayerBreakdownEntry;
  };
}

export interface BenchmarkStageResult {
  stage: string;
  avgFps: number;
  p95FrameMs: number;
  totalCpuMs: number;
  gpuMs: number | null;
  drawCalls: number;
  triangles: number;
}

export interface AutoBenchmarkResult {
  report: ScenePerfReport;
  benchmark: BenchmarkStageResult[];
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function computeWindowAvg(buf: Float32Array, count: number): number {
  if (count <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    sum += buf[i];
  }
  return sum / count;
}

export function computeWindowPercentile(
  buf: Float32Array,
  scratch: Float32Array,
  count: number,
  percentile: number
): number {
  if (count <= 0) return 0;
  for (let i = 0; i < count; i++) {
    scratch[i] = buf[i];
  }
  const view = scratch.subarray(0, count);
  view.sort();
  const idx = Math.min(count - 1, Math.max(0, Math.ceil((percentile / 100) * count) - 1));
  return view[idx];
}

/**
 * Computes world matrices once and disables automatic per-frame matrix recomputation
 * across the entire static subtree (`matrixAutoUpdate = false` & `matrixWorldAutoUpdate = false`).
 * Eliminates Three.js scene-graph traversal overhead in `requestAnimationFrame`.
 */
export function freezeStaticSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    obj.matrixAutoUpdate = false;
    obj.matrixWorldAutoUpdate = false;
  });
  refreshFrozenSubtree(root);
}

/**
 * Forces a one-shot matrix refresh on a frozen subtree (or single object) after
 * an explicit transform/visibility mutation while keeping auto-updates disabled.
 * Must compute matrixWorld manually because Three.js Object3D.updateMatrixWorld
 * skips multiplication when matrixWorldAutoUpdate is false.
 */
export function refreshFrozenSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    obj.updateMatrix();
    if (obj.parent) {
      obj.matrixWorld.multiplyMatrices(obj.parent.matrixWorld, obj.matrix);
    } else {
      obj.matrixWorld.copy(obj.matrix);
    }
    obj.matrixWorldNeedsUpdate = false;
  });
}

/**
 * Refreshes a single object's local & world matrix without traversing children.
 */
export function refreshObjectMatrix(obj: THREE.Object3D): void {
  obj.updateMatrix();
  if (obj.parent) {
    obj.matrixWorld.multiplyMatrices(obj.parent.matrixWorld, obj.matrix);
  } else {
    obj.matrixWorld.copy(obj.matrix);
  }
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Non-recursive Douglas-Peucker 2D polyline simplification.
 * Preserves exact start & end endpoints so road intersections and tile boundaries never crack.
 */
export function simplifyPolyline2D(
  points: Vec2[],
  toleranceMeters: number,
  closed = false
): Vec2[] {
  const n = points.length;
  if (n <= (closed ? 4 : 2) || toleranceMeters <= 0) return points;

  const tolSq = toleranceMeters * toleranceMeters;

  if (closed) {
    // Keep index 0 and the farthest vertex from index 0, then simplify both halves
    const p0 = points[0];
    let farIdx = 1;
    let farDistSq = -1;
    for (let i = 1; i < n; i++) {
      const dx = points[i].x - p0.x;
      const dy = points[i].y - p0.y;
      const dSq = dx * dx + dy * dy;
      if (dSq > farDistSq) {
        farDistSq = dSq;
        farIdx = i;
      }
    }
    if (farIdx <= 1 || farIdx >= n - 1) return points;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[farIdx] = 1;

    const stack: Array<[number, number]> = [
      [0, farIdx],
      [farIdx, n],
    ];
    while (stack.length > 0) {
      const [start, end] = stack.pop()!;
      const a = points[start];
      const b = points[end % n];
      let maxDistSq = 0;
      let maxIdx = -1;
      for (let i = start + 1; i < end; i++) {
        const p = points[i];
        const dSq = pointToSegmentDistSq(p.x, p.y, a.x, a.y, b.x, b.y);
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          maxIdx = i;
        }
      }
      if (maxDistSq > tolSq && maxIdx !== -1) {
        keep[maxIdx] = 1;
        stack.push([start, maxIdx], [maxIdx, end]);
      }
    }

    const out: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      if (keep[i]) out.push(points[i]);
    }
    return out.length >= 3 ? out : points;
  }

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    const a = points[start];
    const b = points[end];
    let maxDistSq = 0;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const p = points[i];
      const dSq = pointToSegmentDistSq(p.x, p.y, a.x, a.y, b.x, b.y);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > tolSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out.length >= 2 ? out : points;
}
