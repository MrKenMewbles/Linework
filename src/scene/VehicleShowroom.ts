import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BusModelId } from '../core/commands';
import { applyCabinRearLookLean } from './CameraRig';
import { createSceneMaterialLibrary, type SceneMaterialLibrary } from './materials';
import {
  ALL_BUS_MODEL_IDS,
  OVERHEAD_CONTACT_WIRE_Y,
  TRAM_GAUGE_METERS,
  TROLLEY_WIRE_HALF_SPAN,
  buildBusModel,
  createBusGeometryPool,
  getVehicleCabinCamera,
  type BuiltVehicleHandle,
  type BusGeometryPool,
} from './vehicles';

export interface ShowroomState {
  doorsOpen: boolean;
  leftBlinker: boolean;
  rightBlinker: boolean;
  brakeLights: boolean;
  showInterior: boolean;
  cabinModelId: BusModelId | null;
  flyMode: boolean;
}

export interface VehicleShowroomOptions {
  /**
   * Invoked when the scene changes fly/cabin state on its own (F key, focusModel)
   * or when it enforces fly/cabin exclusivity beyond the requested patch, so the
   * UI layer can keep its mirror state in sync.
   */
  onStateChange?: (state: ShowroomState) => void;
}

export interface ShowroomModelMeta {
  id: BusModelId;
  label: string;
  color: string;
  code: string;
  position: [number, number, number];
}

export const SHOWROOM_MODELS: ShowroomModelMeta[] = [
  { id: 'minibus', label: 'Микроавтобус (7.4м)', color: '#38bdf8', code: 'M1', position: [-32, 0, -7.5] },
  { id: 'diesel', label: 'Дизельный (12м)', color: '#2563eb', code: '12', position: [-11, 0, -7.5] },
  { id: 'electric', label: 'Электробус (12м)', color: '#10b981', code: 'E5', position: [10, 0, -7.5] },
  { id: 'trolleybus', label: 'Троллейбус (12м)', color: '#06b6d4', code: 'T4', position: [31, 0, -7.5] },
  { id: 'articulated', label: 'Гармошка (18м)', color: '#f59e0b', code: '18', position: [-36, 0, 8.5] },
  { id: 'trolleybus_artic', label: 'Троллейбус 18м', color: '#8b5cf6', code: 'T9', position: [-11, 0, 8.5] },
  { id: 'tram_classic', label: 'Трамвай класс. (15м)', color: '#ef4444', code: 'TR1', position: [13, 0, 8.5] },
  { id: 'tram_modern', label: 'Трамвай совр. (22.5м)', color: '#ec4899', code: 'TR7', position: [39, 0, 8.5] },
];

const FLY_FOV = 60;
const FLY_MAX_PITCH = 1.45;
const FLY_SPEED_MPS = 11;
const FLY_BOOST_FACTOR = 3;
const FLY_MIN_Y = 0.25;

/**
 * Isolated 3D showroom (`?showroom=1`) laying out all 8 parametric vehicles on a 2-row
 * studio grid with OrbitControls, live door/blinker/brake/LOD toggles, per-vehicle cabin view,
 * and a free first-person fly mode (WASD + drag-look, F to toggle).
 * Zero React imports (strictly decoupled per AGENTS.md).
 */
export class VehicleShowroom {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private materials: SceneMaterialLibrary;
  private pool: BusGeometryPool;
  private handles = new Map<BusModelId, BuiltVehicleHandle>();
  private extraDisposables: Array<{ dispose: () => void }> = [];

  private state: ShowroomState = {
    doorsOpen: false,
    leftBlinker: false,
    rightBlinker: false,
    brakeLights: false,
    showInterior: true,
    cabinModelId: null,
    flyMode: false,
  };

  private doorOpenVal = 0;
  private clockSec = 0;
  private lastFrameMs = performance.now();
  private rafId = 0;
  private disposed = false;

  // Cabin look-around drag state
  private cabinLookYaw = 0;
  private cabinLookPitch = -0.05;
  private draggingCabin = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private readonly tmpEye = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpLook = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();

  // Free-fly camera state (zero per-frame allocations)
  private readonly opts: VehicleShowroomOptions;
  private readonly flyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private flyYaw = 0;
  private flyPitch = 0;
  private readonly flyVel = new THREE.Vector3();
  private readonly flyWish = new THREE.Vector3();
  private readonly flyForward = new THREE.Vector3();
  private readonly flyRight = new THREE.Vector3();
  private readonly keysPressed = new Set<string>();
  private draggingFly = false;

  constructor(container: HTMLElement, opts: VehicleShowroomOptions = {}) {
    this.opts = opts;
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0f172a);
    this.scene.fog = new THREE.Fog(0x0f172a, 140, 290);

    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(48, aspect, 0.12, 500);
    this.camera.position.set(14, 18, 36);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 140;
    this.controls.target.set(2, 1.5, 0.5);

    // Studio lighting
    const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x1e293b, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfffbeb, 1.65);
    sun.position.set(35, 52, 32);
    this.scene.add(sun);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.65);
    rimLight.position.set(-40, 22, -30);
    this.scene.add(rimLight);

    // Studio floor + 1m reference grid
    const floorGeo = new THREE.PlaneGeometry(240, 180);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = -0.002;
    this.scene.add(floorMesh);
    this.extraDisposables.push(floorGeo, floorMat);

    const grid = new THREE.GridHelper(140, 140, 0x475569, 0x334155);
    grid.position.y = 0.001;
    this.scene.add(grid);

    this.materials = createSceneMaterialLibrary(2, null);
    this.pool = createBusGeometryPool();

    // Instantiate all 8 models in 2 neat rows
    for (const item of SHOWROOM_MODELS) {
      if (!ALL_BUS_MODEL_IDS.includes(item.id)) continue;
      const handle = buildBusModel(item.id, item.color, item.code, this.pool, this.materials);
      handle.group.position.set(item.position[0], item.position[1], item.position[2]);
      handle.badgeSprite.visible = false;
      handle.setInteriorVisible(this.state.showInterior);
      handle.group.updateMatrixWorld(true);
      this.scene.add(handle.group);
      this.handles.set(item.id, handle);
    }

    this.buildShowroomInfrastructure();

    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);

    this.loop();
  }

  setState(patch: Partial<ShowroomState>): void {
    const prev = this.state;
    const next: ShowroomState = { ...prev, ...patch };

    // Free-fly and cabin view share the same camera; the latest explicit action wins:
    // a fresh cabin transition disables fly, an explicit fly request disables cabin
    if (next.cabinModelId !== null && prev.cabinModelId === null) {
      next.flyMode = false;
    } else if (next.flyMode) {
      next.cabinModelId = null;
    }

    this.applyState(next, prev);

    const requested = { ...prev, ...patch };
    if (requested.flyMode !== next.flyMode || requested.cabinModelId !== next.cabinModelId) {
      this.opts.onStateChange?.(next);
    }
  }

  private toggleFlyMode(): void {
    const prev = this.state;
    const next: ShowroomState = { ...prev, flyMode: !prev.flyMode, cabinModelId: null };
    this.applyState(next, prev);
    this.opts.onStateChange?.(next);
  }

  private applyState(next: ShowroomState, prev: ShowroomState): void {
    this.state = next;

    for (const handle of this.handles.values()) {
      handle.setInteriorVisible(next.showInterior || next.cabinModelId !== null);
    }

    const enteringCabin = prev.cabinModelId === null && next.cabinModelId !== null;
    const leavingCabin = prev.cabinModelId !== null && next.cabinModelId === null;
    const enteringFly = !prev.flyMode && next.flyMode;
    const leavingFly = prev.flyMode && !next.flyMode;

    if (enteringCabin) {
      this.controls.enabled = false;
      this.cabinLookYaw = 0;
      this.cabinLookPitch = -0.04;
      this.camera.fov = 66;
      this.camera.updateProjectionMatrix();
    } else if (leavingCabin && !enteringFly) {
      this.controls.enabled = true;
      this.camera.up.set(0, 1, 0);
      this.camera.fov = 48;
      this.camera.position.set(14, 18, 36);
      this.controls.target.set(2, 1.5, 0.5);
      this.camera.updateProjectionMatrix();
      this.controls.update();
    }

    if (enteringFly) {
      this.controls.enabled = false;
      this.camera.up.set(0, 1, 0);
      this.camera.fov = FLY_FOV;
      this.camera.updateProjectionMatrix();
      this.flyEuler.setFromQuaternion(this.camera.quaternion, 'YXZ');
      this.flyYaw = this.flyEuler.y;
      this.flyPitch = THREE.MathUtils.clamp(this.flyEuler.x, -FLY_MAX_PITCH, FLY_MAX_PITCH);
      this.flyVel.set(0, 0, 0);
      this.keysPressed.clear();
      (document.activeElement as HTMLElement | null)?.blur?.();
    } else if (leavingFly) {
      this.keysPressed.clear();
      this.draggingFly = false;
      this.camera.up.set(0, 1, 0);
      if (!enteringCabin) {
        this.camera.fov = 48;
        this.camera.updateProjectionMatrix();
        this.tmpFwd.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
        this.controls.target.copy(this.camera.position).addScaledVector(this.tmpFwd, 12);
        if (this.controls.target.y < 0.2) this.controls.target.y = 0.2;
        this.controls.enabled = true;
        this.controls.update();
      }
    }
  }

  focusModel(modelId: BusModelId): void {
    const meta = SHOWROOM_MODELS.find((m) => m.id === modelId);
    if (!meta) return;
    if (this.state.flyMode || this.state.cabinModelId !== null) {
      this.setState({ cabinModelId: null, flyMode: false });
      this.opts.onStateChange?.(this.state);
    }
    const [x, , z] = meta.position;
    this.controls.target.set(x, 1.5, z);
    this.camera.position.set(x + 9.5, 4.6, z + 10.5);
    this.controls.update();
  }

  private onResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.state.flyMode) {
      this.draggingFly = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      return;
    }
    if (!this.state.cabinModelId) return;
    this.draggingCabin = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.draggingFly) {
      if (!this.state.flyMode) {
        this.draggingFly = false;
        return;
      }
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.flyYaw -= dx * 0.0032;
      this.flyPitch = THREE.MathUtils.clamp(this.flyPitch - dy * 0.0028, -FLY_MAX_PITCH, FLY_MAX_PITCH);
      return;
    }
    if (!this.draggingCabin || !this.state.cabinModelId) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.cabinLookYaw = THREE.MathUtils.clamp(this.cabinLookYaw - dx * 0.004, -2.95, 2.95);
    this.cabinLookPitch = THREE.MathUtils.clamp(this.cabinLookPitch - dy * 0.003, -0.55, 0.55);
  };

  private onPointerUp = (): void => {
    this.draggingCabin = false;
    this.draggingFly = false;
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyF') {
      if (!e.repeat) this.toggleFlyMode();
      return;
    }
    if (!this.state.flyMode) return;
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    this.keysPressed.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keysPressed.delete(e.code);
  };

  private onBlur = (): void => {
    this.keysPressed.clear();
    this.draggingFly = false;
  };

  private loop = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;
    this.clockSec += dt;

    // Smooth door opening / closing
    const targetDoor = this.state.doorsOpen ? 1 : 0;
    const step = dt * 1.8;
    const nextDoor =
      this.doorOpenVal < targetDoor
        ? Math.min(targetDoor, this.doorOpenVal + step)
        : Math.max(targetDoor, this.doorOpenVal - step);
    if (Math.abs(nextDoor - this.doorOpenVal) > 1e-4) {
      this.doorOpenVal = nextDoor;
      for (const h of this.handles.values()) {
        h.setDoorOpen(this.doorOpenVal);
      }
    }

    // 1.6 Hz turn signal blink + steady brake lights
    const blinkOn = (this.clockSec * 1.6) % 1 < 0.5;
    const leftOn = this.state.leftBlinker && blinkOn;
    const rightOn = this.state.rightBlinker && blinkOn;
    for (const h of this.handles.values()) {
      h.setSignals(leftOn, rightOn, this.state.brakeLights);
    }

    if (this.state.flyMode) {
      this.updateFlyCamera(dt);
    } else if (this.state.cabinModelId) {
      const handle = this.handles.get(this.state.cabinModelId);
      if (handle) {
        handle.group.updateMatrixWorld(true);
        const eye = getVehicleCabinCamera(this.state.cabinModelId);
        const mat = handle.sprungGroup.matrixWorld;
        applyCabinRearLookLean(eye, this.cabinLookYaw, this.tmpEye).applyMatrix4(mat);
        const cosP = Math.cos(this.cabinLookPitch);
        const sinP = Math.sin(this.cabinLookPitch);
        const cosY = Math.cos(this.cabinLookYaw);
        const sinY = Math.sin(this.cabinLookYaw);
        this.tmpFwd.set(cosP * cosY, sinP, cosP * sinY).transformDirection(mat);
        this.tmpLook.copy(this.tmpEye).addScaledVector(this.tmpFwd, 20);
        this.tmpUp.set(0, 1, 0).transformDirection(mat);
        this.camera.up.copy(this.tmpUp);
        this.camera.position.copy(this.tmpEye);
        this.camera.lookAt(this.tmpLook);
      }
    } else {
      this.controls.update();
    }

    this.renderer.render(this.scene, this.camera);
  };

  /**
   * Integrates free-fly movement (zero per-frame allocations): WASD/arrows along the view
   * axes, Space/C for world vertical, Shift boost, exponential velocity damping, floor clamp.
   */
  private updateFlyCamera(dt: number): void {
    const cosP = Math.cos(this.flyPitch);
    const sinP = Math.sin(this.flyPitch);
    const cosY = Math.cos(this.flyYaw);
    const sinY = Math.sin(this.flyYaw);

    // Camera looks down its local -Z under a YXZ Euler (yaw then pitch)
    this.flyForward.set(-sinY * cosP, sinP, -cosY * cosP);
    this.flyRight.set(cosY, 0, -sinY);

    this.flyWish.set(0, 0, 0);
    const keys = this.keysPressed;
    if (keys.has('KeyW') || keys.has('ArrowUp')) this.flyWish.add(this.flyForward);
    if (keys.has('KeyS') || keys.has('ArrowDown')) this.flyWish.sub(this.flyForward);
    if (keys.has('KeyD') || keys.has('ArrowRight')) this.flyWish.add(this.flyRight);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) this.flyWish.sub(this.flyRight);
    if (keys.has('Space')) this.flyWish.y += 1;
    if (keys.has('KeyC')) this.flyWish.y -= 1;

    const speed =
      keys.has('ShiftLeft') || keys.has('ShiftRight')
        ? FLY_SPEED_MPS * FLY_BOOST_FACTOR
        : FLY_SPEED_MPS;
    if (this.flyWish.lengthSq() > 1e-6) {
      this.flyWish.normalize().multiplyScalar(speed);
    }

    const damp = 1 - Math.exp(-8 * dt);
    this.flyVel.lerp(this.flyWish, damp);
    this.camera.position.addScaledVector(this.flyVel, dt);
    if (this.camera.position.y < FLY_MIN_Y) {
      this.camera.position.y = FLY_MIN_Y;
      if (this.flyVel.y < 0) this.flyVel.y = 0;
    }

    this.flyEuler.set(this.flyPitch, this.flyYaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this.flyEuler);
  }

  /**
   * Renders 1:1 scale tram rails + sleepers under tram models and overhead catenary
   * contact wires + masts at exact `OVERHEAD_CONTACT_WIRE_Y` (5.65m) over trolleybuses and trams
   * so collector shoes and pantographs can be visually verified directly against live wire heights.
   */
  private buildShowroomInfrastructure(): void {
    const railMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.72,
      roughness: 0.3,
    });
    const sleeperMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
    const mastMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      metalness: 0.45,
      roughness: 0.5,
    });
    const trolleyWireMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const tramWireMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    const messengerMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8 });
    this.extraDisposables.push(railMat, sleeperMat, mastMat, trolleyWireMat, tramWireMat, messengerMat);

    const addBox = (
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: THREE.Material
    ) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      this.scene.add(mesh);
      this.extraDisposables.push(geo);
    };

    const wireY = OVERHEAD_CONTACT_WIRE_Y;
    const armY = wireY + 0.68;
    const mastH = armY + 0.45;
    const halfGauge = TRAM_GAUGE_METERS * 0.5;

    for (const item of SHOWROOM_MODELS) {
      const isTram = item.id === 'tram_classic' || item.id === 'tram_modern';
      const isTrolley = item.id === 'trolleybus' || item.id === 'trolleybus_artic';
      if (!isTram && !isTrolley) continue;

      const [cx, , cz] = item.position;
      const spanLen =
        item.id === 'tram_modern'
          ? 27
          : item.id === 'trolleybus_artic'
            ? 23
            : item.id === 'tram_classic'
              ? 19.5
              : 17;

      // Steel tram rails + sleepers under trams
      if (isTram) {
        for (const side of [-halfGauge, halfGauge]) {
          addBox(spanLen, 0.045, 0.085, cx, 0.022, cz + side, railMat);
        }
        const tieSpacing = 1.1;
        const tieCount = Math.floor(spanLen / tieSpacing);
        const startX = cx - (tieCount * tieSpacing) * 0.5;
        for (let i = 0; i <= tieCount; i++) {
          addBox(0.18, 0.02, TRAM_GAUGE_METERS + 0.65, startX + i * tieSpacing, 0.01, cz, sleeperMat);
        }
      }

      // Overhead contact wires at exact OVERHEAD_CONTACT_WIRE_Y (5.65m)
      if (isTrolley) {
        for (const side of [-TROLLEY_WIRE_HALF_SPAN, TROLLEY_WIRE_HALF_SPAN]) {
          addBox(spanLen, 0.04, 0.04, cx, wireY, cz + side, trolleyWireMat);
        }
      } else {
        addBox(spanLen, 0.045, 0.045, cx, wireY, cz, tramWireMat);
        addBox(spanLen, 0.03, 0.03, cx, wireY + 0.55, cz, messengerMat);
      }

      // Catenary support masts + cantilever arms + droppers at both ends of the bay
      const mastSideZ = cz < 0 ? -3.1 : 3.1;
      const armMidZ = cz + mastSideZ * 0.42;
      const armSpanZ = Math.abs(mastSideZ) + 0.8;
      for (const mx of [cx - spanLen * 0.44, cx + spanLen * 0.44]) {
        addBox(0.16, mastH, 0.16, mx, mastH * 0.5, cz + mastSideZ, mastMat);
        addBox(0.09, 0.09, armSpanZ, mx, armY, armMidZ, mastMat);

        const dropperOffsets = isTrolley ? [-TROLLEY_WIRE_HALF_SPAN, TROLLEY_WIRE_HALF_SPAN] : [0];
        for (const dz of dropperOffsets) {
          addBox(0.05, armY - wireY, 0.05, mx, (armY + wireY) * 0.5, cz + dz, mastMat);
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.controls.dispose();
    for (const h of this.handles.values()) h.dispose();
    this.handles.clear();
    for (const d of this.extraDisposables) d.dispose();
    this.pool.dispose();
    this.materials.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
