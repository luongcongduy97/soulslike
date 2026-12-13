// src/game/CombatFeedback.ts
import * as THREE from 'three/webgpu';
import { audio } from '@/audio';
import type { SfxId } from '@/audio';
import type { CameraShake } from '@/camera/CameraShake';
import type { CharacterController } from '@/character/CharacterController';
import type { CombatController } from '@/combat/CombatController';
import type { CombatEvent, ComboStepConfig } from '@/combat/CombatTypes';
import type { BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';

export interface CombatFeedbackOptions {
  combat: CombatController;
  character: CharacterController;
  boss: ArenaBoss;
  /** Object whose world matrix is the "ears" (the camera): used to pan and attenuate world-space sounds. */
  listener: THREE.Object3D;
  shake: CameraShake;
}

/** Whoosh starts this long before the hit window opens so the peak lands on the strike. */
const SWING_LEAD = 0.06;
const PLAYER_WALK_STRIDE = 1.7;
const PLAYER_RUN_STRIDE = 2.3;
/** Same threshold PlayerAnimator uses to switch from walk to run. */
const RUN_SPEED = 5.5;
const BOSS_STRIDE = 2.6;
/** Sounds closer than this to the camera are not attenuated (the third-person camera sits ~5 m behind the hero). */
const FULL_VOLUME_DISTANCE = 6;
/** Beyond this distance from the player, world events no longer shake the camera. */
const SHAKE_RANGE = 18;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * One place that turns gameplay events into feel: sound effects (synthesized by `@/audio`), camera shake and
 * footsteps. It only listens; combat and boss logic stay untouched.
 *
 * Call `update()` once per frame after `combat.update` / the physics step, `onRest()` from the grace rest hook and
 * `onWorldReset()` from the world-reset hook.
 */
export class CombatFeedback {
  private readonly o: CombatFeedbackOptions;
  private readonly offCombat: () => void;
  private readonly offBoss: () => void;
  private readonly timers = new Set<number>();

  private swingPending = false;
  private swingIndex = 0;
  private stepDistance = PLAYER_WALK_STRIDE * 0.55;
  private stepFoot = 1;
  private bossStepDistance = BOSS_STRIDE * 0.5;
  private bossPrevValid = false;

  private readonly bossPrev = new THREE.Vector3();
  private readonly listenerPos = new THREE.Vector3();
  private readonly listenerRight = new THREE.Vector3();
  private readonly toSource = new THREE.Vector3();

  constructor(options: CombatFeedbackOptions) {
    this.o = options;
    this.offCombat = options.combat.onEvent((event) => this.onCombatEvent(event));
    this.offBoss = options.boss.onEvent((event) => this.onBossEvent(event));
  }

  update(dt: number): void {
    this.updateSwing();
    this.updatePlayerFootsteps(dt);
    this.updateBossFootsteps();
  }

  /** Player rested at the Site of Grace. */
  onRest(): void {
    audio.play('graceRest');
  }

  /** Boss/dummies/lock-on were reset (rest or respawn): drop anything still scheduled or pending. */
  onWorldReset(): void {
    this.clearTimers();
    this.swingPending = false;
    this.bossPrevValid = false;
    this.o.shake.clear();
    // Let nothing from the last attempt ring on: boss roars, telegraphs, the death or victory sting.
    audio.stop(undefined, 0.15);
  }

  dispose(): void {
    this.offCombat();
    this.offBoss();
    this.clearTimers();
  }

  // --- Player events ----------------------------------------------------------

  private onCombatEvent(e: CombatEvent): void {
    const { shake, boss } = this.o;
    switch (e.type) {
      case 'attackStarted':
        this.swingPending = true;
        this.swingIndex = e.index;
        break;
      case 'dodgeStarted':
        audio.play(e.backstep ? 'backstep' : 'dodgeRoll');
        this.stepDistance = 0;
        break;
      case 'hit': {
        if (e.result.invulnerable) {
          // Hit the boss while it roars through its phase change: a thin steel tick, no impact.
          audio.play('deflect');
          shake.add(0.03);
          break;
        }
        if (e.result.blocked) {
          // The boss's guard took it: bright steel, and only a little of the hit's weight.
          audio.play('guardBlock');
          shake.add(0.1);
          break;
        }
        if (e.result.dodged) break;
        const armored = e.target.id === boss.id;
        const heavy = e.step.kind === 'heavy';
        audio.play(armored ? 'hitArmor' : 'hitFlesh', {
          volume: heavy ? 1.15 : 1,
          pitch: (armored ? 1 : 1.25) * (heavy ? 0.92 : 1),
        });
        if (e.result.staggered) audio.play('stagger', { volume: 0.8, pitch: armored ? 0.75 : 1 });
        shake.add((heavy ? 0.2 : 0.1) + (e.result.staggered ? 0.1 : 0) + (e.result.killed ? 0.15 : 0));
        break;
      }
      case 'damaged':
        audio.play('hitArmor', { pitch: 0.85 });
        audio.play('hitFlesh', { pitch: 0.9, volume: 0.7 });
        if (e.result.staggered) audio.play('stagger', { volume: 0.9 });
        shake.add(e.result.staggered ? 0.65 : 0.4);
        break;
      case 'dodgedAttack':
        // Near-miss whoosh: confirms the i-frames worked.
        audio.play('swordSwingLight', { pitch: 1.4, volume: 0.35 });
        break;
      case 'staminaDenied':
        audio.play('flaskEmpty', { pitch: 0.85, volume: 0.6 });
        break;
      case 'flaskStarted':
        audio.play('flaskDrink');
        break;
      case 'flaskDenied':
        audio.play('flaskEmpty', { pitch: e.reason === 'full' ? 1.2 : 1, volume: 0.8 });
        break;
      case 'parryStarted':
        // A light, quick swish: the parry should read as a deliberate motion, not a hit.
        audio.play('swordSwingLight', { pitch: 1.5, volume: 0.45 });
        break;
      case 'parried':
        // Crisp steel-on-steel: the parry ring over a bright armour clang, plus a sharp camera tick.
        audio.play('parry');
        audio.play('hitArmor', { volume: 0.55, pitch: 1.35 });
        shake.add(0.3);
        break;
      case 'exhausted':
        audio.play('exhausted');
        break;
      case 'riposteStarted':
        audio.play('swordSwingHeavy', { pitch: 0.8, volume: 1.2 });
        break;
      case 'riposteHit':
        // The critical: a deep boom with a steel ring, layered on a heavy armour hit, and a hard camera kick.
        audio.play('riposte');
        audio.play('hitArmor', { volume: 1.2, pitch: 0.7 });
        shake.add(0.85 + (e.result.killed ? 0.15 : 0));
        break;
      case 'died':
        this.swingPending = false;
        audio.play('death');
        shake.add(0.5);
        break;
      default:
        break;
    }
  }

  private updateSwing(): void {
    if (!this.swingPending) return;
    const step = this.o.combat.currentStep;
    if (step === null) {
      // Attack ended or was interrupted before the swing began.
      this.swingPending = false;
      return;
    }
    if (this.o.combat.attackTime >= step.hitWindow[0] - SWING_LEAD) {
      this.swingPending = false;
      this.playSwing(step, this.swingIndex);
    }
  }

  private playSwing(step: ComboStepConfig, index: number): void {
    if (step.kind === 'heavy') {
      audio.play('swordSwingHeavy');
    } else if (index >= 2) {
      audio.play('swordSwingLight', { pitch: 0.85, volume: 1.2 });
    } else {
      audio.play('swordSwingLight', { pitch: index === 1 ? 0.94 : 1 });
    }
  }

  private updatePlayerFootsteps(dt: number): void {
    const { combat, character } = this.o;
    const speed = Math.hypot(character.velocity.x, character.velocity.z);
    if (combat.state !== 'move' || !character.isGrounded || speed < 0.6) {
      this.stepDistance = PLAYER_WALK_STRIDE * 0.55;
      return;
    }
    const running = speed >= RUN_SPEED;
    const stride = running ? PLAYER_RUN_STRIDE : PLAYER_WALK_STRIDE;
    this.stepDistance += speed * dt;
    if (this.stepDistance >= stride) {
      this.stepDistance -= stride;
      this.stepFoot = -this.stepFoot;
      audio.play('footstep', { volume: running ? 0.85 : 0.6, pan: this.stepFoot * 0.12 });
    }
  }

  // --- Boss events ------------------------------------------------------------

  private onBossEvent(e: BossEvent): void {
    const { boss, shake } = this.o;
    switch (e.type) {
      case 'aggro':
        this.playAt('bossRoar', boss.position, 1.2);
        shake.add(0.3 * this.nearness(boss.position));
        break;
      case 'telegraph':
        this.playAt(
          'bossTelegraph',
          boss.position,
          1,
          (e.attack.id === 'rushslam' ? 0.7 : e.attack.id === 'slam' ? 0.85 : e.attack.id === 'thrust' ? 1.1 : 1)
            * (boss.phase === 2 ? 0.92 : 1),
        );
        // The rush-slam winds up under a second, lower growl: a distinct audio cue for the one move that crosses the arena.
        if (e.attack.id === 'rushslam') this.playAt('bossRoar', boss.position, 0.55, 1.25);
        break;
      case 'attackStarted': {
        const attack = e.attack;
        const pitch = (attack.id === 'thrust' ? 0.8 : attack.id === 'rushslam' ? 0.5 : attack.id === 'slam' ? 0.55 : 0.65)
          * (boss.phase === 2 ? 0.92 : 1);
        this.schedule(Math.max(0, attack.swingStart - 0.04) * 1000, () => {
          if (boss.state === 'attack') this.playAt('swordSwingHeavy', boss.position, 1.3, pitch);
        });
        break;
      }
      case 'strike':
        if (e.attack.id === 'rushslam') {
          this.playAt('bossSlam', e.point, 1.3, 0.8);
          shake.add(1.0 * this.nearness(e.point));
        } else if (e.attack.id === 'slam') {
          this.playAt('bossSlam', e.point, 1);
          shake.add((boss.phase === 2 ? 0.8 : 0.6) * this.nearness(e.point));
        } else {
          shake.add(0.18 * this.nearness(e.point));
        }
        break;
      case 'phaseTransition':
        // Cut anything left from the interrupted attack, then the long roar under a rising growl.
        audio.stop(['bossTelegraph', 'swordSwingHeavy'], 0.08);
        this.clearTimers();
        this.playAt('bossRoar', boss.position, 1.4, 0.8);
        this.playAt('bossTelegraph', boss.position, 0.9, 0.6);
        shake.add(0.12 * this.nearness(boss.position));
        this.schedule(e.burstTime * 500, () => shake.add(0.15 * this.nearness(boss.position)));
        break;
      case 'phaseBurst':
        // The core detonates: slam boom, a second higher roar layered on the first, and a deep stagger thud.
        this.playAt('bossSlam', boss.position, 1.4, 0.7);
        this.playAt('bossRoar', boss.position, 1.2, 1.05);
        this.playAt('stagger', boss.position, 0.9, 0.5);
        shake.add(0.55 * this.nearness(boss.position));
        break;
      case 'staggered':
        this.clearTimers();
        this.playAt('stagger', boss.position, 1.1, 0.6);
        shake.add(0.15 * this.nearness(boss.position));
        break;
      case 'guardStarted':
        this.playAt('swordSwingLight', boss.position, 0.5, 0.7);
        break;
      case 'guardBlock':
        // A heavy attack broke the guard: the same glassy crack as a posture break, a little lower.
        if (e.broken) {
          this.playAt('postureBreak', boss.position, 1.1, 0.8);
          shake.add(0.25 * this.nearness(boss.position));
        }
        break;
      case 'postureBroken':
        // The cue that the boss is open: a glassy crack over the stagger thud.
        this.playAt('postureBreak', boss.position, 1.3);
        shake.add(0.2 * this.nearness(boss.position));
        break;
      case 'died':
        this.clearTimers();
        // Phase-2 roars and wind-ups stop; only the death roar and the victory sting remain.
        audio.stop(['bossTelegraph', 'bossRoar', 'bossSlam', 'swordSwingHeavy'], 0.1);
        this.playAt('bossRoar', boss.position, 1.1, 0.6);
        shake.add(0.5);
        this.schedule(1400, () => audio.play('victory'));
        break;
      case 'reset':
        this.clearTimers();
        this.bossPrevValid = false;
        break;
      default:
        break;
    }
  }

  private updateBossFootsteps(): void {
    const { boss, shake } = this.o;
    const p = boss.position;
    const walking = boss.state === 'chase' || boss.state === 'strafe';
    if (!walking) {
      this.bossStepDistance = BOSS_STRIDE * 0.5;
    } else if (this.bossPrevValid) {
      this.bossStepDistance += Math.hypot(p.x - this.bossPrev.x, p.z - this.bossPrev.z);
      if (this.bossStepDistance >= BOSS_STRIDE) {
        this.bossStepDistance -= BOSS_STRIDE;
        this.playAt('footstep', p, 1.6, 0.65);
        shake.add(0.06 * this.nearness(p));
      }
    }
    this.bossPrev.copy(p);
    this.bossPrevValid = true;
  }

  // --- Helpers ----------------------------------------------------------------

  /** Plays a world-space sound: panned by the listener's right vector and attenuated with distance. */
  private playAt(id: SfxId, point: THREE.Vector3Like, volume = 1, pitch = 1): void {
    const matrix = this.o.listener.matrixWorld;
    this.listenerPos.setFromMatrixPosition(matrix);
    this.listenerRight.setFromMatrixColumn(matrix, 0);
    this.toSource.set(point.x, point.y, point.z).sub(this.listenerPos);
    const dist = this.toSource.length();
    const pan = dist > 0.5 ? clamp((this.toSource.dot(this.listenerRight) / dist) * 0.85, -0.85, 0.85) : 0;
    const attenuation = clamp(1 / (1 + Math.max(0, dist - FULL_VOLUME_DISTANCE) * 0.07), 0.2, 1);
    audio.play(id, { volume: volume * attenuation, pitch, pan });
  }

  /** 1 at the player, 0 at `SHAKE_RANGE` metres away. */
  private nearness(point: THREE.Vector3Like): number {
    const origin = this.o.combat.position;
    return clamp(1 - Math.hypot(point.x - origin.x, point.z - origin.z) / SHAKE_RANGE, 0, 1);
  }

  private schedule(ms: number, fn: () => void): void {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
  }

  private clearTimers(): void {
    for (const id of this.timers) window.clearTimeout(id);
    this.timers.clear();
  }
}