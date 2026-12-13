// src/game/HitVfx.ts
import * as THREE from 'three/webgpu';
import type { CombatController } from '@/combat/CombatController';
import type { CombatEvent } from '@/combat/CombatTypes';
import type { ImpactFlash } from '@/rendering/ImpactFlash';
import type { SparkSystem } from '@/rendering/SparkSystem';

export interface HitVfxOptions {
  combat: CombatController;
  sparks: SparkSystem;
  flashes: ImpactFlash;
  scene: THREE.Object3D;
  /** Target ids that read as armour (steel sparks, bright flash); everything else gets dull dust. */
  armoredIds: readonly string[];
}

/** Light pulse decay per second (exponential). */
const LIGHT_DECAY = 16;
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Impact feedback for the player's combat events: when a swing connects (spark spray along the swing, a flash
 * star at the contact point and a short warm light) and when the player is hit. Pure listener; no gameplay effect.
 */
export class HitVfx {
  private readonly o: HitVfxOptions;
  private readonly armored: ReadonlySet<string>;
  private readonly off: () => void;
  private readonly light: THREE.PointLight;
  private lightPeak = 0;
  private lightLevel = 0;

  private readonly contact = new THREE.Vector3();
  private readonly away = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();

  constructor(options: HitVfxOptions) {
    this.o = options;
    this.armored = new Set(options.armoredIds);
    // Created up front at intensity 0 so the scene's light count never changes mid-fight.
    this.light = new THREE.PointLight(0xffc27a, 0, 6, 2);
    options.scene.add(this.light);
    this.off = options.combat.onEvent((event) => this.onEvent(event));
  }

  update(dt: number): void {
    if (this.lightLevel <= 0) return;
    this.lightLevel *= Math.exp(-LIGHT_DECAY * dt);
    if (this.lightLevel < 0.01) this.lightLevel = 0;
    this.light.intensity = this.lightPeak * this.lightLevel;
  }

  /** Drops anything still playing (rest / respawn). */
  clear(): void {
    this.lightLevel = 0;
    this.light.intensity = 0;
    this.o.flashes.clear();
  }

  dispose(): void {
    this.off();
    this.light.removeFromParent();
    this.light.dispose();
  }

  private onEvent(event: CombatEvent): void {
    if (event.type === 'hit') this.onHit(event);
    else if (event.type === 'damaged') this.onDamaged(event);
  }

  private onHit(e: Extract<CombatEvent, { type: 'hit' }>): void {
    if (e.result.invulnerable) {
      this.onDeflected(e);
      return;
    }
    if (e.result.blocked) {
      this.onBlocked(e);
      return;
    }
    if (e.result.dodged) return;
    const { combat, sparks, flashes } = this.o;
    const { target, step, result } = e;
    const armored = this.armored.has(target.id);

    // Contact point: on the target's near side, at chest height of the attacker.
    const away = this.away.set(target.position.x - combat.position.x, 0, target.position.z - combat.position.z);
    if (away.lengthSq() > 1e-6) away.normalize();
    else away.set(Math.sin(combat.attackAimYaw), 0, Math.cos(combat.attackAimYaw));
    this.contact.set(
      target.position.x - away.x * target.hurtRadius,
      combat.position.y + 0.15,
      target.position.z - away.z * target.hurtRadius,
    );

    // Lateral slashes throw sparks along the blade's travel; overhead strokes fan them up and out.
    const aim = combat.attackAimYaw;
    const left = this.tangent.set(Math.cos(aim), 0, -Math.sin(aim));
    if (step.id === 'light-1') {
      this.dir.copy(away).multiplyScalar(0.45).addScaledVector(left, 0.85);
      this.dir.y += 0.25;
    } else if (step.id === 'light-2') {
      this.dir.copy(away).multiplyScalar(0.45).addScaledVector(left, -0.85);
      this.dir.y += 0.25;
    } else {
      this.dir.copy(away).multiplyScalar(0.85).addScaledVector(UP, 0.55);
    }

    let power = step.kind === 'heavy' ? 1.5 : step.id === 'light-3' ? 1.2 : 1;
    if (result.staggered) power += 0.3;
    if (result.killed) power += 0.5;
    const life = THREE.MathUtils.clamp(step.hitstopDuration * 1.6, 0.12, 0.26);

    if (armored) {
      sparks.burst(this.contact, this.dir, {
        count: Math.round(18 * power),
        speed: [4, 11],
        spread: 0.7,
        life: [0.16, 0.4],
        thickness: 0.014,
        color: 0xffd27a,
        hotColor: 0xffffff,
        intensity: 4.2,
        gravity: 1.1,
      });
      sparks.burst(this.contact, this.dir, {
        count: Math.round(7 * power),
        speed: [1.5, 4.5],
        spread: 1.2,
        life: [0.45, 0.9],
        thickness: 0.03,
        color: 0xff7a2a,
        hotColor: 0xffb060,
        intensity: 2.2,
        gravity: 1.4,
      });
      flashes.spawn(this.contact, { size: 0.8 * power, life, color: 0xffe2a0, intensity: 3.4 });
      this.pulseLight(this.contact, 0xffc27a, 38 * power);
    } else {
      sparks.burst(this.contact, this.dir, {
        count: Math.round(8 * power),
        speed: [1.5, 4.5],
        spread: 1.0,
        life: [0.25, 0.55],
        thickness: 0.025,
        color: 0xc9a574,
        hotColor: 0xf0dcb0,
        intensity: 1.3,
        gravity: 1.6,
      });
      flashes.spawn(this.contact, { size: 0.35 * power, life: 0.1, color: 0xffd9a0, intensity: 1.4 });
      this.pulseLight(this.contact, 0xffd9a0, 10 * power);
    }
  }

  /** The target's guard took the hit: a bright steel spark fan and a small flash, quite unlike flesh or armour. */
  private onBlocked(e: Extract<CombatEvent, { type: 'hit' }>): void {
    const { combat, sparks, flashes } = this.o;
    const away = this.away.set(e.target.position.x - combat.position.x, 0, e.target.position.z - combat.position.z);
    if (away.lengthSq() > 1e-6) away.normalize();
    else away.set(Math.sin(combat.attackAimYaw), 0, Math.cos(combat.attackAimYaw));
    this.contact.set(
      e.target.position.x - away.x * e.target.hurtRadius,
      combat.position.y + 0.2,
      e.target.position.z - away.z * e.target.hurtRadius,
    );
    this.dir.copy(away).multiplyScalar(-0.4);
    this.dir.y += 0.55;
    sparks.burst(this.contact, this.dir, {
      count: 22,
      speed: [3, 9],
      spread: 1.1,
      life: [0.12, 0.32],
      thickness: 0.012,
      color: 0xdfeaff,
      hotColor: 0xffffff,
      intensity: 4,
      gravity: 1,
    });
    flashes.spawn(this.contact, { size: 0.6, life: 0.1, color: 0xe8f4ff, intensity: 2.8 });
    this.pulseLight(this.contact, 0xcfe0ff, 14);
  }

  /** The target is untouchable (the boss's phase-change roar): a few cold sparks and a tiny flash, no impact. */
  private onDeflected(e: Extract<CombatEvent, { type: 'hit' }>): void {
    const { combat, sparks, flashes } = this.o;
    const away = this.away.set(e.target.position.x - combat.position.x, 0, e.target.position.z - combat.position.z);
    if (away.lengthSq() > 1e-6) away.normalize();
    else away.set(Math.sin(combat.attackAimYaw), 0, Math.cos(combat.attackAimYaw));
    this.contact.set(
      e.target.position.x - away.x * e.target.hurtRadius,
      combat.position.y + 0.15,
      e.target.position.z - away.z * e.target.hurtRadius,
    );
    this.dir.copy(away).multiplyScalar(-0.3);
    this.dir.y += 0.6;
    sparks.burst(this.contact, this.dir, {
      count: 10,
      speed: [2, 6],
      spread: 1.2,
      life: [0.1, 0.25],
      thickness: 0.01,
      color: 0xcfe6ff,
      hotColor: 0xffffff,
      intensity: 3,
      gravity: 1,
    });
    flashes.spawn(this.contact, { size: 0.35, life: 0.08, color: 0xe8f4ff, intensity: 2.2 });
  }

  private onDamaged(e: Extract<CombatEvent, { type: 'damaged' }>): void {
    const { combat, sparks, flashes } = this.o;
    const toward = this.away.set(combat.position.x - e.source.position.x, 0, combat.position.z - e.source.position.z);
    if (toward.lengthSq() > 1e-6) toward.normalize();

    this.contact.set(combat.position.x, combat.position.y + 0.2, combat.position.z);
    this.dir.copy(toward).multiplyScalar(0.6).addScaledVector(UP, 0.5);

    const big = e.result.staggered || e.result.killed;
    sparks.burst(this.contact, this.dir, {
      count: big ? 26 : 16,
      speed: [2.5, 7],
      spread: 0.9,
      life: [0.2, 0.5],
      thickness: 0.018,
      color: 0xff4a2a,
      hotColor: 0xffc08a,
      intensity: 3.2,
    });
    flashes.spawn(this.contact, { size: big ? 1.0 : 0.7, life: 0.14, color: 0xff5a30, intensity: 2.6 });
    this.pulseLight(this.contact, 0xff6a3a, big ? 28 : 18);
  }

  private pulseLight(at: THREE.Vector3Like, color: THREE.ColorRepresentation, peak: number): void {
    this.light.position.set(at.x, at.y + 0.2, at.z);
    this.light.color.set(color);
    this.lightPeak = peak;
    this.lightLevel = 1;
    this.light.intensity = peak;
  }
}