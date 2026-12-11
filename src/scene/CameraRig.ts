import * as THREE from 'three';

export function getZoomBand(distance: number): number {
  if (distance < 270) return 0;
  if (distance < 520) return 1;
  if (distance < 920) return 2;
  return 3;
}

const CABIN_MAX_LOOK_YAW = 2.95;

/**
 * Computes the driver's local eye position with a smooth lateral lean toward the open aisle
 * (or around the center seat headrest in trams) when turning the head backward, preventing
 * the camera from staring into the seat headrest or rear cab bulkhead wall. Zero allocations.
 */
export function applyCabinRearLookLean(
  localEye: [number, number, number],
  lookYaw: number,
  out: THREE.Vector3
): THREE.Vector3 {
  const t = THREE.MathUtils.clamp((Math.abs(lookYaw) - 0.85) / 1.45, 0, 1);
  const backFactor = t * t * (3 - 2 * t);
  const eyeX = localEye[0];
  const eyeY = localEye[1];
  const eyeZ = localEye[2];

  if (backFactor <= 1e-4) {
    return out.set(eyeX, eyeY, eyeZ);
  }

  let targetZ: number;
  if (eyeZ < -0.15) {
    // Left-hand drive bus/trolleybus: lean smoothly right into the open center aisle
    targetZ = lookYaw >= 0 ? 0.16 : 0.08;
  } else if (eyeZ > 0.15) {
    targetZ = lookYaw <= 0 ? -0.16 : -0.08;
  } else {
    // Center-cab tram: lean around the headrest toward the looked-over shoulder
    targetZ = (lookYaw >= 0 ? 1 : -1) * 0.42;
  }

  return out.set(
    eyeX + 0.08 * backFactor,
    eyeY + 0.06 * backFactor,
    eyeZ + (targetZ - eyeZ) * backFactor
  );
}

/**
 * Manages damped isometric camera orbit/pan/zoom, WASD keyboard movement,
 * smooth vehicle-follow tracking, and LOD zoom-band transitions.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly target = new THREE.Vector3(0, 0, 0);
  readonly targetGoal = new THREE.Vector3(0, 0, 0);

  private static readonly DEFAULT_PITCH = 0.88;
  private static readonly MOBILE_LOCKED_PITCH = 1.22;

  private yaw = -0.32;
  private yawGoal = -0.32;
  private pitch = CameraRig.DEFAULT_PITCH;
  private pitchGoal = CameraRig.DEFAULT_PITCH;
  private distance = 440;
  private distanceGoal = 440;
  private currentZoomBand = 1;
  private mobilePitchLock = false;

  private keysPressed = new Set<string>();
  private followBusId: string | null = null;

  // First-person cabin view state (zero per-frame allocations)
  private cabinView = false;
  private cabinLookYaw = 0;
  private cabinLookYawGoal = 0;
  private cabinLookPitch = -0.14;
  private cabinLookPitchGoal = -0.14;
  private cabinFov = 72;
  private readonly defaultFov: number;
  private readonly cabinEyeBuf = new THREE.Vector3();
  private readonly cabinLookBuf = new THREE.Vector3();
  private readonly cabinForwardBuf = new THREE.Vector3();
  private readonly cabinUpBuf = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.defaultFov = camera.fov;
  }

  setMobilePitchLock(enabled: boolean): void {
    this.mobilePitchLock = enabled;
    if (enabled) {
      this.pitch = CameraRig.MOBILE_LOCKED_PITCH;
      this.pitchGoal = CameraRig.MOBILE_LOCKED_PITCH;
    }
  }

  rotateYawBy(deltaRad: number): void {
    if (!Number.isFinite(deltaRad)) return;
    this.yawGoal += deltaRad;
  }

  getDistance(): number {
    return this.isCabinViewActive() ? 12 : this.distance;
  }

  getYaw(): number {
    return this.yaw;
  }

  getPitch(): number {
    return this.pitch;
  }

  getZoomBand(): number {
    return this.currentZoomBand;
  }

  getFollowBusId(): string | null {
    return this.followBusId;
  }

  isCabinViewActive(): boolean {
    return this.cabinView && this.followBusId !== null;
  }

  setCabinView(enabled: boolean): void {
    if (enabled && !this.followBusId) {
      this.cabinView = false;
      return;
    }
    this.cabinView = enabled;
    if (enabled) {
      this.cabinLookYaw = 0;
      this.cabinLookYawGoal = 0;
      this.cabinLookPitch = -0.14;
      this.cabinLookPitchGoal = -0.14;
      this.cabinFov = 72;
    } else {
      this.restoreOrbitCameraParams();
    }
  }

  private restoreOrbitCameraParams(): void {
    this.camera.up.set(0, 1, 0);
    if (Math.abs(this.camera.fov - this.defaultFov) > 0.01) {
      this.camera.fov = this.defaultFov;
      this.camera.updateProjectionMatrix();
    }
  }

  applyCabinLook(dx: number, dy: number): void {
    this.cabinLookYawGoal = THREE.MathUtils.clamp(
      this.cabinLookYawGoal + dx * 0.0055,
      -CABIN_MAX_LOOK_YAW,
      CABIN_MAX_LOOK_YAW
    );
    this.cabinLookPitchGoal = THREE.MathUtils.clamp(
      this.cabinLookPitchGoal - dy * 0.0045,
      -0.48,
      0.52
    );
  }

  applyCabinWheel(deltaY: number): void {
    const step = deltaY > 0 ? 3.5 : -3.5;
    this.cabinFov = THREE.MathUtils.clamp(this.cabinFov + step, 48, 84);
  }

  zoomBy(factor: number): void {
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * factor, 48, 1700);
  }

  applyWheel(deltaY: number): void {
    if (this.isCabinViewActive()) {
      this.applyCabinWheel(deltaY);
      return;
    }
    const factor = deltaY > 0 ? 1.12 : 0.89;
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * factor, 48, 1750);
  }

  focusPoint(x: number, y: number, dist?: number): void {
    this.targetGoal.set(x, 0, y);
    if (dist !== undefined) {
      this.distanceGoal = THREE.MathUtils.clamp(dist, 48, 1600);
    }
  }

  reset(): void {
    if (this.cabinView) {
      this.cabinView = false;
      this.restoreOrbitCameraParams();
    }
    this.targetGoal.set(0, 0, 0);
    this.yawGoal = -0.32;
    this.pitchGoal = this.mobilePitchLock
      ? CameraRig.MOBILE_LOCKED_PITCH
      : CameraRig.DEFAULT_PITCH;
    this.distanceGoal = 440;
  }

  setFollowBus(busId: string | null, initialPos?: { x: number; z: number }): void {
    this.followBusId = busId;
    if (!busId && this.cabinView) {
      this.cabinView = false;
      this.restoreOrbitCameraParams();
    }
    if (busId && initialPos) {
      this.targetGoal.set(initialPos.x, 0, initialPos.z);
      if (this.distanceGoal > 360) {
        this.distanceGoal = 240;
      }
    }
  }

  cancelFollowIfActive(onCanceled?: () => void): void {
    if (this.followBusId || this.cabinView) {
      this.followBusId = null;
      if (this.cabinView) {
        this.cabinView = false;
        this.restoreOrbitCameraParams();
      }
      onCanceled?.();
    }
  }

  applyDragRotate(dx: number, dy: number): void {
    if (this.isCabinViewActive()) {
      this.applyCabinLook(dx, dy);
      return;
    }
    this.yawGoal -= dx * 0.0055;
    if (this.mobilePitchLock) {
      this.pitchGoal = CameraRig.MOBILE_LOCKED_PITCH;
    } else {
      this.pitchGoal = THREE.MathUtils.clamp(this.pitchGoal + dy * 0.005, 0.36, 1.38);
    }
  }

  applyDragPan(dx: number, dy: number): void {
    if (this.isCabinViewActive()) {
      this.applyCabinLook(dx, dy);
      return;
    }
    const panScale = this.distance * 0.00145;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    this.targetGoal.x += (-dx * cosY - dy * sinY) * panScale;
    this.targetGoal.z += (dx * sinY - dy * cosY) * panScale;
  }

  applyPinchZoom(ratio: number): void {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    const clampedRatio = THREE.MathUtils.clamp(ratio, 0.75, 1.35);
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * clampedRatio, 48, 1750);
  }

  applyTwistRotate(deltaRad: number): void {
    if (!Number.isFinite(deltaRad)) return;
    // Screen-space clockwise finger twist (+deltaRad) rotates map clockwise (+yaw) 1:1 under fingertips
    this.yawGoal += THREE.MathUtils.clamp(deltaRad, -0.35, 0.35);
  }

  applyTwoFingerTilt(dy: number): void {
    if (!Number.isFinite(dy) || this.mobilePitchLock) return;
    this.pitchGoal = THREE.MathUtils.clamp(this.pitchGoal + dy * 0.0045, 0.36, 1.38);
  }

  onKeyDown(code: string): void {
    this.keysPressed.add(code);
  }

  onKeyUp(code: string): void {
    this.keysPressed.delete(code);
  }

  update(
    dt: number,
    getFollowedPos: (busId: string) => { x: number; z: number } | null,
    onFollowCanceled?: () => void
  ): { zoomBandChanged: boolean; zoomBand: number } {
    const panSpeed = this.distance * 0.9 * dt;
    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    const manualPan =
      this.keysPressed.has('KeyW') ||
      this.keysPressed.has('ArrowUp') ||
      this.keysPressed.has('KeyS') ||
      this.keysPressed.has('ArrowDown') ||
      this.keysPressed.has('KeyA') ||
      this.keysPressed.has('ArrowLeft') ||
      this.keysPressed.has('KeyD') ||
      this.keysPressed.has('ArrowRight');

    if (manualPan && (this.followBusId || this.cabinView)) {
      this.followBusId = null;
      if (this.cabinView) {
        this.cabinView = false;
        this.restoreOrbitCameraParams();
      }
      onFollowCanceled?.();
    }

    if (!this.isCabinViewActive()) {
      if (this.keysPressed.has('KeyW') || this.keysPressed.has('ArrowUp')) {
        this.targetGoal.x += forwardX * panSpeed;
        this.targetGoal.z += forwardZ * panSpeed;
      }
      if (this.keysPressed.has('KeyS') || this.keysPressed.has('ArrowDown')) {
        this.targetGoal.x -= forwardX * panSpeed;
        this.targetGoal.z -= forwardZ * panSpeed;
      }
      if (this.keysPressed.has('KeyA') || this.keysPressed.has('ArrowLeft')) {
        this.targetGoal.x -= rightX * panSpeed;
        this.targetGoal.z -= rightZ * panSpeed;
      }
      if (this.keysPressed.has('KeyD') || this.keysPressed.has('ArrowRight')) {
        this.targetGoal.x += rightX * panSpeed;
        this.targetGoal.z += rightZ * panSpeed;
      }
      if (this.keysPressed.has('KeyQ')) this.yawGoal -= 1.2 * dt;
      if (this.keysPressed.has('KeyE')) this.yawGoal += 1.2 * dt;
    } else {
      if (this.keysPressed.has('KeyQ')) {
        this.cabinLookYawGoal = THREE.MathUtils.clamp(
          this.cabinLookYawGoal - 1.4 * dt,
          -CABIN_MAX_LOOK_YAW,
          CABIN_MAX_LOOK_YAW
        );
      }
      if (this.keysPressed.has('KeyE')) {
        this.cabinLookYawGoal = THREE.MathUtils.clamp(
          this.cabinLookYawGoal + 1.4 * dt,
          -CABIN_MAX_LOOK_YAW,
          CABIN_MAX_LOOK_YAW
        );
      }
    }

    if (this.followBusId) {
      const followed = getFollowedPos(this.followBusId);
      if (followed) {
        this.targetGoal.set(followed.x, 0, followed.z);
      } else {
        this.followBusId = null;
        if (this.cabinView) {
          this.cabinView = false;
          this.restoreOrbitCameraParams();
        }
        onFollowCanceled?.();
      }
    }

    const damp = 1 - Math.exp(-10 * dt);
    this.target.lerp(this.targetGoal, damp);
    this.yaw += (this.yawGoal - this.yaw) * damp;
    this.pitch += (this.pitchGoal - this.pitch) * damp;
    this.distance += (this.distanceGoal - this.distance) * damp;

    if (!this.isCabinViewActive()) {
      const horiz = Math.cos(this.pitch) * this.distance;
      const camY = Math.sin(this.pitch) * this.distance;
      this.camera.up.set(0, 1, 0);
      this.camera.position.set(
        this.target.x + Math.sin(this.yaw) * horiz,
        camY,
        this.target.z + Math.cos(this.yaw) * horiz
      );
      this.camera.lookAt(this.target);

      const targetNear = Math.max(2, (this.distance - 130) * 0.06);
      const targetFar = Math.max(3500, this.distance * 4.2);
      const fovChanged = Math.abs(this.camera.fov - this.defaultFov) > 0.01;
      if (
        fovChanged ||
        Math.abs(targetNear - this.camera.near) / Math.max(1e-4, this.camera.near) > 0.01 ||
        Math.abs(targetFar - this.camera.far) / Math.max(1e-4, this.camera.far) > 0.01
      ) {
        this.camera.fov = this.defaultFov;
        this.camera.near = targetNear;
        this.camera.far = targetFar;
        this.camera.updateProjectionMatrix();
      }
    }

    const effectiveDist = this.isCabinViewActive() ? 12 : this.distance;
    const nextBand = getZoomBand(effectiveDist);
    const zoomBandChanged = nextBand !== this.currentZoomBand;
    if (zoomBandChanged) {
      this.currentZoomBand = nextBand;
    }
    return { zoomBandChanged, zoomBand: this.currentZoomBand };
  }

  /**
   * Positions the camera inside the followed vehicle's driver cab using its up-to-date
   * world matrix (called right after `updateBuses60Fps` for zero 1-frame jitter).
   */
  updateCabinPose(
    dt: number,
    bodyWorldMatrix: THREE.Matrix4,
    localEye: [number, number, number]
  ): void {
    const damp = 1 - Math.exp(-14 * dt);
    this.cabinLookYaw += (this.cabinLookYawGoal - this.cabinLookYaw) * damp;
    this.cabinLookPitch += (this.cabinLookPitchGoal - this.cabinLookPitch) * damp;

    applyCabinRearLookLean(localEye, this.cabinLookYaw, this.cabinEyeBuf).applyMatrix4(
      bodyWorldMatrix
    );

    const cosP = Math.cos(this.cabinLookPitch);
    const sinP = Math.sin(this.cabinLookPitch);
    const cosY = Math.cos(this.cabinLookYaw);
    const sinY = Math.sin(this.cabinLookYaw);
    // Vehicle local axes: +X forward, +Y up, +Z right
    this.cabinForwardBuf.set(cosP * cosY, sinP, cosP * sinY).transformDirection(bodyWorldMatrix);
    this.cabinLookBuf.copy(this.cabinEyeBuf).addScaledVector(this.cabinForwardBuf, 25);

    this.cabinUpBuf.set(0, 1, 0).transformDirection(bodyWorldMatrix);
    this.camera.up.copy(this.cabinUpBuf);
    this.camera.position.copy(this.cabinEyeBuf);
    this.camera.lookAt(this.cabinLookBuf);

    // Keep target synced to bus so shadows & tile LOD stay centered on the bus
    this.target.set(this.cabinEyeBuf.x, 0, this.cabinEyeBuf.z);
    this.targetGoal.set(this.cabinEyeBuf.x, 0, this.cabinEyeBuf.z);

    const targetNear = 0.14;
    const targetFar = 3800;
    if (
      Math.abs(this.camera.fov - this.cabinFov) > 0.01 ||
      Math.abs(this.camera.near - targetNear) > 0.01 ||
      Math.abs(this.camera.far - targetFar) > 1
    ) {
      this.camera.fov = this.cabinFov;
      this.camera.near = targetNear;
      this.camera.far = targetFar;
      this.camera.updateProjectionMatrix();
    }
  }
}
