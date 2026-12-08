/**
 * Procedural Web Audio API synthesizer for crisp, non-fatiguing transit game audio.
 * Zero external audio file dependencies.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private unlocked = false;

  constructor() {
    if (typeof window !== 'undefined') {
      const unlock = () => {
        if (this.unlocked) return;
        const ctx = this.ensureContext();
        if (ctx) {
          if (ctx.state === 'suspended') {
            void ctx.resume();
          }
          // Play a 1-sample silent buffer to satisfy iOS Safari WebKit audio unlock policy
          try {
            const buf = ctx.createBuffer(1, 1, 22050);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            src.start(0);
          } catch {
            // Ignore if browser blocks before gesture completes
          }
          this.unlocked = true;
          window.removeEventListener('pointerdown', unlock, true);
          window.removeEventListener('touchstart', unlock, true);
        }
      };
      window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
      window.addEventListener('touchstart', unlock, { capture: true, passive: true });
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(next: boolean): void {
    this.muted = next;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0,
    endFreq?: number
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playStopPlaced(): void {
    this.playTone(420, 0.09, 'triangle', 0.09, 0, 560);
    this.playTone(630, 0.11, 'sine', 0.06, 0.04);
  }

  playRouteConnected(): void {
    this.playTone(392, 0.11, 'triangle', 0.08, 0);
    this.playTone(523.25, 0.13, 'triangle', 0.08, 0.06);
    this.playTone(659.25, 0.16, 'sine', 0.07, 0.11);
  }

  playVehicleDeployed(): void {
    this.playTone(220, 0.12, 'sawtooth', 0.035, 0, 290);
    this.playTone(440, 0.14, 'triangle', 0.06, 0.05);
  }

  playPassengerDelivered(): void {
    this.playTone(784, 0.07, 'sine', 0.032, 0);
    this.playTone(1046.5, 0.09, 'sine', 0.028, 0.045);
  }

  playWarning(): void {
    this.playTone(310, 0.14, 'triangle', 0.07, 0, 260);
    this.playTone(260, 0.18, 'triangle', 0.06, 0.16, 220);
  }

  playCityEvent(): void {
    this.playTone(330, 0.12, 'sine', 0.06, 0);
    this.playTone(440, 0.18, 'sine', 0.06, 0.1);
  }

  playError(): void {
    this.playTone(190, 0.12, 'sawtooth', 0.04, 0, 140);
  }
}
