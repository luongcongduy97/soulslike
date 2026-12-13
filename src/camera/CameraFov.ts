// src/camera/CameraFov.ts
import type * as THREE from 'three/webgpu';

export type FovKickKind = 'parry' | 'riposte' | 'victory';

interface KickSpec {
  /** Peak FOV change in degrees: negative punches in (tighter), positive pulls out (wider). */
  readonly peak: number;
  /** Seconds to reach the peak, hold it, and ease back to the base FOV. */
  readonly rise: number;
  readonly hold: number;
  readonly fall: number;
  /** A weaker kick never replaces a stronger one that is still playing. */
  readonly priority: number;
}

/** Tuning lives here. Keep peaks small: the effect should be felt, not seen. */
const KICKS: Readonly<Record<FovKickKind, KickSpec>> = {
  parry: { peak: -2.5, rise: 0.05, hold: 0.04, fall: 0.3, priority: 1 },
  riposte: { peak: -5, rise: 0.07, hold: 0.14, fall: 0.55, priority: 2 },
  victory: { peak: 4, rise: 0.9, hold: 0.8, fall: 1.9, priority: 3 },
};

const easeOut = (u: number): number => 1 - (1 - u) * (1 - u);
const smoothstep = (u: number): number => u * u * (3 - 2 * u);

/**
 * Brief field-of-view kicks on top of the camera's base FOV. It only writes `camera.fov`, so it composes with the
 * third-person controller, lock-on and `CameraShake`. Run it on real (not hit-stopped) time: the punch-in on a parry
 * or riposte is meant to play during the freeze. Call `update(dt)` then `apply(camera)` once per frame, early, so
 * lock-on projection and rendering both see the same FOV.
 */
export class CameraFov {
  /** Global multiplier, 0 disables. Defaults to 0.4 when the OS asks for reduced motion. */
  scale = 1;

  private readonly base: number;
  private spec: KickSpec | null = null;
  private from = 0;
  private time = 0;
  private offset = 0;

  constructor(camera: THREE.PerspectiveCamera) {
    this.base = camera.fov;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.scale = 0.4;
    }
  }

  /** Current offset from the base FOV, in degrees (before `scale`). */
  get current(): number {
    return this.offset;
  }

  kick(kind: FovKickKind): void {
    const next = KICKS[kind];
    if (this.spec && next.priority < this.spec.priority) return;
    // Start from wherever the FOV is now, so back-to-back kicks never pop.
    this.from = this.offset;
    this.spec = next;
    this.time = 0;
  }

  update(dt: number): void {
    const spec = this.spec;
    if (!spec) {
      this.offset = 0;
      return;
    }
    this.time += dt;
    const t = this.time;
    if (t < spec.rise) {
      this.offset = this.from + (spec.peak - this.from) * easeOut(t / spec.rise);
    } else if (t < spec.rise + spec.hold) {
      this.offset = spec.peak;
    } else if (t < spec.rise + spec.hold + spec.fall) {
      this.offset = spec.peak * (1 - smoothstep((t - spec.rise - spec.hold) / spec.fall));
    } else {
      this.spec = null;
      this.offset = 0;
    }
  }

  apply(camera: THREE.PerspectiveCamera): void {
    const fov = this.base + this.offset * this.scale;
    if (Math.abs(fov - camera.fov) < 1e-3) return;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  /** Drops any kick in progress (rest / respawn); the next `apply` restores the base FOV. */
  reset(): void {
    this.spec = null;
    this.offset = 0;
    this.from = 0;
    this.time = 0;
  }
}