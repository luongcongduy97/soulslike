// src/game/PostureVfx.ts
import * as THREE from 'three/webgpu';
import type { BossEvent } from '@/ai/BossTypes';
import type { CombatController } from '@/combat/CombatController';
import type { CombatEvent, DamageSource } from '@/combat/CombatTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import type { ImpactFlash } from '@/rendering/ImpactFlash';
import type { ShockwaveRing } from '@/rendering/ShockwaveRing';
import type { SparkSystem } from '@/rendering/SparkSystem';

export interface PostureVfxOptions {
  combat: CombatController;
  boss: ArenaBoss;
  sparks: SparkSystem;
  flashes: ImpactFlash;
  waves: ShockwaveRing;
  scene: THREE.Object3D;
}

/** `boss.position` is the capsule centre; the effects aim at the chest and the rings sit on the floor. */
const CHEST_LIFT = 0.3;
const CENTRE_HEIGHT = 1.4;
/** Seconds between beacon pulses while the boss is open to a riposte. */
const BEACON_PERIOD = 0.55;
/** Burst light decay per second (exponential). */
const LIGHT_DECAY = 8;
const UP = new THREE.Vector3(0, 1, 0);
const COOL = new THREE.Color(0x9ad0ff);

/**
 * Visual cues for the parry / posture / riposte loop. A parry throws a bright white-blue spark fan, a flash and a small
 * ring at the point of contact (hit-stop is the combat controller's job; flashes and sparks play out in real time).
 * The posture / riposte side: A posture break throws a cold flash, ring and sparks off the boss and
 * starts a pulsing blue beacon (flash + light) for as long as a riposte is available; the riposte itself is a big
 * gold-white impact: flash stars, two rings, a heavy spark spray and a strong light pulse. Pure listener: no gameplay effect.
 * Call `update(dt)` with real (not hit-stopped) time, and `clear()` on rest / respawn.
 */
export class PostureVfx {
  private readonly o: PostureVfxOptions;
  private readonly light: THREE.PointLight;
  private readonly offBoss: () => void;
  private readonly offCombat: () => void;
  private readonly chest = new THREE.Vector3();
  private readonly ground = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly burstColor = new THREE.Color();
  private beaconTimer = 0;
  private clock = 0;
  private burstLevel = 0;
  private burstPeak = 0;

  constructor(options: PostureVfxOptions) {
    this.o = options;
    // Created up front at intensity 0 so the scene's light count never changes mid-fight.
    this.light = new THREE.PointLight(0x9ad0ff, 0, 9, 2);
    options.scene.add(this.light);
    this.offBoss = options.boss.onEvent((event) => this.onBossEvent(event));
    this.offCombat = options.combat.onEvent((event) => this.onCombatEvent(event));
  }

  update(dt: number): void {
    const { boss, flashes } = this.o;
    this.clock += dt;
    this.burstLevel = this.burstLevel > 0.01 ? this.burstLevel * Math.exp(-LIGHT_DECAY * dt) : 0;

    const ready = boss.isRiposteReady;
    if (ready) {
      this.markChest();
      this.beaconTimer -= dt;
      if (this.beaconTimer <= 0) {
        this.beaconTimer = BEACON_PERIOD;
        flashes.spawn(this.chest, { size: 1.1, life: 0.42, color: 0x9ad0ff, intensity: 2.4 });
      }
    } else {
      this.beaconTimer = 0;
    }

    const beacon = ready ? 9 + 4 * Math.sin(this.clock * 9) : 0;
    const burst = this.burstPeak * this.burstLevel;
    this.light.intensity = Math.max(beacon, burst);
    if (this.light.intensity > 0) {
      this.light.position.set(boss.position.x, boss.position.y + 0.6, boss.position.z);
      this.light.color.copy(burst > beacon ? this.burstColor : COOL);
    }
  }

  /** Drops anything still playing (rest / respawn). Flashes, rings and sparks are cleared by their own owners. */
  clear(): void {
    this.burstLevel = 0;
    this.burstPeak = 0;
    this.beaconTimer = 0;
    this.light.intensity = 0;
  }

  dispose(): void {
    this.offBoss();
    this.offCombat();
    this.light.removeFromParent();
    this.light.dispose();
  }

  private onBossEvent(event: BossEvent): void {
    if (event.type === 'postureBroken') this.onBreak();
    else if (event.type === 'reset' || event.type === 'died') this.clear();
  }

  private onCombatEvent(event: CombatEvent): void {
    if (event.type === 'riposteHit') this.onRiposte();
    else if (event.type === 'parried') this.onParry(event.source);
  }

  private markChest(): void {
    const { position } = this.o.boss;
    this.chest.set(position.x, position.y + CHEST_LIFT, position.z);
  }

  private markGround(): void {
    const { position } = this.o.boss;
    this.ground.set(position.x, position.y - CENTRE_HEIGHT, position.z);
  }

  private onBreak(): void {
    const { sparks, flashes, waves } = this.o;
    this.markChest();
    this.markGround();

    flashes.spawn(this.chest, { size: 2.2, life: 0.3, color: 0xcfe8ff, intensity: 5 });
    waves.spawn(this.ground, { radius: 3.2, life: 0.55, color: 0x8fc8ff, intensity: 3 });
    this.dir.copy(UP);
    sparks.burst(this.chest, this.dir, {
      count: 36,
      speed: [3, 9],
      spread: 1.3,
      life: [0.3, 0.8],
      thickness: 0.02,
      color: 0x9ad0ff,
      hotColor: 0xffffff,
      intensity: 3.6,
      gravity: 1.2,
    });
    this.pulse(0x9ad0ff, 40);
  }

  private onRiposte(): void {
    const { boss, combat, sparks, flashes, waves } = this.o;
    this.markChest();
    this.markGround();

    const away = this.dir.set(boss.position.x - combat.position.x, 0, boss.position.z - combat.position.z);
    if (away.lengthSq() > 1e-6) away.normalize();
    away.multiplyScalar(0.85);
    away.y += 0.5;

    flashes.spawn(this.chest, { size: 3.2, life: 0.38, color: 0xfff0c8, intensity: 7 });
    flashes.spawn(this.chest, { size: 1.6, life: 0.2, color: 0xffffff, intensity: 6 });
    waves.spawn(this.ground, { radius: 5, life: 0.7, color: 0xffd27a, intensity: 4 });
    waves.spawn(this.ground, { radius: 2.4, life: 0.35, color: 0xffffff, intensity: 3 });
    sparks.burst(this.chest, away, {
      count: 64,
      speed: [5, 14],
      spread: 0.9,
      life: [0.2, 0.55],
      thickness: 0.016,
      color: 0xffd27a,
      hotColor: 0xffffff,
      intensity: 4.6,
      gravity: 1.1,
    });
    sparks.burst(this.chest, away, {
      count: 20,
      speed: [1.5, 5],
      spread: 1.3,
      life: [0.5, 1.1],
      thickness: 0.03,
      color: 0xff7a2a,
      hotColor: 0xffb060,
      intensity: 2.4,
      gravity: 1.4,
    });
    this.pulse(0xffd27a, 110);
  }

  /** Contact point: in front of the player towards the attacker, at blade height. */
  private onParry(source: DamageSource): void {
    const { combat, sparks, flashes, waves } = this.o;
    const away = this.dir.set(source.position.x - combat.position.x, 0, source.position.z - combat.position.z);
    if (away.lengthSq() > 1e-6) away.normalize();
    else away.set(0, 0, 1);

    this.chest.set(combat.position.x + away.x * 0.9, combat.position.y + 0.25, combat.position.z + away.z * 0.9);
    this.ground.set(this.chest.x, combat.position.y - 0.85, this.chest.z);

    // Sparks fan sideways and up from the clash, perpendicular to the strike direction.
    this.dir.set(away.z * 0.6, 0.5, -away.x * 0.6);
    flashes.spawn(this.chest, { size: 1.7, life: 0.2, color: 0xe8f4ff, intensity: 6 });
    waves.spawn(this.ground, { radius: 2.2, life: 0.35, color: 0xbfe0ff, intensity: 2.5 });
    sparks.burst(this.chest, this.dir, {
      count: 46,
      speed: [5, 14],
      spread: 1.1,
      life: [0.15, 0.45],
      thickness: 0.012,
      color: 0xcfe6ff,
      hotColor: 0xffffff,
      intensity: 5,
      gravity: 1,
    });
    sparks.burst(this.chest, this.dir, {
      count: 12,
      speed: [2, 6],
      spread: 1.4,
      life: [0.35, 0.8],
      thickness: 0.025,
      color: 0xffd27a,
      hotColor: 0xfff0c8,
      intensity: 2.6,
      gravity: 1.4,
    });
    this.pulse(0xcfe6ff, 55);
  }

  private pulse(color: THREE.ColorRepresentation, peak: number): void {
    this.burstColor.set(color);
    this.burstPeak = peak;
    this.burstLevel = 1;
  }
}