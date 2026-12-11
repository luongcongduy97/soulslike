// src/entities/bosses/BossTrail.ts
import * as THREE from 'three/webgpu';
import type { BossAttackConfig, BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import { WeaponTrail } from '@/rendering/WeaponTrail';
import type { WeaponAnchors, WeaponTrailOptions } from '@/rendering/WeaponTrail';
import type { SparkSystem } from '@/rendering/SparkSystem';

export interface BossTrailOptions {
  /** Where the blade starts along the weapon anchor's +Z, in metres. Defaults match the placeholder greatsword. */
  baseDistance?: number;
  /** Where the blade ends along the weapon anchor's +Z, in metres. */
  tipDistance?: number;
  /** Width of the glowing edge drawn along the blade while ignited, in metres. */
  glowWidth?: number;
  trail?: WeaponTrailOptions;
  /** True while the world is frozen by hit-stop. */
  isFrozen?: () => boolean;
  /** When given, an ignited blade sheds embers. */
  sparks?: SparkSystem;
}

const HOT_COLOR = new THREE.Color(0xff2a0a);
const HOT_CORE = new THREE.Color(0xfff0c8);
const HOT_INTENSITY = 5.2;
/** Ember emission along the blade while fully ignited, per second. */
const EMBER_RATE = 26;
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Weapon trail for the boss `.glb`, which has no trail of its own (the placeholder `BossRig` draws its own).
 * It rides the `weaponGrip` anchor (its +Z must run along the blade; see `ANCHORS` / `BOSS_MODEL` in ModelSpecs)
 * and records from just before the swing starts until shortly after the hit window closes.
 *
 * `setIgnited(true)` is the phase-2 look: a hotter, brighter trail, a glowing edge along the blade, a warm light
 * riding it and embers drifting off. `setIgnited(false)` puts everything out immediately.
 */
export class BossTrail {
  readonly trail: WeaponTrail;

  private readonly boss: ArenaBoss;
  private readonly anchors: WeaponAnchors;
  private readonly isFrozen: () => boolean;
  private readonly sparks: SparkSystem | undefined;
  private readonly off: () => void;

  private readonly glow: THREE.Mesh;
  private readonly glowMaterial: THREE.MeshBasicNodeMaterial;
  private readonly glowLight: THREE.PointLight;
  private readonly baseColor = new THREE.Color();
  private readonly baseCore = new THREE.Color();
  private readonly baseIntensity: number;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();

  private attack: BossAttackConfig | null = null;
  private attackTime = 0;
  private ignited = false;
  private heat = 0;
  private clock = 0;
  private emberAcc = 0;

  constructor(scene: THREE.Object3D, boss: ArenaBoss, weaponAnchor: THREE.Object3D, options: BossTrailOptions = {}) {
    this.boss = boss;
    this.isFrozen = options.isFrozen ?? (() => false);
    this.sparks = options.sparks;
    const bladeBase = options.baseDistance ?? 0.7;
    const bladeTip = options.tipDistance ?? 2.55;

    this.anchors = WeaponTrail.createAnchors(
      weaponAnchor,
      new THREE.Vector3(0, 0, bladeBase),
      new THREE.Vector3(0, 0, bladeTip),
    );
    this.trail = new WeaponTrail(scene, this.anchors.base, this.anchors.tip, {
      color: 0xff5a2a,
      coreColor: 0xffe0b0,
      intensity: 3.2,
      lifetime: 0.4,
      minSampleDistance: 0.05,
      ...options.trail,
    });
    this.baseColor.copy(this.trail.uniforms.uColor.value);
    this.baseCore.copy(this.trail.uniforms.uCoreColor.value);
    this.baseIntensity = this.trail.uniforms.uIntensity.value;

    // Glowing edge along the blade (a thin additive box slightly wider than the blade) and a light riding it.
    const length = Math.max(bladeTip - bladeBase, 0.1);
    const mid = (bladeTip + bladeBase) / 2;
    const width = options.glowWidth ?? 0.2;
    this.glowMaterial = new THREE.MeshBasicNodeMaterial({
      color: new THREE.Color(2.6, 0.75, 0.18),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.glow = new THREE.Mesh(new THREE.BoxGeometry(width, width, length), this.glowMaterial);
    this.glow.position.set(0, 0, mid);
    this.glow.visible = false;
    this.glow.frustumCulled = false;
    weaponAnchor.add(this.glow);

    // Created up front at intensity 0 so the scene's light count never changes mid-fight.
    this.glowLight = new THREE.PointLight(0xff5a1a, 0, 5, 2);
    this.glowLight.position.set(0, 0, mid);
    weaponAnchor.add(this.glowLight);

    this.off = boss.onEvent((event) => this.onEvent(event));
  }

  get isIgnited(): boolean {
    return this.ignited;
  }

  /** Phase-2 look on (eases in over about half a second) or off (immediately). */
  setIgnited(on: boolean): void {
    this.ignited = on;
    if (!on) {
      this.heat = 0;
      this.apply();
    }
  }

  /** Once per frame, after the boss has been updated. */
  update(dt: number): void {
    const frozen = this.isFrozen();
    const step = frozen ? 0 : dt;
    this.clock += dt;

    let recording = false;
    const attack = this.attack;
    if (attack && this.boss.state === 'attack') {
      this.attackTime += step;
      recording = this.attackTime >= attack.swingStart - 0.02 && this.attackTime <= attack.hitWindow[1] + 0.1;
    } else {
      this.attack = null;
    }

    if (this.ignited) this.heat += (1 - this.heat) * (1 - Math.exp(-5 * dt));
    this.apply();
    this.emitEmbers(step);

    this.trail.setRecording(recording);
    this.trail.update(step);
  }

  /** Puts the fire out and drops the ribbon (boss reset). */
  clear(): void {
    this.attack = null;
    this.setIgnited(false);
    this.trail.setRecording(false);
    this.trail.clear();
  }

  dispose(): void {
    this.off();
    this.trail.dispose();
    this.glow.removeFromParent();
    this.glow.geometry.dispose();
    this.glowMaterial.dispose();
    this.glowLight.removeFromParent();
    this.glowLight.dispose();
    this.anchors.base.removeFromParent();
    this.anchors.tip.removeFromParent();
  }

  /** Writes the current heat into the trail colours, the edge glow and the light. */
  private apply(): void {
    const u = this.trail.uniforms;
    u.uColor.value.copy(this.baseColor).lerp(HOT_COLOR, this.heat);
    u.uCoreColor.value.copy(this.baseCore).lerp(HOT_CORE, this.heat);
    u.uIntensity.value = this.baseIntensity + (HOT_INTENSITY - this.baseIntensity) * this.heat;

    const flicker = 0.85 + 0.15 * Math.sin(this.clock * 19) + 0.05 * Math.sin(this.clock * 37);
    this.glow.visible = this.heat > 0.01;
    this.glowMaterial.opacity = 0.5 * this.heat * flicker;
    this.glowLight.intensity = 7 * this.heat * flicker;
  }

  /** Embers lifting off random points along the blade while it burns. */
  private emitEmbers(step: number): void {
    const sparks = this.sparks;
    if (!sparks || this.heat < 0.3) return;
    this.emberAcc += EMBER_RATE * this.heat * step;
    if (this.emberAcc < 1) return;

    this.anchors.tip.getWorldPosition(this.tmpB);
    while (this.emberAcc >= 1) {
      this.emberAcc -= 1;
      this.anchors.base.getWorldPosition(this.tmpA);
      this.tmpA.lerp(this.tmpB, Math.random());
      sparks.burst(this.tmpA, UP, {
        count: 1,
        speed: [0.3, 1.2],
        spread: 0.6,
        life: [0.4, 0.9],
        thickness: 0.02,
        color: 0xff5a1a,
        hotColor: 0xffd27a,
        intensity: 3,
        gravity: -0.3,
      });
    }
  }

  private onEvent(event: BossEvent): void {
    switch (event.type) {
      case 'attackStarted':
        this.attack = event.attack;
        this.attackTime = 0;
        break;
      case 'phaseTransition':
      case 'staggered':
        this.attack = null;
        this.trail.setRecording(false);
        break;
      case 'died':
        // Victory: the blade goes out at once.
        this.attack = null;
        this.setIgnited(false);
        this.trail.setRecording(false);
        break;
      case 'reset':
        this.clear();
        break;
      default:
        break;
    }
  }
}