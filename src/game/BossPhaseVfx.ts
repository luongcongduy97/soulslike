// src/game/BossPhaseVfx.ts
import * as THREE from 'three/webgpu';
import type { BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import type { BossTrail } from '@/entities/bosses/BossTrail';
import type { ImpactFlash } from '@/rendering/ImpactFlash';
import type { ShockwaveRing } from '@/rendering/ShockwaveRing';
import { createImpactFlashMaterial } from '@/rendering/shaders/ImpactShaders';
import type { SparkSystem } from '@/rendering/SparkSystem';

export interface BossPhaseVfxOptions {
  boss: ArenaBoss;
  sparks: SparkSystem;
  flashes: ImpactFlash;
  waves: ShockwaveRing;
  scene: THREE.Object3D;
  /** Camera the chest core billboard faces. */
  camera: THREE.Camera;
  /** Weapon trail to ignite together with the boss (null for the placeholder rig, which has its own). */
  trail?: BossTrail | null;
  /** True while the world is frozen by hit-stop. */
  isFrozen?: () => boolean;
}

/** Chest core position relative to the boss's feet: height, and how far toward its facing direction. */
const CORE_HEIGHT = 1.55;
const CORE_FORWARD = 0.3;
const FIRE = 0xff5a1a;
const FIRE_HOT = 0xffd27a;
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const UNIT_Z = new THREE.Vector3(0, 0, 1);
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const BLACK = new THREE.Color(0, 0, 0);

const rand = (min: number, max: number): number => min + Math.random() * (max - min);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * Everything that makes phase 2 look like phase 2. During the roar embers are sucked into the boss's chest, at the
 * burst a ring of fire and three shockwaves explode out of the core, and from then on the boss stays ignited: a
 * pulsing chest core with a light, a hotter rim on the model, a fiery blade (via `BossTrail`) and a rising ember
 * aura. On death everything is put out at once and a last cloud of embers drifts up; on reset it all returns to the
 * phase-1 look. Gameplay lives in `ArenaBoss`; this class only listens.
 */
export class BossPhaseVfx {
  private readonly o: BossPhaseVfxOptions;
  private readonly off: () => void;
  private readonly coreMesh: THREE.InstancedMesh;
  private readonly coreGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly coreMaterial: THREE.MeshBasicNodeMaterial;
  private readonly coreLight: THREE.PointLight;

  private ignition = 0;
  private target = 0;
  private burstPulse = 0;
  private gathering = false;
  private gatherAcc = 0;
  private auraAcc = 0;
  private clock = 0;
  private coreShown = false;

  private readonly feet = new THREE.Vector3();
  private readonly chest = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private readonly toCamera = new THREE.Vector3();
  private readonly camQuat = new THREE.Quaternion();
  private readonly spin = new THREE.Quaternion();
  private readonly quat = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  constructor(options: BossPhaseVfxOptions) {
    this.o = options;

    this.coreMaterial = createImpactFlashMaterial();
    this.coreMesh = new THREE.InstancedMesh(this.coreGeometry, this.coreMaterial, 1);
    this.coreMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.coreMesh.setMatrixAt(0, ZERO_MATRIX);
    this.coreMesh.setColorAt(0, BLACK);
    this.coreMesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    this.coreMesh.frustumCulled = false;
    this.coreMesh.renderOrder = 7;
    options.scene.add(this.coreMesh);

    // Created up front at intensity 0 so the scene's light count never changes mid-fight.
    this.coreLight = new THREE.PointLight(FIRE, 0, 7, 2);
    options.scene.add(this.coreLight);

    this.off = options.boss.onEvent((event) => this.onEvent(event));
  }

  /** Once per frame, after the boss has been updated. */
  update(dt: number): void {
    const { boss } = this.o;
    const step = (this.o.isFrozen?.() ?? false) ? 0 : dt;
    this.clock += dt;

    const p = boss.object.position;
    this.feet.copy(p);
    const yaw = boss.facingYaw;
    this.chest.set(p.x + Math.sin(yaw) * CORE_FORWARD, p.y + CORE_HEIGHT, p.z + Math.cos(yaw) * CORE_FORWARD);

    this.ignition += (this.target - this.ignition) * (1 - Math.exp(-3.5 * dt));
    if (Math.abs(this.target - this.ignition) < 0.002) this.ignition = this.target;
    this.burstPulse *= Math.exp(-5 * dt);
    if (this.burstPulse < 0.01) this.burstPulse = 0;
    boss.rig.setIgnition(this.ignition);

    if (this.gathering) {
      if (boss.state === 'roar') this.updateGather(step);
      else this.gathering = false;
    }
    if (this.target > 0 && this.ignition > 0.3) this.updateAura(step);
    this.updateCore();
  }

  /** Back to the phase-1 look immediately (boss reset). */
  clear(): void {
    this.extinguish();
    this.coreLight.intensity = 0;
    this.hideCore();
  }

  dispose(): void {
    this.off();
    this.o.boss.rig.setIgnition(0);
    this.coreMesh.removeFromParent();
    this.coreGeometry.dispose();
    this.coreMaterial.dispose();
    this.coreMesh.dispose();
    this.coreLight.removeFromParent();
    this.coreLight.dispose();
  }

  // --- Events -----------------------------------------------------------------

  private onEvent(e: BossEvent): void {
    switch (e.type) {
      case 'phaseTransition':
        this.gathering = true;
        this.gatherAcc = 0;
        this.target = 0.45;
        break;
      case 'phaseBurst':
        this.onBurst(e.radius);
        break;
      case 'died':
        this.onDeath();
        break;
      case 'reset':
        this.clear();
        break;
      default:
        break;
    }
  }

  /** The roar peaks: the core detonates and the boss stays ignited. `radius` is the blast's real damage radius. */
  private onBurst(radius: number): void {
    const { sparks, flashes, waves, trail } = this.o;
    this.gathering = false;
    this.target = 1;
    this.ignition = Math.max(this.ignition, 0.8);
    this.burstPulse = 1;
    trail?.setIgnited(true);

    flashes.spawn(this.chest, { size: 4.5, life: 0.4, color: 0xffc27a, intensity: 5 });
    // The leading ring reaches exactly the damage radius, fast; the two behind it carry on past it.
    waves.spawn(this.feet, { radius, life: 0.3, color: 0xffb060, intensity: 4.2 });
    waves.spawn(this.feet, { radius: radius * 1.4, life: 0.9, color: 0xff6a2a, intensity: 2.4 });
    waves.spawn(this.feet, { radius: radius * 2, life: 1.5, color: 0xff3a1a, intensity: 1.2 });

    // A flat ring of fast sparks leaving the core...
    const ring = 28;
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * TAU;
      this.dir.set(Math.cos(a), 0.08, Math.sin(a));
      sparks.burst(this.chest, this.dir, {
        count: 2,
        speed: [radius * 1.2, radius * 2],
        spread: 0.12,
        life: [0.35, 0.7],
        thickness: 0.02,
        color: 0xff9a3a,
        hotColor: 0xfff3d0,
        intensity: 4,
        gravity: 0.4,
      });
    }
    // ...an all-round spray...
    sparks.burst(this.chest, UP, {
      count: 70,
      speed: [3, 11],
      spread: 2.2,
      life: [0.5, 1.2],
      thickness: 0.028,
      color: 0xff6a2a,
      hotColor: FIRE_HOT,
      intensity: 3.4,
      gravity: 0.3,
    });
    // ...and heavy embers that float up and linger.
    sparks.burst(this.chest, UP, {
      count: 40,
      speed: [1, 3.5],
      spread: 1.2,
      life: [1.2, 2.4],
      thickness: 0.035,
      color: FIRE,
      hotColor: FIRE_HOT,
      intensity: 2.4,
      gravity: -0.2,
    });
  }

  /** Victory: flames out at once, then a last cloud of embers drifts up. */
  private onDeath(): void {
    const { sparks, flashes, waves } = this.o;
    this.extinguish();
    this.coreLight.intensity = 0;
    this.hideCore();

    this.origin.set(this.feet.x, this.feet.y + CORE_HEIGHT, this.feet.z);
    sparks.burst(this.origin, UP, {
      count: 90,
      speed: [0.6, 2.2],
      spread: 1.1,
      life: [1.4, 2.8],
      thickness: 0.03,
      color: 0xffb060,
      hotColor: 0xfff0d0,
      intensity: 2.2,
      gravity: -0.28,
    });
    flashes.spawn(this.origin, { size: 1.8, life: 0.3, color: 0xffd9a0, intensity: 2.4 });
    waves.spawn(this.feet, { radius: 6, life: 1.4, color: 0xff8a3a, intensity: 1.2 });
  }

  /** Drops every phase-2 effect to zero without touching the pools (which `clear()` of the other VFX handle). */
  private extinguish(): void {
    this.gathering = false;
    this.target = 0;
    this.ignition = 0;
    this.burstPulse = 0;
    this.gatherAcc = 0;
    this.auraAcc = 0;
    this.o.trail?.setIgnited(false);
    this.o.boss.rig.setIgnition(0);
  }

  // --- Continuous effects -----------------------------------------------------

  /** During the roar embers rush inward and vanish into the core. */
  private updateGather(step: number): void {
    this.gatherAcc += 55 * step;
    while (this.gatherAcc >= 1) {
      this.gatherAcc -= 1;
      const angle = Math.random() * TAU;
      const radius = rand(1.6, 2.6);
      this.origin.set(
        this.feet.x + Math.cos(angle) * radius,
        this.feet.y + rand(0.2, 2.2),
        this.feet.z + Math.sin(angle) * radius,
      );
      this.dir.copy(this.chest).sub(this.origin).normalize();
      this.o.sparks.burst(this.origin, this.dir, {
        count: 1,
        speed: [5, 7.5],
        spread: 0.1,
        life: [0.4, 0.6],
        thickness: 0.02,
        color: FIRE,
        hotColor: FIRE_HOT,
        intensity: 2.8,
        gravity: 0,
      });
    }
  }

  /** The ignited boss sheds embers around its body. */
  private updateAura(step: number): void {
    this.auraAcc += 16 * this.ignition * step;
    while (this.auraAcc >= 1) {
      this.auraAcc -= 1;
      const angle = Math.random() * TAU;
      const radius = rand(0.4, 0.9);
      this.origin.set(
        this.feet.x + Math.cos(angle) * radius,
        this.feet.y + rand(0.1, 2.4),
        this.feet.z + Math.sin(angle) * radius,
      );
      this.o.sparks.burst(this.origin, UP, {
        count: 1,
        speed: [0.4, 1.4],
        spread: 0.5,
        life: [0.5, 1.1],
        thickness: 0.022,
        color: FIRE,
        hotColor: FIRE_HOT,
        intensity: 2.6,
        gravity: -0.3,
      });
    }
  }

  /** The pulsing chest core: a camera-facing star plus a light, brightest on the burst. */
  private updateCore(): void {
    const ig = this.ignition;
    if (ig < 0.01 && this.burstPulse <= 0) {
      this.coreLight.intensity = 0;
      this.hideCore();
      return;
    }

    const { camera, boss } = this.o;
    camera.getWorldQuaternion(this.camQuat);
    camera.getWorldPosition(this.camPos);

    // Seen from behind the chest the core is mostly hidden by the body: dim it.
    this.toCamera.copy(this.camPos).sub(this.chest).normalize();
    const yaw = boss.facingYaw;
    const facing = clamp01(0.35 + 0.65 * Math.max(0, this.toCamera.x * Math.sin(yaw) + this.toCamera.z * Math.cos(yaw)));

    const pulse = 0.9 + 0.1 * Math.sin(this.clock * 9) + 0.05 * Math.sin(this.clock * 23);
    const size = (0.9 * ig + 2.2 * this.burstPulse) * pulse * 1.3;
    this.spin.setFromAxisAngle(UNIT_Z, this.clock * 0.6);
    this.quat.copy(this.camQuat).multiply(this.spin);
    this.scale.setScalar(Math.max(size, 1e-3));
    this.matrix.compose(this.chest, this.quat, this.scale);
    this.coreMesh.setMatrixAt(0, this.matrix);

    const energy = 2.4 * ig * pulse * facing + 4 * this.burstPulse;
    this.color.setRGB(1, 0.42, 0.14).multiplyScalar(energy);
    this.coreMesh.setColorAt(0, this.color);
    this.coreMesh.instanceMatrix.needsUpdate = true;
    if (this.coreMesh.instanceColor) this.coreMesh.instanceColor.needsUpdate = true;
    this.coreShown = true;

    this.coreLight.position.copy(this.chest);
    this.coreLight.intensity = ig * (9 + 3 * Math.sin(this.clock * 13)) + 120 * this.burstPulse;
  }

  private hideCore(): void {
    if (!this.coreShown) return;
    this.coreShown = false;
    this.coreMesh.setMatrixAt(0, ZERO_MATRIX);
    this.coreMesh.setColorAt(0, BLACK);
    this.coreMesh.instanceMatrix.needsUpdate = true;
    if (this.coreMesh.instanceColor) this.coreMesh.instanceColor.needsUpdate = true;
  }
}