// src/ai/BossTypes.ts
import type * as THREE from 'three/webgpu';
import type { AttackKind, DamageResult } from '@/combat/CombatTypes';

export type BossState =
  | 'idle' | 'chase' | 'strafe' | 'guard' | 'telegraph' | 'attack' | 'recovery' | 'roar' | 'stagger' | 'dead';
export type BossPhase = 1 | 2;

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
  /** Reuse another attack's animation clips / poses (by attack id), so a new attack needs no new clips in `boss.glb`. */
  readonly animAs?: string;
}

/** Per-attack tuning applied in phase 2. Omitted fields mean "unchanged". */
export interface BossAttackScale {
  readonly damage?: number;
  readonly poise?: number;
  /** Multiplier on the hit shape's reach: arc range, circle radius or line length. */
  readonly size?: number;
}

/** The shockwave that goes off at the moment of the phase-2 roar's burst. */
export interface BossBurstConfig {
  /** Flat radius around the boss, in metres. Roll i-frames, a parry, or standing outside it all avoid it. */
  readonly radius: number;
  readonly damage: number;
  readonly poiseDamage: number;
  /** How far (metres) the hit shoves the player straight away from the boss. */
  readonly knockback: number;
}

/** Reactive guard: the boss raises its guard when the player commits to an attack in front of it. */
export interface BossGuardConfig {
  /** Flat distance within which a starting player attack can make the boss guard. */
  readonly triggerRange: number;
  /** Chance (0..1) it actually guards when a player attack starts in range. */
  readonly chance: number;
  /** The boss only guards when it is facing the player to within this many degrees. */
  readonly facingDegrees: number;
  /** Seconds after raising before blocks count (a quick first strike still lands). */
  readonly raiseTime: number;
  readonly minDuration: number;
  readonly maxDuration: number;
  /** The guard drops this long after the player stops attacking (once `minDuration` has passed). */
  readonly idleExit: number;
  /** Seconds before the boss may guard again. */
  readonly cooldown: number;
  /** Front arc (degrees) in which blows are blocked; hits from outside it (flanking) land normally. */
  readonly arcDegrees: number;
  /** Blocked light hit: multiplier on HP damage and on posture damage. */
  readonly blockDamageScale: number;
  readonly blockPostureScale: number;
  /** A heavy attack breaks the guard: multipliers on HP and posture damage, then this long open (seconds). */
  readonly breakDamageScale: number;
  readonly breakPostureScale: number;
  readonly breakRecovery: number;
  /** Posture multiplier on a flanking hit while the boss is guarding. */
  readonly flankPostureScale: number;
  /** Blocked light hits in one guard before the boss answers with a counter swing. */
  readonly counterAfterHits: number;
  /** Wind-up (seconds) of that counter: short, but it is still telegraphed and can be dodged or parried. */
  readonly counterTelegraph: number;
}

export interface BossPhase2Config {
  /** Phase 2 starts when HP falls to this fraction of max HP. */
  readonly hpFraction: number;
  /** Length of the transition roar, and how far into it the burst fires (seconds). */
  readonly transitionDuration: number;
  readonly burstTime: number;
  /**
   * How much faster every attack plays out in phase 2: wind-up, swing, hit window and forward step all take
   * 1 / scale as long (1.18 = about 18% faster; the lunge keeps its distance). Recovery is tuned separately.
   */
  readonly attackSpeedScale: number;
  /** Floor (seconds) for a chained follow-up's wind-up, so even the quickest link stays readable. */
  readonly minChainTelegraph: number;
  readonly burst: BossBurstConfig;
  /**
   * Attacks that exist only in phase 2. They are authored at phase-2 speed (no further scaling) and join the pick
   * pool when the phase changes; `reset()` returns the boss to phase 1 and with it to the base pool.
   */
  readonly extraAttacks: readonly BossAttackConfig[];
  /** Multiplier on every attack's recovery time (below 1 = faster, ~0.82 is 18% faster). */
  readonly recoveryScale: number;
  /** Multiplier on the pause between attacks. */
  readonly cooldownScale: number;
  /** Multiplier on chase and strafe speed. */
  readonly moveSpeedScale: number;
  /** Chance a finished attack chains straight into a follow-up; each further link multiplies it by `chainFalloff`. */
  readonly chainChance: number;
  readonly chainFalloff: number;
  /** Most follow-ups in a row. */
  readonly maxChain: number;
  /** Wind-up multiplier for chained follow-ups (they are quicker, but always still telegraphed). */
  readonly chainTelegraphScale: number;
  /** Which attacks may follow which, by attack id. Attacks not listed never chain. */
  readonly chains: Readonly<Record<string, readonly string[]>>;
  readonly attackScale: Readonly<Record<string, BossAttackScale>>;
}

/** How hits build the boss's posture meter (the existing poise meter, shown to the player as a rising bar). */
export interface BossPostureConfig {
  /** Seconds after a player hit during which the next hit still counts as sustained pressure. */
  readonly pressureWindow: number;
  /** Extra posture damage per consecutive pressured hit (0.12 = +12% each). */
  readonly pressureBonus: number;
  readonly maxPressureStacks: number;
  /** Posture damage multiplier while the boss is recovering from an attack (the punish window). */
  readonly recoveryMultiplier: number;
  /** A posture-broken boss accepts a riposte only after this many seconds of stagger. */
  readonly riposteReadyAfter: number;
  /** ...and only while at least this much stagger remains. Must exceed the player's `riposteHitTime`. */
  readonly riposteMinRemaining: number;
  /** Seconds the boss stays down after taking the riposte, before it recovers with posture reset. */
  readonly riposteRecovery: number;
  /** Posture damage a parry deals: `parryPostureBase + attack.poiseDamage * parryPostureScale`. */
  readonly parryPostureBase: number;
  readonly parryPostureScale: number;
  /** Seconds a parried (interrupted, not broken) boss is open before it recovers. */
  readonly parryRecovery: number;
  /** Peak speed (m/s) of the shove away from the player when parried; decays to 0 over a third of a second. */
  readonly parryPushback: number;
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
  phase2: BossPhase2Config;
  posture: BossPostureConfig;
  guard: BossGuardConfig;
  attacks: readonly BossAttackConfig[];
}

export const DEFAULT_BOSS_CONFIG: BossConfig = {
  name: 'Ashen Warden',
  maxHp: 450,
  maxPoise: 120,
  poiseRegenDelay: 4,
  poiseRegenPerSec: 12,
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
  phase2: {
    hpFraction: 0.5,
    transitionDuration: 2.2,
    burstTime: 1.1,
    extraAttacks: [
      {
        // Closes the gap in a straight rush with the sword raised, then slams it down in a wide fiery burst.
        // The clips are the slam's (`animAs`), and the strike lands at the same moment of the clip as the slam's.
        id: 'rushslam', label: 'Ashen Rush-Slam', animAs: 'slam', minRange: 4.5, maxRange: 9, weight: 2.5,
        telegraphTime: 0.95, duration: 1.1, swingStart: 0.34, swingEnd: 0.52, hitWindow: [0.52, 0.68],
        recoveryTime: 1.15, damage: 46, poiseDamage: 55,
        stepSpeed: 18, stepStart: 0.04, stepDuration: 0.46,
        shape: { kind: 'circle', forward: 2.5, radius: 3.0 },
      },
    ],
    attackSpeedScale: 1.18,
    minChainTelegraph: 0.4,
    burst: { radius: 6, damage: 28, poiseDamage: 30, knockback: 3.5 },
    recoveryScale: 0.72,
    cooldownScale: 0.62,
    moveSpeedScale: 1.18,
    chainChance: 0.6,
    chainFalloff: 0.6,
    maxChain: 2,
    chainTelegraphScale: 0.6,
    chains: { sweep: ['slam', 'sweep'], thrust: ['slam'] },
    attackScale: { slam: { damage: 1.15, poise: 1.2, size: 1.27 } },
  },
  posture: {
    pressureWindow: 1.6,
    pressureBonus: 0.12,
    maxPressureStacks: 3,
    recoveryMultiplier: 1.2,
    riposteReadyAfter: 0.15,
    riposteMinRemaining: 0.7,
    riposteRecovery: 0.75,
    parryPostureBase: 25,
    parryPostureScale: 0.8,
    parryRecovery: 1.3,
    parryPushback: 7,
  },
  guard: {
    triggerRange: 4.2,
    chance: 0.55,
    facingDegrees: 55,
    raiseTime: 0.15,
    minDuration: 0.7,
    maxDuration: 2.0,
    idleExit: 0.55,
    cooldown: 3.5,
    arcDegrees: 120,
    blockDamageScale: 0.2,
    blockPostureScale: 0.35,
    breakDamageScale: 0.6,
    breakPostureScale: 1.6,
    breakRecovery: 0.8,
    flankPostureScale: 1.25,
    counterAfterHits: 3,
    counterTelegraph: 0.3,
  },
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
  const p = config.phase2;
  if (!(p.hpFraction > 0 && p.hpFraction < 1)) throw new Error('BossConfig.phase2.hpFraction must be between 0 and 1');
  if (p.burstTime < 0 || p.burstTime >= p.transitionDuration) {
    throw new Error('BossConfig.phase2.burstTime must be inside the transition');
  }
  if (p.chainTelegraphScale <= 0 || p.recoveryScale <= 0 || p.attackSpeedScale <= 0) {
    throw new Error('BossConfig.phase2 scales must be positive');
  }
  if (p.burst.radius <= 0 || p.burst.damage < 0 || p.burst.knockback < 0) throw new Error('BossConfig.phase2.burst is invalid');
  const known = new Set(config.attacks.map((a) => a.id));
  for (const a of p.extraAttacks) {
    if (known.has(a.id)) throw new Error(`BossConfig.phase2.extraAttacks: "${a.id}" duplicates a base attack`);
    if (a.hitWindow[0] > a.hitWindow[1] || a.hitWindow[1] > a.duration || a.swingEnd < a.swingStart || a.swingEnd > a.duration) {
      throw new Error(`Boss attack "${a.id}" has an invalid hit or swing window`);
    }
    if (a.animAs !== undefined && !known.has(a.animAs)) {
      throw new Error(`Boss attack "${a.id}": animAs "${a.animAs}" is not a base attack`);
    }
  }
  const guard = config.guard;
  if (guard.raiseTime >= guard.minDuration || guard.minDuration > guard.maxDuration || guard.counterAfterHits < 1) {
    throw new Error('BossConfig.guard timings are invalid');
  }
  const post = config.posture;
  if (post.riposteMinRemaining + post.riposteReadyAfter >= config.staggerDuration) {
    throw new Error('BossConfig.posture riposte window does not fit inside staggerDuration');
  }
  const ids = new Set(config.attacks.map((a) => a.id));
  for (const [from, follows] of Object.entries(p.chains)) {
    if (!ids.has(from)) throw new Error(`BossConfig.phase2.chains: unknown attack "${from}"`);
    for (const to of follows) {
      if (!ids.has(to)) throw new Error(`BossConfig.phase2.chains: unknown follow-up "${to}"`);
    }
  }
  return config;
};

export type BossEvent =
  | { type: 'aggro' }
  | { type: 'stateChanged'; from: BossState; to: BossState }
  /** `chain` is 0 for a fresh attack and 1+ for a phase-2 follow-up chained straight off the previous attack. */
  | { type: 'telegraph'; attack: BossAttackConfig; chain?: number }
  | { type: 'attackStarted'; attack: BossAttackConfig }
  /** Fired when the hit window opens; `point` is the ground impact point for VFX. */
  | { type: 'strike'; attack: BossAttackConfig; point: THREE.Vector3 }
  | { type: 'hitTarget'; attack: BossAttackConfig; result: DamageResult }
  | { type: 'damaged'; amount: number; result: DamageResult }
  | { type: 'staggered' }
  | { type: 'recovered' }
  | { type: 'died' }
  /** Phase change begins: the boss stops what it is doing and roars for `duration` seconds. */
  | { type: 'phaseTransition'; phase: BossPhase; duration: number; burstTime: number; burstRadius: number }
  /** The roar's burst moment (`burstTime` into the transition): ignition, shockwave, camera shake. */
  | { type: 'phaseBurst'; phase: BossPhase; radius: number }
  /** The burst's shockwave reached the player; `result` says whether it hit, was dodged by i-frames, or was parried. */
  | { type: 'burstHit'; result: DamageResult }
  /** Posture broke: the boss is down and open to a critical riposte (fires right after 'staggered'). */
  | { type: 'postureBroken' }
  /** The player parried this attack: it is cancelled; `broke` is true when the parry also broke posture. */
  | { type: 'parried'; attack: BossAttackConfig; broke: boolean }
  /** A critical riposte landed on the posture-broken boss. */
  | { type: 'riposted'; result: DamageResult }
  /** The boss raised its guard / dropped it (`broken`: a heavy attack broke through). */
  | { type: 'guardStarted' }
  | { type: 'guardEnded'; broken: boolean }
  /** A frontal player hit landed on the guard: blocked (light) or `broken` (heavy). */
  | { type: 'guardBlock'; broken: boolean; kind: AttackKind }
  | { type: 'reset' };