// src/combat/CombatTypes.ts
import type * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';

export type CombatState = 'idle' | 'move' | 'dodge' | 'attack' | 'drink' | 'hitstun' | 'stagger' | 'dead';
export type AttackKind = 'light' | 'heavy';
export type CombatAction = 'dodge' | 'flask' | AttackKind;

export interface DamageSource {
  readonly id: string;
  readonly position: THREE.Vector3;
}

export interface DamageResult {
  applied: number;
  dodged: boolean;
  staggered: boolean;
  killed: boolean;
}

export interface Damageable extends DamageSource {
  readonly collider: RAPIER.Collider;
  readonly hurtRadius: number;
  readonly isAlive: boolean;
  /** `hitDirection` is horizontal, normalized, and points away from the attacker. */
  applyDamage(amount: number, poiseDamage: number, hitDirection: THREE.Vector3, source: DamageSource): DamageResult;
}

export interface ComboStepConfig {
  readonly id: string;
  readonly kind: AttackKind;
  readonly duration: number;
  /** Seconds since step start during which the hitbox is live. */
  readonly hitWindow: readonly [start: number, end: number];
  /** Window in which a buffered input chains into `next` (and dodge-cancel opens at `from`). */
  readonly chainWindow: readonly [from: number, until: number];
  /** Indices into `CombatConfig.steps`. */
  readonly next: Readonly<Partial<Record<AttackKind, number>>>;
  readonly staminaCost: number;
  readonly damage: number;
  readonly poiseDamage: number;
  readonly range: number;
  readonly arcDegrees: number;
  /** Initial m/s of the forward lunge; decays linearly to 0 over `lungeDuration`. */
  readonly lungeImpulse: number;
  readonly lungeStart: number;
  readonly lungeDuration: number;
  readonly hitstopDuration: number;
}

export interface CombatConfig {
  maxHp: number;
  maxStamina: number;
  staminaRegenPerSec: number;
  staminaRegenDelay: number;
  /** If true any action is allowed while stamina > 0 (Souls style); otherwise stamina must cover the cost. */
  allowOverspend: boolean;
  inputBufferTime: number;

  dodgeCost: number;
  dodgeDuration: number;
  dodgeSpeed: number;
  backstepSpeedScale: number;
  iFrameStart: number;
  iFrameEnd: number;
  /** Time into a dodge after which a new dodge/attack may start. */
  dodgeActionableAt: number;

  maxPoise: number;
  poiseRegenDelay: number;
  poiseRegenPerSec: number;
  hitstunDuration: number;
  staggerDuration: number;
  hitstunKnockback: number;
  staggerKnockback: number;
  damagedHitstop: number;

  verticalReach: number;
  lungeStopDistance: number;
  aimTurnRate: number;

  maxFlasks: number;
  /** HP restored per flask, applied at `flaskHealTime`. */
  flaskHeal: number;
  flaskDuration: number;
  flaskHealTime: number;
  /** Movement speed multiplier while drinking. */
  flaskMoveScale: number;

  steps: readonly ComboStepConfig[];
  entry: Readonly<Record<AttackKind, number>>;
}

export const DEFAULT_COMBAT_CONFIG: CombatConfig = {
  maxHp: 100,
  maxStamina: 100,
  staminaRegenPerSec: 40,
  staminaRegenDelay: 0.8,
  allowOverspend: true,
  inputBufferTime: 0.4,

  dodgeCost: 20,
  dodgeDuration: 0.5,
  dodgeSpeed: 9,
  backstepSpeedScale: 0.75,
  iFrameStart: 0.05,
  iFrameEnd: 0.32,
  dodgeActionableAt: 0.38,

  maxPoise: 40,
  poiseRegenDelay: 3,
  poiseRegenPerSec: 20,
  hitstunDuration: 0.35,
  staggerDuration: 0.9,
  hitstunKnockback: 3,
  staggerKnockback: 5.5,
  damagedHitstop: 0.08,

  verticalReach: 1.4,
  lungeStopDistance: 1.3,
  aimTurnRate: 10,

  maxFlasks: 3,
  flaskHeal: 60,
  flaskDuration: 1.1,
  flaskHealTime: 0.6,
  flaskMoveScale: 0.35,

  steps: [
    {
      id: 'light-1', kind: 'light', duration: 0.6, hitWindow: [0.14, 0.26], chainWindow: [0.3, 0.55],
      next: { light: 1, heavy: 3 }, staminaCost: 14, damage: 20, poiseDamage: 15, range: 2.0, arcDegrees: 110,
      lungeImpulse: 8, lungeStart: 0.04, lungeDuration: 0.22, hitstopDuration: 0.07,
    },
    {
      id: 'light-2', kind: 'light', duration: 0.62, hitWindow: [0.15, 0.27], chainWindow: [0.32, 0.57],
      next: { light: 2, heavy: 3 }, staminaCost: 14, damage: 22, poiseDamage: 15, range: 2.0, arcDegrees: 110,
      lungeImpulse: 8, lungeStart: 0.04, lungeDuration: 0.22, hitstopDuration: 0.07,
    },
    {
      id: 'light-3', kind: 'light', duration: 0.9, hitWindow: [0.24, 0.38], chainWindow: [0.55, 0.8],
      next: {}, staminaCost: 20, damage: 32, poiseDamage: 30, range: 2.3, arcDegrees: 140,
      lungeImpulse: 10, lungeStart: 0.08, lungeDuration: 0.25, hitstopDuration: 0.1,
    },
    {
      id: 'heavy-1', kind: 'heavy', duration: 1.1, hitWindow: [0.46, 0.62], chainWindow: [0.85, 1.05],
      next: {}, staminaCost: 28, damage: 45, poiseDamage: 50, range: 2.4, arcDegrees: 120,
      lungeImpulse: 12, lungeStart: 0.32, lungeDuration: 0.2, hitstopDuration: 0.14,
    },
  ],
  entry: { light: 0, heavy: 3 },
};

export const createCombatConfig = (overrides: Partial<CombatConfig> = {}): CombatConfig => {
  const config: CombatConfig = { ...DEFAULT_COMBAT_CONFIG, ...overrides };
  const valid = (i: number): boolean => Number.isInteger(i) && i >= 0 && i < config.steps.length;
  if (config.steps.length === 0) throw new Error('CombatConfig.steps must not be empty');
  if (!valid(config.entry.light) || !valid(config.entry.heavy)) throw new Error('CombatConfig.entry index out of range');
  for (const step of config.steps) {
    for (const index of Object.values(step.next)) {
      if (!valid(index)) throw new Error(`Combo step "${step.id}" has an invalid next index`);
    }
  }
  return config;
};

/** Movement the combat layer imposes on a character; `active` false means free locomotion. */
export interface MotionOverride {
  active: boolean;
  readonly velocity: THREE.Vector3;
  /** Yaw to face, or null to hold the current facing. */
  facingYaw: number | null;
  turnRate: number;
  /** Multiplier on player-controlled movement speed while `active` is false (1 = normal). */
  moveScale: number;
}

/** What a combatant must expose to `CombatController` (player controller now, enemy AI bodies in Phase 5). */
export interface CombatActor {
  readonly id: string;
  readonly collider: RAPIER.Collider;
  /** Capsule center after the latest fixed step. */
  readonly physicsPosition: THREE.Vector3;
  readonly facingYaw: number;
  /** World-space horizontal desired move direction (zero when none). */
  readonly inputDirection: THREE.Vector3;
}

export type CombatEvent =
  | { type: 'stateChanged'; from: CombatState; to: CombatState }
  | { type: 'attackStarted'; step: ComboStepConfig; index: number }
  | { type: 'dodgeStarted'; backstep: boolean }
  | { type: 'hit'; target: Damageable; result: DamageResult; step: ComboStepConfig }
  | { type: 'damaged'; amount: number; result: DamageResult; source: DamageSource }
  | { type: 'dodgedAttack'; source: DamageSource }
  | { type: 'staminaDenied'; action: CombatAction }
  | { type: 'flaskStarted'; remaining: number }
  | { type: 'healed'; amount: number }
  | { type: 'flaskDenied'; reason: 'empty' | 'full' }
  | { type: 'flaskInterrupted' }
  | { type: 'died' };