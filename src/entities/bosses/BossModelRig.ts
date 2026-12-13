// src/entities/bosses/BossModelRig.ts
import type { Object3D } from 'three/webgpu';
import type { BossAttackConfig, BossState } from '@/ai/BossTypes';
import type { BossAnimState } from '@/assets/ModelSpecs';
import type { AnimatedActor } from '@/character/AnimatedActor';
import { BossRig } from '@/entities/bosses/BossRig';
import type { BossRigFrame } from '@/entities/bosses/BossRig';
import type { BossSkin } from '@/entities/bosses/BossSkin';

export interface BossModelRigOptions {
  /** Loaded boss `.glb`; null keeps the procedural `BossRig` placeholder. */
  actor?: AnimatedActor<BossAnimState> | null;
  /** Enemy materials created for that `.glb`'s meshes (required when `actor` is set). */
  skin?: BossSkin | null;
  attacks: readonly BossAttackConfig[];
  staggerDuration: number;
  chaseSpeed: number;
  strafeSpeed: number;
  /** Length of the phase-2 transition roar; drives the glow ramp and fits the roar clip. Default 2. */
  roarDuration?: number;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Drop-in replacement for `BossRig` inside `ArenaBoss`. Without a `.glb` it
 * simply forwards to the procedural `BossRig`. With one, the placeholder parts
 * are hidden, the model is mounted under the same root, and the boss state
 * machine drives the `AnimationRig` plus the enemy-material uniforms.
 */
export class BossModelRig {
  readonly root: Object3D;
  private readonly placeholder: BossRig;
  private readonly actor: AnimatedActor<BossAnimState> | null;
  private readonly skin: BossSkin | null;
  private readonly options: BossModelRigOptions;
  private lastState: BossState | null = null;

  constructor(scene: Object3D, options: BossModelRigOptions) {
    this.options = options;
    this.placeholder = new BossRig(scene);
    this.root = this.placeholder.root;
    this.actor = options.actor ?? null;
    this.skin = options.skin ?? null;

    if (this.actor) {
      for (const child of [...this.root.children]) child.visible = false;
      this.root.add(this.actor.root);
    }
  }

  get usingModel(): boolean {
    return this.actor !== null;
  }

  reset(): void {
    this.placeholder.reset();
    if (!this.actor) return;
    this.lastState = null;
    this.skin?.resetDissolve();
    this.skin?.setIgnition(0);
    this.skin?.setTelegraph(0);
    this.actor.root.visible = true;
    this.actor.rig.timeScale = 1;
    this.actor.rig.fadeTo('idle', { fade: 0, restart: true });
  }

  /** Phase-2 ignition, 0 (off) to 1 (full): shifts the model's rim light hot and bright. Model only. */
  setIgnition(amount: number): void {
    this.skin?.setIgnition(amount);
  }

  trigger(strength = 1): void {
    if (this.actor) this.skin?.trigger(strength);
    else this.placeholder.trigger(strength);
  }

  startDissolve(duration: number): void {
    if (this.actor) this.skin?.startDissolve(duration);
    else this.placeholder.startDissolve(duration);
  }

  update(dt: number, frame: BossRigFrame): void {
    const actor = this.actor;
    if (!actor) {
      this.placeholder.update(dt, frame);
      return;
    }

    actor.rig.timeScale = frame.frozen ? 0 : 1;
    this.sync(actor, frame);

    const attack = frame.attack;
    const roarDuration = Math.max(this.options.roarDuration ?? 2, 1e-3);
    const telegraph = frame.state === 'telegraph' && attack
      ? clamp(frame.stateTime / attack.telegraphTime, 0, 1)
      : frame.state === 'roar'
        ? clamp(frame.stateTime / roarDuration, 0, 1)
        : 0;
    this.skin?.setTelegraph(telegraph);
    this.skin?.update(dt);
    actor.update(dt);
    if (this.skin?.isDissolved) actor.root.visible = false;
  }

  dispose(): void {
    this.placeholder.dispose();
    this.actor?.dispose();
    this.skin?.dispose();
  }

  /** Clip variant of an attack. Matched by id because phase 2 swaps in tuned copies of the attack configs. */
  private variantOf(attack: BossAttackConfig): number {
    const id = attack.animAs ?? attack.id;
    return Math.max(0, this.options.attacks.findIndex((a) => a.id === id));
  }

  private sync(actor: AnimatedActor<BossAnimState>, frame: BossRigFrame): void {
    const { rig } = actor;

    if (frame.state !== this.lastState) {
      this.lastState = frame.state;
      const attack = frame.attack;

      switch (frame.state) {
        case 'telegraph':
          rig.fadeTo('telegraph', {
            restart: true,
            duration: attack?.telegraphTime,
            variant: attack ? this.variantOf(attack) : 0,
          });
          break;
        case 'attack': {
          const duration = attack?.duration;
          rig.fadeTo('attack', {
            restart: true,
            duration,
            variant: attack ? this.variantOf(attack) : 0,
            // The boss's own hit window is the source of truth for the "active" window.
            windows:
              attack && duration && duration > 0
                ? [{ name: 'active', start: attack.hitWindow[0] / duration, end: attack.hitWindow[1] / duration }]
                : undefined,
          });
          break;
        }
        case 'roar':
          // No dedicated clip: the first telegraph clip (a 'roar' alias is picked up if the model has one) fitted to the roar.
          rig.fadeTo('telegraph', { restart: true, duration: this.options.roarDuration ?? 2, variant: 0 });
          break;
        case 'recovery':
          rig.fadeTo('recovery', { restart: true, duration: attack?.recoveryTime });
          break;
        case 'stagger':
          rig.fadeTo('stagger', { restart: true, duration: this.options.staggerDuration });
          break;
        default:
          rig.fadeTo(frame.state, { restart: true });
          break;
      }
    }

    if (frame.state === 'chase') rig.setSpeed(clamp(frame.speed / this.options.chaseSpeed, 0.5, 1.6));
    else if (frame.state === 'strafe') rig.setSpeed(clamp(frame.speed / this.options.strafeSpeed, 0.5, 1.6));
  }
}