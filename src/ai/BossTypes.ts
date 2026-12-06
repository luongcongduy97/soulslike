// src/ai/BossTypes.ts
import type * as THREE from 'three/webgpu';
import type { DamageResult } from '@/combat/CombatTypes';

export type BossState = 'idle' | 'chase' | 'strafe' | 'telegraph' | 'attack' | 'recovery' | 'stagger' | 'dead';

/** Flat (XZ) hit shapes, all measured from the boss centre along its locked aim direction. */
export type BossHitShape =
  | { readonly kind: 'arc'; readonly range: number; readonly arcDegrees: number }
  | { readonly kind: 'circle'; readonly forward: number; readonly radius: number }
  | { readonly kind: 'line'; readonly length: number; readonly width: number };

export interface BossAttackConfig {
  readonly id: string;
  readonly label: string;
  /** Flat centre-to-centre distance band in which the boss may choose this attack. */
  readonly minRange: number;
  readonly maxRange: number;
  readonly weight: number;
  /** Wind-up (glow + pose) before the attack phase; the player's dodge cue. */
  readonly telegraphTime: number;
  /** Length of the attack phase. */
  readonly duration: number;
  /** Seconds into the attack phase when the swing starts and when it reaches its strike pose. */
  readonly swingStart: number;
  readonly swingEnd: number;
  readonly hitWindow: readonly [start: number, end: number];
  /** Punish window after the attack phase. */
  readonly recoveryTime: number;
  readonly damage: number;
  readonly poiseDamage: number;
  /** Forward step: initial m/s, decaying linearly to 0 over `stepDuration`. */
  readonly stepSpeed: number;
  readonly stepStart: number;
  readonly stepDuration: number;
  readonly shape: BossHitShape;
}

export interface BossConfig {
  name: string;
  maxHp: number;
  maxPoise: number;
  poiseRegenDelay: number;
  poiseRegenPerSec: number;
  staggerDuration: number;
  /** Damage multiplier while staggered. */
  staggerDamageMultiplier: number;
  aggroRange: number;
  chaseSpeed: number;
  strafeSpeed: number;
  /** Turn rate (rad/s) while moving; kept low so the boss can be outmanoeuvred. */
  turnRate: number;
  /** Turn rate while winding up, until `trackingFraction` of the telegraph has passed. */
  telegraphTurnRate: number;
  trackingFraction: number;
  preferredRange: readonly [min: number, max: number];
  attackCooldown: readonly [min: number, max: number];
  strafeSwitchTime: readonly [min: number, max: number];
  verticalReach: number;
  dissolveDuration: number;
  attacks: readonly BossAttackConfig[];
}

export const DEFAULT_BOSS_CONFIG: BossConfig = {
  name: 'Ashen Warden',
  maxHp: 450,
  maxPoise: 100,
  poiseRegenDelay: 4,
  poiseRegenPerSec: 20,
  staggerDuration: 2.6,
  staggerDamageMultiplier: 1.35,
  aggroRange: 11,
  chaseSpeed: 3.6,
  strafeSpeed: 2.0,
  turnRate: 3.2,
  telegraphTurnRate: 2.2,
  trackingFraction: 0.6,
  preferredRange: [3.0, 5.0],
  attackCooldown: [0.5, 1.1],
  strafeSwitchTime: [1.5, 3.0],
  verticalReach: 1.8,
  dissolveDuration: 2.4,
  attacks: [
    {
      id: 'sweep', label: 'Wide Sweep', minRange: 0, maxRange: 4.2, weight: 3,
      telegraphTime: 0.75, duration: 0.62, swingStart: 0, swingEnd: 0.26, hitWindow: [0.08, 0.26],
      recoveryTime: 0.95, damage: 28, poiseDamage: 30,
      stepSpeed: 3.5, stepStart: 0.05, stepDuration: 0.3,
      shape: { kind: 'arc', range: 3.2, arcDegrees: 150 },
    },
    {
      id: 'slam', label: 'Overhead Slam', minRange: 0, maxRange: 4.6, weight: 2,
      telegraphTime: 1.05, duration: 0.95, swingStart: 0.3, swingEnd: 0.5, hitWindow: [0.46, 0.6],
      recoveryTime: 1.2, damage: 42, poiseDamage: 50,
      stepSpeed: 2.5, stepStart: 0.3, stepDuration: 0.2,
      shape: { kind: 'circle', forward: 2.4, radius: 2.2 },
    },
    {
      id: 'thrust', label: 'Lunging Thrust', minRange: 4.0, maxRange: 9, weight: 3,
      telegraphTime: 0.7, duration: 0.7, swingStart: 0.08, swingEnd: 0.26, hitWindow: [0.2, 0.34],
      recoveryTime: 1.0, damage: 32, poiseDamage: 35,
      stepSpeed: 20, stepStart: 0.08, stepDuration: 0.3,
      shape: { kind: 'line', length: 4.2, width: 1.0 },
    },
  ],
};

export const createBossConfig = (overrides: Partial<BossConfig> = {}): BossConfig => {
  const config: BossConfig = { ...DEFAULT_BOSS_CONFIG, ...overrides };
  if (config.attacks.length === 0) throw new Error('BossConfig.attacks must not be empty');
  for (const a of config.attacks) {
    if (a.hitWindow[0] > a.hitWindow[1] || a.hitWindow[1] > a.duration) {
      throw new Error(`Boss attack "${a.id}" has an invalid hit window`);
    }
    if (a.swingEnd < a.swingStart || a.swingEnd > a.duration) {
      throw new Error(`Boss attack "${a.id}" has an invalid swing window`);
    }
  }
  return config;
};

export type BossEvent =
  | { type: 'aggro' }
  | { type: 'stateChanged'; from: BossState; to: BossState }
  | { type: 'telegraph'; attack: BossAttackConfig }
  | { type: 'attackStarted'; attack: BossAttackConfig }
  /** Fired when the hit window opens; `point` is the ground impact point for VFX. */
  | { type: 'strike'; attack: BossAttackConfig; point: THREE.Vector3 }
  | { type: 'hitTarget'; attack: BossAttackConfig; result: DamageResult }
  | { type: 'damaged'; amount: number; result: DamageResult }
  | { type: 'staggered' }
  | { type: 'recovered' }
  | { type: 'died' }
  | { type: 'reset' };