// src/game/HealVfx.ts
import * as THREE from 'three/webgpu';
import type { CombatController } from '@/combat/CombatController';
import type { ImpactFlash } from '@/rendering/ImpactFlash';
import type { ShockwaveRing } from '@/rendering/ShockwaveRing';
import type { SparkSystem } from '@/rendering/SparkSystem';

export interface HealVfxOptions {
  combat: CombatController;
  sparks: SparkSystem;
  flashes: ImpactFlash;
  waves: ShockwaveRing;
}

/** Height of the capsule centre above the feet (CharacterController's CENTER_OFFSET). */
const PLAYER_CENTER_OFFSET = 0.85;
const UP = new THREE.Vector3(0, 1, 0);
const TAU = Math.PI * 2;

const rand = (min: number, max: number): number => min + Math.random() * (max - min);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * Crimson Flask feedback. While drinking, red-gold motes orbit the hero and tighten inward as the drink
 * progresses; when the heal lands they spiral upward with a ground ring and a flash. The warm light and the screen
 * glow stay with the HUD / main wiring.
 */
export class HealVfx {
  private readonly o: HealVfxOptions;
  private readonly off: () => void;
  private readonly origin = new THREE.Vector3();
  private active = false;
  private clock = 0;
  private acc = 0;

  constructor(options: HealVfxOptions) {
    this.o = options;
    this.off = options.combat.onEvent((event) => {
      if (event.type === 'flaskStarted') {
        this.active = true;
        this.acc = 0;
      } else if (event.type === 'flaskInterrupted' || event.type === 'died') {
        this.active = false;
      } else if (event.type === 'healed') {
        this.active = false;
        this.onHealed();
      }
    });
  }

  update(dt: number): void {
    this.clock += dt;
    if (!this.active) return;
    const { combat } = this.o;
    if (combat.state !== 'drink') {
      this.active = false;
      return;
    }

    const progress = clamp01(combat.drinkProgress);
    this.acc += (10 + 46 * progress * progress) * dt;
    while (this.acc >= 1) {
      this.acc -= 1;
      this.emitOrbitMote(progress);
    }
  }

  /** Stops any drink in progress (rest / respawn). */
  clear(): void {
    this.active = false;
    this.acc = 0;
  }

  dispose(): void {
    this.off();
  }

  private emitOrbitMote(progress: number): void {
    const { combat, sparks } = this.o;
    const p = combat.position;
    const feetY = p.y - PLAYER_CENTER_OFFSET;
    const angle = this.clock * 5 + Math.random() * 0.5;
    const radius = 0.95 - 0.55 * progress + rand(-0.05, 0.05);
    this.origin.set(p.x + Math.cos(angle) * radius, feetY + rand(0.1, 1.7), p.z + Math.sin(angle) * radius);
    sparks.burst(this.origin, UP, {
      count: 1,
      speed: [0.5, 1.4],
      spread: 0.4,
      life: [0.5, 1.0],
      thickness: 0.02,
      color: 0xff4a3a,
      hotColor: 0xffd27a,
      intensity: 2.6,
      gravity: -0.3,
    });
  }

  private onHealed(): void {
    const { combat, sparks, flashes, waves } = this.o;
    const p = combat.position;
    const feetY = p.y - PLAYER_CENTER_OFFSET;

    this.origin.set(p.x, feetY, p.z);
    waves.spawn(this.origin, { radius: 1.8, life: 0.7, color: 0xffb060, intensity: 2 });

    this.origin.set(p.x, p.y + 0.3, p.z);
    flashes.spawn(this.origin, { size: 1.3, life: 0.25, color: 0xffd9a0, intensity: 2.4 });

    // Two turns of a rising spiral around the body.
    const count = 40;
    for (let i = 0; i < count; i++) {
      const u = i / count;
      const angle = u * TAU * 2;
      this.origin.set(p.x + Math.cos(angle) * 0.5, feetY + u * 1.7, p.z + Math.sin(angle) * 0.5);
      sparks.burst(this.origin, UP, {
        count: 1,
        speed: [1.2, 3],
        spread: 0.3,
        life: [0.8, 1.4],
        thickness: 0.025,
        color: 0xffd27a,
        hotColor: 0xfff3d0,
        intensity: 3,
        gravity: -0.15,
      });
    }
  }
}