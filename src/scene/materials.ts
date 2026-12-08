import * as THREE from 'three';
import type { BuildingKind } from '../core/types/map';

export interface SceneMaterialLibrary {
  baseVoid: THREE.MeshStandardMaterial;
  roadCasing: THREE.MeshStandardMaterial;
  roadSurfaceVertexColor: THREE.MeshStandardMaterial;
  roadFootpath: THREE.MeshStandardMaterial;
  roadOneWayArrow: THREE.MeshBasicMaterial;
  roadBridgeSurface: THREE.MeshStandardMaterial;
  roadTunnelDashed: THREE.MeshBasicMaterial;
  roadTramRail: THREE.MeshStandardMaterial;
  roadTramSleeper: THREE.MeshStandardMaterial;
  trolleyWire: THREE.MeshBasicMaterial;
  tramWire: THREE.MeshBasicMaterial;
  catenaryPole: THREE.MeshStandardMaterial;
  catenaryArm: THREE.MeshStandardMaterial;
  buildingFacades: Record<BuildingKind, THREE.MeshStandardMaterial>;
  buildingRoofs: Record<BuildingKind, THREE.MeshStandardMaterial>;
  busGlass: THREE.MeshStandardMaterial;
  busRoof: THREE.MeshStandardMaterial;
  busTire: THREE.MeshStandardMaterial;
  busRim: THREE.MeshStandardMaterial;
  busTrim: THREE.MeshStandardMaterial;
  busHeadlight: THREE.MeshStandardMaterial;
  busTaillight: THREE.MeshStandardMaterial;
  busLedDisplay: THREE.MeshStandardMaterial;
  busHeadlightBeam: THREE.MeshBasicMaterial;
  busBellows: THREE.MeshStandardMaterial;
  busElectricAccent: THREE.MeshStandardMaterial;
  contactShadow: THREE.MeshBasicMaterial;
  textures: THREE.Texture[];
  dispose: () => void;
}

function createHeadlightBeamTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 64, 128, 64);
  grad.addColorStop(0, 'rgba(254, 249, 195, 0.56)');
  grad.addColorStop(0.55, 'rgba(254, 240, 138, 0.2)');
  grad.addColorStop(1, 'rgba(254, 240, 138, 0.0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 34);
  ctx.lineTo(128, 6);
  ctx.lineTo(128, 122);
  ctx.lineTo(0, 94);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(3, 7, 16, 0.72)');
  grad.addColorStop(0.55, 'rgba(3, 7, 16, 0.34)');
  grad.addColorStop(1, 'rgba(3, 7, 16, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTunnelDashTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 64, 64);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
  ctx.fillRect(0, 0, 36, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createVoidGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0D1524';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(120, 149, 191, 0.06)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(60, 60);
  tex.anisotropy = Math.min(4, maxAnisotropy);
  return tex;
}

/**
 * Shared PBR material library for the per-tile MVT 3D city renderer.
 * Buildings are clean, windowless matte/satin architectural blocks; roads use strict Y-layering.
 */
export function createSceneMaterialLibrary(maxAnisotropy: number): SceneMaterialLibrary {
  const textures: THREE.Texture[] = [];

  const voidTex = createVoidGridTexture(maxAnisotropy);
  const shadowTex = createContactShadowTexture();
  const beamTex = createHeadlightBeamTexture();
  const tunnelTex = createTunnelDashTexture();
  textures.push(voidTex, shadowTex, beamTex, tunnelTex);

  const baseVoid = new THREE.MeshStandardMaterial({
    map: voidTex,
    roughness: 0.96,
    metalness: 0.02,
  });

  const roadCasing = new THREE.MeshStandardMaterial({
    color: 0x0f1726,
    roughness: 0.94,
    metalness: 0.02,
  });

  const roadSurfaceVertexColor = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.05,
  });

  const roadFootpath = new THREE.MeshStandardMaterial({
    color: 0x4f4b42,
    roughness: 0.96,
    metalness: 0.0,
  });

  // High-contrast ice-white directional arrow that stays crisp even through translucent transit ribbons
  const roadOneWayArrow = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });

  const roadBridgeSurface = new THREE.MeshStandardMaterial({
    color: 0x6f87aa,
    roughness: 0.78,
    metalness: 0.08,
  });

  const roadTunnelDashed = new THREE.MeshBasicMaterial({
    map: tunnelTex,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
  });

  const roadTramRail = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    emissive: 0x334155,
    emissiveIntensity: 0.3,
    roughness: 0.22,
    metalness: 0.92,
  });

  const roadTramSleeper = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.92,
    metalness: 0.08,
  });

  const trolleyWire = new THREE.MeshBasicMaterial({
    color: 0xa5f3fc,
    transparent: true,
    opacity: 0.94,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const tramWire = new THREE.MeshBasicMaterial({
    color: 0xfef08a,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const catenaryPole = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.42,
    metalness: 0.78,
  });

  const catenaryArm = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.34,
    metalness: 0.82,
  });

  // Clean, windowless architectural blocks
  const buildingFacades: Record<BuildingKind, THREE.MeshStandardMaterial> = {
    commercial: new THREE.MeshStandardMaterial({
      color: 0x3b4d68,
      roughness: 0.54,
      metalness: 0.16,
    }),
    residential: new THREE.MeshStandardMaterial({
      color: 0x4b566a,
      roughness: 0.78,
      metalness: 0.05,
    }),
    civic: new THREE.MeshStandardMaterial({
      color: 0x615d55,
      roughness: 0.7,
      metalness: 0.08,
    }),
    generic: new THREE.MeshStandardMaterial({
      color: 0x425169,
      roughness: 0.74,
      metalness: 0.08,
    }),
  };

  const buildingRoofs: Record<BuildingKind, THREE.MeshStandardMaterial> = {
    commercial: new THREE.MeshStandardMaterial({ color: 0x4f6688, roughness: 0.5, metalness: 0.18 }),
    residential: new THREE.MeshStandardMaterial({ color: 0x626f86, roughness: 0.74, metalness: 0.04 }),
    civic: new THREE.MeshStandardMaterial({ color: 0x7b776d, roughness: 0.66, metalness: 0.07 }),
    generic: new THREE.MeshStandardMaterial({ color: 0x566985, roughness: 0.68, metalness: 0.07 }),
  };

  const busGlass = new THREE.MeshStandardMaterial({
    color: 0x162436,
    roughness: 0.1,
    metalness: 0.72,
  });

  const busRoof = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.48,
    metalness: 0.12,
  });

  const busTire = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.92,
    metalness: 0.04,
  });

  const busRim = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.25,
    metalness: 0.85,
  });

  const busTrim = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.78,
    metalness: 0.15,
  });

  const busHeadlight = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfef9c3,
    emissiveIntensity: 2.0,
    roughness: 0.15,
  });

  const busTaillight = new THREE.MeshStandardMaterial({
    color: 0xff6b6b,
    emissive: 0xef4444,
    emissiveIntensity: 1.9,
    roughness: 0.2,
  });

  const busLedDisplay = new THREE.MeshStandardMaterial({
    color: 0xfde68a,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.75,
    roughness: 0.25,
  });

  const busHeadlightBeam = new THREE.MeshBasicMaterial({
    map: beamTex,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    opacity: 0.65,
  });

  const busBellows = new THREE.MeshStandardMaterial({
    color: 0x1e2532,
    roughness: 0.88,
    metalness: 0.05,
  });

  const busElectricAccent = new THREE.MeshStandardMaterial({
    color: 0x34d399,
    emissive: 0x10b981,
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });

  const contactShadow = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.55,
  });

  const allMaterials: THREE.Material[] = [
    baseVoid,
    roadCasing,
    roadSurfaceVertexColor,
    roadFootpath,
    roadOneWayArrow,
    roadBridgeSurface,
    roadTunnelDashed,
    roadTramRail,
    roadTramSleeper,
    trolleyWire,
    tramWire,
    catenaryPole,
    catenaryArm,
    ...Object.values(buildingFacades),
    ...Object.values(buildingRoofs),
    busGlass,
    busRoof,
    busTire,
    busRim,
    busTrim,
    busHeadlight,
    busTaillight,
    busLedDisplay,
    busHeadlightBeam,
    busBellows,
    busElectricAccent,
    contactShadow,
  ];

  return {
    baseVoid,
    roadCasing,
    roadSurfaceVertexColor,
    roadFootpath,
    roadOneWayArrow,
    roadBridgeSurface,
    roadTunnelDashed,
    roadTramRail,
    roadTramSleeper,
    trolleyWire,
    tramWire,
    catenaryPole,
    catenaryArm,
    buildingFacades,
    buildingRoofs,
    busGlass,
    busRoof,
    busTire,
    busRim,
    busTrim,
    busHeadlight,
    busTaillight,
    busLedDisplay,
    busHeadlightBeam,
    busBellows,
    busElectricAccent,
    contactShadow,
    textures,
    dispose: () => {
      for (const m of allMaterials) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
