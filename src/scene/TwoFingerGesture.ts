export interface TwoFingerGestureDelta {
  /** Multiplicative distance factor for CameraRig.applyPinchZoom (1 when zoom is locked/inactive) */
  zoomRatio: number;
  /** Signed twist angle delta in radians (+ = clockwise in screen space, 0 when rotation is locked/inactive) */
  twistDeltaRad: number;
  /** Two-finger midpoint screen-space pan delta in CSS pixels */
  panDx: number;
  panDy: number;
  zoomUnlocked: boolean;
  rotateUnlocked: boolean;
}

export interface TwoFingerGestureConfig {
  /** Safety floor for distance between two fingers (px) */
  minSpanPx: number;
  /** Minimum finger separation required to unlock rotation (px) to avoid noisy atan2 jitter */
  minRotateSpanPx: number;
  /** Small midpoint deadzone before two-finger panning activates (px) */
  panDeadzonePx: number;
  /** Base log-scale deviation to unlock zoom when rotation is still locked (~6%) */
  zoomBaseLogThresh: number;
  /** Base pixel span change required alongside scale ratio to unlock zoom (px) */
  zoomBasePxThresh: number;
  /** Higher log-scale deviation required to unlock zoom once rotation is already active (~15%) */
  zoomGuardedLogThresh: number;
  /** Higher pixel span change required to unlock zoom once rotation is already active (px) */
  zoomGuardedPxThresh: number;
  /** Base angle delta (rad) to unlock rotation when zoom is still locked (~9.2 deg) */
  rotateBaseRad: number;
  /** Higher angle delta (rad) required to unlock rotation once zoom is already active (~17.2 deg) */
  rotateGuardedRad: number;
}

export const DEFAULT_TWO_FINGER_CONFIG: TwoFingerGestureConfig = {
  minSpanPx: 16,
  minRotateSpanPx: 44,
  panDeadzonePx: 2,
  zoomBaseLogThresh: Math.log(1.06),
  zoomBasePxThresh: 10,
  zoomGuardedLogThresh: Math.log(1.15),
  zoomGuardedPxThresh: 22,
  rotateBaseRad: (9.2 * Math.PI) / 180,
  rotateGuardedRad: (17.2 * Math.PI) / 180,
};

function wrapAngleDelta(deltaRad: number): number {
  let d = deltaRad;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Pure, DOM-free two-finger touch gesture recognizer with Google Maps-style
 * independent axis thresholds and cross-axis resistance ("force" guard).
 *
 * - Zoom and rotation unlock independently once intentional motion exceeds a deadzone.
 * - Once one axis is active, the other axis requires a stronger deliberate gesture to unlock,
 *   preventing accidental spin during pinch-to-zoom or accidental zoom during two-finger twist.
 * - Unlocking re-anchors the baseline on the unlock frame so transitions never jump.
 * - Two-finger midpoint panning tracks smoothly throughout the gesture.
 */
export class TwoFingerGesture {
  private readonly cfg: TwoFingerGestureConfig;

  private active = false;
  private startDist = 0;
  private prevDist = 0;
  private prevAngle = 0;
  private cumAngleRad = 0;
  private startMidX = 0;
  private startMidY = 0;
  private prevMidX = 0;
  private prevMidY = 0;

  private zoomUnlocked = false;
  private rotateUnlocked = false;
  private panUnlocked = false;

  constructor(config: Partial<TwoFingerGestureConfig> = {}) {
    this.cfg = { ...DEFAULT_TWO_FINGER_CONFIG, ...config };
  }

  isActive(): boolean {
    return this.active;
  }

  isZoomUnlocked(): boolean {
    return this.zoomUnlocked;
  }

  isRotateUnlocked(): boolean {
    return this.rotateUnlocked;
  }

  begin(ax: number, ay: number, bx: number, by: number): void {
    const dx = bx - ax;
    const dy = by - ay;
    const dist = Math.max(this.cfg.minSpanPx, Math.hypot(dx, dy));
    const angle = Math.atan2(dy, dx);
    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;

    this.active = true;
    this.startDist = dist;
    this.prevDist = dist;
    this.prevAngle = angle;
    this.cumAngleRad = 0;
    this.startMidX = midX;
    this.startMidY = midY;
    this.prevMidX = midX;
    this.prevMidY = midY;
    this.zoomUnlocked = false;
    this.rotateUnlocked = false;
    this.panUnlocked = false;
  }

  reset(): void {
    this.active = false;
    this.startDist = 0;
    this.prevDist = 0;
    this.prevAngle = 0;
    this.cumAngleRad = 0;
    this.startMidX = 0;
    this.startMidY = 0;
    this.prevMidX = 0;
    this.prevMidY = 0;
    this.zoomUnlocked = false;
    this.rotateUnlocked = false;
    this.panUnlocked = false;
  }

  update(ax: number, ay: number, bx: number, by: number): TwoFingerGestureDelta {
    if (!this.active) {
      this.begin(ax, ay, bx, by);
      return {
        zoomRatio: 1,
        twistDeltaRad: 0,
        panDx: 0,
        panDy: 0,
        zoomUnlocked: false,
        rotateUnlocked: false,
      };
    }

    const dx = bx - ax;
    const dy = by - ay;
    const dist = Math.max(this.cfg.minSpanPx, Math.hypot(dx, dy));
    const angle = Math.atan2(dy, dx);
    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;

    // 1. Two-finger midpoint pan (keeps map anchored beneath fingertips)
    let panDx = 0;
    let panDy = 0;
    if (!this.panUnlocked) {
      if (Math.hypot(midX - this.startMidX, midY - this.startMidY) >= this.cfg.panDeadzonePx) {
        this.panUnlocked = true;
        this.prevMidX = midX;
        this.prevMidY = midY;
      }
    } else {
      panDx = midX - this.prevMidX;
      panDy = midY - this.prevMidY;
      this.prevMidX = midX;
      this.prevMidY = midY;
    }

    // 2. Track shortest-arc unwrapped rotation continuously across +/-pi
    const stepAngle = wrapAngleDelta(angle - this.prevAngle);
    this.prevAngle = angle;
    this.cumAngleRad += stepAngle;

    // 3. Evaluate independent zoom unlock with cross-axis resistance if rotation is already active
    let zoomRatio = 1;
    if (!this.zoomUnlocked) {
      const logScaleDev = Math.abs(Math.log(dist / this.startDist));
      const spanPxDev = Math.abs(dist - this.startDist);
      const reqLog = this.rotateUnlocked
        ? this.cfg.zoomGuardedLogThresh
        : this.cfg.zoomBaseLogThresh;
      const reqPx = this.rotateUnlocked
        ? this.cfg.zoomGuardedPxThresh
        : this.cfg.zoomBasePxThresh;

      if (logScaleDev >= reqLog && spanPxDev >= reqPx) {
        this.zoomUnlocked = true;
        // Re-anchor on unlock frame for zero-jump start
        this.prevDist = dist;
      }
    } else {
      zoomRatio = this.prevDist / dist;
      this.prevDist = dist;
    }

    // 4. Evaluate independent rotation unlock with cross-axis resistance if zoom is already active
    let twistDeltaRad = 0;
    if (!this.rotateUnlocked) {
      const reqRad = this.zoomUnlocked
        ? this.cfg.rotateGuardedRad
        : this.cfg.rotateBaseRad;

      if (dist >= this.cfg.minRotateSpanPx && Math.abs(this.cumAngleRad) >= reqRad) {
        this.rotateUnlocked = true;
        // Zero-jump unlock frame: prevAngle is already anchored to current angle
      }
    } else {
      twistDeltaRad = stepAngle;
    }

    return {
      zoomRatio,
      twistDeltaRad,
      panDx,
      panDy,
      zoomUnlocked: this.zoomUnlocked,
      rotateUnlocked: this.rotateUnlocked,
    };
  }
}
