import * as THREE from 'three';
import type { StopHudInfo } from '../../core/state';
import type { SceneMaterialLibrary } from '../materials';

export interface StopModelHandle {
  group: THREE.Group;
  hitProxy: THREE.Mesh;
  updateState: (
    stop: StopHudInfo,
    isHovered: boolean,
    isSelected: boolean,
    timeSec: number,
    camDist?: number
  ) => void;
  dispose: () => void;
}

function drawBadgeCanvas(
  ctx: CanvasRenderingContext2D,
  count: number,
  overcrowded: boolean,
  isTram: boolean
): void {
  ctx.clearRect(0, 0, 128, 128);
  if (count <= 0) return;

  ctx.beginPath();
  ctx.arc(64, 64, 48, 0, Math.PI * 2);
  ctx.fillStyle = overcrowded ? '#DC2626' : count >= 20 ? '#D97706' : '#0F172A';
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = overcrowded ? '#FCA5A5' : isTram ? '#F59E0B' : '#38BDF8';
  ctx.stroke();

  ctx.font = 'bold 54px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(String(count), 64, 68);
}

/**
 * Builds distinct ONE-SIDED roadside station models:
 *  - Bus / Trolleybus stop (`stopKind === 'bus'`): sky-blue glass curbside shelter + blue totem.
 *  - Tram station (`stopKind === 'tram'`): longer raised amber-trimmed concrete rail platform
 *    with overhead catenary mast, twin posts, and amber `Тр ·` nameplate.
 */
export function buildStopModel(
  stop: StopHudInfo,
  materials: SceneMaterialLibrary
): StopModelHandle {
  const isTram = stop.stopKind === 'tram';
  const group = new THREE.Group();
  group.position.set(stop.curbX, 0, stop.curbY);

  // Inner rotated frame aligned to the street lane (+X = forward vehicle travel direction, -Z = toward road, +Z = sidewalk)
  const shelterFrame = new THREE.Group();
  shelterFrame.rotation.y = -stop.headingRad;
  group.add(shelterFrame);

  const accentHex = isTram ? 0xf59e0b : 0x38bdf8;
  const accentCss = isTram ? 'rgba(245, 158, 11, 0.92)' : 'rgba(56, 189, 248, 0.85)';
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.52,
    roughness: 0.35,
    metalness: 0.25,
  });

  const extraDisposables: Array<{ dispose: () => void }> = [];

  // 1. Curbside platform (tram platforms are longer and slightly taller for rail boarding)
  const platformLen = isTram ? 19.5 : 14.5;
  const platformH = isTram ? 0.82 : 0.52;
  const platformGeo = new THREE.BoxGeometry(platformLen, platformH, isTram ? 5.2 : 4.6);
  const platformMat = new THREE.MeshStandardMaterial({
    color: isTram ? 0x2b2620 : 0x1e2b40,
    roughness: 0.84,
    metalness: 0.12,
  });
  const platform = new THREE.Mesh(platformGeo, platformMat);
  platform.position.set(0, platformH * 0.5 + 0.08, 0.85);
  platform.receiveShadow = true;
  platform.castShadow = true;
  shelterFrame.add(platform);

  // Bright curb tactile safety stripe facing the lane (-Z edge)
  const curbGeo = new THREE.BoxGeometry(platformLen + 0.1, 0.16, 0.52);
  const curb = new THREE.Mesh(curbGeo, accentMat);
  curb.position.set(0, platformH + 0.12, isTram ? -1.55 : -1.35);
  shelterFrame.add(curb);

  // 2. Shelter rear posts + transparent glass panel
  const postGeo = new THREE.CylinderGeometry(0.24, 0.24, 4.7, 8);
  const postSpan = isTram ? 5.6 : 4.2;
  for (const px of [-postSpan, postSpan]) {
    const post = new THREE.Mesh(postGeo, materials.busTrim);
    post.position.set(px, platformH + 2.3, 2.45);
    post.castShadow = true;
    shelterFrame.add(post);
  }

  const glassGeo = new THREE.BoxGeometry(postSpan * 1.95, 3.3, 0.18);
  const glassMat = new THREE.MeshStandardMaterial({
    color: isTram ? 0xfde68a : 0x7dd3fc,
    transparent: true,
    opacity: 0.36,
    roughness: 0.15,
    metalness: 0.5,
  });
  const backGlass = new THREE.Mesh(glassGeo, glassMat);
  backGlass.position.set(0, platformH + 2.15, 2.45);
  shelterFrame.add(backGlass);

  // 3. Cantilevered canopy
  const canopyGeo = new THREE.BoxGeometry(isTram ? 13.8 : 10.4, 0.38, isTram ? 4.0 : 3.6);
  const canopyMat = new THREE.MeshStandardMaterial({
    color: isTram ? 0x453017 : 0x2a3f5f,
    roughness: 0.28,
    metalness: 0.55,
  });
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(0, platformH + 4.6, 1.0);
  canopy.rotation.x = -0.06;
  canopy.castShadow = true;
  shelterFrame.add(canopy);

  // Tram-specific overhead catenary steel mast + cross-arm spanning over the track!
  if (isTram) {
    const mastGeo = new THREE.CylinderGeometry(0.28, 0.34, 12.6, 8);
    const armGeo = new THREE.BoxGeometry(0.28, 0.28, 6.2);
    const mast = new THREE.Mesh(mastGeo, materials.busRim);
    mast.position.set(-7.6, 6.3, 2.2);
    mast.castShadow = true;
    shelterFrame.add(mast);

    const arm = new THREE.Mesh(armGeo, materials.busRim);
    arm.position.set(-7.6, 12.1, -0.7);
    shelterFrame.add(arm);

    extraDisposables.push(mastGeo, armGeo);
  }

  // 4. Illuminated departure totem at front (+X) end
  const totemGeo = isTram
    ? new THREE.BoxGeometry(1.15, 8.6, 1.15)
    : new THREE.CylinderGeometry(0.62, 0.72, 8.2, 10);
  const totem = new THREE.Mesh(totemGeo, accentMat);
  totem.position.set(isTram ? 8.2 : 6.2, 4.4, 0.2);
  totem.castShadow = true;
  shelterFrame.add(totem);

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
  const arrowMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.82,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const dirArrow = new THREE.Mesh(arrowGeo, arrowMat);
  dirArrow.position.set(0, 0.68, isTram ? -2.9 : -2.6);
  dirArrow.renderOrder = 16;
  shelterFrame.add(dirArrow);

  // 6. Selection / overcrowding halo ring around the bay
  const ringGeo = new THREE.RingGeometry(isTram ? 9.5 : 8.0, isTram ? 11.4 : 9.8, 28);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.58;
  group.add(ring);

  // 7. Floating passenger count badge
  const badgeCanvas = document.createElement('canvas');
  badgeCanvas.width = 128;
  badgeCanvas.height = 128;
  const badgeCtx = badgeCanvas.getContext('2d')!;
  const badgeTex = new THREE.CanvasTexture(badgeCanvas);
  badgeTex.colorSpace = THREE.SRGBColorSpace;
  const badgeMat = new THREE.SpriteMaterial({ map: badgeTex, transparent: true, depthTest: false });
  const badgeSprite = new THREE.Sprite(badgeMat);
  badgeSprite.position.set(0, 18.0, 0);
  badgeSprite.scale.set(11, 11, 1);
  badgeSprite.renderOrder = 22;
  group.add(badgeSprite);

  // 8. Stop name plate sprite with distinct Bus/Tram prefix pill
  const prefix = isTram ? 'Тр' : 'А';
  const displayStopName = stop.name.length > 21 ? `${stop.name.slice(0, 20)}…` : stop.name;
  const nameCanvas = document.createElement('canvas');
  nameCanvas.width = 368;
  nameCanvas.height = 56;
  const nameCtx = nameCanvas.getContext('2d')!;
  nameCtx.fillStyle = 'rgba(11, 18, 33, 0.94)';
  nameCtx.strokeStyle = accentCss;
  nameCtx.lineWidth = 3.2;
  nameCtx.beginPath();
  nameCtx.roundRect(4, 4, 360, 48, 10);
  nameCtx.fill();
  nameCtx.stroke();

  // Left type pill
  nameCtx.fillStyle = isTram ? '#F59E0B' : '#38BDF8';
  nameCtx.beginPath();
  nameCtx.roundRect(10, 10, 42, 36, 7);
  nameCtx.fill();
  nameCtx.font = '900 20px "Inter", system-ui, sans-serif';
  nameCtx.textAlign = 'center';
  nameCtx.textBaseline = 'middle';
  nameCtx.fillStyle = '#0B1221';
  nameCtx.fillText(prefix, 31, 29);

  nameCtx.font = '700 21px "Inter", system-ui, sans-serif';
  nameCtx.textAlign = 'left';
  nameCtx.fillStyle = '#F8FAFC';
  nameCtx.fillText(displayStopName, 62, 29);

  const nameTex = new THREE.CanvasTexture(nameCanvas);
  nameTex.colorSpace = THREE.SRGBColorSpace;
  const nameMat = new THREE.SpriteMaterial({
    map: nameTex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const nameSprite = new THREE.Sprite(nameMat);
  nameSprite.position.set(0, 11.2, 0);
  nameSprite.scale.set(35, 5.4, 1);
  nameSprite.renderOrder = 21;
  group.add(nameSprite);

  const hitGeo = new THREE.CylinderGeometry(14.5, 14.5, 16, 12);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitProxy = new THREE.Mesh(hitGeo, hitMat);
  hitProxy.position.set(stop.curbX, 8, stop.curbY);
  hitProxy.userData = { stopId: stop.id };

  let lastCount = -1;
  let lastOvercrowded = false;
  let lastCurbX = stop.curbX;
  let lastCurbY = stop.curbY;
  let lastHeadingRad = stop.headingRad;

  const updateState = (
    nextStop: StopHudInfo,
    isHovered: boolean,
    isSelected: boolean,
    timeSec: number,
    camDist = 260
  ) => {
    if (nextStop.curbX !== lastCurbX || nextStop.curbY !== lastCurbY) {
      lastCurbX = nextStop.curbX;
      lastCurbY = nextStop.curbY;
      group.position.set(lastCurbX, 0, lastCurbY);
      hitProxy.position.set(lastCurbX, 8, lastCurbY);
    }
    if (nextStop.headingRad !== lastHeadingRad) {
      lastHeadingRad = nextStop.headingRad;
      shelterFrame.rotation.y = -lastHeadingRad;
    }

    const overcrowded = nextStop.waitingCount >= Math.round(nextStop.capacity * 0.72);
    if (nextStop.waitingCount !== lastCount || overcrowded !== lastOvercrowded) {
      lastCount = nextStop.waitingCount;
      lastOvercrowded = overcrowded;
      drawBadgeCanvas(badgeCtx, lastCount, overcrowded, isTram);
      badgeTex.needsUpdate = true;
      badgeSprite.visible = lastCount > 0;
    }

    // Distance-aware scaling so stops, nameplates, and queue badges remain readable when zoomed out
    const bodyScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 220) / 760, 1.0, 2.15);
    const labelScale = THREE.MathUtils.clamp(camDist / 260, 0.85, 3.3);
    const badgeScale = THREE.MathUtils.clamp(camDist / 260, 0.85, 3.6);
    const ringBaseScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 220) / 520, 1.0, 2.5);
    const hitScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 240) / 480, 1.0, 2.6);

    shelterFrame.scale.setScalar(bodyScale);
    nameSprite.position.set(0, 6.5 * bodyScale + 4.7 * labelScale, 0);
    nameSprite.scale.set(35 * labelScale, 5.4 * labelScale, 1);
    badgeSprite.position.set(0, 6.5 * bodyScale + 11.2 * labelScale, 0);
    badgeSprite.scale.set(11 * badgeScale, 11 * badgeScale, 1);
    hitProxy.scale.set(hitScale, 1, hitScale);

    if (overcrowded) {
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
  };

  updateState(stop, false, false, 0);

  return {
    group,
    hitProxy,
    updateState,
    dispose: () => {
      platformGeo.dispose();
      platformMat.dispose();
      curbGeo.dispose();
      postGeo.dispose();
      glassGeo.dispose();
      glassMat.dispose();
      canopyGeo.dispose();
      canopyMat.dispose();
      totemGeo.dispose();
      accentMat.dispose();
      arrowGeo.dispose();
      arrowMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      badgeTex.dispose();
      badgeMat.dispose();
      nameTex.dispose();
      nameMat.dispose();
      hitGeo.dispose();
      hitMat.dispose();
      for (const d of extraDisposables) d.dispose();
    },
  };
}
