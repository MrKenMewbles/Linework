import * as THREE from 'three';
import type { DebugPathComparison, RoadGraph, Vec2 } from '../../core';
import { buildContinuousTransitRibbonGeometry } from './buildRoads';

export interface DebugGroupHandle {
  group: THREE.Group;
  dispose: () => void;
}

function createLetterPinSprite(letter: string, bgHex: string, borderHex: string): {
  sprite: THREE.Sprite;
  dispose: () => void;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  ctx.beginPath();
  ctx.arc(64, 64, 50, 0, Math.PI * 2);
  ctx.fillStyle = bgHex;
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = borderHex;
  ctx.stroke();

  ctx.font = '900 62px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(letter, 64, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(16, 16, 1);
  sprite.renderOrder = 35;

  return {
    sprite,
    dispose: () => {
      tex.dispose();
      mat.dispose();
    },
  };
}

function buildRouteChevrons(
  points: Vec2[],
  y: number,
  spacing = 32
): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const idx: number[] = [];
  let accum = 0;
  let nextMark = 14;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const ux = dx / len;
    const uz = dz / len;
    const px = -uz;
    const pz = ux;

    while (accum + len >= nextMark) {
      const t = (nextMark - accum) / len;
      const cx = a.x + dx * t;
      const cz = a.y + dz * t;
      const base = pos.length / 3;
      pos.push(
        cx + ux * 2.6, y, cz + uz * 2.6,
        cx - ux * 1.4 + px * 1.9, y, cz - uz * 1.4 + pz * 1.9,
        cx - ux * 1.4 - px * 1.9, y, cz - uz * 1.4 - pz * 1.9
      );
      idx.push(base, base + 2, base + 1);
      nextMark += spacing;
    }
    accum += len;
  }

  if (pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return geo;
}

/**
 * Renders the topological RoadGraph above streets for live debugging with clear visual
 * separation between road types (muted two-way, amber one-way, violet tram tracks)
 * so overlapping intersections remain crisp and the elevated A->B test path pops unmistakably.
 */
export function buildRoadGraphDebugGroup(graph: RoadGraph): DebugGroupHandle {
  const group = new THREE.Group();
  group.name = 'road_graph_debug';
  const disposables: Array<() => void> = [];

  const twoWayPos: number[] = [];
  const oneWayPos: number[] = [];
  const tramPos: number[] = [];
  const arrowPos: number[] = [];
  const arrowIdx: number[] = [];

  const Y_TWO = 1.15;
  const Y_ONE = 1.32;
  const Y_TRAM = 1.48;

  for (const edge of Object.values(graph.edges)) {
    const pts = edge.points;
    if (pts.length < 2) continue;
    const isTram = Boolean(edge.tramTrack || edge.roadClass === 'tram');
    const isOneWay = edge.oneWay !== 'both';

    // Give slight lateral offsets when road types share corridors so they never fully overlap
    const latOffset = isTram ? 1.1 : isOneWay ? -0.65 : 0;

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * latOffset;
      const ny = (dx / len) * latOffset;

      if (isTram) {
        tramPos.push(a.x + nx, Y_TRAM, a.y + ny, b.x + nx, Y_TRAM, b.y + ny);
      } else if (isOneWay) {
        oneWayPos.push(a.x + nx, Y_ONE, a.y + ny, b.x + nx, Y_ONE, b.y + ny);
      } else {
        twoWayPos.push(a.x, Y_TWO, a.y, b.x, Y_TWO, b.y);
      }
    }

    if (isOneWay && !isTram) {
      const ordered = edge.oneWay === 'reverse' ? [...pts].reverse() : pts;
      const midIdx = Math.floor((ordered.length - 1) / 2);
      const a = ordered[midIdx];
      const b = ordered[midIdx + 1];
      const dx = b.x - a.x;
      const dz = b.y - a.y;
      const len = Math.hypot(dx, dz);
      if (len > 0.5) {
        const ux = dx / len;
        const uz = dz / len;
        const px = -uz;
        const pz = ux;
        const cx = (a.x + b.x) * 0.5 + px * latOffset;
        const cz = (a.y + b.y) * 0.5 + pz * latOffset;
        const base = arrowPos.length / 3;
        arrowPos.push(
          cx + ux * 2.8, Y_ONE + 0.08, cz + uz * 2.8,
          cx - ux * 1.2 + px * 1.65, Y_ONE + 0.08, cz - uz * 1.2 + pz * 1.65,
          cx - ux * 1.2 - px * 1.65, Y_ONE + 0.08, cz - uz * 1.2 - pz * 1.65
        );
        arrowIdx.push(base, base + 2, base + 1);
      }
    }
  }

  if (twoWayPos.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(twoWayPos, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x10b981,
      transparent: true,
      opacity: 0.45,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.renderOrder = 15;
    group.add(lines);
    disposables.push(() => {
      geo.dispose();
      mat.dispose();
    });
  }

  if (oneWayPos.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(oneWayPos, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.65,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.renderOrder = 16;
    group.add(lines);
    disposables.push(() => {
      geo.dispose();
      mat.dispose();
    });
  }

  if (tramPos.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(tramPos, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xc084fc,
      transparent: true,
      opacity: 0.78,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.renderOrder = 17;
    group.add(lines);
    disposables.push(() => {
      geo.dispose();
      mat.dispose();
    });
  }

  if (arrowPos.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arrowPos, 3));
    geo.setIndex(arrowIdx);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 18;
    group.add(mesh);
    disposables.push(() => {
      geo.dispose();
      mat.dispose();
    });
  }

  const nodes = Object.values(graph.nodes);
  if (nodes.length > 0) {
    const dotGeo = new THREE.CircleGeometry(1.5, 10);
    dotGeo.rotateX(-Math.PI / 2);
    const dotMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.72, depthWrite: false });
    const inst = new THREE.InstancedMesh(dotGeo, dotMat, nodes.length);
    const dummy = new THREE.Object3D();

    const colDead = new THREE.Color(0xf43f5e);
    const colJunc = new THREE.Color(0x38bdf8);
    const colMid = new THREE.Color(0x64748b);

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const deg = graph.adjacency[n.id]?.length ?? n.degree;
      dummy.position.set(n.x, 1.56, n.y);
      dummy.scale.setScalar(deg === 1 ? 1.45 : deg >= 3 ? 1.05 : 0.55);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, deg === 1 ? colDead : deg >= 3 ? colJunc : colMid);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.renderOrder = 19;
    group.add(inst);
    disposables.push(() => {
      dotGeo.dispose();
      dotMat.dispose();
    });
  }

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}

/**
 * Renders the interactive A -> B diagnostic path probe HIGH ABOVE the background road-type overlay
 * with dark contrast halo casing, bright electric cyan directed ribbon + directional chevrons,
 * offset magenta undirected comparison ribbon, and lettered A/B floating beacon pins.
 */
export function buildDebugPathProbeGroup(
  graph: RoadGraph,
  startNodeId: string | null,
  comparison: DebugPathComparison | null
): DebugGroupHandle {
  const group = new THREE.Group();
  group.name = 'debug_path_probe';
  const disposables: Array<() => void> = [];

  const addPin = (nodeId: string, letter: string, colorHex: number, cssBg: string, cssBorder: string) => {
    const n = graph.nodes[nodeId];
    if (!n) return;
    const poleGeo = new THREE.CylinderGeometry(1.1, 0.5, 22, 10);
    const poleMat = new THREE.MeshBasicMaterial({ color: colorHex });
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(n.x, 12, n.y);
    pole.renderOrder = 30;
    group.add(pole);

    const ringGeo = new THREE.RingGeometry(4.5, 7.2, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(n.x, 3.4, n.y);
    ring.renderOrder = 30;
    group.add(ring);

    const badge = createLetterPinSprite(letter, cssBg, cssBorder);
    badge.sprite.position.set(n.x, 28, n.y);
    group.add(badge.sprite);

    disposables.push(() => {
      poleGeo.dispose();
      poleMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      badge.dispose();
    });
  };

  if (startNodeId) {
    addPin(startNodeId, 'A', 0x22c55e, '#15803d', '#86efac');
  }

  if (comparison) {
    addPin(comparison.goalNodeId, 'B', 0xf43f5e, '#be123c', '#fda4af');

    // Undirected comparison path (offset clearly to the side in glowing magenta)
    if (comparison.undirected.found && comparison.undirected.polyline.length >= 2) {
      const haloGeo = buildContinuousTransitRibbonGeometry(
        comparison.undirected.polyline,
        3.4,
        2.5,
        2.7,
        4.2
      );
      if (haloGeo) {
        const haloMat = new THREE.MeshBasicMaterial({
          color: 0x090d16,
          transparent: true,
          opacity: 0.85,
        });
        const haloMesh = new THREE.Mesh(haloGeo, haloMat);
        haloMesh.renderOrder = 25;
        group.add(haloMesh);
        disposables.push(() => {
          haloGeo.dispose();
          haloMat.dispose();
        });
      }

      const geo = buildContinuousTransitRibbonGeometry(
        comparison.undirected.polyline,
        2.2,
        2.7,
        3.05,
        4.2
      );
      if (geo) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0xf472b6,
          transparent: true,
          opacity: 0.88,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.renderOrder = 26;
        group.add(mesh);
        disposables.push(() => {
          geo.dispose();
          mat.dispose();
        });
      }
    }

    // Primary A -> B directed route: thick high-contrast dark halo + vivid glowing electric cyan + white chevrons!
    if (comparison.effective.found && comparison.effective.polyline.length >= 2) {
      const haloGeo = buildContinuousTransitRibbonGeometry(
        comparison.effective.polyline,
        5.8,
        3.15,
        3.45,
        0
      );
      if (haloGeo) {
        const haloMat = new THREE.MeshBasicMaterial({
          color: 0x060b14,
          transparent: true,
          opacity: 0.92,
        });
        const haloMesh = new THREE.Mesh(haloGeo, haloMat);
        haloMesh.renderOrder = 27;
        group.add(haloMesh);
        disposables.push(() => {
          haloGeo.dispose();
          haloMat.dispose();
        });
      }

      const mainGeo = buildContinuousTransitRibbonGeometry(
        comparison.effective.polyline,
        3.6,
        3.45,
        4.05,
        0
      );
      if (mainGeo) {
        const mainMat = new THREE.MeshBasicMaterial({
          color: comparison.directed.found ? 0x00f0ff : 0xfb7185,
        });
        const mainMesh = new THREE.Mesh(mainGeo, mainMat);
        mainMesh.renderOrder = 28;
        group.add(mainMesh);
        disposables.push(() => {
          mainGeo.dispose();
          mainMat.dispose();
        });
      }

      const chevGeo = buildRouteChevrons(comparison.effective.polyline, 4.18, 30);
      if (chevGeo) {
        const chevMat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const chevMesh = new THREE.Mesh(chevGeo, chevMat);
        chevMesh.renderOrder = 29;
        group.add(chevMesh);
        disposables.push(() => {
          chevGeo.dispose();
          chevMat.dispose();
        });
      }
    }
  }

  return {
    group,
    dispose: () => {
      for (const d of disposables) d();
    },
  };
}
