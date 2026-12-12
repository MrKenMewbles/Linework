import type {
  LocalBounds,
  NormalizedTileData,
  RawRoadSegment,
  RoadEdge,
  RoadGraph,
  RoadNode,
  TileKey,
  Vec2,
} from '../types/map';
import { dist2D } from './projection';

/**
 * Quantizes world coordinates to 0.5m grid so road intersections and cross-tile borders stitch seamlessly.
 */
function quantizeKey(x: number, y: number, layer = 0): string {
  const qx = Math.round(x * 2);
  const qy = Math.round(y * 2);
  return layer === 0 ? `n_${qx}_${qy}` : `n_${qx}_${qy}_l${layer}`;
}

interface WorkingRoad {
  tileKey: TileKey;
  seg: RawRoadSegment;
  points: Vec2[];
}

interface FlatSegment {
  roadIdx: number;
  subIdx: number;
  layer: number;
  isRoadStart: boolean;
  isRoadEnd: boolean;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Planar noding pass for MVT vector tiles:
 * OpenFreeMap / OpenMapTiles simplifies polylines so crossing streets and T-junctions
 * often meet mid-segment without sharing an existing vertex.
 * This spatial-hashed pass finds every same-layer crossing and T-junction snap (<= 2.2m)
 * and inserts exact shared split vertices into both polylines so the RoadGraph connects 100% accurately.
 */
function nodeIntersectingRoads(roads: WorkingRoad[]): void {
  const flat: FlatSegment[] = [];
  const CELL = 40;
  const grid = new Map<string, number[]>();

  for (let r = 0; r < roads.length; r++) {
    const pts = roads[r].points;
    const layer = roads[r].seg.layer;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.4) continue;
      const idx = flat.length;
      const minX = Math.min(a.x, b.x) - 2.5;
      const maxX = Math.max(a.x, b.x) + 2.5;
      const minY = Math.min(a.y, b.y) - 2.5;
      const maxY = Math.max(a.y, b.y) + 2.5;
      flat.push({
        roadIdx: r,
        subIdx: i,
        layer,
        isRoadStart: i === 0,
        isRoadEnd: i === pts.length - 2,
        ax: a.x,
        ay: a.y,
        bx: b.x,
        by: b.y,
        minX,
        maxX,
        minY,
        maxY,
      });

      const cx0 = Math.floor(minX / CELL);
      const cx1 = Math.floor(maxX / CELL);
      const cy0 = Math.floor(minY / CELL);
      const cy1 = Math.floor(maxY / CELL);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = `${cx}_${cy}`;
          let arr = grid.get(k);
          if (!arr) {
            arr = [];
            grid.set(k, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  // Map from flat segment index -> list of split parameter t in (0..1) and exact point
  const splits = new Map<number, Array<{ t: number; x: number; y: number }>>();
  const addSplit = (segIdx: number, t: number, x: number, y: number) => {
    if (t <= 0.01 || t >= 0.99) return;
    let arr = splits.get(segIdx);
    if (!arr) {
      arr = [];
      splits.set(segIdx, arr);
    }
    // Avoid duplicate splits within 0.4m
    if (arr.some((s) => Math.hypot(s.x - x, s.y - y) < 0.45)) return;
    arr.push({ t, x, y });
  };

  const testedPairs = new Set<number>();
  const pairStride = Math.max(1, flat.length);

  for (const cellList of grid.values()) {
    const len = cellList.length;
    for (let i = 0; i < len; i++) {
      const idxA = cellList[i];
      const A = flat[idxA];
      for (let j = i + 1; j < len; j++) {
        const idxB = cellList[j];
        const B = flat[idxB];

        if (A.roadIdx === B.roadIdx) continue;
        if (A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY) continue;

        const pairKey = idxA < idxB ? idxA * pairStride + idxB : idxB * pairStride + idxA;
        if (testedPairs.has(pairKey)) continue;
        testedPairs.add(pairKey);

        const sameLayer = A.layer === B.layer;

        // 1. Proper 2D crossing between segments A and B (strictly same-layer so bridges/tunnels stay separated!)
        if (sameLayer) {
          const rdx = A.bx - A.ax;
          const rdy = A.by - A.ay;
          const sdx = B.bx - B.ax;
          const sdy = B.by - B.ay;
          const denom = rdx * sdy - rdy * sdx;

          if (Math.abs(denom) > 1e-5) {
            const qpx = B.ax - A.ax;
            const qpy = B.ay - A.ay;
            const t = (qpx * sdy - qpy * sdx) / denom;
            const u = (qpx * rdy - qpy * rdx) / denom;
            if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) {
              const ct = Math.max(0, Math.min(1, t));
              const cu = Math.max(0, Math.min(1, u));
              const ix = A.ax + rdx * ct;
              const iy = A.ay + rdy * ct;
              addSplit(idxA, ct, ix, iy);
              addSplit(idxB, cu, ix, iy);
              continue;
            }
          }
        }

        // 2. T-junction & bridge/tunnel portal snap:
        // On same layer, snap any endpoint within 2.2m of another segment.
        // Across layers, ONLY snap true road start/end portals (never mid-span bridge vertices!).
        const snapEndpointToSegment = (
          px: number,
          py: number,
          segIdx: number,
          seg: FlatSegment
        ) => {
          const dx = seg.bx - seg.ax;
          const dy = seg.by - seg.ay;
          const lenSq = dx * dx + dy * dy;
          if (lenSq < 1) return;
          const t = ((px - seg.ax) * dx + (py - seg.ay) * dy) / lenSq;
          if (t <= 0.02 || t >= 0.98) return;
          const projX = seg.ax + dx * t;
          const projY = seg.ay + dy * t;
          if (Math.hypot(px - projX, py - projY) <= 2.2) {
            addSplit(segIdx, t, px, py);
          }
        };

        if (sameLayer || B.isRoadStart) snapEndpointToSegment(B.ax, B.ay, idxA, A);
        if (sameLayer || B.isRoadEnd) snapEndpointToSegment(B.bx, B.by, idxA, A);
        if (sameLayer || A.isRoadStart) snapEndpointToSegment(A.ax, A.ay, idxB, B);
        if (sameLayer || A.isRoadEnd) snapEndpointToSegment(A.bx, A.by, idxB, B);
      }
    }
  }

  if (splits.size === 0) return;

  // Rebuild polylines with inserted split points
  const splitsByRoad = new Map<number, Map<number, Array<{ t: number; x: number; y: number }>>>();
  for (const [segIdx, list] of splits.entries()) {
    const seg = flat[segIdx];
    let rMap = splitsByRoad.get(seg.roadIdx);
    if (!rMap) {
      rMap = new Map();
      splitsByRoad.set(seg.roadIdx, rMap);
    }
    list.sort((a, b) => a.t - b.t);
    rMap.set(seg.subIdx, list);
  }

  for (const [roadIdx, subMap] of splitsByRoad.entries()) {
    const orig = roads[roadIdx].points;
    const rebuilt: Vec2[] = [];
    for (let i = 0; i < orig.length - 1; i++) {
      rebuilt.push(orig[i]);
      const extra = subMap.get(i);
      if (extra) {
        for (const pt of extra) {
          rebuilt.push({ x: pt.x, y: pt.y });
        }
      }
    }
    rebuilt.push(orig[orig.length - 1]);
    roads[roadIdx].points = rebuilt;
  }
}

/**
 * Applies gentle corner-rounding smoothing to interior polyline vertices while keeping endpoints strictly fixed.
 */
function smoothPolyline(points: Vec2[], cornerRadiusMeters = 2.6): Vec2[] {
  if (points.length < 3) return points;

  const cleaned: Vec2[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = cleaned[cleaned.length - 1];
    if (i === points.length - 1 || dist2D(prev, points[i]) >= 0.35) {
      cleaned.push(points[i]);
    }
  }
  if (cleaned.length < 3) return cleaned;

  const smoothed: Vec2[] = [cleaned[0]];
  for (let i = 1; i < cleaned.length - 1; i++) {
    const prev = cleaned[i - 1];
    const curr = cleaned[i];
    const next = cleaned[i + 1];

    const d1 = dist2D(prev, curr);
    const d2 = dist2D(curr, next);
    if (d1 < 1.2 || d2 < 1.2) {
      smoothed.push(curr);
      continue;
    }

    const r = Math.min(cornerRadiusMeters, d1 * 0.3, d2 * 0.3);
    const pA: Vec2 = {
      x: curr.x + ((prev.x - curr.x) / d1) * r,
      y: curr.y + ((prev.y - curr.y) / d1) * r,
    };
    const pB: Vec2 = {
      x: curr.x + ((next.x - curr.x) / d2) * r,
      y: curr.y + ((next.y - curr.y) / d2) * r,
    };
    smoothed.push(pA, pB);
  }
  smoothed.push(cleaned[cleaned.length - 1]);
  return smoothed;
}

/**
 * Stitches all unlocked tiles into a single unified topological RoadGraph:
 * 1. Planar-nodes same-layer road crossings & T-junctions so simplified MVT roads always connect.
 * 2. Quantizes vertices to 0.5m to merge intersections and cross-tile borders.
 * 3. Splits polylines at shared junctions and caps long spans.
 * 4. Smooths interior road corners without moving junctions.
 * 5. Keeps the largest connected bus-drivable component for routing & stop placement.
 */
/**
 * Welds same-layer road vertices within `snapRadiusMeters` (default 1.2m) to a shared canonical
 * coordinate before 0.5m grid quantization. Prevents MVT quantization jitter or half-integer
 * rounding boundaries (e.g. 447.74m vs 447.76m -> 895 vs 896) from splitting a single
 * intersection into two disconnected nodes 0.5m apart, while keeping parallel carriageways
 * (>= 2.5m apart) and mid-span bridges/tunnels cleanly separated.
 */
function weldNearbySameLayerVertices(roads: WorkingRoad[], snapRadiusMeters = 1.2): void {
  const cell = snapRadiusMeters;
  const radiusSq = snapRadiusMeters * snapRadiusMeters;
  const gridsByLayer = new Map<number, Map<string, Vec2[]>>();

  const getGrid = (layer: number) => {
    let g = gridsByLayer.get(layer);
    if (!g) {
      g = new Map<string, Vec2[]>();
      gridsByLayer.set(layer, g);
    }
    return g;
  };

  const findNearest = (grid: Map<string, Vec2[]>, x: number, y: number): Vec2 | null => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    let best: Vec2 | null = null;
    let bestD2 = radiusSq;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${cx + dx}_${cy + dy}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const cand = bucket[k];
          const ddx = x - cand.x;
          const ddy = y - cand.y;
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 <= bestD2) {
            bestD2 = d2;
            best = cand;
          }
        }
      }
    }
    return best;
  };

  const insertAnchor = (grid: Map<string, Vec2[]>, x: number, y: number) => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const key = `${cx}_${cy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push({ x, y });
  };

  // Pass 1: ground-level roads (layer === 0)
  const groundGrid = getGrid(0);
  for (let r = 0; r < roads.length; r++) {
    if (roads[r].seg.layer !== 0) continue;
    const pts = roads[r].points;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const match = findNearest(groundGrid, p.x, p.y);
      if (match) {
        p.x = match.x;
        p.y = match.y;
      } else {
        insertAnchor(groundGrid, p.x, p.y);
      }
    }
  }

  // Pass 2: elevated/underground roads (layer !== 0)
  // Interior vertices weld strictly within their own layer; start/end portals may snap to ground.
  for (let r = 0; r < roads.length; r++) {
    const layer = roads[r].seg.layer;
    if (layer === 0) continue;
    const layerGrid = getGrid(layer);
    const pts = roads[r].points;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const isEndpoint = i === 0 || i === pts.length - 1;
      const match =
        findNearest(layerGrid, p.x, p.y) ??
        (isEndpoint ? findNearest(groundGrid, p.x, p.y) : null);
      if (match) {
        p.x = match.x;
        p.y = match.y;
      } else {
        insertAnchor(layerGrid, p.x, p.y);
      }
    }
  }
}

export function buildStitchedRoadGraph(
  tiles: NormalizedTileData[],
  options?: { ignoreOneWay?: boolean }
): RoadGraph {
  const ignoreOneWay = Boolean(options?.ignoreOneWay);
  const working: WorkingRoad[] = [];
  for (const tile of tiles) {
    for (const seg of tile.roads) {
      if (!seg.busAccess || seg.points.length < 2) continue;
      working.push({
        tileKey: tile.tileKey,
        seg,
        points: seg.points.map((p) => ({ x: p.x, y: p.y })),
      });
    }
  }

  // Critical fix: ensure mid-segment crossings and T-junctions share topological vertices
  nodeIntersectingRoads(working);
  // Weld near-coincident same-layer vertices (<= 1.2m) before 0.5m quantization so
  // half-integer rounding boundaries never sever a single intersection into two nodes.
  weldNearbySameLayerVertices(working, 1.2);

  // Track which layers appear at each 0.5m ground cell so true bridge/tunnel portals
  // still stitch seamlessly onto ground roads while mid-span vertices stay layer-isolated.
  const layersAtBase = new Map<string, Set<number>>();
  const endpointCountByBaseLayer = new Map<string, number>();
  for (const w of working) {
    const layer = w.seg.layer;
    const pts = w.points;
    for (let i = 0; i < pts.length; i++) {
      const base = quantizeKey(pts[i].x, pts[i].y, 0);
      let set = layersAtBase.get(base);
      if (!set) {
        set = new Set<number>();
        layersAtBase.set(base, set);
      }
      set.add(layer);
      if (i === 0 || i === pts.length - 1) {
        const epKey = `${base}|${layer}`;
        endpointCountByBaseLayer.set(epKey, (endpointCountByBaseLayer.get(epKey) ?? 0) + 1);
      }
    }
  }

  const resolveNodeKey = (pt: Vec2, layer: number, isEndpoint: boolean): string => {
    const base = quantizeKey(pt.x, pt.y, 0);
    if (layer === 0) return base;
    if (isEndpoint) {
      const layersHere = layersAtBase.get(base);
      if (layersHere && layersHere.has(0)) {
        const sameLayerEps = endpointCountByBaseLayer.get(`${base}|${layer}`) ?? 0;
        const groundEps = endpointCountByBaseLayer.get(`${base}|0`) ?? 0;
        if (sameLayerEps === 1 || groundEps >= 1) {
          return base;
        }
      }
    }
    return quantizeKey(pt.x, pt.y, layer);
  };

  const vertexCounts = new Map<string, number>();
  for (const w of working) {
    const layer = w.seg.layer;
    for (let i = 0; i < w.points.length; i++) {
      const isEndpoint = i === 0 || i === w.points.length - 1;
      const k = resolveNodeKey(w.points[i], layer, isEndpoint);
      const inc = isEndpoint ? 2 : 1;
      vertexCounts.set(k, (vertexCounts.get(k) ?? 0) + inc);
    }
  }

  const rawNodes: Record<string, RoadNode> = {};
  const rawEdges: Record<string, RoadEdge> = {};
  const rawAdj: Record<string, string[]> = {};

  const ensureNode = (
    pt: Vec2,
    width: number,
    layer: number,
    isEndpoint: boolean,
    streetName?: string
  ): string => {
    const id = resolveNodeKey(pt, layer, isEndpoint);
    if (!rawNodes[id]) {
      rawNodes[id] = {
        id,
        x: Math.round(pt.x * 2) / 2,
        y: Math.round(pt.y * 2) / 2,
        degree: 0,
        maxRoadWidth: width,
        maxLayer: layer,
        streetName,
        isStopCandidate: false,
      };
      rawAdj[id] = [];
    } else {
      const node = rawNodes[id];
      if (width > node.maxRoadWidth) node.maxRoadWidth = width;
      if (layer > node.maxLayer) node.maxLayer = layer;
      if (!node.streetName && streetName) node.streetName = streetName;
    }
    return id;
  };

  let edgeSeq = 0;
  for (const w of working) {
    const { seg, tileKey, points } = w;
    let startIdx = 0;
    let accum = 0;

    for (let i = 1; i < points.length; i++) {
      accum += dist2D(points[i - 1], points[i]);
      const isEnd = i === points.length - 1;
      const k = resolveNodeKey(points[i], seg.layer, isEnd);
      const isJunction = (vertexCounts.get(k) ?? 0) >= 2;
      const isLongSpan = accum >= 150;

      if (isEnd || isJunction || isLongSpan) {
        const slice = points.slice(startIdx, i + 1);
        const fromId = ensureNode(slice[0], seg.widthMeters, seg.layer, startIdx === 0, seg.name);
        const toId = ensureNode(
          slice[slice.length - 1],
          seg.widthMeters,
          seg.layer,
          isEnd,
          seg.name
        );

        if (fromId !== toId && accum > 0.35) {
          const smoothed = smoothPolyline(slice, 2.6);
          let len = 0;
          for (let s = 0; s < smoothed.length - 1; s++) {
            len += dist2D(smoothed[s], smoothed[s + 1]);
          }
          const eid = `e_${edgeSeq++}`;
          rawEdges[eid] = {
            id: eid,
            from: fromId,
            to: toId,
            tileKey,
            roadClass: seg.roadClass,
            widthMeters: seg.widthMeters,
            lengthMeters: Math.max(1, len),
            speedKmh: seg.speedKmh,
            oneWay: ignoreOneWay ? 'both' : seg.oneWay,
            busAccess: seg.busAccess,
            tramTrack: seg.tramTrack || seg.roadClass === 'tram' || undefined,
            layer: seg.layer,
            name: seg.name,
            points: smoothed,
          };
          rawAdj[fromId].push(eid);
          rawAdj[toId].push(eid);
          rawNodes[fromId].degree += 1;
          rawNodes[toId].degree += 1;
        }

        startIdx = i;
        accum = 0;
      }
    }
  }

  // Keep largest connected road component for guaranteed A* reachability
  const visited = new Set<string>();
  let largest = new Set<string>();

  for (const nid of Object.keys(rawNodes)) {
    if (visited.has(nid)) continue;
    const comp = new Set<string>([nid]);
    const queue = [nid];
    visited.add(nid);
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const eid of rawAdj[curr] ?? []) {
        const e = rawEdges[eid];
        const next = e.from === curr ? e.to : e.from;
        if (!visited.has(next)) {
          visited.add(next);
          comp.add(next);
          queue.push(next);
        }
      }
    }
    if (comp.size > largest.size) largest = comp;
  }

  const nodes: Record<string, RoadNode> = {};
  const edges: Record<string, RoadEdge> = {};
  const adjacency: Record<string, string[]> = {};

  for (const nid of largest) {
    nodes[nid] = rawNodes[nid];
    adjacency[nid] = [];
  }
  for (const [eid, e] of Object.entries(rawEdges)) {
    if (largest.has(e.from) && largest.has(e.to)) {
      edges[eid] = e;
      adjacency[e.from].push(eid);
      adjacency[e.to].push(eid);
    }
  }

  const pool = Object.values(nodes).sort((a, b) => {
    const aScore = a.maxRoadWidth * 2 + (a.streetName ? 8 : 0) + a.degree * 2;
    const bScore = b.maxRoadWidth * 2 + (b.streetName ? 8 : 0) + b.degree * 2;
    return bScore - aScore;
  });

  const stopCandidateIds: string[] = [];
  const accepted: RoadNode[] = [];
  const MIN_SPACING = 82;

  for (const n of pool) {
    if (accepted.length >= 260 * Math.max(1, tiles.length)) break;
    if (accepted.some((o) => Math.hypot(o.x - n.x, o.y - n.y) < MIN_SPACING)) continue;
    n.isStopCandidate = true;
    accepted.push(n);
    stopCandidateIds.push(n.id);
  }

  const worldBounds: LocalBounds = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  };
  for (const t of tiles) {
    worldBounds.minX = Math.min(worldBounds.minX, t.boundsMeters.minX);
    worldBounds.maxX = Math.max(worldBounds.maxX, t.boundsMeters.maxX);
    worldBounds.minY = Math.min(worldBounds.minY, t.boundsMeters.minY);
    worldBounds.maxY = Math.max(worldBounds.maxY, t.boundsMeters.maxY);
  }
  if (!Number.isFinite(worldBounds.minX)) {
    worldBounds.minX = -600;
    worldBounds.maxX = 600;
    worldBounds.minY = -600;
    worldBounds.maxY = 600;
  }

  return {
    nodes,
    edges,
    adjacency,
    stopCandidateIds,
    worldBounds,
  };
}

export interface RoadPathResult {
  found: boolean;
  usedUndirectedFallback?: boolean;
  edgeIds: string[];
  polyline: Vec2[];
  lengthMeters: number;
  travelTimeSec: number;
}

export interface DebugPathComparison {
  startNodeId: string;
  goalNodeId: string;
  directed: RoadPathResult;
  undirected: RoadPathResult;
  effective: RoadPathResult;
  onewayDetourMeters: number;
}

class MinHeap {
  private items: Array<{ id: string; f: number }> = [];
  get size(): number {
    return this.items.length;
  }
  push(item: { id: string; f: number }): void {
    this.items.push(item);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const p = (idx - 1) >> 1;
      if (this.items[idx].f >= this.items[p].f) break;
      [this.items[idx], this.items[p]] = [this.items[p], this.items[idx]];
      idx = p;
    }
  }
  pop(): { id: string; f: number } | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let idx = 0;
      const len = this.items.length;
      while (true) {
        let s = idx;
        const l = idx * 2 + 1;
        const r = idx * 2 + 2;
        if (l < len && this.items[l].f < this.items[s].f) s = l;
        if (r < len && this.items[r].f < this.items[s].f) s = r;
        if (s === idx) break;
        [this.items[idx], this.items[s]] = [this.items[s], this.items[idx]];
        idx = s;
      }
    }
    return top;
  }
}

export interface RoadPathOptions {
  penalizedEdgeIds?: Set<string>;
  /** Preferred departure heading (rad) from start stop so buses pull forward instead of 180° flipping */
  startHeadingRad?: number;
  /** Preferred arrival heading (rad) into goal stop along its roadside lane */
  endHeadingRad?: number;
  /** Prefer existing OSM tram tracks when routing tram lines */
  preferTramTracks?: boolean;
}

function getEdgeExitAngle(edge: RoadEdge, fromNodeId: string): number {
  const pts = edge.from === fromNodeId ? edge.points : [...edge.points].reverse();
  if (pts.length < 2) return 0;
  const a = pts[0];
  const b = pts[Math.min(2, pts.length - 1)];
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function getEdgeArriveAngle(edge: RoadEdge, fromNodeId: string): number {
  const pts = edge.from === fromNodeId ? edge.points : [...edge.points].reverse();
  if (pts.length < 2) return 0;
  const b = pts[pts.length - 1];
  const a = pts[Math.max(0, pts.length - 3)];
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function angleCosDiff(a: number, b: number): number {
  return Math.cos(a - b);
}

/**
 * Computes realistic one-sided roadside stop orientation and curb offset for a road node.
 * On one-way roads, snaps strictly to the legal travel direction; on two-way roads,
 * chooses the side of the road closest to the cursor point (right-hand traffic convention).
 */
export function computeNodeLanePlacement(
  graph: RoadGraph,
  nodeId: string,
  cursorX?: number,
  cursorY?: number
): { headingRad: number; curbX: number; curbY: number; edgeId?: string; isOneWay: boolean } {
  const node = graph.nodes[nodeId];
  if (!node) return { headingRad: 0, curbX: 0, curbY: 0, isOneWay: false };
  const adj = graph.adjacency[nodeId] ?? [];
  if (adj.length === 0) return { headingRad: 0, curbX: node.x, curbY: node.y, isOneWay: false };

  // Prefer widest non-tram drivable street at this node
  let primaryEdge = graph.edges[adj[0]];
  for (const eid of adj) {
    const e = graph.edges[eid];
    if (e && e.widthMeters > (primaryEdge?.widthMeters ?? 0)) {
      primaryEdge = e;
    }
  }
  if (!primaryEdge) return { headingRad: 0, curbX: node.x, curbY: node.y, isOneWay: false };

  const isFrom = primaryEdge.from === nodeId;
  // Base tangent pointing away from node along primaryEdge
  let headingRad = getEdgeExitAngle(primaryEdge, nodeId);
  let isOneWay = primaryEdge.oneWay !== 'both';

  if (primaryEdge.oneWay === 'forward') {
    // Legal travel is from -> to
    headingRad = isFrom ? getEdgeExitAngle(primaryEdge, nodeId) : getEdgeArriveAngle(primaryEdge, primaryEdge.from);
  } else if (primaryEdge.oneWay === 'reverse') {
    // Legal travel is to -> from
    headingRad = !isFrom ? getEdgeExitAngle(primaryEdge, nodeId) : getEdgeArriveAngle(primaryEdge, primaryEdge.to);
  } else if (cursorX !== undefined && cursorY !== undefined) {
    // Two-way street: pick the lane direction whose right-hand curb is closest to the cursor!
    // In XZ with x=east, y=south (Three.js Z), right-hand normal of (cos a, sin a) is (-sin a, cos a).
    const dx = cursorX - node.x;
    const dy = cursorY - node.y;
    const rightDot = dx * -Math.sin(headingRad) + dy * Math.cos(headingRad);
    if (rightDot < 0) {
      headingRad = Math.atan2(-Math.sin(headingRad), -Math.cos(headingRad));
    }
  }

  const curbDist = Math.max(2.6, Math.min(5.2, primaryEdge.widthMeters * 0.52 + 1.1));
  const rx = -Math.sin(headingRad);
  const ry = Math.cos(headingRad);

  return {
    headingRad,
    curbX: node.x + rx * curbDist,
    curbY: node.y + ry * curbDist,
    edgeId: primaryEdge.id,
    isOneWay,
  };
}

export interface RoadProjectionResult {
  edgeId: string;
  snapX: number;
  snapY: number;
  distAlongEdge: number;
  distToCursor: number;
  curbX: number;
  curbY: number;
  headingRad: number;
  /** Opposite-side curb position & heading for two-way streets */
  oppositeCurbX: number;
  oppositeCurbY: number;
  oppositeHeadingRad: number;
  roadWidthMeters: number;
  isOneWay: boolean;
  hasTramTrack: boolean;
  streetName?: string;
  /** Non-null if very close (<5m) to an existing non-junction mid-segment node */
  nearNodeId?: string;
  /** True only if cleanly mid-segment (not on an intersection, road crossing, or sharp bend) */
  isValidStopSpot: boolean;
  /** Human-readable Russian explanation when placement is forbidden */
  invalidReason?: string;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { distSq: number; dx: number; dy: number; segLen: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const segLenSq = dx * dx + dy * dy;
  if (segLenSq < 1e-6) {
    const ex = px - ax;
    const ey = py - ay;
    return { distSq: ex * ex + ey * ey, dx: 0, dy: 0, segLen: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / segLenSq));
  const sx = ax + dx * t;
  const sy = ay + dy * t;
  const ex = px - sx;
  const ey = py - sy;
  return { distSq: ex * ex + ey * ey, dx, dy, segLen: Math.sqrt(segLenSq) };
}

const SPATIAL_CELL_SIZE = 64;

interface EdgeBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface RoadSpatialIndex {
  version: number;
  edgeCells: Map<number, RoadEdge[]>;
  junctionCells: Map<number, RoadNode[]>;
  edgeBounds: Map<string, EdgeBounds>;
}

const roadGraphVersions = new WeakMap<RoadGraph, number>();
const roadSpatialCache = new WeakMap<RoadGraph, RoadSpatialIndex>();
const shortestRoadDistanceVersions = new WeakMap<RoadGraph, number>();
const shortestRoadDistanceCache = new WeakMap<RoadGraph, Map<string, number>>();

function packGridCell(cx: number, cy: number): number {
  return (cx + 32768) * 65536 + (cy + 32768);
}

function bumpRoadGraphVersion(graph: RoadGraph): void {
  roadGraphVersions.set(graph, (roadGraphVersions.get(graph) ?? 0) + 1);
}

function getRoadSpatialIndex(graph: RoadGraph): RoadSpatialIndex {
  const version = roadGraphVersions.get(graph) ?? 0;
  const cached = roadSpatialCache.get(graph);
  if (cached && cached.version === version) {
    return cached;
  }

  const edgeCells = new Map<number, RoadEdge[]>();
  const junctionCells = new Map<number, RoadNode[]>();
  const edgeBounds = new Map<string, EdgeBounds>();

  for (const node of Object.values(graph.nodes)) {
    if (node.degree < 3) continue;
    const cx = Math.floor(node.x / SPATIAL_CELL_SIZE);
    const cy = Math.floor(node.y / SPATIAL_CELL_SIZE);
    const key = packGridCell(cx, cy);
    let bucket = junctionCells.get(key);
    if (!bucket) {
      bucket = [];
      junctionCells.set(key, bucket);
    }
    bucket.push(node);
  }

  for (const edge of Object.values(graph.edges)) {
    const pts = edge.points;
    if (pts.length < 2) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    edgeBounds.set(edge.id, { minX, maxX, minY, maxY });
    const cMinX = Math.floor(minX / SPATIAL_CELL_SIZE);
    const cMaxX = Math.floor(maxX / SPATIAL_CELL_SIZE);
    const cMinY = Math.floor(minY / SPATIAL_CELL_SIZE);
    const cMaxY = Math.floor(maxY / SPATIAL_CELL_SIZE);
    for (let cx = cMinX; cx <= cMaxX; cx++) {
      for (let cy = cMinY; cy <= cMaxY; cy++) {
        const key = packGridCell(cx, cy);
        let bucket = edgeCells.get(key);
        if (!bucket) {
          bucket = [];
          edgeCells.set(key, bucket);
        }
        bucket.push(edge);
      }
    }
  }

  const idx: RoadSpatialIndex = { version, edgeCells, junctionCells, edgeBounds };
  roadSpatialCache.set(graph, idx);
  return idx;
}

function querySpatialEdges(
  idx: RoadSpatialIndex,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): Set<RoadEdge> {
  const out = new Set<RoadEdge>();
  const cMinX = Math.floor(minX / SPATIAL_CELL_SIZE);
  const cMaxX = Math.floor(maxX / SPATIAL_CELL_SIZE);
  const cMinY = Math.floor(minY / SPATIAL_CELL_SIZE);
  const cMaxY = Math.floor(maxY / SPATIAL_CELL_SIZE);
  for (let cx = cMinX; cx <= cMaxX; cx++) {
    for (let cy = cMinY; cy <= cMaxY; cy++) {
      const bucket = idx.edgeCells.get(packGridCell(cx, cy));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        out.add(bucket[i]);
      }
    }
  }
  return out;
}

function querySpatialJunctions(
  idx: RoadSpatialIndex,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): RoadNode[] {
  const out: RoadNode[] = [];
  const cMinX = Math.floor(minX / SPATIAL_CELL_SIZE);
  const cMaxX = Math.floor(maxX / SPATIAL_CELL_SIZE);
  const cMinY = Math.floor(minY / SPATIAL_CELL_SIZE);
  const cMaxY = Math.floor(maxY / SPATIAL_CELL_SIZE);
  for (let cx = cMinX; cx <= cMaxX; cx++) {
    for (let cy = cMinY; cy <= cMaxY; cy++) {
      const bucket = idx.junctionCells.get(packGridCell(cx, cy));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        out.push(bucket[i]);
      }
    }
  }
  return out;
}

export function cloneRoadGraph(graph: RoadGraph): RoadGraph {
  const nodes: Record<string, RoadNode> = {};
  for (const [id, n] of Object.entries(graph.nodes)) {
    nodes[id] = { ...n };
  }
  const edges: Record<string, RoadEdge> = {};
  for (const [id, e] of Object.entries(graph.edges)) {
    edges[id] = { ...e };
  }
  const adjacency: Record<string, string[]> = {};
  for (const [id, adj] of Object.entries(graph.adjacency)) {
    adjacency[id] = [...adj];
  }
  return {
    nodes,
    edges,
    adjacency,
    stopCandidateIds: [...graph.stopCandidateIds],
    worldBounds: { ...graph.worldBounds },
  };
}

/**
 * Validates whether a point along a road edge is a realistic, legal place for a transit stop:
 *  - Must NOT sit on or right next to an intersection (node degree >= 3 within 12m)
 *  - Must NOT sit on a sharp curve/bend (> 26° across ±9m window or vertex bend > 28°)
 *  - Must NOT overlap another crossing road edge
 */
export function evaluateStopSpotValidity(
  graph: RoadGraph,
  edge: RoadEdge,
  distAlongEdge: number,
  snapX: number,
  snapY: number,
  headingRad: number
): { valid: boolean; reason?: string } {
  const fromNode = graph.nodes[edge.from];
  const toNode = graph.nodes[edge.to];
  const fromIsJunction = (fromNode?.degree ?? 0) >= 3;
  const toIsJunction = (toNode?.degree ?? 0) >= 3;

  const junctionClearance = Math.max(10.5, Math.min(14.5, edge.widthMeters * 0.95 + 4.5));

  if (fromIsJunction && toIsJunction && edge.lengthMeters < junctionClearance * 1.85) {
    return { valid: false, reason: 'Слишком короткий участок между перекрёстками' };
  }
  if (fromIsJunction && distAlongEdge < junctionClearance) {
    return { valid: false, reason: 'Нельзя ставить остановку на перекрёстке' };
  }
  if (toIsJunction && edge.lengthMeters - distAlongEdge < junctionClearance) {
    return { valid: false, reason: 'Нельзя ставить остановку на перекрёстке' };
  }

  // Check sharp curvature across a ±9m window along the edge polyline
  const span = Math.min(9, edge.lengthMeters * 0.35);
  if (span >= 3.5) {
    const before = samplePolyline(edge.points, Math.max(0, distAlongEdge - span));
    const after = samplePolyline(edge.points, Math.min(edge.lengthMeters, distAlongEdge + span));
    const bendCos = Math.cos(after.angle - before.angle);
    if (bendCos < 0.895) {
      return { valid: false, reason: 'Нельзя ставить остановку на повороте дороги' };
    }
  }

  // Check local interior polyline vertices within 10m of snap point
  const pts = edge.points;
  for (let i = 1; i < pts.length - 1; i++) {
    const v = pts[i];
    if (Math.hypot(v.x - snapX, v.y - snapY) > 10.5) continue;
    const ax = v.x - pts[i - 1].x;
    const ay = v.y - pts[i - 1].y;
    const bx = pts[i + 1].x - v.x;
    const by = pts[i + 1].y - v.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la > 1.5 && lb > 1.5) {
      const cos = (ax * bx + ay * by) / (la * lb);
      if (cos < 0.88) {
        return { valid: false, reason: 'Нельзя ставить остановку на повороте дороги' };
      }
    }
  }

  // Check proximity to ANY junction node (degree >= 3) in the stitched road graph via spatial grid
  const spatial = getRoadSpatialIndex(graph);
  const junctionRadius = junctionClearance * 0.92;
  const junctionRadiusSq = junctionRadius * junctionRadius;
  const nearbyJunctions = querySpatialJunctions(
    spatial,
    snapX - junctionRadius,
    snapX + junctionRadius,
    snapY - junctionRadius,
    snapY + junctionRadius
  );
  for (let i = 0; i < nearbyJunctions.length; i++) {
    const n = nearbyJunctions[i];
    const dx = n.x - snapX;
    const dy = n.y - snapY;
    if (dx * dx + dy * dy < junctionRadiusSq) {
      return { valid: false, reason: 'Нельзя ставить остановку на перекрёстке' };
    }
  }

  // Check crossing / intersecting non-parallel road edges nearby via spatial grid
  const hCos = Math.cos(headingRad);
  const hSin = Math.sin(headingRad);
  const crossDist = Math.max(7.5, edge.widthMeters * 0.85);
  const crossDistSq = crossDist * crossDist;
  const nearbyEdges = querySpatialEdges(
    spatial,
    snapX - crossDist,
    snapX + crossDist,
    snapY - crossDist,
    snapY + crossDist
  );
  for (const other of nearbyEdges) {
    if (other.id === edge.id) continue;
    // Skip direct continuation edges sharing a degree-2 midpoint node
    if (
      (other.from === edge.from && !fromIsJunction) ||
      (other.to === edge.from && !fromIsJunction) ||
      (other.from === edge.to && !toIsJunction) ||
      (other.to === edge.to && !toIsJunction)
    ) {
      continue;
    }
    const oPts = other.points;
    if (oPts.length < 2) continue;
    const bounds = spatial.edgeBounds.get(other.id);
    if (
      bounds &&
      (snapX < bounds.minX - crossDist ||
        snapX > bounds.maxX + crossDist ||
        snapY < bounds.minY - crossDist ||
        snapY > bounds.maxY + crossDist)
    ) {
      continue;
    }

    for (let i = 0; i < oPts.length - 1; i++) {
      const res = pointToSegmentDistSq(
        snapX,
        snapY,
        oPts[i].x,
        oPts[i].y,
        oPts[i + 1].x,
        oPts[i + 1].y
      );
      if (res.distSq < crossDistSq && res.segLen > 1) {
        const dot = Math.abs((res.dx * hCos + res.dy * hSin) / res.segLen);
        if (dot < 0.78) {
          return { valid: false, reason: 'Остановка пересекает другую дорогу' };
        }
      }
    }
  }

  return { valid: true };
}

/**
 * Projects any world cursor coordinate (x, y) continuously onto the nearest point along
 * ANY road edge polyline segment in the graph — enforcing realistic mid-segment placement
 * (no intersections, no crossing streets, no sharp bends) and returning both curb sides.
 */
export function projectPointToRoadGraph(
  graph: RoadGraph,
  cursorX: number,
  cursorY: number,
  maxDist = 46,
  preferTram = false
): RoadProjectionResult | null {
  interface RawCandidate {
    edge: RoadEdge;
    snapX: number;
    snapY: number;
    distAlongEdge: number;
    distToCursor: number;
    headingRad: number;
    score: number;
  }

  const candidates: RawCandidate[] = [];
  const spatial = getRoadSpatialIndex(graph);
  const nearbyEdges = querySpatialEdges(
    spatial,
    cursorX - maxDist,
    cursorX + maxDist,
    cursorY - maxDist,
    cursorY + maxDist
  );

  for (const edge of nearbyEdges) {
    const pts = edge.points;
    if (pts.length < 2) continue;

    // Fast AABB reject using precomputed bounds
    const bounds = spatial.edgeBounds.get(edge.id);
    if (
      bounds &&
      (cursorX < bounds.minX - maxDist ||
        cursorX > bounds.maxX + maxDist ||
        cursorY < bounds.minY - maxDist ||
        cursorY > bounds.maxY + maxDist)
    ) {
      continue;
    }

    let edgeBest: RawCandidate | null = null;
    let accumLen = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const segLenSq = dx * dx + dy * dy;
      const segLen = Math.sqrt(segLenSq);
      if (segLen < 0.01) continue;

      const t = Math.max(0, Math.min(1, ((cursorX - a.x) * dx + (cursorY - a.y) * dy) / segLenSq));
      const sx = a.x + dx * t;
      const sy = a.y + dy * t;
      const dist = Math.hypot(cursorX - sx, cursorY - sy);
      if (dist <= maxDist) {
        const hasTramTrack = Boolean(edge.tramTrack || edge.roadClass === 'tram');
        const score = preferTram && hasTramTrack ? dist - 6 : dist;
        if (!edgeBest || score < edgeBest.score) {
          let headingRad = Math.atan2(dy, dx);
          if (edge.oneWay === 'reverse') {
            headingRad = Math.atan2(-dy, -dx);
          } else if (edge.oneWay === 'both') {
            const rightDot =
              (cursorX - sx) * -Math.sin(headingRad) + (cursorY - sy) * Math.cos(headingRad);
            if (rightDot < 0) {
              headingRad = Math.atan2(-dy, -dx);
            }
          }
          edgeBest = {
            edge,
            snapX: sx,
            snapY: sy,
            distAlongEdge: accumLen + segLen * t,
            distToCursor: dist,
            headingRad,
            score,
          };
        }
      }
      accumLen += segLen;
    }

    if (edgeBest) {
      candidates.push(edgeBest);
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.score - b.score);

  const buildResult = (
    cand: RawCandidate,
    validity: { valid: boolean; reason?: string }
  ): RoadProjectionResult => {
    const { edge, snapX, snapY, distAlongEdge, distToCursor, headingRad } = cand;
    const isOneWay = edge.oneWay !== 'both';
    const hasTramTrack = Boolean(edge.tramTrack || edge.roadClass === 'tram');
    const curbDist = Math.max(2.6, Math.min(5.2, edge.widthMeters * 0.52 + 1.1));
    const rx = -Math.sin(headingRad);
    const ry = Math.cos(headingRad);
    const oppositeHeadingRad = Math.atan2(-Math.sin(headingRad), -Math.cos(headingRad));

    let nearNodeId: string | undefined;
    if (distAlongEdge < 5 && (graph.nodes[edge.from]?.degree ?? 0) <= 2) {
      nearNodeId = edge.from;
    } else if (
      edge.lengthMeters - distAlongEdge < 5 &&
      (graph.nodes[edge.to]?.degree ?? 0) <= 2
    ) {
      nearNodeId = edge.to;
    }

    return {
      edgeId: edge.id,
      snapX,
      snapY,
      distAlongEdge,
      distToCursor,
      curbX: snapX + rx * curbDist,
      curbY: snapY + ry * curbDist,
      headingRad,
      oppositeCurbX: snapX - rx * curbDist,
      oppositeCurbY: snapY - ry * curbDist,
      oppositeHeadingRad,
      roadWidthMeters: edge.widthMeters,
      isOneWay,
      hasTramTrack,
      streetName:
        edge.name ?? graph.nodes[edge.from]?.streetName ?? graph.nodes[edge.to]?.streetName,
      nearNodeId,
      isValidStopSpot: validity.valid,
      invalidReason: validity.reason,
    };
  };

  // Validate top 4 closest candidate edges
  const top = candidates.slice(0, 4);
  const firstValidity = evaluateStopSpotValidity(
    graph,
    top[0].edge,
    top[0].distAlongEdge,
    top[0].snapX,
    top[0].snapY,
    top[0].headingRad
  );
  if (firstValidity.valid) {
    return buildResult(top[0], firstValidity);
  }

  // If cursor is very close to a valid adjacent segment (within +4.5m of the invalid hit), snap to it;
  // otherwise surface the invalid spot so the player sees the red forbidden marker & reason!
  for (let i = 1; i < top.length; i++) {
    if (top[i].distToCursor > top[0].distToCursor + 4.5) break;
    const v = evaluateStopSpotValidity(
      graph,
      top[i].edge,
      top[i].distAlongEdge,
      top[i].snapX,
      top[i].snapY,
      top[i].headingRad
    );
    if (v.valid) {
      return buildResult(top[i], v);
    }
  }

  return buildResult(top[0], firstValidity);
}

/**
 * Finds a clean, validated mid-segment stop point on a given road edge (guaranteed away from
 * intersections, road crossings, and sharp turns). Used by starter line generation.
 */
export function findValidMidSegmentStopPoint(
  graph: RoadGraph,
  edgeId: string,
  preferredFrac = 0.5
): RoadProjectionResult | null {
  const edge = graph.edges[edgeId];
  if (!edge || edge.points.length < 2 || edge.lengthMeters < 26) return null;

  const fracs = [preferredFrac, 0.5, 0.42, 0.58, 0.35, 0.65];
  for (const frac of fracs) {
    const dist = edge.lengthMeters * frac;
    const pose = samplePolyline(edge.points, dist);
    let headingRad = pose.angle;
    if (edge.oneWay === 'reverse') {
      headingRad = Math.atan2(-Math.sin(pose.angle), -Math.cos(pose.angle));
    }
    const validity = evaluateStopSpotValidity(graph, edge, dist, pose.x, pose.y, headingRad);
    if (!validity.valid) continue;

    const curbDist = Math.max(2.6, Math.min(5.2, edge.widthMeters * 0.52 + 1.1));
    const rx = -Math.sin(headingRad);
    const ry = Math.cos(headingRad);
    return {
      edgeId: edge.id,
      snapX: pose.x,
      snapY: pose.y,
      distAlongEdge: dist,
      distToCursor: 0,
      curbX: pose.x + rx * curbDist,
      curbY: pose.y + ry * curbDist,
      headingRad,
      oppositeCurbX: pose.x - rx * curbDist,
      oppositeCurbY: pose.y - ry * curbDist,
      oppositeHeadingRad: Math.atan2(-Math.sin(headingRad), -Math.cos(headingRad)),
      roadWidthMeters: edge.widthMeters,
      isOneWay: edge.oneWay !== 'both',
      hasTramTrack: Boolean(edge.tramTrack || edge.roadClass === 'tram'),
      streetName:
        edge.name ?? graph.nodes[edge.from]?.streetName ?? graph.nodes[edge.to]?.streetName,
      isValidStopSpot: true,
    };
  }
  return null;
}

/**
 * Splits an existing RoadEdge cleanly at `distAlongEdge` (inserting a new topological RoadNode
 * and two sub-edges preserving all street attributes, one-way rules, and tram tracks).
 * Returns the resulting RoadNode ID (reusing an endpoint if within 6m).
 */
export function splitRoadEdgeAtPoint(
  graph: RoadGraph,
  edgeId: string,
  snapX: number,
  snapY: number,
  distAlongEdge: number
): string | null {
  const edge = graph.edges[edgeId];
  if (!edge) return null;

  if (distAlongEdge < 6) return edge.from;
  if (edge.lengthMeters - distAlongEdge < 6) return edge.to;

  // Split polyline into [from -> snap] and [snap -> to]
  const ptsA: Vec2[] = [];
  const ptsB: Vec2[] = [];
  let accum = 0;
  let splitDone = false;
  const splitPt: Vec2 = { x: snapX, y: snapY };

  for (let i = 0; i < edge.points.length - 1; i++) {
    const a = edge.points[i];
    const b = edge.points[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);

    if (!splitDone) {
      ptsA.push(a);
      if (accum + segLen >= distAlongEdge || i === edge.points.length - 2) {
        if (Math.hypot(splitPt.x - a.x, splitPt.y - a.y) > 0.2) {
          ptsA.push(splitPt);
        }
        ptsB.push(splitPt);
        if (Math.hypot(b.x - splitPt.x, b.y - splitPt.y) > 0.2) {
          ptsB.push(b);
        }
        splitDone = true;
      }
      accum += segLen;
    } else {
      ptsB.push(b);
    }
  }

  if (ptsA.length < 2) ptsA.push(splitPt);
  if (ptsB.length < 2) ptsB.push(edge.points[edge.points.length - 1]);

  let lenA = 0;
  for (let i = 0; i < ptsA.length - 1; i++) lenA += dist2D(ptsA[i], ptsA[i + 1]);
  let lenB = 0;
  for (let i = 0; i < ptsB.length - 1; i++) lenB += dist2D(ptsB[i], ptsB[i + 1]);

  let newNodeId = `n_mid_${Math.round(snapX * 2)}_${Math.round(snapY * 2)}`;
  if (graph.nodes[newNodeId]) {
    let suffix = 1;
    while (graph.nodes[`${newNodeId}_${suffix}`]) suffix++;
    newNodeId = `${newNodeId}_${suffix}`;
  }

  graph.nodes[newNodeId] = {
    id: newNodeId,
    x: snapX,
    y: snapY,
    degree: 2,
    maxRoadWidth: edge.widthMeters,
    maxLayer: edge.layer,
    streetName: edge.name ?? graph.nodes[edge.from]?.streetName,
    isStopCandidate: true,
  };
  graph.adjacency[newNodeId] = [];

  // Remove old edge from graph and endpoint adjacency lists
  delete graph.edges[edgeId];
  if (graph.adjacency[edge.from]) {
    graph.adjacency[edge.from] = graph.adjacency[edge.from].filter((id) => id !== edgeId);
  }
  if (graph.adjacency[edge.to]) {
    graph.adjacency[edge.to] = graph.adjacency[edge.to].filter((id) => id !== edgeId);
  }

  const edgeIdA = `${edgeId}_a`;
  const edgeIdB = `${edgeId}_b`;

  graph.edges[edgeIdA] = {
    ...edge,
    id: edgeIdA,
    from: edge.from,
    to: newNodeId,
    lengthMeters: Math.max(1, lenA),
    points: ptsA,
  };
  graph.edges[edgeIdB] = {
    ...edge,
    id: edgeIdB,
    from: newNodeId,
    to: edge.to,
    lengthMeters: Math.max(1, lenB),
    points: ptsB,
  };

  graph.adjacency[edge.from]?.push(edgeIdA);
  graph.adjacency[newNodeId].push(edgeIdA, edgeIdB);
  graph.adjacency[edge.to]?.push(edgeIdB);
  bumpRoadGraphVersion(graph);

  return newNodeId;
}

function runRoadAStar(
  graph: RoadGraph,
  startNodeId: string,
  goalNodeId: string,
  options: RoadPathOptions | undefined,
  respectOneway: boolean,
  strictDepartureHeading: boolean
): RoadPathResult {
  const start = graph.nodes[startNodeId];
  const goal = graph.nodes[goalNodeId];
  if (!start || !goal) {
    return { found: false, edgeIds: [], polyline: [], lengthMeters: 0, travelTimeSec: 0 };
  }

  const penalizedEdgeIds = options?.penalizedEdgeIds;
  const startHeading = options?.startHeadingRad;
  const endHeading = options?.endHeadingRad;
  const preferTram = Boolean(options?.preferTramTracks);
  const startDeg = (graph.adjacency[startNodeId] ?? []).length;

  const maxMps = 65 / 3.6;
  const h = (nid: string) => {
    const n = graph.nodes[nid];
    return Math.hypot(goal.x - n.x, goal.y - n.y) / maxMps;
  };

  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const cameFrom = new Map<string, { prev: string; edgeId: string }>();
  const closed = new Set<string>();
  const open = new MinHeap();
  open.push({ id: startNodeId, f: h(startNodeId) });

  while (open.size > 0) {
    const curr = open.pop()!;
    if (closed.has(curr.id)) continue;
    if (curr.id === goalNodeId) {
      const steps: Array<{ edgeId: string; fromNode: string }> = [];
      let cursor = goalNodeId;
      while (cursor !== startNodeId) {
        const s = cameFrom.get(cursor);
        if (!s) break;
        steps.push({ edgeId: s.edgeId, fromNode: s.prev });
        cursor = s.prev;
      }
      steps.reverse();

      const edgeIds: string[] = [];
      const polyline: Vec2[] = [];
      let lengthMeters = 0;
      let travelTimeSec = 0;

      for (const s of steps) {
        const e = graph.edges[s.edgeId];
        edgeIds.push(s.edgeId);
        lengthMeters += e.lengthMeters;
        travelTimeSec += e.lengthMeters / Math.max(3, e.speedKmh / 3.6);
        const pts = e.from === s.fromNode ? e.points : [...e.points].reverse();
        for (let i = 0; i < pts.length; i++) {
          if (polyline.length > 0 && i === 0) continue;
          polyline.push(pts[i]);
        }
      }

      return {
        found: true,
        usedUndirectedFallback: !respectOneway,
        edgeIds,
        polyline,
        lengthMeters,
        travelTimeSec,
      };
    }

    closed.add(curr.id);
    const currG = gScore.get(curr.id) ?? Infinity;
    const incomingStep = cameFrom.get(curr.id);
    const incomingAngle = incomingStep
      ? getEdgeArriveAngle(graph.edges[incomingStep.edgeId], incomingStep.prev)
      : undefined;

    for (const eid of graph.adjacency[curr.id] ?? []) {
      const e = graph.edges[eid];
      const forward = e.from === curr.id;
      if (respectOneway) {
        if (e.oneWay === 'forward' && !forward) continue;
        if (e.oneWay === 'reverse' && forward) continue;
      }

      const exitAngle = getEdgeExitAngle(e, curr.id);
      let turnPenaltySec = 0;

      // Prevent instant 180-degree U-turn directly out of a roadside stop unless dead-end
      if (curr.id === startNodeId && startHeading !== undefined && startDeg >= 2) {
        const cosDep = angleCosDiff(exitAngle, startHeading);
        if (cosDep < -0.35) {
          if (strictDepartureHeading) continue;
          turnPenaltySec += 24;
        }
      }

      // Discourage sharp mid-route hairpin reversals when a clean turn exists
      if (incomingAngle !== undefined) {
        const cosTurn = angleCosDiff(exitAngle, incomingAngle);
        if (cosTurn < -0.75) {
          turnPenaltySec += 14;
        } else if (cosTurn < 0.25) {
          turnPenaltySec += 1.5;
        }
      }

      const next = forward ? e.to : e.from;
      if (closed.has(next)) continue;

      // Gentle preference for approaching the goal stop along its roadside lane direction
      if (next === goalNodeId && endHeading !== undefined) {
        const arriveAngle = getEdgeArriveAngle(e, curr.id);
        const cosArr = angleCosDiff(arriveAngle, endHeading);
        if (cosArr < -0.35) {
          turnPenaltySec += strictDepartureHeading ? 18 : 6;
        }
      }

      let penalty = penalizedEdgeIds?.has(eid) ? 2.8 : 1.0;
      if (preferTram) {
        penalty *= e.tramTrack || e.roadClass === 'tram' ? 0.65 : 1.15;
      }
      const mps = Math.max(3, e.speedKmh / 3.6);
      const tentG = currG + (e.lengthMeters / mps) * penalty + turnPenaltySec;
      if (tentG < (gScore.get(next) ?? Infinity)) {
        cameFrom.set(next, { prev: curr.id, edgeId: eid });
        gScore.set(next, tentG);
        open.push({ id: next, f: tentG + h(next) });
      }
    }
  }

  return { found: false, edgeIds: [], polyline: [], lengthMeters: 0, travelTimeSec: 0 };
}

export function findShortestRoadPath(
  graph: RoadGraph,
  startNodeId: string,
  goalNodeId: string,
  penalizedOrOptions?: Set<string> | RoadPathOptions
): RoadPathResult {
  if (startNodeId === goalNodeId) {
    const n = graph.nodes[startNodeId];
    return {
      found: Boolean(n),
      usedUndirectedFallback: false,
      edgeIds: [],
      polyline: n ? [{ x: n.x, y: n.y }] : [],
      lengthMeters: 0,
      travelTimeSec: 0,
    };
  }
  const options: RoadPathOptions | undefined =
    penalizedOrOptions instanceof Set
      ? { penalizedEdgeIds: penalizedOrOptions }
      : penalizedOrOptions;

  // 1. Try realistic lane-forward + one-way legal path (no instant 180° U-turn at stop)
  if (options?.startHeadingRad !== undefined) {
    const laneLegal = runRoadAStar(graph, startNodeId, goalNodeId, options, true, true);
    if (laneLegal.found) return laneLegal;
  }

  // 2. Fall back to standard one-way legal path (e.g. if stop sits on a cul-de-sac)
  const directed = runRoadAStar(graph, startNodeId, goalNodeId, options, true, false);
  if (directed.found) return directed;

  // 3. Final fallback ignoring one-way if city tile border isolates a one-way pocket
  return runRoadAStar(graph, startNodeId, goalNodeId, options, false, false);
}

/**
 * Computes and caches the symmetric shortest undirected road distance (meters) between two road nodes
 * ignoring one-way restrictions and departure/arrival headings. Automatically invalidates whenever
 * the road graph mutates (e.g. edge splits when building stops) or a new stitched graph is created.
 */
export function getShortestUndirectedRoadDistanceMeters(
  graph: RoadGraph,
  fromNodeId: string,
  toNodeId: string
): number | null {
  if (fromNodeId === toNodeId) return 0;
  if (!graph.nodes[fromNodeId] || !graph.nodes[toNodeId]) return null;

  const version = roadGraphVersions.get(graph) ?? 0;
  let distMap = shortestRoadDistanceCache.get(graph);
  if (!distMap || shortestRoadDistanceVersions.get(graph) !== version) {
    distMap = new Map<string, number>();
    shortestRoadDistanceCache.set(graph, distMap);
    shortestRoadDistanceVersions.set(graph, version);
  }

  const [a, b] = fromNodeId < toNodeId ? [fromNodeId, toNodeId] : [toNodeId, fromNodeId];
  const key = `${a}|${b}`;
  const cached = distMap.get(key);
  if (cached !== undefined) {
    return cached < 0 ? null : cached;
  }

  const res = runRoadAStar(graph, a, b, undefined, false, false);
  const dist = res.found ? res.lengthMeters : -1;
  distMap.set(key, dist);
  return dist < 0 ? null : dist;
}

/**
 * Diagnostic path comparison for the interactive Road Graph Debugger:
 * compares directed (one-way legal) vs undirected (ignoring one-way) shortest paths.
 */
export function debugCompareRoadPaths(
  graph: RoadGraph,
  startNodeId: string,
  goalNodeId: string
): DebugPathComparison {
  const directed = runRoadAStar(graph, startNodeId, goalNodeId, undefined, true, false);
  const undirected = runRoadAStar(graph, startNodeId, goalNodeId, undefined, false, false);
  const effective = directed.found ? directed : undirected;
  const onewayDetourMeters =
    directed.found && undirected.found
      ? Math.max(0, Math.round(directed.lengthMeters - undirected.lengthMeters))
      : 0;

  return {
    startNodeId,
    goalNodeId,
    directed,
    undirected,
    effective,
    onewayDetourMeters,
  };
}

export function samplePolyline(
  polyline: Vec2[],
  distance: number
): { x: number; y: number; angle: number } {
  if (polyline.length === 0) return { x: 0, y: 0, angle: 0 };
  if (polyline.length === 1) return { x: polyline[0].x, y: polyline[0].y, angle: 0 };

  let remaining = Math.max(0, distance);
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 0.001) continue;
    if (remaining <= segLen || i === polyline.length - 2) {
      const t = Math.min(1, Math.max(0, remaining / segLen));
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    remaining -= segLen;
  }

  const last = polyline[polyline.length - 1];
  const prev = polyline[polyline.length - 2];
  return {
    x: last.x,
    y: last.y,
    angle: Math.atan2(last.y - prev.y, last.x - prev.x),
  };
}

function samplePolylineExtrapolated(
  polyline: Vec2[],
  distance: number,
  totalLength: number
): { x: number; y: number; angle: number } {
  if (distance < 0) {
    const start = samplePolyline(polyline, 0);
    return {
      x: start.x + Math.cos(start.angle) * distance,
      y: start.y + Math.sin(start.angle) * distance,
      angle: start.angle,
    };
  }
  if (distance > totalLength) {
    const end = samplePolyline(polyline, totalLength);
    const over = distance - totalLength;
    return {
      x: end.x + Math.cos(end.angle) * over,
      y: end.y + Math.sin(end.angle) * over,
      angle: end.angle,
    };
  }
  return samplePolyline(polyline, distance);
}

/**
 * Computes a realistic two-axle (front + rear axle) chassis pose along a polyline.
 * Naturally sweeps a smooth fillet arc around 90-degree intersections and prevents instant heading snaps.
 */
export function samplePolylineChassisPose(
  polyline: Vec2[],
  distance: number,
  wheelbaseMeters = 7.2
): { x: number; y: number; angle: number } {
  if (polyline.length <= 2) return samplePolyline(polyline, distance);

  let totalLength = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    totalLength += Math.hypot(polyline[i + 1].x - polyline[i].x, polyline[i + 1].y - polyline[i].y);
  }
  if (totalLength < 2.0) return samplePolyline(polyline, distance);

  const halfWb = Math.min(Math.max(1.8, wheelbaseMeters * 0.5), totalLength * 0.42);
  const rear = samplePolylineExtrapolated(polyline, distance - halfWb, totalLength);
  const front = samplePolylineExtrapolated(polyline, distance + halfWb, totalLength);
  const dx = front.x - rear.x;
  const dy = front.y - rear.y;
  if (Math.hypot(dx, dy) < 0.25) {
    return samplePolyline(polyline, distance);
  }

  return {
    x: (front.x + rear.x) * 0.5,
    y: (front.y + rear.y) * 0.5,
    angle: Math.atan2(dy, dx),
  };
}

function absAngleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

/**
 * Inspects upcoming polyline geometry within `lookaheadMeters` (plus immediate corner apex)
 * and returns the sharpest turn angle (radians) and distance to it for curvature-dependent braking.
 */
export function sampleUpcomingTurnSeverity(
  polyline: Vec2[],
  distance: number,
  lookaheadMeters = 32
): { maxTurnRad: number; distToTurnMeters: number } {
  if (polyline.length < 3) {
    return { maxTurnRad: 0, distToTurnMeters: lookaheadMeters };
  }

  let maxTurnRad = 0;
  let distToTurnMeters = lookaheadMeters;

  // 1. Check sharp individual vertices in [distance - 5, distance + lookaheadMeters]
  let accDist = 0;
  let prevAngle: number | null = null;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 0.25) continue;
    const segAngle = Math.atan2(b.y - a.y, b.x - a.x);

    if (prevAngle !== null) {
      const distAhead = accDist - distance;
      if (distAhead >= -5 && distAhead <= lookaheadMeters) {
        const turn = absAngleDiff(segAngle, prevAngle);
        if (turn > maxTurnRad + 0.05 || (turn > maxTurnRad - 0.05 && distAhead < distToTurnMeters)) {
          maxTurnRad = Math.max(maxTurnRad, turn);
          distToTurnMeters = Math.max(0, Math.min(distToTurnMeters, distAhead));
        }
      }
    }

    prevAngle = segAngle;
    accDist += segLen;
    if (accDist > distance + lookaheadMeters + 12) break;
  }

  // 2. Also detect smooth multi-vertex OSM curves (e.g., 3x30° curve = 90° turn over 18m)
  const basePose = samplePolyline(polyline, Math.max(0, distance - 2));
  const probes = [8, 16, 24, Math.min(lookaheadMeters, 34)];
  for (const probeDist of probes) {
    if (probeDist > lookaheadMeters) break;
    const aheadDist = distance + probeDist;
    if (aheadDist > accDist) break;
    const aheadPose = samplePolyline(polyline, aheadDist);
    const bend = absAngleDiff(aheadPose.angle, basePose.angle);
    if (bend > maxTurnRad) {
      maxTurnRad = bend;
      distToTurnMeters = Math.max(0, probeDist * 0.55);
    }
  }

  return { maxTurnRad, distToTurnMeters };
}

export interface CornerApexInfo {
  /** Signed turn angle in radians (+ = right turn in world XZ, - = left turn). */
  signedTurnRad: number;
  /** Unsigned turn magnitude in radians [0..PI]. */
  absTurnRad: number;
  /** Signed distance from current `distance` to corner apex (positive = ahead, negative = just passed). */
  distToApexMeters: number;
  /** World X/Y coordinates of the corner apex vertex. */
  apexX: number;
  apexY: number;
}

function signedAngleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Finds the sharpest nearby corner apex in `[distance - lookbehindMeters, distance + lookaheadMeters]`
 * with its signed turn direction and world coordinates. Used for articulated wide-swing cornering
 * and intersection conflict-zone reservations.
 */
export function sampleCornerSwingAndApex(
  polyline: Vec2[],
  distance: number,
  lookaheadMeters = 18,
  lookbehindMeters = 12
): CornerApexInfo | null {
  if (polyline.length < 3) return null;

  let bestAbsTurn = 0.42; // Ignore gentle road curves (< ~24°)
  let best: CornerApexInfo | null = null;

  let accDist = 0;
  let prevAngle: number | null = null;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 0.25) continue;
    const segAngle = Math.atan2(b.y - a.y, b.x - a.x);

    if (prevAngle !== null) {
      const distToApex = accDist - distance;
      if (distToApex >= -lookbehindMeters && distToApex <= lookaheadMeters) {
        const signed = signedAngleDiff(segAngle, prevAngle);
        const abs = Math.abs(signed);
        if (abs > bestAbsTurn) {
          bestAbsTurn = abs;
          best = {
            signedTurnRad: signed,
            absTurnRad: abs,
            distToApexMeters: distToApex,
            apexX: a.x,
            apexY: a.y,
          };
        }
      }
    }

    prevAngle = segAngle;
    accDist += segLen;
    if (accDist > distance + lookaheadMeters + 16) break;
  }

  // Also catch smooth multi-vertex OSM curves (e.g. 2-3x 30° vertices forming a 90° junction)
  if (!best) {
    const backDist = Math.max(0, distance - 6);
    const fwdDist = Math.min(accDist, distance + 12);
    if (fwdDist - backDist >= 10) {
      const pBack = samplePolyline(polyline, backDist);
      const pFwd = samplePolyline(polyline, fwdDist);
      const signed = signedAngleDiff(pFwd.angle, pBack.angle);
      const abs = Math.abs(signed);
      if (abs >= 0.58) {
        const midPose = samplePolyline(polyline, (backDist + fwdDist) * 0.5);
        best = {
          signedTurnRad: signed,
          absTurnRad: abs,
          distToApexMeters: (backDist + fwdDist) * 0.5 - distance,
          apexX: midPose.x,
          apexY: midPose.y,
        };
      }
    }
  }

  return best;
}


