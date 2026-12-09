import * as THREE from 'three';
import type { VisualEvent } from '../core';
import { freezeStaticSubtree, refreshObjectMatrix } from './sceneUtils';

interface FloatingPopupEntry {
  sprite: THREE.Sprite;
  tex: THREE.CanvasTexture;
  mat: THREE.SpriteMaterial;
  baseX: number;
  baseZ: number;
  age: number;
  duration: number;
  aspect: number;
}

/**
 * Manages rising 3D floating boarding/revenue popups above transit stops.
 */
export class FloatingPopupLayer {
  readonly root = new THREE.Group();
  private floatingPopups: FloatingPopupEntry[] = [];

  constructor() {
    freezeStaticSubtree(this.root);
  }

  pushVisualEvents(events: VisualEvent[]): void {
    for (const ev of events) {
      if (ev.kind !== 'boarding' || ev.x === undefined || ev.y === undefined) continue;
      const alighted = ev.alighted ?? 0;
      const boarded = ev.boarded ?? 0;
      const revCents = ev.revenueCents ?? 0;
      if (alighted === 0 && boarded === 0 && revCents === 0) continue;

      const tokens: Array<{ label: string; color: string }> = [];
      if (alighted > 0) tokens.push({ label: `↓${alighted}`, color: '#fbbf24' });
      if (boarded > 0) tokens.push({ label: `↑${boarded}`, color: '#38bdf8' });
      if (revCents > 0) {
        tokens.push({ label: `+€${(revCents / 100).toFixed(2)}`, color: '#34d399' });
      }
      if (tokens.length === 0) continue;

      const canvas = document.createElement('canvas');
      canvas.width = 360;
      canvas.height = 74;
      const ctx = canvas.getContext('2d')!;
      ctx.font = '800 30px "JetBrains Mono", monospace';
      const gap = 20;
      const widths = tokens.map((t) => ctx.measureText(t.label).width);
      const totalTextW =
        widths.reduce((a, b) => a + b, 0) + Math.max(0, tokens.length - 1) * gap;
      const boxW = Math.min(352, Math.max(120, totalTextW + 38));
      const boxX = (360 - boxW) * 0.5;

      ctx.fillStyle = 'rgba(11, 18, 33, 0.94)';
      ctx.strokeStyle = ev.color || '#38bdf8';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(boxX, 8, boxW, 58, 14);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let cursorX = (360 - totalTextW) * 0.5;
      for (let i = 0; i < tokens.length; i++) {
        ctx.fillStyle = tokens[i].color;
        ctx.fillText(tokens[i].label, cursorX, 38);
        cursorX += widths[i] + gap;
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 1,
        depthTest: false,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);

      const sameSpotCount = this.floatingPopups.filter(
        (p) => Math.hypot(p.baseX - ev.x!, p.baseZ - ev.y!) < 14 && p.age < 1.1
      ).length;
      const jitterX = ((sameSpotCount % 3) - 1) * 7;
      sprite.position.set(ev.x + jitterX, 15 + sameSpotCount * 4, ev.y);
      sprite.renderOrder = 32;
      sprite.matrixAutoUpdate = false;
      sprite.matrixWorldAutoUpdate = false;
      this.root.add(sprite);
      refreshObjectMatrix(sprite);

      this.floatingPopups.push({
        sprite,
        tex,
        mat,
        baseX: ev.x + jitterX,
        baseZ: ev.y,
        age: 0,
        duration: 2.6,
        aspect: 360 / 74,
      });

      while (this.floatingPopups.length > 26) {
        const oldest = this.floatingPopups.shift();
        if (oldest) {
          this.root.remove(oldest.sprite);
          oldest.tex.dispose();
          oldest.mat.dispose();
        }
      }
    }
  }

  update(dt: number, cameraDistance: number): void {
    if (this.floatingPopups.length === 0) return;
    const zoomFactor = THREE.MathUtils.clamp(cameraDistance / 280, 0.9, 3.1);
    for (let i = this.floatingPopups.length - 1; i >= 0; i--) {
      const p = this.floatingPopups[i];
      p.age += dt;
      if (p.age >= p.duration) {
        this.root.remove(p.sprite);
        p.tex.dispose();
        p.mat.dispose();
        this.floatingPopups.splice(i, 1);
        continue;
      }
      const t = p.age / p.duration;
      const easeOut = 1 - Math.pow(1 - t, 2.4);
      const y = 14 + easeOut * (18 + zoomFactor * 8);
      p.sprite.position.set(p.baseX, y, p.baseZ);
      const h = 8.4 * zoomFactor;
      p.sprite.scale.set(h * p.aspect, h, 1);
      refreshObjectMatrix(p.sprite);
      p.mat.opacity = t > 0.62 ? Math.max(0, 1 - (t - 0.62) / 0.38) : 1;
    }
  }

  dispose(): void {
    for (const p of this.floatingPopups) {
      this.root.remove(p.sprite);
      p.tex.dispose();
      p.mat.dispose();
    }
    this.floatingPopups = [];
  }
}
