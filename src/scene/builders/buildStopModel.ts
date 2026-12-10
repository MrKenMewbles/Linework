import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { StopHudInfo } from '../../core/state';
import type { SceneMaterialLibrary } from '../materials';
import {
  freezeStaticSubtree,
  refreshFrozenSubtree,
  refreshObjectMatrix,
} from '../sceneUtils';

interface StopShelterPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
}

interface StopKindTemplate {
  parts: StopShelterPart[];
  ringGeo: THREE.BufferGeometry;
}

/**
 * Shared geometry & material pool for bus and tram stops.
 * Eliminates duplicate geometries & materials across dozens of roadside stations.
 */
export interface StopGeometryPool {
  bus: StopKindTemplate;
  tram: StopKindTemplate;
  hitGeo: THREE.CylinderGeometry;
  hitMat: THREE.MeshBasicMaterial;
  dispose: () => void;
}

function normalizeStopPartGeo(
  src: THREE.BufferGeometry,
  matrix: THREE.Matrix4
): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone();
  g.applyMatrix4(matrix);
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const posAttr = g.getAttribute('position');
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count * 2), 2));
  }
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }
  return g;
}

function bakeStopKindTemplate(
  isTram: boolean,
  materials: SceneMaterialLibrary,
  ownedMaterials: THREE.Material[]
): StopKindTemplate {
  const accentHex = isTram ? 0xf59e0b : 0x38bdf8;
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.52,
    roughness: 0.35,
    metalness: 0.25,
  });
  const platformMat = new THREE.MeshStandardMaterial({
    color: isTram ? 0x2b2620 : 0x1e2b40,
    roughness: 0.84,
    metalness: 0.12,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: isTram ? 0xfde68a : 0x7dd3fc,
    transparent: true,
    opacity: 0.36,
    roughness: 0.15,
    metalness: 0.5,
  });
  const canopyMat = new THREE.MeshStandardMaterial({
    color: isTram ? 0x453017 : 0x2a3f5f,
    roughness: 0.28,
    metalness: 0.55,
  });
  const arrowMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.82,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  ownedMaterials.push(accentMat, platformMat, glassMat, canopyMat, arrowMat);

  const tempFrame = new THREE.Group();
  const tempGeos: THREE.BufferGeometry[] = [];

  // 1. Curbside platform
  const platformLen = isTram ? 19.5 : 14.5;
  const platformH = isTram ? 0.82 : 0.52;
  const platformGeo = new THREE.BoxGeometry(platformLen, platformH, isTram ? 5.2 : 4.6);
  tempGeos.push(platformGeo);
  const platform = new THREE.Mesh(platformGeo, platformMat);
  platform.position.set(0, platformH * 0.5 + 0.08, 0.85);
  platform.receiveShadow = true;
  platform.castShadow = true;
  tempFrame.add(platform);

  // Bright curb tactile safety stripe facing the lane (-Z edge)
  const curbGeo = new THREE.BoxGeometry(platformLen + 0.1, 0.16, 0.52);
  tempGeos.push(curbGeo);
  const curb = new THREE.Mesh(curbGeo, accentMat);
  curb.position.set(0, platformH + 0.12, isTram ? -1.55 : -1.35);
  tempFrame.add(curb);

  // 2. Shelter rear posts + transparent glass panel
  const postGeo = new THREE.CylinderGeometry(0.24, 0.24, 4.7, 8);
  tempGeos.push(postGeo);
  const postSpan = isTram ? 5.6 : 4.2;
  for (const px of [-postSpan, postSpan]) {
    const post = new THREE.Mesh(postGeo, materials.busTrim);
    post.position.set(px, platformH + 2.3, 2.45);
    post.castShadow = true;
    tempFrame.add(post);
  }

  const glassGeo = new THREE.BoxGeometry(postSpan * 1.95, 3.3, 0.18);
  tempGeos.push(glassGeo);
  const backGlass = new THREE.Mesh(glassGeo, glassMat);
  backGlass.position.set(0, platformH + 2.15, 2.45);
  tempFrame.add(backGlass);

  // 3. Cantilevered canopy
  const canopyGeo = new THREE.BoxGeometry(isTram ? 13.8 : 10.4, 0.38, isTram ? 4.0 : 3.6);
  tempGeos.push(canopyGeo);
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(0, platformH + 4.6, 1.0);
  canopy.rotation.x = -0.06;
  canopy.castShadow = true;
  tempFrame.add(canopy);

  // Tram-specific overhead catenary steel mast + cross-arm spanning over the track
  if (isTram) {
    const mastGeo = new THREE.CylinderGeometry(0.28, 0.34, 12.6, 8);
    const armGeo = new THREE.BoxGeometry(0.28, 0.28, 6.2);
    tempGeos.push(mastGeo, armGeo);

    const mast = new THREE.Mesh(mastGeo, materials.busRim);
    mast.position.set(-7.6, 6.3, 2.2);
    mast.castShadow = true;
    tempFrame.add(mast);

    const arm = new THREE.Mesh(armGeo, materials.busRim);
    arm.position.set(-7.6, 12.1, -0.7);
    tempFrame.add(arm);
  }

  // 4. Illuminated departure totem at front (+X) end
  const totemGeo = isTram
    ? new THREE.BoxGeometry(1.15, 8.6, 1.15)
    : new THREE.CylinderGeometry(0.62, 0.72, 8.2, 10);
  tempGeos.push(totemGeo);
  const totem = new THREE.Mesh(totemGeo, accentMat);
  totem.position.set(isTram ? 8.2 : 6.2, 4.4, 0.2);
  totem.castShadow = true;
  tempFrame.add(totem);

  // 5. Directional forward arrow beside the curb pointing along +X
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(4.2, 0);
  arrowShape.lineTo(1.2, 1.45);
  arrowShape.lineTo(1.2, 0.52);
  arrowShape.lineTo(-2.6, 0.52);
  arrowShape.lineTo(-2.6, -0.52);
  arrowShape.lineTo(1.2, -0.52);
  arrowShape.lineTo(1.2, -1.45);
  arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape);
  arrowGeo.rotateX(-Math.PI / 2);
  tempGeos.push(arrowGeo);
  const dirArrow = new THREE.Mesh(arrowGeo, arrowMat);
  dirArrow.position.set(0, 0.68, isTram ? -2.9 : -2.6);
  dirArrow.renderOrder = 16;
  tempFrame.add(dirArrow);

  tempFrame.updateMatrixWorld(true);

  const buckets = new Map<
    string,
    {
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      renderOrder: number;
      geos: THREE.BufferGeometry[];
    }
  >();

  tempFrame.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material as THREE.Material;
    const key = `${mat.uuid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${obj.renderOrder}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: mat,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        renderOrder: obj.renderOrder,
        geos: [],
      };
      buckets.set(key, bucket);
    }
    bucket.geos.push(normalizeStopPartGeo(obj.geometry, obj.matrixWorld));
  });

  for (const g of tempGeos) g.dispose();

  const parts: StopShelterPart[] = [];
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.geos, false);
    for (const g of b.geos) g.dispose();
    if (merged) {
      merged.computeBoundingSphere();
      parts.push({
        geometry: merged,
        material: b.material,
        castShadow: b.castShadow,
        receiveShadow: b.receiveShadow,
        renderOrder: b.renderOrder,
      });
    }
  }

  const ringGeo = new THREE.RingGeometry(isTram ? 9.5 : 8.0, isTram ? 11.4 : 9.8, 28);
  ringGeo.rotateX(-Math.PI / 2);

  return { parts, ringGeo };
}

export function createStopGeometryPool(materials: SceneMaterialLibrary): StopGeometryPool {
  const ownedMaterials: THREE.Material[] = [];
  const bus = bakeStopKindTemplate(false, materials, ownedMaterials);
  const tram = bakeStopKindTemplate(true, materials, ownedMaterials);
  const hitGeo = new THREE.CylinderGeometry(14.5, 14.5, 16, 12);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });

  return {
    bus,
    tram,
    hitGeo,
    hitMat,
    dispose: () => {
      for (const p of bus.parts) p.geometry.dispose();
      bus.ringGeo.dispose();
      for (const p of tram.parts) p.geometry.dispose();
      tram.ringGeo.dispose();
      hitGeo.dispose();
      hitMat.dispose();
      for (const m of ownedMaterials) m.dispose();
    },
  };
}

export interface StopPairLabelContext {
  isPaired: boolean;
  isPrimary: boolean;
  midCurbX: number;
  midCurbY: number;
  combinedWaiting: number;
  combinedOvercrowded: boolean;
}

export interface StopModelHandle {
  group: THREE.Group;
  hitProxy: THREE.Mesh;
  updateState: (
    stop: StopHudInfo,
    isHovered: boolean,
    isSelected: boolean,
    timeSec: number,
    camDist?: number,
    smoothEffects?: boolean,
    pair?: StopPairLabelContext | null
  ) => void;
  dispose: () => void;
}

const LABEL_CANVAS_W = 448;
const LABEL_CANVAS_H = 68;
const LABEL_BASE_WORLD_W = 41;
const LABEL_BASE_WORLD_H = (LABEL_BASE_WORLD_W * LABEL_CANVAS_H) / LABEL_CANVAS_W;

const PAIR_MERGE_ENTER_DIST = 205;
const PAIR_MERGE_EXIT_DIST = 185;

function stripReverseSuffix(name: string): string {
  const cleaned = name.replace(/\s*\(обр\.\)\s*$/i, '').trim();
  return cleaned.length > 0 ? cleaned : name;
}

function fitCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length - 1;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
    end -= 1;
  }
  return `${text.slice(0, Math.max(1, end))}…`;
}

function drawUnifiedStopLabel(
  ctx: CanvasRenderingContext2D,
  displayName: string,
  count: number,
  overcrowded: boolean,
  isTram: boolean
): void {
  ctx.clearRect(0, 0, LABEL_CANVAS_W, LABEL_CANVAS_H);

  const prefix = isTram ? 'Тр' : 'А';
  const accentHex = isTram ? '#F59E0B' : '#38BDF8';
  const borderCss = overcrowded
    ? 'rgba(248, 113, 113, 0.96)'
    : isTram
      ? 'rgba(245, 158, 11, 0.92)'
      : 'rgba(56, 189, 248, 0.88)';

  const hasCount = count > 0;
  const countStr = hasCount ? String(count) : '';

  const padX = 10;
  const gap = 8;
  const prefixW = 40;

  let countPillW = 0;
  if (hasCount) {
    ctx.font = '700 24px "JetBrains Mono", monospace';
    const textW = ctx.measureText(countStr).width;
    countPillW = Math.max(44, Math.ceil(textW + 18));
  }

  ctx.font = '700 22px "Inter", system-ui, sans-serif';
  const maxCardW = LABEL_CANVAS_W - 12;
  const fixedInnerW = padX * 2 + prefixW + gap + (hasCount ? countPillW + gap : 0);
  const maxNameW = Math.max(80, maxCardW - fixedInnerW);
  const fittedName = fitCanvasText(ctx, displayName, maxNameW);
  const nameW = Math.ceil(ctx.measureText(fittedName).width);

  const cardW = Math.min(maxCardW, Math.max(150, fixedInnerW + nameW + 4));
  const cardH = 54;
  const cardX = Math.round((LABEL_CANVAS_W - cardW) * 0.5);
  const cardY = Math.round((LABEL_CANVAS_H - cardH) * 0.5);

  // Outer card background & border
  ctx.fillStyle = 'rgba(11, 18, 33, 0.94)';
  ctx.strokeStyle = borderCss;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 12);
  ctx.fill();
  ctx.stroke();

  let cursorX = cardX + padX;
  const centerY = LABEL_CANVAS_H * 0.5;

  // 1. Left passenger count pill (when passengers are waiting)
  if (hasCount) {
    const pillH = 38;
    const pillY = centerY - pillH * 0.5;
    ctx.fillStyle = overcrowded ? '#DC2626' : count >= 20 ? '#D97706' : '#1E293B';
    ctx.strokeStyle = overcrowded ? '#FCA5A5' : accentHex;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.roundRect(cursorX, pillY, countPillW, pillH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = '700 24px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(countStr, cursorX + countPillW * 0.5, centerY + 1);

    cursorX += countPillW + gap;
  }

  // 2. Mode prefix pill (А / Тр)
  const prefixH = 36;
  const prefixY = centerY - prefixH * 0.5;
  ctx.fillStyle = accentHex;
  ctx.beginPath();
  ctx.roundRect(cursorX, prefixY, prefixW, prefixH, 7);
  ctx.fill();

  ctx.font = '900 20px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0B1221';
  ctx.fillText(prefix, cursorX + prefixW * 0.5, centerY + 1);
  cursorX += prefixW + gap;

  // 3. Station name
  ctx.font = '700 22px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(fittedName, cursorX, centerY + 1);
}

/**
 * Builds distinct ONE-SIDED roadside station models sharing pooled shelter geometries/materials,
 * unified single-sprite stop labels (count on left + name), zoom-adaptive paired station merging,
 * and dirty-checked frozen world matrices (zero per-frame matrix work when idle).
 */
export function buildStopModel(
  stop: StopHudInfo,
  pool: StopGeometryPool
): StopModelHandle {
  const isTram = stop.stopKind === 'tram';
  const tpl = isTram ? pool.tram : pool.bus;
  const accentHex = isTram ? 0xf59e0b : 0x38bdf8;

  const group = new THREE.Group();
  group.position.set(stop.curbX, 0, stop.curbY);

  // Inner rotated frame aligned to the street lane (+X = forward travel, -Z = road, +Z = sidewalk)
  const shelterFrame = new THREE.Group();
  shelterFrame.rotation.y = -stop.headingRad;
  group.add(shelterFrame);

  for (const part of tpl.parts) {
    const mesh = new THREE.Mesh(part.geometry, part.material);
    mesh.castShadow = part.castShadow;
    mesh.receiveShadow = part.receiveShadow;
    mesh.renderOrder = part.renderOrder;
    shelterFrame.add(mesh);
  }

  // Selection / overcrowding halo ring around the bay
  const ringMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(tpl.ringGeo, ringMat);
  ring.position.y = 0.58;
  group.add(ring);

  // Single unified stop label sprite: [count pill] [А/Тр] [Stop Name]
  const labelCanvas = document.createElement('canvas');
  labelCanvas.width = LABEL_CANVAS_W;
  labelCanvas.height = LABEL_CANVAS_H;
  const labelCtx = labelCanvas.getContext('2d')!;
  const labelTex = new THREE.CanvasTexture(labelCanvas);
  labelTex.colorSpace = THREE.SRGBColorSpace;
  labelTex.generateMipmaps = false;
  labelTex.minFilter = THREE.LinearFilter;
  labelTex.magFilter = THREE.LinearFilter;

  const labelMat = new THREE.SpriteMaterial({
    map: labelTex,
    transparent: true,
    alphaTest: 0.1,
    depthTest: false,
    depthWrite: false,
  });
  const labelSprite = new THREE.Sprite(labelMat);
  labelSprite.position.set(0, 12.2, 0);
  labelSprite.scale.set(LABEL_BASE_WORLD_W, LABEL_BASE_WORLD_H, 1);
  labelSprite.renderOrder = 22;
  group.add(labelSprite);

  const hitProxy = new THREE.Mesh(pool.hitGeo, pool.hitMat);
  hitProxy.position.set(stop.curbX, 8, stop.curbY);
  hitProxy.userData = { stopId: stop.id };

  // Freeze entire stop subtree + hitProxy; only recompute matrices when state or camera distance changes
  freezeStaticSubtree(group);
  hitProxy.updateMatrix();
  hitProxy.updateMatrixWorld(true);
  hitProxy.matrixAutoUpdate = false;
  hitProxy.matrixWorldAutoUpdate = false;

  let lastOvercrowded = false;
  let lastCurbX = stop.curbX;
  let lastCurbY = stop.curbY;
  let lastHeadingRad = stop.headingRad;
  let lastHovered = false;
  let lastSelected = false;
  let lastCamDist = -999;
  let lastPulseTime = -999;

  // Unified label & paired-merge dirty tracking
  let isMergedMode = false;
  let lastLabelVisible = true;
  let lastLabelX = 0;
  let lastLabelZ = 0;
  let lastDrawnName = '';
  let lastDrawnCount = -1;
  let lastDrawnOvercrowded = false;

  const updateState = (
    nextStop: StopHudInfo,
    isHovered: boolean,
    isSelected: boolean,
    timeSec: number,
    camDist = 260,
    smoothEffects = true,
    pair: StopPairLabelContext | null = null
  ) => {
    const overcrowded = nextStop.waitingCount >= Math.round(nextStop.capacity * 0.72);

    // Hysteresis for paired-station label merging (medium/far zoom merges, close zoom splits)
    if (pair?.isPaired) {
      if (isMergedMode) {
        if (camDist <= PAIR_MERGE_EXIT_DIST) isMergedMode = false;
      } else if (camDist >= PAIR_MERGE_ENTER_DIST) {
        isMergedMode = true;
      }
    } else {
      isMergedMode = false;
    }

    const desiredVisible = !isMergedMode || (pair?.isPrimary ?? true);
    const displayName =
      isMergedMode && pair?.isPaired ? stripReverseSuffix(nextStop.name) : nextStop.name;
    const displayCount =
      isMergedMode && pair?.isPaired ? pair.combinedWaiting : nextStop.waitingCount;
    const displayOvercrowded =
      isMergedMode && pair?.isPaired ? pair.combinedOvercrowded : overcrowded;

    const desiredLabelX =
      isMergedMode && pair?.isPaired && pair.isPrimary ? pair.midCurbX - nextStop.curbX : 0;
    const desiredLabelZ =
      isMergedMode && pair?.isPaired && pair.isPrimary ? pair.midCurbY - nextStop.curbY : 0;

    const posChanged = nextStop.curbX !== lastCurbX || nextStop.curbY !== lastCurbY;
    const headingChanged = nextStop.headingRad !== lastHeadingRad;
    const ringStateChanged = overcrowded !== lastOvercrowded;
    const focusChanged = isHovered !== lastHovered || isSelected !== lastSelected;
    const camChanged = Math.abs(camDist - lastCamDist) >= 0.4;
    const visibleChanged = desiredVisible !== lastLabelVisible;
    const labelContentChanged =
      desiredVisible &&
      (displayName !== lastDrawnName ||
        displayCount !== lastDrawnCount ||
        displayOvercrowded !== lastDrawnOvercrowded);
    const labelPosChanged =
      Math.abs(desiredLabelX - lastLabelX) > 0.05 ||
      Math.abs(desiredLabelZ - lastLabelZ) > 0.05;
    const pulseInterval = smoothEffects ? 0.065 : 0.22;
    const pulseTick = overcrowded && timeSec - lastPulseTime >= pulseInterval;

    if (
      !posChanged &&
      !headingChanged &&
      !ringStateChanged &&
      !focusChanged &&
      !camChanged &&
      !visibleChanged &&
      !labelContentChanged &&
      !labelPosChanged &&
      !pulseTick
    ) {
      return;
    }

    let groupMatrixDirty = false;
    let hitMatrixDirty = false;

    if (posChanged) {
      lastCurbX = nextStop.curbX;
      lastCurbY = nextStop.curbY;
      group.position.set(lastCurbX, 0, lastCurbY);
      hitProxy.position.set(lastCurbX, 8, lastCurbY);
      groupMatrixDirty = true;
      hitMatrixDirty = true;
    }

    if (headingChanged) {
      lastHeadingRad = nextStop.headingRad;
      shelterFrame.rotation.y = -lastHeadingRad;
      groupMatrixDirty = true;
    }

    if (visibleChanged) {
      lastLabelVisible = desiredVisible;
      labelSprite.visible = desiredVisible;
    }

    if (labelContentChanged) {
      lastDrawnName = displayName;
      lastDrawnCount = displayCount;
      lastDrawnOvercrowded = displayOvercrowded;
      drawUnifiedStopLabel(labelCtx, displayName, displayCount, displayOvercrowded, isTram);
      labelTex.needsUpdate = true;
    }

    if (camChanged || labelPosChanged) {
      lastCamDist = camDist;
      lastLabelX = desiredLabelX;
      lastLabelZ = desiredLabelZ;

      const bodyScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 220) / 760, 1.0, 2.15);
      const labelScale = THREE.MathUtils.clamp(camDist / 260, 0.85, 3.35);
      const hitScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 240) / 480, 1.0, 2.6);

      shelterFrame.scale.setScalar(bodyScale);
      labelSprite.position.set(lastLabelX, 6.5 * bodyScale + 5.6 * labelScale, lastLabelZ);
      labelSprite.scale.set(
        LABEL_BASE_WORLD_W * labelScale,
        LABEL_BASE_WORLD_H * labelScale,
        1
      );
      if (camChanged) {
        hitProxy.scale.set(hitScale, 1, hitScale);
        hitMatrixDirty = true;
      }
      groupMatrixDirty = true;
    }

    if (ringStateChanged || focusChanged || camChanged || pulseTick) {
      lastOvercrowded = overcrowded;
      lastHovered = isHovered;
      lastSelected = isSelected;
      const ringBaseScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 220) / 520, 1.0, 2.5);

      if (overcrowded) {
        lastPulseTime = timeSec;
        ringMat.color.setHex(0xef4444);
        const pulse = (1 + Math.sin(timeSec * 6) * 0.16) * ringBaseScale;
        ring.scale.set(pulse, 1, pulse);
        ringMat.opacity = 0.85;
      } else if (isHovered || isSelected) {
        ringMat.color.setHex(0xf8fafc);
        const selScale = 1.16 * ringBaseScale;
        ring.scale.set(selScale, 1, selScale);
        ringMat.opacity = 0.92;
      } else {
        ringMat.color.setHex(accentHex);
        ring.scale.set(ringBaseScale, 1, ringBaseScale);
        ringMat.opacity = 0.42;
      }
      ring.updateMatrix();
      groupMatrixDirty = true;
    }

    if (groupMatrixDirty) {
      // Update local matrices of mutated children then refresh frozen world matrices in one pass
      shelterFrame.updateMatrix();
      labelSprite.updateMatrix();
      ring.updateMatrix();
      refreshFrozenSubtree(group);
    }

    if (hitMatrixDirty) {
      refreshObjectMatrix(hitProxy);
    }
  };

  updateState(stop, false, false, 0, 260, true, null);

  return {
    group,
    hitProxy,
    updateState,
    dispose: () => {
      ringMat.dispose();
      labelTex.dispose();
      labelMat.dispose();
    },
  };
}
