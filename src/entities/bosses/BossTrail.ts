// src/entities/bosses/BossTrail.ts
import * as THREE from 'three/webgpu';
import type { BossAttackConfig, BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import { WeaponTrail } from '@/rendering/WeaponTrail';
import type { WeaponAnchors, WeaponTrailOptions } from '@/rendering/WeaponTrail';

export interface BossTrailOptions {
  /** Where the blade starts along the weapon anchor's +Z, in metres. Defaults match the placeholder greatsword. */
  baseDistance?: number;
  /** Where the blade ends along the weapon anchor's +Z, in metres. */
  tipDistance?: number;
  trail?: WeaponTrailOptions;
  /** True while the world is frozen by hit-stop. */
  isFrozen?: () => boolean;
}

/**
 * Weapon trail for the boss `.glb`, which has no trail of its own (the placeholder `BossRig` draws its own).
 * It rides the `weaponGrip` anchor (its +Z must run along the blade; see `ANCHORS` / `BOSS_MODEL` in ModelSpecs)
 * and records from just before the swing starts until shortly after the hit window closes, using the same
 * timing the placeholder rig uses.
 */
export class BossTrail {
  readonly trail: WeaponTrail;

  private readonly boss: ArenaBoss;
  private readonly anchors: WeaponAnchors;
  private readonly isFrozen: () => boolean;
  private readonly off: () => void;
  private attack: BossAttackConfig | null = null;
  private attackTime = 0;

  constructor(scene: THREE.Object3D, boss: ArenaBoss, weaponAnchor: THREE.Object3D, options: BossTrailOptions = {}) {
    this.boss = boss;
    this.isFrozen = options.isFrozen ?? (() => false);
    this.anchors = WeaponTrail.createAnchors(
      weaponAnchor,
      new THREE.Vector3(0, 0, options.baseDistance ?? 0.7),
      new THREE.Vector3(0, 0, options.tipDistance ?? 2.55),
    );
    this.trail = new WeaponTrail(scene, this.anchors.base, this.anchors.tip, {
      color: 0xff5a2a,
      coreColor: 0xffe0b0,
      intensity: 3.2,
      lifetime: 0.4,
      minSampleDistance: 0.05,
      ...options.trail,
    });
    this.off = boss.onEvent((event) => this.onEvent(event));
  }

  /** Once per frame, after the boss has been updated. */
  update(dt: number): void {
    const frozen = this.isFrozen();
    const step = frozen ? 0 : dt;

    let recording = false;
    const attack = this.attack;
    if (attack && this.boss.state === 'attack') {
      this.attackTime += step;
      recording = this.attackTime >= attack.swingStart - 0.02 && this.attackTime <= attack.hitWindow[1] + 0.1;
    } else {
      this.attack = null;
    }

    this.trail.setRecording(recording);
    this.trail.update(step);
  }

  dispose(): void {
    this.off();
    this.trail.dispose();
    this.anchors.base.removeFromParent();
    this.anchors.tip.removeFromParent();
  }

  private onEvent(event: BossEvent): void {
    switch (event.type) {
      case 'attackStarted':
        this.attack = event.attack;
        this.attackTime = 0;
        break;
      case 'staggered':
      case 'died':
        this.attack = null;
        this.trail.setRecording(false);
        break;
      case 'reset':
        this.attack = null;
        this.trail.setRecording(false);
        this.trail.clear();
        break;
      default:
        break;
    }
  }
}