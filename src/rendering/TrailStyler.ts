// src/rendering/TrailStyler.ts
import type { CombatController } from '@/combat/CombatController';
import type { AttackKind, CombatEvent } from '@/combat/CombatTypes';
import type { WeaponTrail } from '@/rendering/WeaponTrail';

interface TrailStyle {
  readonly color: number;
  readonly core: number;
  readonly intensity: number;
  readonly opacity: number;
}

const BY_STEP: Readonly<Record<string, TrailStyle>> = {
  'light-1': { color: 0xffa94d, core: 0xfff1cf, intensity: 2.6, opacity: 1 },
  'light-2': { color: 0xffb866, core: 0xfff4da, intensity: 2.7, opacity: 1 },
  'light-3': { color: 0xff8a3a, core: 0xfff1cf, intensity: 3.4, opacity: 1 },
  'heavy-1': { color: 0xff6a2a, core: 0xffe0a0, intensity: 4.4, opacity: 1 },
};

const BY_KIND: Readonly<Record<AttackKind, TrailStyle>> = {
  light: { color: 0xffa94d, core: 0xfff1cf, intensity: 2.6, opacity: 1 },
  heavy: { color: 0xff6a2a, core: 0xffe0a0, intensity: 4.4, opacity: 1 },
};

/** The riposte cuts hot white-gold; a parry's swing is a cold steel-blue flash. */
const RIPOSTE_STYLE: TrailStyle = { color: 0xffd27a, core: 0xffffff, intensity: 5.4, opacity: 1 };
const PARRY_STYLE: TrailStyle = { color: 0x9ad0ff, core: 0xffffff, intensity: 3.8, opacity: 1 };

/** Fraction of the pulse lost per second (exponential). */
const PULSE_DECAY = 9;
const PULSE_BOOST = 0.9;

/**
 * Restyles a `WeaponTrail` per combo step (hotter and brighter for the finisher and heavy) and flares it for a
 * moment when a hit connects. It only writes the trail material's uniforms, so it works with both the procedural
 * sword and a model-mounted one.
 */
export class TrailStyler {
  private readonly trail: WeaponTrail;
  private readonly off: () => void;
  private baseIntensity = 2.6;
  private pulse = 0;

  constructor(combat: CombatController, trail: WeaponTrail) {
    this.trail = trail;
    this.off = combat.onEvent((event) => this.onEvent(event));
  }

  update(dt: number): void {
    if (this.pulse <= 0) return;
    this.pulse *= Math.exp(-PULSE_DECAY * dt);
    if (this.pulse < 0.01) this.pulse = 0;
    this.trail.uniforms.uIntensity.value = this.baseIntensity * (1 + this.pulse * PULSE_BOOST);
  }

  dispose(): void {
    this.off();
  }

  private onEvent(event: CombatEvent): void {
    if (event.type === 'attackStarted') {
      this.apply(BY_STEP[event.step.id] ?? BY_KIND[event.step.kind]);
    } else if (event.type === 'riposteStarted') {
      this.apply(RIPOSTE_STYLE);
    } else if (event.type === 'parryStarted') {
      this.apply(PARRY_STYLE);
    } else if (event.type === 'parried' || event.type === 'riposteHit') {
      this.pulse = 1.5;
    } else if (event.type === 'hit' && !event.result.dodged) {
      this.pulse = Math.min(1.5, this.pulse + (event.step.kind === 'heavy' || event.result.staggered ? 1.5 : 1));
    }
  }

  private apply(style: TrailStyle): void {
    const u = this.trail.uniforms;
    u.uColor.value.set(style.color);
    u.uCoreColor.value.set(style.core);
    u.uOpacity.value = style.opacity;
    this.baseIntensity = style.intensity;
    this.pulse = 0;
    u.uIntensity.value = style.intensity;
  }
}