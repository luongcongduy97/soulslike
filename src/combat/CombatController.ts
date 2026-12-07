// src/combat/CombatController.ts
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';
import { turnToward, wrapAngle } from '@/utils/math';
import {
  createCombatConfig,
  type CombatAction,
  type CombatActor,
  type CombatConfig,
  type CombatEvent,
  type CombatState,
  type ComboStepConfig,
  type Damageable,
  type DamageResult,
  type DamageSource,
  type MotionOverride,
} from './CombatTypes';

type CombatListener = (event: CombatEvent) => void;

const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 };
const HURT_PAD = 0.75;
const MOVE_EPSILON_SQ = 0.01;
const DEG = Math.PI / 180;

export class CombatController implements Damageable {
  readonly config: CombatConfig;
  readonly hurtRadius: number;
  readonly motion: MotionOverride = {
    active: false,
    velocity: new THREE.Vector3(),
    facingYaw: null,
    turnRate: 14,
    moveScale: 1,
  };

  private readonly physics: PhysicsWorld;
  private readonly actor: CombatActor;
  private _hp: number;
  private _stamina: number;
  private _poise: number;
  private _flasks: number;
  private flaskHealed = false;
  private _state: CombatState = 'idle';
  private stateTime = 0;
  private clock = 0;
  private staminaDelay = 0;
  private poiseDelay = 0;
  private hitstop = 0;
  private stepIndex = -1;
  private aimYaw = 0;
  private hasAim = false;
  private dodgeSpeedScale = 1;
  private dodgeFacing = false;
  private knockSpeed = 0;
  private knockDuration = 1;
  private queued: { action: CombatAction; time: number } | null = null;

  private readonly dodgeDir = new THREE.Vector3();
  private readonly knockDir = new THREE.Vector3();
  private readonly aimPoint = new THREE.Vector3();
  private readonly hitSet = new Set<string>();
  private readonly targets = new Map<number, Damageable>();
  private readonly candidates: Damageable[] = [];
  private readonly shapes = new Map<number, RAPIER.Ball>();
  private readonly listeners = new Set<CombatListener>();

  constructor(physics: PhysicsWorld, actor: CombatActor, config: Partial<CombatConfig> = {}, hurtRadius = 0.4) {
    this.physics = physics;
    this.actor = actor;
    this.config = createCombatConfig(config);
    this.hurtRadius = hurtRadius;
    this._hp = this.config.maxHp;
    this._stamina = this.config.maxStamina;
    this._poise = this.config.maxPoise;
    this._flasks = this.config.maxFlasks;
  }

  get id(): string { return this.actor.id; }
  get position(): THREE.Vector3 { return this.actor.physicsPosition; }
  get collider(): RAPIER.Collider { return this.actor.collider; }
  get hp(): number { return this._hp; }
  get stamina(): number { return this._stamina; }
  get poise(): number { return this._poise; }
  get state(): CombatState { return this._state; }
  get isAlive(): boolean { return this._state !== 'dead'; }
  get isInHitstop(): boolean { return this.hitstop > 0; }
  get attackAimYaw(): number { return this.aimYaw; }
  /** Seconds since the current attack step started (0 outside attacks); frozen during hitstop. */
  get attackTime(): number { return this._state === 'attack' ? this.stateTime : 0; }
  get maxHp(): number { return this.config.maxHp; }
  get maxStamina(): number { return this.config.maxStamina; }
  get flasks(): number { return this._flasks; }
  get maxFlasks(): number { return this.config.maxFlasks; }
  /** 0..1 progress through the current flask drink (0 outside it). */
  get drinkProgress(): number {
    return this._state === 'drink' ? Math.min(1, this.stateTime / this.config.flaskDuration) : 0;
  }

  get isInvulnerable(): boolean {
    return this._state === 'dodge'
      && this.stateTime >= this.config.iFrameStart
      && this.stateTime <= this.config.iFrameEnd;
  }

  get currentStep(): ComboStepConfig | null {
    return this._state === 'attack' ? this.config.steps[this.stepIndex] ?? null : null;
  }

  get hitboxActive(): boolean {
    const step = this.currentStep;
    return step !== null && this.stateTime >= step.hitWindow[0] && this.stateTime <= step.hitWindow[1];
  }

  onEvent(listener: CombatListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  register(target: Damageable): void { this.targets.set(target.collider.handle, target); }
  unregister(target: Damageable): void { this.targets.delete(target.collider.handle); }

  queueAction(action: CombatAction): void {
    if (this._state === 'dead') return;
    this.queued = { action, time: this.clock };
  }

  setAimTarget(point: THREE.Vector3Like | null): void {
    this.hasAim = point !== null;
    if (point) this.aimPoint.set(point.x, point.y, point.z);
  }

  reset(): void {
    this._hp = this.config.maxHp;
    this._stamina = this.config.maxStamina;
    this._poise = this.config.maxPoise;
    this._flasks = this.config.maxFlasks;
    this.flaskHealed = false;
    this.queued = null;
    this.hitstop = 0;
    this.stepIndex = -1;
    this.setState('idle');
    this.stateTime = 0;
    this.writeMotion();
  }

  /** Per frame, real time. */
  update(dt: number): void {
    if (this.hitstop > 0) this.hitstop = Math.max(0, this.hitstop - dt);
  }

  /** Call inside the physics fixed-step callback, before `CharacterController.fixedUpdate`. */
  fixedUpdate(dt: number): void {
    if (this.hitstop > 0) {
      this.motion.velocity.set(0, 0, 0);
      return;
    }
    this.clock += dt;
    this.stateTime += dt;
    this.advanceState(dt);
    this.processQueue();
    this.detectHitsIfActive();
    this.regenerate(dt);
    this.writeMotion();
  }

  applyDamage(amount: number, poiseDamage: number, hitDirection: THREE.Vector3, source: DamageSource): DamageResult {
    const result: DamageResult = { applied: 0, dodged: false, staggered: false, killed: false };
    if (this._state === 'dead') return result;
    if (this.isInvulnerable) {
      result.dodged = true;
      this.emit({ type: 'dodgedAttack', source });
      return result;
    }

    if (this._state === 'drink' && !this.flaskHealed) this.emit({ type: 'flaskInterrupted' });

    result.applied = Math.min(this._hp, Math.max(0, amount));
    this._hp -= result.applied;
    this._poise -= poiseDamage;
    this.poiseDelay = this.config.poiseRegenDelay;
    this.queued = null;
    this.stepIndex = -1;
    this.hitstop = Math.max(this.hitstop, this.config.damagedHitstop);
    this.knockDir.set(hitDirection.x, 0, hitDirection.z);
    if (this.knockDir.lengthSq() > 1e-6) this.knockDir.normalize();

    if (this._hp <= 0) {
      result.killed = true;
      this.knockSpeed = 0;
      this.setState('dead');
      this.emit({ type: 'died' });
    } else if (this._poise <= 0) {
      result.staggered = true;
      this._poise = this.config.maxPoise;
      this.knockSpeed = this.config.staggerKnockback;
      this.knockDuration = this.config.staggerDuration;
      this.setState('stagger');
    } else {
      this.knockSpeed = this.config.hitstunKnockback;
      this.knockDuration = this.config.hitstunDuration;
      this.setState('hitstun');
    }
    this.stateTime = 0;
    this.emit({ type: 'damaged', amount: result.applied, result, source });
    return result;
  }

  private emit(event: CombatEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private setState(next: CombatState): void {
    if (next === this._state) return;
    const from = this._state;
    this._state = next;
    this.stateTime = 0;
    this.emit({ type: 'stateChanged', from, to: next });
  }

  private syncLocomotion(): void {
    this.setState(this.actor.inputDirection.lengthSq() > MOVE_EPSILON_SQ ? 'move' : 'idle');
  }

  private enterLocomotion(): void {
    this.stepIndex = -1;
    this.syncLocomotion();
  }

  private advanceState(dt: number): void {
    const c = this.config;
    switch (this._state) {
      case 'dodge':
        if (this.stateTime >= c.dodgeDuration) this.enterLocomotion();
        break;
      case 'attack': {
        const step = this.currentStep;
        if (!step || this.stateTime >= step.duration) {
          this.enterLocomotion();
        } else if (this.stateTime < step.hitWindow[0]) {
          this.aimYaw = turnToward(this.aimYaw, this.desiredAimYaw(), c.aimTurnRate * dt);
        }
        break;
      }
      case 'drink':
        if (!this.flaskHealed && this.stateTime >= c.flaskHealTime) {
          this.flaskHealed = true;
          const amount = Math.min(c.flaskHeal, c.maxHp - this._hp);
          this._hp += amount;
          this.emit({ type: 'healed', amount });
        }
        if (this.stateTime >= c.flaskDuration) this.enterLocomotion();
        break;
      case 'hitstun':
        if (this.stateTime >= c.hitstunDuration) this.enterLocomotion();
        break;
      case 'stagger':
        if (this.stateTime >= c.staggerDuration) this.enterLocomotion();
        break;
      case 'idle':
      case 'move':
        this.syncLocomotion();
        break;
      case 'dead':
        break;
    }
  }

  private canAfford(cost: number): boolean {
    return this.config.allowOverspend ? this._stamina > 0 : this._stamina >= cost;
  }

  private spendStamina(cost: number): void {
    this._stamina = Math.max(0, this._stamina - cost);
    this.staminaDelay = this.config.staminaRegenDelay;
  }

  private canDodge(): boolean {
    switch (this._state) {
      case 'idle':
      case 'move':
        return true;
      case 'dodge':
        return this.stateTime >= this.config.dodgeActionableAt;
      case 'attack': {
        const step = this.currentStep;
        return step === null || this.stateTime >= step.chainWindow[0];
      }
      default:
        return false;
    }
  }

  private resolveAttackIndex(kind: 'light' | 'heavy'): number | null {
    switch (this._state) {
      case 'idle':
      case 'move':
        return this.config.entry[kind];
      case 'dodge':
        return this.stateTime >= this.config.dodgeActionableAt ? this.config.entry[kind] : null;
      case 'attack': {
        const step = this.currentStep;
        const next = step?.next[kind];
        if (!step || next === undefined) return null;
        const [from, until] = step.chainWindow;
        return this.stateTime >= from && this.stateTime <= until ? next : null;
      }
      default:
        return null;
    }
  }

  private processQueue(): void {
    const queued = this.queued;
    if (!queued) return;
    if (this.clock - queued.time > this.config.inputBufferTime) {
      this.queued = null;
      return;
    }

    if (queued.action === 'dodge') {
      if (!this.canDodge()) return;
      this.queued = null;
      if (!this.canAfford(this.config.dodgeCost)) {
        this.emit({ type: 'staminaDenied', action: 'dodge' });
        return;
      }
      this.startDodge();
      return;
    }

    if (queued.action === 'flask') {
      if (!this.canDrink()) return;
      this.queued = null;
      if (this._flasks <= 0) {
        this.emit({ type: 'flaskDenied', reason: 'empty' });
        return;
      }
      if (this._hp >= this.config.maxHp) {
        this.emit({ type: 'flaskDenied', reason: 'full' });
        return;
      }
      this.startDrink();
      return;
    }

    const index = this.resolveAttackIndex(queued.action);
    if (index === null) return;
    this.queued = null;
    const step = this.config.steps[index];
    if (!step) return;
    if (!this.canAfford(step.staminaCost)) {
      this.emit({ type: 'staminaDenied', action: queued.action });
      return;
    }
    this.startAttack(index, step);
  }

  private startDodge(): void {
    const c = this.config;
    const input = this.actor.inputDirection;
    this.spendStamina(c.dodgeCost);
    if (input.lengthSq() > MOVE_EPSILON_SQ) {
      this.dodgeDir.set(input.x, 0, input.z).normalize();
      this.dodgeSpeedScale = 1;
      this.dodgeFacing = true;
    } else {
      const yaw = this.actor.facingYaw;
      this.dodgeDir.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      this.dodgeSpeedScale = c.backstepSpeedScale;
      this.dodgeFacing = false;
    }
    this.stepIndex = -1;
    this.setState('dodge');
    this.stateTime = 0;
    this.emit({ type: 'dodgeStarted', backstep: !this.dodgeFacing });
  }

  private canDrink(): boolean {
    switch (this._state) {
      case 'idle':
      case 'move':
        return true;
      case 'dodge':
        return this.stateTime >= this.config.dodgeActionableAt;
      case 'attack': {
        const step = this.currentStep;
        return step === null || this.stateTime >= step.chainWindow[0];
      }
      default:
        return false;
    }
  }

  /** Drinking costs a flask charge but no stamina. */
  private startDrink(): void {
    this._flasks -= 1;
    this.stepIndex = -1;
    this.flaskHealed = false;
    this.setState('drink');
    this.stateTime = 0;
    this.emit({ type: 'flaskStarted', remaining: this._flasks });
  }

  private startAttack(index: number, step: ComboStepConfig): void {
    this.spendStamina(step.staminaCost);
    this.stepIndex = index;
    this.hitSet.clear();
    this.aimYaw = this.desiredAimYaw();
    this.setState('attack');
    this.stateTime = 0;
    this.emit({ type: 'attackStarted', step, index });
  }

  private desiredAimYaw(): number {
    if (this.hasAim) {
      const dx = this.aimPoint.x - this.actor.physicsPosition.x;
      const dz = this.aimPoint.z - this.actor.physicsPosition.z;
      if (dx * dx + dz * dz > 0.0025) return Math.atan2(dx, dz);
    }
    const input = this.actor.inputDirection;
    if (input.lengthSq() > MOVE_EPSILON_SQ) return Math.atan2(input.x, input.z);
    return this.actor.facingYaw;
  }

  private ballFor(radius: number): RAPIER.Ball {
    const key = Math.round(radius * 100);
    let ball = this.shapes.get(key);
    if (!ball) {
      ball = new RAPIER.Ball(key / 100);
      this.shapes.set(key, ball);
    }
    return ball;
  }

  private detectHitsIfActive(): void {
    const step = this.currentStep;
    if (step && this.hitboxActive) this.detectHits(step);
  }

  private detectHits(step: ComboStepConfig): void {
    const origin = this.actor.physicsPosition;
    this.candidates.length = 0;
    this.physics.world.intersectionsWithShape(
      origin,
      IDENTITY_ROTATION,
      this.ballFor(step.range + HURT_PAD),
      (collider) => {
        const target = this.targets.get(collider.handle);
        if (target) this.candidates.push(target);
        return true;
      },
      undefined,
      undefined,
      this.actor.collider,
    );

    const halfArc = step.arcDegrees * DEG * 0.5;
    for (const target of this.candidates) {
      if (!target.isAlive || this.hitSet.has(target.id)) continue;
      const dx = target.position.x - origin.x;
      const dz = target.position.z - origin.z;
      const dist = Math.hypot(dx, dz);
      if (dist > step.range + target.hurtRadius) continue;
      if (Math.abs(target.position.y - origin.y) > this.config.verticalReach) continue;
      const angle = Math.abs(wrapAngle(Math.atan2(dx, dz) - this.aimYaw));
      const slack = dist > 1e-3 ? Math.atan2(target.hurtRadius, dist) : Math.PI;
      if (angle > halfArc + slack) continue;
      if (!this.physics.hasLineOfSight(origin, target.position)) continue;

      const direction = dist > 1e-3
        ? new THREE.Vector3(dx / dist, 0, dz / dist)
        : new THREE.Vector3(Math.sin(this.aimYaw), 0, Math.cos(this.aimYaw));
      const result = target.applyDamage(step.damage, step.poiseDamage, direction, this);
      this.hitSet.add(target.id);
      if (!result.dodged) this.hitstop = Math.max(this.hitstop, step.hitstopDuration);
      this.emit({ type: 'hit', target, result, step });
    }
    this.candidates.length = 0;
  }

  private regenerate(dt: number): void {
    if (this._state === 'dead') return;
    const c = this.config;
    if (this._state !== 'attack' && this._state !== 'dodge') {
      if (this.staminaDelay > 0) this.staminaDelay -= dt;
      else this._stamina = Math.min(c.maxStamina, this._stamina + c.staminaRegenPerSec * dt);
    }
    if (this._state !== 'hitstun' && this._state !== 'stagger' && this._poise < c.maxPoise) {
      if (this.poiseDelay > 0) this.poiseDelay -= dt;
      else this._poise = Math.min(c.maxPoise, this._poise + c.poiseRegenPerSec * dt);
    }
  }

  private writeMotion(): void {
    const m = this.motion;
    m.velocity.set(0, 0, 0);
    m.facingYaw = null;
    m.active = true;
    m.moveScale = this._state === 'drink' ? this.config.flaskMoveScale : 1;

    switch (this._state) {
      case 'dodge': {
        const u = Math.min(1, this.stateTime / this.config.dodgeDuration);
        const speed = this.config.dodgeSpeed * this.dodgeSpeedScale * (1 - u * u);
        m.velocity.copy(this.dodgeDir).multiplyScalar(speed);
        m.facingYaw = this.dodgeFacing ? Math.atan2(this.dodgeDir.x, this.dodgeDir.z) : null;
        m.turnRate = 30;
        break;
      }
      case 'attack': {
        const step = this.currentStep;
        m.facingYaw = this.aimYaw;
        m.turnRate = 18;
        if (step) {
          const t = this.stateTime - step.lungeStart;
          if (t >= 0 && t < step.lungeDuration && !this.tooCloseToLunge()) {
            const speed = step.lungeImpulse * (1 - t / step.lungeDuration);
            m.velocity.set(Math.sin(this.aimYaw) * speed, 0, Math.cos(this.aimYaw) * speed);
          }
        }
        break;
      }
      case 'hitstun':
      case 'stagger': {
        const u = Math.min(1, this.stateTime / this.knockDuration);
        m.velocity.copy(this.knockDir).multiplyScalar(this.knockSpeed * (1 - u));
        break;
      }
      case 'dead':
        break;
      default:
        m.active = false;
    }
  }

  private tooCloseToLunge(): boolean {
    if (!this.hasAim) return false;
    const dx = this.aimPoint.x - this.actor.physicsPosition.x;
    const dz = this.aimPoint.z - this.actor.physicsPosition.z;
    return dx * dx + dz * dz <= this.config.lungeStopDistance * this.config.lungeStopDistance;
  }
}