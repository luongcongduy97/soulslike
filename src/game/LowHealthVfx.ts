// src/game/LowHealthVfx.ts
import { audio } from '@/audio';
import type { GameHUD } from '@/ui/GameHUD';

export interface LowHealthVfxOptions {
  hud: GameHUD;
  /** HP fraction below which the warning starts (default 0.25). */
  threshold?: number;
}

/** Hysteresis: once active, HP must climb back above this much over the threshold to stop it. */
const EXIT_MARGIN = 0.04;
/** Where in the beat (0..1) the second thump lands. */
const DUB_AT = 0.3;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * Low-HP warning: a red edge vignette that pulses with a lub-dub heartbeat, plus the heartbeat sound. It starts below
 * `threshold` of max HP, gets stronger and faster as HP falls, and fades out smoothly when HP recovers, the player
 * dies, or the boss is felled. Pure feedback: no gameplay effect. Run on real time; call `reset()` on rest / respawn.
 */
export class LowHealthVfx {
  private readonly hud: GameHUD;
  private readonly threshold: number;
  private active = false;
  private strength = 0;
  private beat = 0;
  private shown = false;

  constructor(options: LowHealthVfxOptions) {
    this.hud = options.hud;
    this.threshold = options.threshold ?? 0.25;
  }

  /** `enabled` is false while the player is dead or the boss has been felled: the warning stops at once. */
  update(dt: number, hpFraction: number, enabled: boolean): void {
    const frac = clamp01(hpFraction);
    const wasActive = this.active;
    if (!enabled) this.active = false;
    else if (this.active) this.active = frac < this.threshold + EXIT_MARGIN;
    else this.active = frac < this.threshold;

    if (this.active && !wasActive) {
      this.beat = 0;
      this.thump(false);
    }

    // 0 at the threshold, 1 at 20% of the threshold's depth; the start is eased in by the smoothing below.
    const depth = clamp01((this.threshold - frac) / (this.threshold * 0.8));
    const target = this.active ? 0.3 + 0.7 * depth : 0;
    const rate = target > this.strength ? 3 : 2.2;
    this.strength += (target - this.strength) * (1 - Math.exp(-rate * dt));
    if (this.strength < 0.004 && target === 0) this.strength = 0;

    if (this.strength <= 0) {
      if (this.shown) {
        this.shown = false;
        this.hud.setLowHealth(0, 0);
      }
      this.beat = 0;
      return;
    }

    // 73 bpm at the threshold up to 104 bpm near death.
    const period = 60 / (60 + 44 * this.strength);
    const previous = this.beat;
    this.beat += dt / period;
    if (this.beat >= 1) {
      this.beat -= Math.floor(this.beat);
      if (this.active) this.thump(false);
    } else if (previous < DUB_AT && this.beat >= DUB_AT && this.active) {
      this.thump(true);
    }

    this.shown = true;
    this.hud.setLowHealth(this.strength, this.pulse());
  }

  /** Stops the warning immediately (rest / respawn). */
  reset(): void {
    this.active = false;
    this.strength = 0;
    this.beat = 0;
    this.shown = false;
    this.hud.setLowHealth(0, 0);
  }

  dispose(): void {
    this.hud.setLowHealth(0, 0);
  }

  /** Visual envelope of the beat: a sharp lub, then a softer dub. */
  private pulse(): number {
    const lub = Math.exp(-14 * this.beat);
    if (this.beat < DUB_AT) return lub;
    return Math.max(lub, 0.6 * Math.exp(-16 * (this.beat - DUB_AT)));
  }

  private thump(dub: boolean): void {
    const volume = 0.55 + 0.45 * this.strength;
    audio.play('heartbeat', dub ? { volume: volume * 0.65, pitch: 0.9 } : { volume });
  }
}