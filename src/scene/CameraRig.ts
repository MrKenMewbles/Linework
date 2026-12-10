import * as THREE from 'three';

export function getZoomBand(distance: number): number {
  if (distance < 270) return 0;
  if (distance < 520) return 1;
  if (distance < 920) return 2;
  return 3;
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

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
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
    return this.distance;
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

  zoomBy(factor: number): void {
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * factor, 110, 1700);
  }

  applyWheel(deltaY: number): void {
    const factor = deltaY > 0 ? 1.12 : 0.89;
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * factor, 110, 1750);
  }

  focusPoint(x: number, y: number, dist?: number): void {
    this.targetGoal.set(x, 0, y);
    if (dist !== undefined) {
      this.distanceGoal = THREE.MathUtils.clamp(dist, 120, 1600);
    }
  }

  reset(): void {
    this.targetGoal.set(0, 0, 0);
    this.yawGoal = -0.32;
    this.pitchGoal = this.mobilePitchLock
      ? CameraRig.MOBILE_LOCKED_PITCH
      : CameraRig.DEFAULT_PITCH;
    this.distanceGoal = 440;
  }

  setFollowBus(busId: string | null, initialPos?: { x: number; z: number }): void {
    this.followBusId = busId;
    if (busId && initialPos) {
      this.targetGoal.set(initialPos.x, 0, initialPos.z);
      if (this.distanceGoal > 360) {
        this.distanceGoal = 240;
      }
    }
  }

  cancelFollowIfActive(onCanceled?: () => void): void {
    if (this.followBusId) {
      this.followBusId = null;
      onCanceled?.();
    }
  }

  applyDragRotate(dx: number, dy: number): void {
    this.yawGoal -= dx * 0.0055;
    if (this.mobilePitchLock) {
      this.pitchGoal = CameraRig.MOBILE_LOCKED_PITCH;
    } else {
      this.pitchGoal = THREE.MathUtils.clamp(this.pitchGoal + dy * 0.005, 0.36, 1.38);
    }
  }

  applyDragPan(dx: number, dy: number): void {
    const panScale = this.distance * 0.00145;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    this.targetGoal.x += (-dx * cosY - dy * sinY) * panScale;
    this.targetGoal.z += (dx * sinY - dy * cosY) * panScale;
  }

  applyPinchZoom(ratio: number): void {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    const clampedRatio = THREE.MathUtils.clamp(ratio, 0.75, 1.35);
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * clampedRatio, 110, 1750);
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

    if (manualPan && this.followBusId) {
      this.followBusId = null;
      onFollowCanceled?.();
    }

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

    if (this.followBusId) {
      const followed = getFollowedPos(this.followBusId);
      if (followed) {
        this.targetGoal.set(followed.x, 0, followed.z);
      } else {
        this.followBusId = null;
        onFollowCanceled?.();
      }
    }

    const damp = 1 - Math.exp(-10 * dt);
    this.target.lerp(this.targetGoal, damp);
    this.yaw += (this.yawGoal - this.yaw) * damp;
    this.pitch += (this.pitchGoal - this.pitch) * damp;
    this.distance += (this.distanceGoal - this.distance) * damp;

    const horiz = Math.cos(this.pitch) * this.distance;
    const camY = Math.sin(this.pitch) * this.distance;
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * horiz,
      camY,
      this.target.z + Math.cos(this.yaw) * horiz
    );
    this.camera.lookAt(this.target);

    const targetNear = Math.max(4, (this.distance - 150) * 0.06);
    const targetFar = Math.max(3500, this.distance * 4.2);
    if (
      Math.abs(targetNear - this.camera.near) / Math.max(1e-4, this.camera.near) > 0.01 ||
      Math.abs(targetFar - this.camera.far) / Math.max(1e-4, this.camera.far) > 0.01
    ) {
      this.camera.near = targetNear;
      this.camera.far = targetFar;
      this.camera.updateProjectionMatrix();
    }

    const nextBand = getZoomBand(this.distance);
    const zoomBandChanged = nextBand !== this.currentZoomBand;
    if (zoomBandChanged) {
      this.currentZoomBand = nextBand;
    }
    return { zoomBandChanged, zoomBand: this.currentZoomBand };
  }
}
