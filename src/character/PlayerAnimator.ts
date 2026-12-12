// src/character/PlayerAnimator.ts
import type { CharacterController } from '@/character/CharacterController';
import type { AnimatedActor } from '@/character/AnimatedActor';
import type { CombatController } from '@/combat/CombatController';
import type { PlayerAnimState } from '@/assets/ModelSpecs';

const IDLE_SPEED = 0.35;
const RUN_SPEED = 5.5;
const WALK_REFERENCE = 4;
const RUN_REFERENCE = 7;
/** Matches SwordRig's trail lead / tail around the hit window. */
const SWING_LEAD = 0.04;
const SWING_TAIL = 0.02;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Translates `CombatController` state (plus ground speed) into `AnimationRig`
 * requests for the player. Combat stays authoritative: every attack, dodge,
 * drink and stagger clip is fitted to the duration CombatController uses, and
 * the rig's `active` / `iframes` / `swing` windows are built from the same
 * numbers, so what you see always matches what the hitbox does.
 */
export class PlayerAnimator {
  private readonly actor: AnimatedActor<PlayerAnimState>;
  private readonly combat: CombatController;
  private readonly character: CharacterController;
  private readonly offEvents: () => void;

  constructor(actor: AnimatedActor<PlayerAnimState>, combat: CombatController, character: CharacterController) {
    this.actor = actor;
    this.combat = combat;
    this.character = character;

    this.offEvents = combat.onEvent((event) => {
      const rig = this.actor.rig;
      const config = this.combat.config;

      if (event.type === 'attackStarted') {
        const { step, index } = event;
        const hit0 = step.hitWindow[0];
        const hit1 = step.hitWindow[1];
        const length = Math.max(step.duration, 1e-3);
        rig.fadeTo(step.kind, {
          restart: true,
          duration: step.duration,
          // Light steps map 1:1 onto the light clips (light-1 = variant 0 ...); heavies have one clip.
          variant: step.kind === 'light' ? index : 0,
          windows: [
            { name: 'active', start: hit0 / length, end: hit1 / length },
            { name: 'swing', start: Math.max(0, hit0 - SWING_LEAD) / length, end: Math.min(length, hit1 + SWING_TAIL) / length },
            { name: 'recovery', start: hit1 / length, end: 1 },
          ],
        });
      } else if (event.type === 'dodgeStarted') {
        const length = Math.max(config.dodgeDuration, 1e-3);
        rig.fadeTo('dodge', {
          restart: true,
          duration: config.dodgeDuration,
          variant: event.backstep ? 1 : 0,
          windows: [{ name: 'iframes', start: config.iFrameStart / length, end: config.iFrameEnd / length }],
        });
      } else if (event.type === 'parryStarted') {
        // Parry: a quick deflecting slash (the second light clip unless the model has a dedicated parry clip).
        const length = Math.max(event.duration, 1e-3);
        rig.fadeTo('parry', {
          restart: true,
          duration: event.duration,
          variant: 1,
          windows: [
            { name: 'active', start: event.activeStart / length, end: event.activeEnd / length },
            { name: 'swing', start: Math.max(0, event.activeStart - 0.03) / length, end: Math.min(length, event.activeEnd + 0.05) / length },
          ],
        });
      } else if (event.type === 'riposteStarted') {
        // Critical riposte: the heavy clip fitted to the riposte, with its windows centred on the moment it lands.
        const length = Math.max(event.duration, 1e-3);
        const hit = event.hitTime;
        rig.fadeTo('heavy', {
          restart: true,
          duration: event.duration,
          variant: 0,
          windows: [
            { name: 'active', start: Math.max(0, hit - 0.04) / length, end: Math.min(length, hit + 0.06) / length },
            { name: 'swing', start: Math.max(0, hit - 0.18) / length, end: Math.min(length, hit + 0.1) / length },
            { name: 'recovery', start: Math.min(length, hit + 0.06) / length, end: 1 },
          ],
        });
      }
    });
  }

  /** Once per rendered frame, after `character.update` and before `SwordRig.update`. */
  update(dt: number): void {
    const rig = this.actor.rig;
    const config = this.combat.config;
    rig.timeScale = this.combat.isInHitstop ? 0 : 1;

    switch (this.combat.state) {
      case 'idle':
      case 'move':
        this.locomotion();
        break;
      case 'drink':
        rig.fadeTo('drink', { duration: config.flaskDuration });
        break;
      case 'hitstun':
        rig.fadeTo('hitstun', { duration: config.hitstunDuration });
        break;
      case 'stagger':
        rig.fadeTo('stagger', { duration: config.staggerDuration });
        break;
      case 'dead':
        rig.fadeTo('death');
        break;
      case 'attack':
      case 'dodge':
      case 'riposte':
      case 'parry':
        // Started by the combat events above.
        break;
    }

    this.actor.update(dt);
  }

  dispose(): void {
    this.offEvents();
  }

  private locomotion(): void {
    const rig = this.actor.rig;
    const speed = Math.hypot(this.character.velocity.x, this.character.velocity.z);

    if (this.combat.state === 'idle' || speed < IDLE_SPEED) {
      rig.fadeTo('idle');
    } else if (speed < RUN_SPEED) {
      rig.fadeTo('walk');
      rig.setSpeed(clamp(speed / WALK_REFERENCE, 0.6, 1.4));
    } else {
      rig.fadeTo('run');
      rig.setSpeed(clamp(speed / RUN_REFERENCE, 0.6, 1.4));
    }
  }
}