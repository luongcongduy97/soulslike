// src/game/GameFlow.ts
import * as THREE from 'three/webgpu';
import type { CombatController } from '@/combat/CombatController';
import type { CharacterController } from '@/character/CharacterController';
import type { InputManager } from '@/input/InputManager';
import type { GameHUD } from '@/ui/GameHUD';

export const GRACE_PROMPT = '[E] Rest at Site of Grace';

export type WorldResetReason = 'rest' | 'respawn';

export interface GameFlowOptions {
  combat: CombatController;
  character: CharacterController;
  input: InputManager;
  hud: GameHUD;
  /** Feet position of the Site of Grace. */
  gracePosition: THREE.Vector3;
  /** Where the player reappears after dying, relative to the grace. */
  respawnOffset?: THREE.Vector3;
  interactRadius?: number;
  /** Seconds from death until the player is back at the grace. */
  respawnDelay?: number;
  /** Seconds the player is held still after resting. */
  restDuration?: number;
  /** Resets everything that returns when the player rests or respawns (boss, dummies, lock-on, camera). */
  onWorldReset: (reason: WorldResetReason) => void;
  onRest?: () => void;
}

const FADE_OUT = 0.8;
const FADE_IN = 0.7;

/** Checkpoint loop: grace prompt and resting, death banner, fade, and respawn at the grace. */
export class GameFlow {
  private readonly o: Required<Omit<GameFlowOptions, 'onRest'>> & Pick<GameFlowOptions, 'onRest'>;
  private readonly respawnPoint = new THREE.Vector3();
  private readonly respawnYaw: number;
  private readonly offDeath: () => void;
  private deathTimer: number | null = null;
  private respawned = false;
  private restTimer = 0;
  private promptText: string | null = null;

  constructor(options: GameFlowOptions) {
    this.o = {
      respawnOffset: new THREE.Vector3(1.4, 0, 1.0),
      interactRadius: 2.5,
      respawnDelay: 3,
      restDuration: 1.4,
      ...options,
    };
    this.respawnPoint.copy(this.o.gracePosition).add(this.o.respawnOffset);
    this.respawnPoint.y += 0.05;
    this.respawnYaw = Math.atan2(
      this.o.gracePosition.x - this.respawnPoint.x,
      this.o.gracePosition.z - this.respawnPoint.z,
    );
    this.offDeath = this.o.combat.onEvent((e) => {
      if (e.type === 'died') this.beginDeath();
    });
  }

  /** False while resting, dead or fading back in; gameplay actions should not be queued. */
  get acceptsInput(): boolean {
    return this.deathTimer === null && this.restTimer <= 0;
  }

  get isDead(): boolean {
    return this.deathTimer !== null;
  }

  get prompt(): string | null {
    return this.promptText;
  }

  update(dt: number): void {
    const interact = this.input.consumePressed('interact');

    if (this.deathTimer !== null) {
      this.promptText = null;
      this.updateDeath(dt);
      return;
    }

    if (this.restTimer > 0) {
      this.restTimer -= dt;
      if (this.restTimer <= 0) this.o.character.inputEnabled = true;
    }

    const grace = this.o.gracePosition;
    const near = Math.hypot(this.o.character.position.x - grace.x, this.o.character.position.z - grace.z)
      <= this.o.interactRadius;
    const state = this.o.combat.state;
    const available = near && this.restTimer <= 0 && (state === 'idle' || state === 'move');

    this.promptText = available ? GRACE_PROMPT : null;
    if (available && interact) this.rest();
  }

  /** Rests at the grace right now if its prompt is showing (used by the mode menu). False when it is not available. */
  restAtGrace(): boolean {
    if (this.promptText === null || this.restTimer > 0 || this.deathTimer !== null) return false;
    this.rest();
    return true;
  }

  dispose(): void {
    this.offDeath();
    this.o.character.inputEnabled = true;
    this.o.hud.setScreenFade(0);
  }

  private get input(): InputManager {
    return this.o.input;
  }

  private rest(): void {
    this.o.combat.reset();
    this.o.character.inputEnabled = false;
    this.restTimer = this.o.restDuration;
    this.o.hud.banner('grace');
    this.o.onWorldReset('rest');
    this.o.onRest?.();
  }

  private beginDeath(): void {
    this.deathTimer = 0;
    this.respawned = false;
    this.o.character.inputEnabled = false;
    this.o.hud.banner('death');
  }

  private updateDeath(dt: number): void {
    if (this.deathTimer === null) return;
    this.deathTimer += dt;
    const t = this.deathTimer;
    const delay = this.o.respawnDelay;

    let fade = 0;
    if (t >= delay) {
      if (!this.respawned) this.respawn();
      fade = 1 - (t - delay) / FADE_IN;
    } else if (t >= delay - FADE_OUT) {
      fade = (t - (delay - FADE_OUT)) / FADE_OUT;
    }
    this.o.hud.setScreenFade(fade);

    if (t >= delay + FADE_IN) {
      this.deathTimer = null;
      this.o.hud.setScreenFade(0);
      this.o.character.inputEnabled = true;
    }
  }

  private respawn(): void {
    this.respawned = true;
    this.o.combat.reset();
    this.o.character.teleport(this.respawnPoint, this.respawnYaw);
    this.o.onWorldReset('respawn');
  }
}