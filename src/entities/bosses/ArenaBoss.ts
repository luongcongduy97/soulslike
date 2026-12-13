// src/entities/bosses/ArenaBoss.ts
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';
import type { AttackIntent, Damageable, DamageResult, DamageSource, HitOptions, Riposteable } from '@/combat/CombatTypes';
import { createBossConfig } from '@/ai/BossTypes';
import type { BossAttackConfig, BossConfig, BossEvent, BossPhase, BossState } from '@/ai/BossTypes';
import type { AttackKind } from '@/combat/CombatTypes';
import { buildPhase2Attacks } from '@/ai/BossPhase';
import type { Phase2Attacks } from '@/ai/BossPhase';
import type { AnimatedActor } from '@/character/AnimatedActor';
import type { BossAnimState } from '@/assets/ModelSpecs';
import { BossModelRig } from '@/entities/bosses/BossModelRig';
import type { BossSkin } from '@/entities/bosses/BossSkin';
import { turnToward, wrapAngle } from '@/utils/math';

const HALF_HEIGHT = 0.8;
const RADIUS = 0.6;
const CENTER_OFFSET = 1.4;
const STOP_PADDING = 0.25;
const FACING_TOLERANCE = 0.5;
const DEG = Math.PI / 180;
/** Seconds a parry shove lasts. */
const PUSH_DURATION = 0.3;

type BossListener = (event: BossEvent) => void;

export interface ArenaBossOptions {
  /** Feet position of the spawn point; `reset()` returns here. */
  position: THREE.Vector3;
  /** Initial facing; the boss model faces +z at yaw 0. */
  yaw?: number;
  id?: string;
  config?: Partial<BossConfig>;
  /** Return true to freeze the boss (e.g. while the player is in hitstop). */
  isFrozen?: () => boolean;
  /** What the boss can read about the player's offence; with it, the boss guards against attacks it sees coming. */
  threat?: AttackIntent;
  /** Loaded boss `.glb` (from `AnimatedActor.tryCreate`). Omit or pass null to keep the procedural rig. */
  actor?: AnimatedActor<BossAnimState> | null;
  /** Enemy materials for the `.glb` (the one whose `remap` the actor was created with). Required with `actor`. */
  skin?: BossSkin | null;
}

const range = (r: readonly [number, number]): number => r[0] + Math.random() * (r[1] - r[0]);

/**
 * Mini-boss: kinematic character body + procedural rig (or a `.glb` model), driven by a telegraph-based state machine.
 * Call `fixedUpdate` inside the physics step and `update` once per frame.
 */
export class ArenaBoss implements Riposteable {
  readonly id: string;
  /** Active tuning. Only `applyConfig` replaces it (difficulty), and only from a calm moment followed by `reset()`. */
  config: BossConfig;
  /** Capsule centre after the latest fixed step; this is what `Damageable.position` exposes. */
  readonly position = new THREE.Vector3();
  /** Root object (feet at its origin) for `LockOnSystem`. */
  readonly object: THREE.Object3D;
  readonly lockOffset = new THREE.Vector3(0, 1.9, 0);
  readonly hurtRadius = RADIUS;
  readonly collider: RAPIER.Collider;
  readonly rig: BossModelRig;
  onDied: (() => void) | null = null;
  onRespawned: (() => void) | null = null;

  private readonly physics: PhysicsWorld;
  private readonly target: Damageable;
  private readonly isFrozen: (() => boolean) | undefined;
  private readonly body: RAPIER.RigidBody;
  private readonly kcc: RAPIER.KinematicCharacterController;
  private readonly spawn = new THREE.Vector3();
  private readonly spawnYaw: number;
  private readonly previous = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly listeners = new Set<BossListener>();

  private _hp: number;
  private _poise: number;
  private _state: BossState = 'idle';
  private stateTime = 0;
  private poiseDelay = 0;
  private cooldown = 0.6;
  private strafeDir = 1;
  private strafeTimer = 0;
  private yaw: number;
  private aimYaw: number;
  private engaged = false;
  private attack: BossAttackConfig | null = null;
  private lastAttackId = '';
  private attackResolved = false;
  private strikeEmitted = false;
  private verticalSpeed = 0;
  private grounded = false;
  private speed = 0;
  private _phase: BossPhase = 1;
  /** HP crossed the phase-2 threshold while staggered: the roar starts when the stagger ends. */
  private phase2Pending = false;
  private burstEmitted = false;
  /** Follow-ups chained off the current attack sequence (phase 2). */
  private chainDepth = 0;
  private phase2Attacks: Phase2Attacks;
  /** The riposte for the current posture break has landed (one per break). */
  private riposted = false;
  /** Seconds into the stagger at which it ends; cut short when a riposte lands. */
  private staggerLimit: number;
  /** Consecutive player hits landed inside the pressure window, and the seconds left in that window. */
  private pressureStacks = 0;
  private pressureTimer = 0;
  /** Shove away from the player after being parried: direction, peak speed and seconds left. */
  private readonly pushDir = new THREE.Vector3();
  private pushSpeed = 0;
  private pushTimer = 0;
  /** Reactive guard: seconds until it may guard again, blocked light hits this guard, seconds since the player last swung. */
  private guardCooldown = 0;
  private guardHits = 0;
  private guardIdle = 0;
  private guardBroken = false;
  private readonly threat: AttackIntent | undefined;
  private targetWasAttacking = false;
  private playerAttackStarted = false;

  constructor(physics: PhysicsWorld, scene: THREE.Object3D, target: Damageable, options: ArenaBossOptions) {
    this.physics = physics;
    this.target = target;
    this.isFrozen = options.isFrozen;
    this.threat = options.threat;
    this.id = options.id ?? 'boss-warden';
    this.config = createBossConfig(options.config);
    this.phase2Attacks = buildPhase2Attacks(this.config);
    this.staggerLimit = this.config.staggerDuration;
    this._hp = this.config.maxHp;
    this._poise = this.config.maxPoise;
    this.spawn.copy(options.position);
    this.spawnYaw = options.yaw ?? 0;
    this.yaw = this.spawnYaw;
    this.aimYaw = this.spawnYaw;

    this.rig = new BossModelRig(scene, {
      actor: options.actor ?? null,
      skin: options.skin ?? null,
      attacks: this.config.attacks,
      staggerDuration: this.config.staggerDuration,
      chaseSpeed: this.config.chaseSpeed,
      strafeSpeed: this.config.strafeSpeed,
      roarDuration: this.config.phase2.transitionDuration,
    });
    this.object = this.rig.root;

    this.position.set(options.position.x, options.position.y + CENTER_OFFSET, options.position.z);
    this.previous.copy(this.position);

    const world = physics.world;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.position.x, this.position.y, this.position.z),
    );
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);

    this.kcc = world.createCharacterController(0.02);
    this.kcc.setUp({ x: 0, y: 1, z: 0 });
    this.kcc.setSlideEnabled(true);
    this.kcc.setMaxSlopeClimbAngle(45 * (Math.PI / 180));
    this.kcc.setMinSlopeSlideAngle(50 * (Math.PI / 180));
    this.kcc.enableAutostep(0.4, 0.2, false);
    this.kcc.enableSnapToGround(0.3);

    this.syncObject(1);
  }

  get name(): string { return this.config.name; }
  get hp(): number { return this._hp; }
  get maxHp(): number { return this.config.maxHp; }
  get poise(): number { return this._poise; }
  get maxPoise(): number { return this.config.maxPoise; }
  get state(): BossState { return this._state; }
  get isAlive(): boolean { return this._state !== 'dead'; }
  get isLockable(): boolean { return this._state !== 'dead'; }
  get isEngaged(): boolean { return this.engaged && this._state !== 'dead'; }
  get currentAttack(): BossAttackConfig | null { return this.attack; }
  get phase(): BossPhase { return this._phase; }
  /** True during the phase-change roar: nothing damages the boss until it ends. */
  get isInvulnerable(): boolean { return this._state === 'roar'; }
  /** True while the boss holds its guard up (frontal hits are blocked; heavies and flanking break through). */
  get isGuarding(): boolean { return this._state === 'guard'; }
  /** 0..1 progress of the roar toward its burst (0 outside the roar, and once the burst has gone off). */
  get burstProgress(): number {
    if (this._state !== 'roar' || this.burstEmitted) return 0;
    return Math.min(1, this.stateTime / Math.max(this.config.phase2.burstTime, 1e-3));
  }
  /** HP at (or below) which phase 2 begins; handy for a boss-bar marker. */
  get phase2Threshold(): number { return this.config.maxHp * this.config.phase2.hpFraction; }
  get facingYaw(): number { return this.yaw; }
  /** Posture is the poise meter seen from the other side: 0 = steady, `maxPosture` = about to break. */
  get posture(): number { return this.config.maxPoise - this._poise; }
  get maxPosture(): number { return this.config.maxPoise; }
  /** True for the whole posture-broken stagger. */
  get postureBroken(): boolean { return this._state === 'stagger'; }
  /** Posture-broken and open to a critical riposte (not before `riposteReadyAfter`, not once too little stagger is left). */
  get isRiposteReady(): boolean {
    if (this._state !== 'stagger' || this.riposted) return false;
    const p = this.config.posture;
    return this.stateTime >= p.riposteReadyAfter && this.stateTime <= this.staggerLimit - p.riposteMinRemaining;
  }

  onEvent(listener: BossListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * Swaps in another tuning (a difficulty). The tuned phase-2 copies are rebuilt from it. Call `reset()` right
   * after, from a calm moment (resting at the grace): HP, posture and the pose all restart from the new numbers.
   * Keep attack ids, stagger length, move speeds and the roar length unchanged: the rig was fitted to them.
   */
  applyConfig(config: BossConfig): void {
    this.config = config;
    this.phase2Attacks = buildPhase2Attacks(config);
  }

  /** Full reset to the spawn point: full health, intact, idle and un-aggroed. */
  reset(): void {
    const wasDead = this._state === 'dead';
    this._hp = this.config.maxHp;
    this._poise = this.config.maxPoise;
    this.poiseDelay = 0;
    this.attack = null;
    this.engaged = false;
    this.cooldown = 0.6;
    this._phase = 1;
    this.phase2Pending = false;
    this.burstEmitted = false;
    this.chainDepth = 0;
    this.riposted = false;
    this.pressureStacks = 0;
    this.pressureTimer = 0;
    this.pushTimer = 0;
    this.guardCooldown = 0;
    this.guardHits = 0;
    this.guardIdle = 0;
    this.guardBroken = false;
    this.targetWasAttacking = false;
    this.playerAttackStarted = false;
    this.staggerLimit = this.config.staggerDuration;
    this.verticalSpeed = 0;
    this.velocity.set(0, 0, 0);
    this.yaw = this.spawnYaw;
    this.aimYaw = this.spawnYaw;
    this.position.set(this.spawn.x, this.spawn.y + CENTER_OFFSET, this.spawn.z);
    this.previous.copy(this.position);
    this.body.setTranslation(this.position, true);
    this.collider.setEnabled(true);
    this.rig.reset();
    this.setState('idle');
    this.syncObject(1);
    if (wasDead) this.onRespawned?.();
    this.emit({ type: 'reset' });
  }

  /** Damageable entry point, called by the player's attacks. */
  applyDamage(
    amount: number,
    poiseDamage: number,
    _hitDirection: THREE.Vector3,
    source: DamageSource,
    options?: HitOptions,
  ): DamageResult {
    const result: DamageResult = { applied: 0, dodged: false, staggered: false, killed: false };
    if (this._state === 'dead') return result;

    // The phase-change roar is untouchable: no HP, no posture, no hit-stop. `invulnerable` lets the player's
    // feedback play a deflection clink instead of a hit.
    if (this._state === 'roar') {
      result.dodged = true;
      result.invulnerable = true;
      return result;
    }

    if (!this.engaged) this.engage();

    const staggered = this._state === 'stagger';
    // While guarding: a frontal light hit is blocked, a frontal heavy breaks the guard, a flanking hit is not stopped
    // (it lands for full damage, with extra posture pressure). Outside the guard this is null and nothing changes.
    const g = this.config.guard;
    const guard = this.guardOutcome(source, options);
    const hpScale = staggered
      ? this.config.staggerDamageMultiplier
      : guard === 'block' ? g.blockDamageScale : guard === 'break' ? g.breakDamageScale : 1;
    const postureScale = guard === 'block'
      ? g.blockPostureScale
      : guard === 'break' ? g.breakPostureScale : guard === 'flank' ? g.flankPostureScale : 1;

    result.applied = Math.min(this._hp, Math.max(0, amount) * hpScale);
    this._hp -= result.applied;
    this.rig.trigger(staggered ? 1 : guard === 'block' ? 0.3 : 0.7);
    if (guard === 'block') result.blocked = true;

    if (!staggered) {
      this._poise -= this.scalePosture(poiseDamage) * postureScale;
      this.poiseDelay = this.config.poiseRegenDelay;
    }

    if (this._hp <= 0) {
      result.killed = true;
      this.die();
    } else if (!staggered && this._poise <= 0) {
      result.staggered = true;
      this.enterStagger();
    } else if (guard === 'block' || guard === 'break') {
      this.onGuardHit(guard === 'break', options?.attackKind ?? 'light');
    }

    if (this._hp > 0 && this._phase === 1 && this._hp <= this.phase2Threshold) this.requestPhase2();

    this.emit({ type: 'damaged', amount: result.applied, result });
    return result;
  }

  /**
   * Critical riposte on the posture-broken boss (`Riposteable`): bypasses poise, takes the stagger damage multiplier,
   * resets posture at once and shortens the stagger to `riposteRecovery`. One riposte per posture break.
   */
  applyRiposte(amount: number, _hitDirection: THREE.Vector3, _source: DamageSource): DamageResult {
    const result: DamageResult = { applied: 0, dodged: false, staggered: false, killed: false };
    if (this._state !== 'stagger' || this.riposted) return result;

    this.riposted = true;
    result.applied = Math.min(this._hp, Math.max(0, amount) * this.config.staggerDamageMultiplier);
    this._hp -= result.applied;
    this._poise = this.config.maxPoise;
    this.poiseDelay = this.config.poiseRegenDelay;
    this.pressureStacks = 0;
    this.pressureTimer = 0;
    this.staggerLimit = Math.min(this.staggerLimit, this.stateTime + this.config.posture.riposteRecovery);
    this.rig.trigger(1);

    if (this._hp <= 0) {
      result.killed = true;
      this.die();
    } else if (this._phase === 1 && this._hp <= this.phase2Threshold) {
      this.requestPhase2();
    }

    this.emit({ type: 'damaged', amount: result.applied, result });
    this.emit({ type: 'riposted', result });
    return result;
  }

  /** Call inside the physics fixed-step callback. */
  fixedUpdate(dt: number): void {
    if (this.isFrozen?.()) {
      this.previous.copy(this.position);
      return;
    }
    this.previous.copy(this.position);
    this.stateTime += dt;
    if (this.pressureTimer > 0) this.pressureTimer -= dt;
    if (this.guardCooldown > 0) this.guardCooldown -= dt;
    const attacking = this.threat?.isAttacking ?? false;
    this.playerAttackStarted = attacking && !this.targetWasAttacking;
    this.targetWasAttacking = attacking;
    this.velocity.set(0, 0, 0);

    if (this._state !== 'dead') {
      this.updateAI(dt);
      this.regenerate(dt);
    }
    if (this.pushTimer > 0) {
      this.pushTimer = Math.max(0, this.pushTimer - dt);
      this.velocity.addScaledVector(this.pushDir, this.pushSpeed * (this.pushTimer / PUSH_DURATION));
    }
    this.integrate(dt);
  }

  /** Per frame: interpolates the body and animates the rig. `alpha` is `physics.alpha`. */
  update(dt: number, alpha: number): void {
    this.syncObject(alpha);
    this.rig.update(dt, {
      state: this._state,
      stateTime: this.stateTime,
      attack: this.attack,
      speed: this.speed,
      frozen: this.isFrozen?.() ?? false,
    });
  }

  dispose(): void {
    this.listeners.clear();
    this.physics.world.removeCharacterController(this.kcc);
    this.physics.world.removeRigidBody(this.body);
    this.rig.dispose();
  }

  // --- AI -------------------------------------------------------------------

  private updateAI(dt: number): void {
    switch (this._state) {
      case 'idle':
        this.updateIdle();
        break;
      case 'chase':
      case 'strafe':
        this.updateLocomotion(dt);
        break;
      case 'guard':
        this.updateGuard(dt);
        break;
      case 'telegraph':
        this.updateTelegraph(dt);
        break;
      case 'attack':
        this.updateAttack();
        break;
      case 'recovery':
        this.updateRecovery();
        break;
      case 'roar':
        this.updateRoar(dt);
        break;
      case 'stagger':
        this.updateStagger();
        break;
      case 'dead':
        break;
    }
  }

  private flatDistance(): number {
    return Math.hypot(this.target.position.x - this.position.x, this.target.position.z - this.position.z);
  }

  private yawToTarget(): number {
    return Math.atan2(this.target.position.x - this.position.x, this.target.position.z - this.position.z);
  }

  private engage(): void {
    this.engaged = true;
    this.emit({ type: 'aggro' });
    if (this._state === 'idle') this.setState('chase');
  }

  private updateIdle(): void {
    if (this.target.isAlive && this.flatDistance() <= this.config.aggroRange) this.engage();
  }

  private updateLocomotion(dt: number): void {
    const c = this.config;
    const speedScale = this._phase === 2 ? c.phase2.moveSpeedScale : 1;
    if (!this.target.isAlive) {
      this.engaged = false;
      this.setState('idle');
      return;
    }

    const toTarget = this.yawToTarget();
    this.yaw = turnToward(this.yaw, toTarget, c.turnRate * dt);
    const dist = this.flatDistance();
    this.cooldown -= dt;

    if (this.considerGuard(dist, toTarget)) return;

    if (this.cooldown <= 0 && Math.abs(wrapAngle(toTarget - this.yaw)) < FACING_TOLERANCE) {
      const choice = this.pickAttack(dist);
      if (choice) {
        this.beginTelegraph(choice);
        return;
      }
    }

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const [minRange, maxRange] = c.preferredRange;

    if (dist > maxRange) {
      this.setState('chase');
      this.velocity.set(fx * c.chaseSpeed * speedScale, 0, fz * c.chaseSpeed * speedScale);
      return;
    }

    this.setState('strafe');
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
      this.strafeTimer = range(c.strafeSwitchTime);
    }
    const tangentX = Math.cos(this.yaw) * this.strafeDir;
    const tangentZ = -Math.sin(this.yaw) * this.strafeDir;
    const radial = dist < minRange ? -0.8 : 0;
    this.velocity.set(
      (tangentX + fx * radial) * c.strafeSpeed * speedScale,
      0,
      (tangentZ + fz * radial) * c.strafeSpeed * speedScale,
    );
  }

  private pickAttack(dist: number): BossAttackConfig | null {
    // Phase 2 adds its own attacks to the pool (and `reset()` drops back to phase 1, so they leave with it).
    const pool = this._phase === 2 ? [...this.config.attacks, ...this.config.phase2.extraAttacks] : this.config.attacks;
    let total = 0;
    const weights: number[] = [];
    for (const a of pool) {
      let w = dist >= a.minRange && dist <= a.maxRange ? a.weight : 0;
      if (a.id === this.lastAttackId) w *= 0.35;
      weights.push(w);
      total += w;
    }
    if (total <= 0) return null;
    let roll = Math.random() * total;
    for (let i = 0; i < weights.length; i++) {
      roll -= weights[i] ?? 0;
      if (roll <= 0) return pool[i] ?? null;
    }
    return null;
  }

  private beginTelegraph(attack: BossAttackConfig): void {
    // Phase 2 swaps in the tuned copy (same id), so the rig, VFX and audio all see the faster recovery and wider slam.
    this.startTelegraph(this._phase === 2 ? (this.phase2Attacks.standard.get(attack.id) ?? attack) : attack);
  }

  private startTelegraph(attack: BossAttackConfig): void {
    this.attack = attack;
    this.chainDepth = 0;
    this.aimYaw = this.yaw;
    this.setState('telegraph');
    this.emit({ type: 'telegraph', attack, chain: 0 });
  }

  private updateTelegraph(dt: number): void {
    const a = this.attack;
    if (!a) {
      this.setState('strafe');
      return;
    }
    if (this.stateTime < a.telegraphTime * this.config.trackingFraction) {
      this.yaw = turnToward(this.yaw, this.yawToTarget(), this.config.telegraphTurnRate * dt);
    }
    if (this.stateTime >= a.telegraphTime) {
      this.aimYaw = this.yaw;
      this.attackResolved = false;
      this.strikeEmitted = false;
      this.lastAttackId = a.id;
      this.setState('attack');
      this.emit({ type: 'attackStarted', attack: a });
    }
  }

  private updateAttack(): void {
    const a = this.attack;
    if (!a) {
      this.setState('strafe');
      return;
    }
    const t = this.stateTime;

    const stepTime = t - a.stepStart;
    if (stepTime >= 0 && stepTime < a.stepDuration && this.flatDistance() > RADIUS + this.target.hurtRadius + STOP_PADDING) {
      const speed = a.stepSpeed * (1 - stepTime / a.stepDuration);
      this.velocity.set(Math.sin(this.aimYaw) * speed, 0, Math.cos(this.aimYaw) * speed);
    }

    if (!this.strikeEmitted && t >= a.hitWindow[0]) {
      this.strikeEmitted = true;
      this.emit({ type: 'strike', attack: a, point: this.impactPoint(a) });
    }
    if (!this.attackResolved && t >= a.hitWindow[0] && t <= a.hitWindow[1] && this.testHit(a)) {
      this.attackResolved = true;
      const dx = this.target.position.x - this.position.x;
      const dz = this.target.position.z - this.position.z;
      const direction = new THREE.Vector3(dx, 0, dz);
      if (direction.lengthSq() > 1e-6) direction.normalize();
      else direction.set(Math.sin(this.aimYaw), 0, Math.cos(this.aimYaw));
      const result = this.target.applyDamage(a.damage, a.poiseDamage, direction, this);
      this.emit({ type: 'hitTarget', attack: a, result });
      if (result.parried) {
        this.beParried(a, direction);
        return;
      }
    }

    if (t >= a.duration) this.finishAttack(a);
  }

  private updateRecovery(): void {
    const a = this.attack;
    if (!a || this.stateTime >= a.recoveryTime) {
      this.attack = null;
      const pacing = this._phase === 2 ? this.config.phase2.cooldownScale : 1;
      this.cooldown = range(this.config.attackCooldown) * pacing;
      this.setState(this.target.isAlive ? 'strafe' : 'idle');
    }
  }

  private updateStagger(): void {
    if (this.stateTime >= this.staggerLimit) {
      this._poise = this.config.maxPoise;
      this.cooldown = 0.5;
      this.setState('strafe');
      this.emit({ type: 'recovered' });
      if (this.phase2Pending) this.beginPhaseTransition();
    }
  }

  private enterStagger(): void {
    this.attack = null;
    this._poise = 0;
    this.riposted = false;
    this.staggerLimit = this.config.staggerDuration;
    this.setState('stagger');
    this.emit({ type: 'staggered' });
    this.emit({ type: 'postureBroken' });
  }

  /**
   * Turns a hit's poise damage into posture damage: sustained pressure (hits landing inside `pressureWindow` of each
   * other) adds up to `maxPressureStacks * pressureBonus`, and hitting the boss while it recovers from an attack counts extra.
   */
  private scalePosture(base: number): number {
    const p = this.config.posture;
    if (this.pressureTimer <= 0) this.pressureStacks = 0;
    let scale = 1 + Math.min(this.pressureStacks, p.maxPressureStacks) * p.pressureBonus;
    if (this._state === 'recovery') scale *= p.recoveryMultiplier;
    this.pressureStacks += 1;
    this.pressureTimer = p.pressureWindow;
    return Math.max(0, base) * scale;
  }

  /**
   * The player deflected this attack: it is cancelled mid-swing, the boss is shoved back and takes posture damage
   * (`parryPostureBase + poiseDamage * parryPostureScale`). Enough posture breaks it (riposte window); otherwise it
   * is left open for `parryRecovery` seconds, where hits count the recovery posture bonus.
   */
  private beParried(a: BossAttackConfig, direction: THREE.Vector3): void {
    const p = this.config.posture;
    this.attackResolved = true;
    this.poiseDelay = this.config.poiseRegenDelay;
    this._poise -= p.parryPostureBase + a.poiseDamage * p.parryPostureScale;
    this.rig.trigger(1);
    this.pushDir.copy(direction).multiplyScalar(-1);
    this.pushSpeed = p.parryPushback;
    this.pushTimer = PUSH_DURATION;

    const broke = this._poise <= 0;
    this.emit({ type: 'parried', attack: a, broke });
    if (broke) {
      this.enterStagger();
    } else {
      this.attack = { ...a, recoveryTime: p.parryRecovery };
      this.setState('recovery');
    }
  }

  // --- Guard ------------------------------------------------------------------

  /** `block` / `break` for a frontal hit on a raised guard, `flank` for one from outside the guard arc, else null. */
  private guardOutcome(source: DamageSource, options?: HitOptions): 'block' | 'break' | 'flank' | null {
    if (this._state !== 'guard') return null;
    const g = this.config.guard;
    if (this.stateTime < g.raiseTime) return null;
    const dx = source.position.x - this.position.x;
    const dz = source.position.z - this.position.z;
    const frontal = dx * dx + dz * dz < 1e-6
      || Math.abs(wrapAngle(Math.atan2(dx, dz) - this.yaw)) <= g.arcDegrees * DEG * 0.5;
    if (!frontal) return 'flank';
    return options?.attackKind === 'heavy' ? 'break' : 'block';
  }

  /** Neutral / strafing and a player attack just started in front of it: maybe raise the guard. */
  private considerGuard(dist: number, toTarget: number): boolean {
    const g = this.config.guard;
    if (!this.playerAttackStarted || this.guardCooldown > 0 || !this.target.isAlive) return false;
    if (dist > g.triggerRange) return false;
    if (Math.abs(wrapAngle(toTarget - this.yaw)) > g.facingDegrees * DEG) return false;
    if (Math.random() >= g.chance) return false;

    this.guardHits = 0;
    this.guardIdle = 0;
    this.guardBroken = false;
    this.setState('guard');
    this.emit({ type: 'guardStarted' });
    return true;
  }

  private updateGuard(dt: number): void {
    const g = this.config.guard;
    if (!this.target.isAlive) {
      this.engaged = false;
      this.setState('idle');
      return;
    }
    // Keeps its front to the player.
    this.yaw = turnToward(this.yaw, this.yawToTarget(), this.config.turnRate * 1.4 * dt);
    this.guardIdle = (this.threat?.isAttacking ?? false) ? 0 : this.guardIdle + dt;
    if (this.stateTime >= g.maxDuration || (this.stateTime >= g.minDuration && this.guardIdle >= g.idleExit)) {
      this.cooldown = 0.3;
      this.setState('strafe');
    }
  }

  /** A hit landed on the raised guard: a heavy breaks it (the boss is left open), lights add up to a counter swing. */
  private onGuardHit(broken: boolean, kind: AttackKind): void {
    this.guardIdle = 0;
    this.emit({ type: 'guardBlock', broken, kind });
    if (broken) {
      this.guardBroken = true;
      const base = this.config.attacks[0];
      if (base) {
        this.attack = { ...base, recoveryTime: this.config.guard.breakRecovery };
        this.setState('recovery');
      } else {
        this.setState('strafe');
      }
      return;
    }
    this.guardHits += 1;
    if (this.guardHits >= this.config.guard.counterAfterHits) this.startCounter();
  }

  /** Reckless light-attack spam into the guard is answered with a quick sweep: still telegraphed, so dodge or parry it. */
  private startCounter(): void {
    const base = (this._phase === 2 ? this.phase2Attacks.standard.get('sweep') : undefined)
      ?? this.config.attacks.find((a) => a.id === 'sweep');
    if (!base || this.flatDistance() > base.maxRange) return;
    this.startTelegraph({ ...base, label: 'Counter Sweep', telegraphTime: this.config.guard.counterTelegraph });
  }

  private onGuardLeft(): void {
    this.guardCooldown = this.config.guard.cooldown;
    this.guardHits = 0;
    this.guardIdle = 0;
    this.emit({ type: 'guardEnded', broken: this.guardBroken });
    this.guardBroken = false;
  }

  private die(): void {
    this.attack = null;
    this.phase2Pending = false;
    this._hp = 0;
    this.setState('dead');
    this.collider.setEnabled(false);
    this.rig.startDissolve(this.config.dissolveDuration);
    this.onDied?.();
    this.emit({ type: 'died' });
  }

  private regenerate(dt: number): void {
    if (this._state === 'stagger' || this._poise >= this.config.maxPoise) return;
    if (this.poiseDelay > 0) this.poiseDelay -= dt;
    else this._poise = Math.min(this.config.maxPoise, this._poise + this.config.poiseRegenPerSec * dt);
  }

  // --- Phase 2 --------------------------------------------------------------

  /** HP crossed the threshold: roar now, or right after the current stagger so the player keeps their punish window. */
  private requestPhase2(): void {
    if (this._state === 'stagger') {
      this.phase2Pending = true;
      return;
    }
    this.beginPhaseTransition();
  }

  private beginPhaseTransition(): void {
    const p = this.config.phase2;
    this._phase = 2;
    this.phase2Pending = false;
    this.attack = null;
    this.chainDepth = 0;
    this.burstEmitted = false;
    this._poise = this.config.maxPoise;
    this.engaged = true;
    this.setState('roar');
    this.emit({
      type: 'phaseTransition',
      phase: 2,
      duration: p.transitionDuration,
      burstTime: p.burstTime,
      burstRadius: p.burst.radius,
    });
  }

  private updateRoar(dt: number): void {
    const p = this.config.phase2;
    if (!this.target.isAlive) {
      this.engaged = false;
      this.setState('idle');
      return;
    }
    // Squares up to the player while roaring, slowly enough to stay readable.
    this.yaw = turnToward(this.yaw, this.yawToTarget(), this.config.telegraphTurnRate * 0.6 * dt);
    if (!this.burstEmitted && this.stateTime >= p.burstTime) {
      this.burstEmitted = true;
      this.emit({ type: 'phaseBurst', phase: 2, radius: p.burst.radius });
      this.burstBlast();
    }
    if (this.stateTime >= p.transitionDuration) {
      this.cooldown = 0.45;
      this.setState('strafe');
    }
  }

  /**
   * The roar's burst: a radial shockwave around the boss. Anyone inside `burst.radius` takes damage and is shoved
   * straight away. It goes through the normal `applyDamage` path, so roll i-frames dodge it and a well-timed parry
   * deflects it (no damage, no shove); standing outside the radius avoids it too.
   */
  private burstBlast(): void {
    const b = this.config.phase2.burst;
    const target = this.target;
    if (!target.isAlive) return;
    const dx = target.position.x - this.position.x;
    const dz = target.position.z - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > b.radius + target.hurtRadius) return;
    if (Math.abs(target.position.y - this.position.y) > this.config.verticalReach) return;

    const direction = new THREE.Vector3(dx, 0, dz);
    if (dist > 1e-3) direction.normalize();
    else direction.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const result = target.applyDamage(b.damage, b.poiseDamage, direction, this, { knockbackDistance: b.knockback });
    this.emit({ type: 'burstHit', result });
  }

  /** End of an attack: in phase 2 it may roll straight into a follow-up instead of the recovery window. */
  private finishAttack(a: BossAttackConfig): void {
    const next = this.pickChainFollowUp(a);
    if (!next) {
      this.setState('recovery');
      return;
    }
    this.chainDepth += 1;
    this.attack = next;
    this.aimYaw = this.yaw;
    this.setState('telegraph');
    this.emit({ type: 'telegraph', attack: next, chain: this.chainDepth });
  }

  private pickChainFollowUp(a: BossAttackConfig): BossAttackConfig | null {
    const p = this.config.phase2;
    if (this._phase !== 2 || !this.target.isAlive || this.chainDepth >= p.maxChain) return null;
    const follows = p.chains[a.id];
    if (!follows || follows.length === 0) return null;
    if (Math.random() >= p.chainChance * Math.pow(p.chainFalloff, this.chainDepth)) return null;

    const dist = this.flatDistance();
    const candidates: BossAttackConfig[] = [];
    for (const id of follows) {
      const follow = this.phase2Attacks.chained.get(id);
      if (follow && dist >= follow.minRange && dist <= follow.maxRange) candidates.push(follow);
    }
    return candidates[Math.floor(Math.random() * candidates.length)] ?? null;
  }

  // --- Hit detection --------------------------------------------------------

  private testHit(a: BossAttackConfig): boolean {
    const t = this.target;
    if (!t.isAlive) return false;
    if (Math.abs(t.position.y - this.position.y) > this.config.verticalReach) return false;

    const dx = t.position.x - this.position.x;
    const dz = t.position.z - this.position.z;
    const fx = Math.sin(this.aimYaw);
    const fz = Math.cos(this.aimYaw);
    const shape = a.shape;
    let inside = false;

    switch (shape.kind) {
      case 'arc': {
        const dist = Math.hypot(dx, dz);
        if (dist <= shape.range + t.hurtRadius) {
          const angle = Math.abs(wrapAngle(Math.atan2(dx, dz) - this.aimYaw));
          const slack = Math.atan2(t.hurtRadius, Math.max(dist, 1e-3));
          inside = angle <= (shape.arcDegrees * Math.PI) / 360 + slack;
        }
        break;
      }
      case 'circle': {
        const cx = this.position.x + fx * shape.forward;
        const cz = this.position.z + fz * shape.forward;
        inside = Math.hypot(t.position.x - cx, t.position.z - cz) <= shape.radius + t.hurtRadius;
        break;
      }
      case 'line': {
        const along = dx * fx + dz * fz;
        const lateral = Math.abs(dx * fz - dz * fx);
        inside = along >= -t.hurtRadius && along <= shape.length + t.hurtRadius && lateral <= shape.width / 2 + t.hurtRadius;
        break;
      }
    }
    return inside && this.physics.hasLineOfSight(this.position, t.position);
  }

  private impactPoint(a: BossAttackConfig): THREE.Vector3 {
    const reach = a.shape.kind === 'arc' ? a.shape.range * 0.8
      : a.shape.kind === 'circle' ? a.shape.forward
        : a.shape.length * 0.8;
    return new THREE.Vector3(
      this.position.x + Math.sin(this.aimYaw) * reach,
      this.position.y - CENTER_OFFSET + 0.1,
      this.position.z + Math.cos(this.aimYaw) * reach,
    );
  }

  // --- Movement and plumbing ------------------------------------------------

  private integrate(dt: number): void {
    if (this.grounded && this.verticalSpeed <= 0) this.verticalSpeed = 0;
    else this.verticalSpeed += this.physics.world.gravity.y * dt;

    this.desired.set(this.velocity.x * dt, this.verticalSpeed * dt, this.velocity.z * dt);
    this.kcc.computeColliderMovement(this.collider, this.desired);
    const move = this.kcc.computedMovement();
    this.grounded = this.kcc.computedGrounded();
    if (this.grounded && this.verticalSpeed < 0) this.verticalSpeed = 0;

    this.position.x += move.x;
    this.position.y += move.y;
    this.position.z += move.z;
    this.body.setNextKinematicTranslation(this.position);
    this.speed = Math.hypot(move.x, move.z) / dt;
  }

  private syncObject(alpha: number): void {
    const x = this.previous.x + (this.position.x - this.previous.x) * alpha;
    const y = this.previous.y + (this.position.y - this.previous.y) * alpha;
    const z = this.previous.z + (this.position.z - this.previous.z) * alpha;
    this.object.position.set(x, y - CENTER_OFFSET, z);
    this.object.rotation.y = this.yaw;
  }

  private setState(next: BossState): void {
    if (next === this._state) return;
    const from = this._state;
    this._state = next;
    this.stateTime = 0;
    this.emit({ type: 'stateChanged', from, to: next });
    if (from === 'guard') this.onGuardLeft();
  }

  private emit(event: BossEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}