// src/game/BossVfx.ts
import * as THREE from 'three/webgpu';
import type { BossAttackConfig, BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import type { ImpactFlash } from '@/rendering/ImpactFlash';
import type { ShockwaveRing } from '@/rendering/ShockwaveRing';
import type { SparkSystem } from '@/rendering/SparkSystem';

export interface BossVfxOptions {
  boss: ArenaBoss;
  sparks: SparkSystem;
  flashes: ImpactFlash;
  waves: ShockwaveRing;
  scene: THREE.Object3D;
  /** True while the world is frozen by hit-stop; telegraph progress and emission pause with it. */
  isFrozen?: () => boolean;
}

const EMBER = 0xff7a2a;
const EMBER_HOT = 0xffd27a;
const STAGGER_BLUE = 0x9ad0ff;
const GUARD_STEEL = 0xbcd6ff;
const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);

const rand = (min: number, max: number): number => min + Math.random() * (max - min);

interface TelegraphState {
  readonly duration: number;
  readonly slam: boolean;
  elapsed: number;
}

/**
 * World-space effects for the boss, driven purely by its events: gathering embers and a pulsing light during the
 * wind-up, a strike effect that matches each attack's hit shape (shockwave for the slam, a spark arc for the
 * sweep, a spark line for the thrust), steam and a cold light while staggered, and an ember storm as it dies.
 * The model's own telegraph glow and dissolve (BossSkin) are untouched.
 */
export class BossVfx {
  private readonly o: BossVfxOptions;
  private readonly off: () => void;
  private readonly telegraphLight: THREE.PointLight;
  private readonly impactLight: THREE.PointLight;

  private telegraph: TelegraphState | null = null;
  private staggered = false;
  private guarding = false;
  private dying: number | null = null;
  private dyingDuration = 2.4;

  private gatherAcc = 0;
  private steamAcc = 0;
  private deathAcc = 0;
  private clock = 0;
  private lightLevel = 0;
  private lightColor = EMBER;
  private impactPeak = 0;
  private impactLevel = 0;

  private readonly chest = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  constructor(options: BossVfxOptions) {
    this.o = options;
    // Created up front at intensity 0 so the scene's light count never changes mid-fight.
    this.telegraphLight = new THREE.PointLight(EMBER, 0, 9, 2);
    this.impactLight = new THREE.PointLight(0xffa14a, 0, 10, 2);
    options.scene.add(this.telegraphLight, this.impactLight);
    this.off = options.boss.onEvent((event) => this.onEvent(event));
  }

  /** Once per frame. */
  update(dt: number): void {
    const step = (this.o.isFrozen?.() ?? false) ? 0 : dt;
    this.clock += dt;
    const feet = this.o.boss.object.position;
    this.chest.set(feet.x, feet.y + 1.6, feet.z);

    this.updateGather(step);
    this.updateSteam(step);
    this.updateDeath(dt);
    this.updateLights(dt);
  }

  /** Drops every running effect (boss reset). */
  clear(): void {
    this.telegraph = null;
    this.staggered = false;
    this.guarding = false;
    this.dying = null;
    this.gatherAcc = 0;
    this.steamAcc = 0;
    this.deathAcc = 0;
    this.lightLevel = 0;
    this.impactLevel = 0;
    this.telegraphLight.intensity = 0;
    this.impactLight.intensity = 0;
    this.o.waves.clear();
  }

  dispose(): void {
    this.off();
    this.telegraphLight.removeFromParent();
    this.impactLight.removeFromParent();
    this.telegraphLight.dispose();
    this.impactLight.dispose();
  }

  // --- Events -----------------------------------------------------------------

  private onEvent(e: BossEvent): void {
    switch (e.type) {
      case 'telegraph':
        this.telegraph = {
          duration: Math.max(e.attack.telegraphTime, 1e-3),
          slam: e.attack.id === 'slam' || e.attack.id === 'rushslam',
          elapsed: 0,
        };
        this.gatherAcc = 0;
        break;
      case 'attackStarted':
        this.telegraph = null;
        break;
      case 'phaseTransition':
        this.telegraph = null;
        this.staggered = false;
        break;
      case 'strike':
        this.onStrike(e.attack, e.point);
        break;
      case 'staggered':
        this.telegraph = null;
        this.staggered = true;
        this.onStagger();
        break;
      case 'recovered':
        this.staggered = false;
        break;
      case 'guardStarted':
        this.guarding = true;
        break;
      case 'guardEnded':
        this.guarding = false;
        break;
      case 'guardBlock':
        this.onGuardBlock(e.broken);
        break;
      case 'died':
        this.telegraph = null;
        this.staggered = false;
        this.onDeath();
        break;
      case 'reset':
        this.clear();
        break;
      default:
        break;
    }
  }

  private onStrike(attack: BossAttackConfig, point: THREE.Vector3): void {
    const shape = attack.shape;
    const aim = this.o.boss.facingYaw;
    if (shape.kind === 'circle') this.slamEffect(point, shape.radius, attack.id === 'rushslam');
    else if (shape.kind === 'arc') this.arcEffect(aim, shape.range, shape.arcDegrees);
    else this.lineEffect(aim, shape.length);
  }

  /** Overhead slam: double shockwave, ground flash, radial sparks and rising embers. */
  private slamEffect(point: THREE.Vector3, radius: number, empowered = false): void {
    const { sparks, flashes, waves } = this.o;
    // Phase 2: a fire slam. `radius` already includes the tuned hit size; the rings, sparks and light grow with it.
    const fire = this.o.boss.phase === 2;
    waves.spawn(point, { radius: radius * 1.15, life: 0.45, color: 0xffa14a, intensity: fire ? 4.2 : 3.2 });
    waves.spawn(point, { radius: radius * 2.1, life: 0.85, color: 0xff6a2a, intensity: fire ? 2 : 1.4 });
    if (fire) waves.spawn(point, { radius: radius * 3.2, life: 1.3, color: 0xff3a1a, intensity: 1.5 });

    this.origin.set(point.x, point.y + 0.3, point.z);
    flashes.spawn(this.origin, { size: fire ? 3.4 : 2.4, life: 0.2, color: 0xffc27a, intensity: fire ? 4.6 : 3.6 });
    sparks.burst(this.origin, UP, {
      count: fire ? 70 : 46,
      speed: [3, 9],
      spread: 1.5,
      life: [0.3, 0.7],
      thickness: 0.02,
      color: 0xff9a3a,
      hotColor: 0xfff3d0,
      intensity: 3.4,
    });
    sparks.burst(this.origin, UP, {
      count: fire ? 44 : 24,
      speed: [0.8, 2.5],
      spread: 1.0,
      life: [0.9, 1.8],
      thickness: 0.03,
      color: EMBER,
      hotColor: EMBER_HOT,
      intensity: 2.2,
      gravity: -0.2,
    });
    this.pulseImpact(this.origin, fire ? 125 : 80);

    if (empowered) {
      // The rush-slam: a wider outer ring, a column of fire and a hotter, longer light pulse.
      waves.spawn(point, { radius: radius * 4.2, life: 1.6, color: 0xff2a10, intensity: 1.8 });
      waves.spawn(point, { radius: radius * 0.8, life: 0.25, color: 0xfff0c0, intensity: 4.5 });
      flashes.spawn(this.origin, { size: 4.6, life: 0.3, color: 0xffd9a0, intensity: 5.5 });
      sparks.burst(this.origin, UP, {
        count: 60,
        speed: [5, 13],
        spread: 0.5,
        life: [0.5, 1.1],
        thickness: 0.03,
        color: 0xff5a1a,
        hotColor: 0xfff0d0,
        intensity: 4,
        gravity: 0.5,
      });
      this.pulseImpact(this.origin, 170);
    }
  }

  /** Wide sweep: sparks fanned along the whole arc at ground level. */
  private arcEffect(aim: number, range: number, arcDegrees: number): void {
    const { sparks, flashes } = this.o;
    const feet = this.o.boss.object.position;
    const half = arcDegrees * DEG * 0.5;
    const reach = range * 0.85;
    const points = 9;

    for (let i = 0; i < points; i++) {
      const a = aim - half + (i / (points - 1)) * half * 2;
      const sx = Math.sin(a);
      const sz = Math.cos(a);
      this.origin.set(feet.x + sx * reach, feet.y + 0.35, feet.z + sz * reach);
      this.dir.set(sx, 0.35, sz);
      sparks.burst(this.origin, this.dir, {
        count: 4,
        speed: [2.5, 6],
        spread: 0.6,
        life: [0.2, 0.45],
        thickness: 0.02,
        color: 0xff8a3a,
        hotColor: 0xffe0a0,
        intensity: 3,
      });
    }

    this.origin.set(feet.x + Math.sin(aim) * reach * 0.75, feet.y + 0.9, feet.z + Math.cos(aim) * reach * 0.75);
    flashes.spawn(this.origin, { size: 1.2, life: 0.14, color: 0xffb060, intensity: 2.6 });
    this.pulseImpact(this.origin, 30);
  }

  /** Lunging thrust: sparks thrown sideways along the line, a flash and a small ring at the tip. */
  private lineEffect(aim: number, length: number): void {
    const { sparks, flashes, waves } = this.o;
    const feet = this.o.boss.object.position;
    const fx = Math.sin(aim);
    const fz = Math.cos(aim);
    const steps = 8;

    for (let i = 0; i < steps; i++) {
      const d = length * (0.15 + (0.85 * i) / (steps - 1));
      const side = i % 2 === 0 ? 1 : -1;
      this.origin.set(feet.x + fx * d, feet.y + 0.5, feet.z + fz * d);
      this.dir.set(fz * side * 0.8, 0.3, -fx * side * 0.8);
      sparks.burst(this.origin, this.dir, {
        count: 3,
        speed: [2, 5],
        spread: 0.6,
        life: [0.2, 0.4],
        thickness: 0.018,
        color: 0xff8a3a,
        hotColor: 0xffe0a0,
        intensity: 3,
      });
    }

    this.origin.set(feet.x + fx * length, feet.y, feet.z + fz * length);
    waves.spawn(this.origin, { radius: 1.3, life: 0.35, color: 0xffa14a, intensity: 1.8 });
    this.origin.y += 0.9;
    flashes.spawn(this.origin, { size: 1.3, life: 0.14, color: 0xffb060, intensity: 3 });
    this.pulseImpact(this.origin, 34);
  }

  /** A hit on the raised guard: steel sparks at the blade; a guard break is a bigger burst with a ring. */
  private onGuardBlock(broken: boolean): void {
    const { sparks, flashes, waves, boss } = this.o;
    const feet = boss.object.position;
    const aim = boss.facingYaw;
    this.origin.set(feet.x + Math.sin(aim) * 0.9, feet.y + 1.3, feet.z + Math.cos(aim) * 0.9);
    this.dir.set(-Math.sin(aim) * 0.4, 0.5, -Math.cos(aim) * 0.4);
    sparks.burst(this.origin, this.dir, {
      count: broken ? 46 : 16,
      speed: [3, 9],
      spread: 1.2,
      life: [0.15, 0.4],
      thickness: 0.014,
      color: GUARD_STEEL,
      hotColor: 0xffffff,
      intensity: 4,
      gravity: 1,
    });
    flashes.spawn(this.origin, { size: broken ? 1.7 : 0.8, life: broken ? 0.2 : 0.1, color: 0xe8f4ff, intensity: broken ? 4 : 2.6 });
    if (broken) waves.spawn(feet, { radius: 2.6, life: 0.4, color: GUARD_STEEL, intensity: 2 });
    this.pulseImpact(this.origin, broken ? 40 : 16);
  }

  private onStagger(): void {
    const { sparks, flashes, waves } = this.o;
    const feet = this.o.boss.object.position;
    this.chest.set(feet.x, feet.y + 1.6, feet.z);
    sparks.burst(this.chest, UP, {
      count: 30,
      speed: [2, 6],
      spread: 1.3,
      life: [0.3, 0.7],
      thickness: 0.02,
      color: STAGGER_BLUE,
      hotColor: 0xffffff,
      intensity: 3.5,
      gravity: 0.6,
    });
    flashes.spawn(this.chest, { size: 1.6, life: 0.18, color: 0xbfe0ff, intensity: 3 });
    waves.spawn(feet, { radius: 2.4, life: 0.5, color: STAGGER_BLUE, intensity: 1.6 });
  }

  private onDeath(): void {
    const { sparks, flashes, waves, boss } = this.o;
    const feet = boss.object.position;
    this.chest.set(feet.x, feet.y + 1.6, feet.z);
    sparks.burst(this.chest, UP, {
      count: 60,
      speed: [1.5, 6],
      spread: 1.4,
      life: [0.8, 1.8],
      thickness: 0.035,
      color: EMBER,
      hotColor: EMBER_HOT,
      intensity: 2.8,
      gravity: -0.1,
    });
    flashes.spawn(this.chest, { size: 3, life: 0.3, color: 0xffc27a, intensity: 4 });
    waves.spawn(feet, { radius: 5, life: 0.9, color: 0xff6a2a, intensity: 2 });
    this.pulseImpact(this.chest, 60);
    this.dying = 0;
    this.dyingDuration = Math.max(boss.config.dissolveDuration, 0.5);
  }

  // --- Continuous effects -----------------------------------------------------

  /** Embers gather around the boss, faster and denser the closer the strike. */
  private updateGather(step: number): void {
    const t = this.telegraph;
    if (!t) return;
    if (this.o.boss.state !== 'telegraph') {
      this.telegraph = null;
      return;
    }
    t.elapsed = Math.min(t.duration, t.elapsed + step);
    const p = t.elapsed / t.duration;
    this.gatherAcc += (6 + 50 * p * p) * (t.slam ? 1.5 : 1) * step;
    while (this.gatherAcc >= 1) {
      this.gatherAcc -= 1;
      this.emitBodyEmber(rand(0.5, 1.2), rand(0.2, 2.2), EMBER, 2.4);
    }
  }

  private updateSteam(step: number): void {
    if (!this.staggered) return;
    this.steamAcc += 14 * step;
    while (this.steamAcc >= 1) {
      this.steamAcc -= 1;
      this.emitBodyEmber(rand(0.3, 0.8), rand(1.0, 2.2), STAGGER_BLUE, 1.6);
    }
  }

  private updateDeath(dt: number): void {
    if (this.dying === null) return;
    this.dying += dt;
    const progress = this.dying / this.dyingDuration;
    if (progress >= 1) {
      this.dying = null;
      return;
    }
    this.deathAcc += 70 * (1 - progress) * dt;
    while (this.deathAcc >= 1) {
      this.deathAcc -= 1;
      this.emitBodyEmber(rand(0.3, 0.9), rand(0.2, 2.8), EMBER, 2.8);
    }
  }

  /** One slow, rising ember at a random point around the boss's body. */
  private emitBodyEmber(radius: number, height: number, color: number, intensity: number): void {
    const feet = this.o.boss.object.position;
    const angle = Math.random() * Math.PI * 2;
    this.origin.set(feet.x + Math.cos(angle) * radius, feet.y + height, feet.z + Math.sin(angle) * radius);
    this.o.sparks.burst(this.origin, UP, {
      count: 1,
      speed: [0.4, 1.4],
      spread: 0.5,
      life: [0.5, 1.0],
      thickness: 0.02,
      color,
      hotColor: color === EMBER ? EMBER_HOT : 0xffffff,
      intensity,
      gravity: -0.25,
    });
  }

  private updateLights(dt: number): void {
    let target = 0;
    let color = EMBER;
    const t = this.telegraph;
    if (t) {
      const p = t.elapsed / t.duration;
      target = 26 * Math.pow(p, 1.5) * (0.92 + 0.08 * Math.sin(this.clock * 31));
    } else if (this.staggered) {
      target = 10 * (0.85 + 0.15 * Math.sin(this.clock * 12));
      color = STAGGER_BLUE;
    } else if (this.guarding) {
      target = 9 * (0.9 + 0.1 * Math.sin(this.clock * 10));
      color = GUARD_STEEL;
    }

    const rate = target > this.lightLevel ? 16 : 9;
    this.lightLevel += (target - this.lightLevel) * (1 - Math.exp(-rate * dt));
    if (target === 0 && this.lightLevel < 0.05) this.lightLevel = 0;

    if (color !== this.lightColor) {
      this.lightColor = color;
      this.telegraphLight.color.set(color);
    }
    const aim = this.o.boss.facingYaw;
    this.telegraphLight.position.set(this.chest.x + Math.sin(aim) * 0.4, this.chest.y, this.chest.z + Math.cos(aim) * 0.4);
    this.telegraphLight.intensity = this.lightLevel;

    if (this.impactLevel > 0) {
      this.impactLevel *= Math.exp(-12 * dt);
      if (this.impactLevel < 0.01) this.impactLevel = 0;
      this.impactLight.intensity = this.impactPeak * this.impactLevel;
    }
  }

  private pulseImpact(at: THREE.Vector3Like, peak: number): void {
    this.impactLight.position.set(at.x, at.y + 0.4, at.z);
    this.impactPeak = peak;
    this.impactLevel = 1;
    this.impactLight.intensity = peak;
  }
}