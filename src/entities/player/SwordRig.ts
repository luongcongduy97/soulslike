// src/entities/player/SwordRig.ts
import * as THREE from 'three/webgpu';
import type { CombatController } from '@/combat/CombatController';
import type { AttackKind, ComboStepConfig } from '@/combat/CombatTypes';
import { WeaponTrail } from '@/rendering/WeaponTrail';
import type { WeaponTrailOptions } from '@/rendering/WeaponTrail';

interface Pose {
  /** Pitch: negative raises the tip, positive lowers it. */
  rx: number;
  /** Yaw: positive swings the tip toward the character's left (+x). */
  ry: number;
  rz: number;
}

interface SwingPoses {
  windup: Pose;
  strike: Pose;
}

const FIXED_DT = 1 / 60;
const TRAIL_LEAD = 0.04;
const TRAIL_TAIL = 0.02;
const POSE_DAMPING = 14;

const REST: Pose = { rx: -0.7, ry: 0.35, rz: 0 };
const TUCK: Pose = { rx: -1.15, ry: 0.85, rz: 0.2 };
const RECOIL: Pose = { rx: -1.3, ry: 0.6, rz: -0.25 };
/** Blade raised across the body for a parry. */
const GUARD: Pose = { rx: -0.95, ry: -0.7, rz: 0.35 };
/** The riposte reuses the heavy swing, a little earlier and shorter than the combo step. */
const RIPOSTE_LEAD = 0.18;
const RIPOSTE_TAIL = 0.06;

const SWINGS: Readonly<Record<string, SwingPoses>> = {
  'light-1': { windup: { rx: -0.15, ry: -1.35, rz: 0.15 }, strike: { rx: -0.15, ry: 1.2, rz: -0.1 } },
  'light-2': { windup: { rx: -0.1, ry: 1.3, rz: -0.15 }, strike: { rx: -0.1, ry: -1.25, rz: 0.1 } },
  'light-3': { windup: { rx: -2.3, ry: 0.2, rz: 0 }, strike: { rx: 0.8, ry: 0, rz: 0 } },
  'heavy-1': { windup: { rx: -2.7, ry: -0.3, rz: 0 }, strike: { rx: 1.15, ry: 0.1, rz: 0 } },
};

const FALLBACK: Readonly<Record<AttackKind, SwingPoses>> = {
  light: { windup: { rx: -0.15, ry: -1.3, rz: 0 }, strike: { rx: -0.15, ry: 1.2, rz: 0 } },
  heavy: { windup: { rx: -2.6, ry: 0, rz: 0 }, strike: { rx: 1.1, ry: 0, rz: 0 } },
};

const lerpPose = (out: Pose, a: Pose, b: Pose, t: number): void => {
  out.rx = a.rx + (b.rx - a.rx) * t;
  out.ry = a.ry + (b.ry - a.ry) * t;
  out.rz = a.rz + (b.rz - a.rz) * t;
};

const easeInOut = (t: number): number => t * t * (3 - 2 * t);
const easeOut = (t: number): number => 1 - (1 - t) * (1 - t);

export interface SwordRigOptions {
  /** Hand pivot in hero-local space (the hero faces +z, so its right side is -x). */
  handOffset?: THREE.Vector3;
  trail?: WeaponTrailOptions;
}

/**
 * Sword with a weapon trail. By default it is a placeholder on the hero with a procedural swing driven by the
 * combat state. After `mountOn(anchor)` it is carried by a `.glb` hand bone instead: the animation clips swing
 * it, so the procedural pose stops and the trail is driven with `setTrailRecording` (from the rig's `swing` window).
 */
export class SwordRig {
  readonly pivot = new THREE.Group();
  readonly sword = new THREE.Group();
  readonly trail: WeaponTrail;

  private readonly combat: CombatController;
  private readonly meshes: THREE.Mesh[] = [];
  private readonly pose: Pose = { ...REST };
  private readonly startPose: Pose = { ...REST };
  private readonly offEvents: () => void;
  private mounted = false;

  constructor(scene: THREE.Object3D, hero: THREE.Object3D, combat: CombatController, options: SwordRigOptions = {}) {
    this.combat = combat;

    const steel = new THREE.MeshStandardMaterial({ color: 0xcfd6dd, metalness: 0.9, roughness: 0.25 });
    const leather = new THREE.MeshStandardMaterial({ color: 0x2b1d14, roughness: 0.8 });
    const brass = new THREE.MeshStandardMaterial({ color: 0x8a6a2a, metalness: 0.8, roughness: 0.4 });

    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.22, 10), leather);
    grip.rotation.x = Math.PI / 2;
    grip.position.z = 0.11;
    const pommel = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), brass);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.06), brass);
    guard.position.z = 0.24;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 1.1), steel);
    blade.position.z = 0.8;

    for (const mesh of [grip, pommel, guard, blade]) {
      mesh.castShadow = true;
      this.sword.add(mesh);
      this.meshes.push(mesh);
    }

    this.pivot.rotation.order = 'YXZ';
    this.pivot.position.copy(options.handOffset ?? new THREE.Vector3(-0.46, 0.2, 0.12));
    this.pivot.add(this.sword);
    hero.add(this.pivot);
    this.applyPose();

    const anchors = WeaponTrail.createAnchors(this.sword, new THREE.Vector3(0, 0, 0.26), new THREE.Vector3(0, 0, 1.35));
    this.trail = new WeaponTrail(scene, anchors.base, anchors.tip, options.trail);

    this.offEvents = combat.onEvent((e) => {
      if (e.type === 'attackStarted' || e.type === 'riposteStarted' || e.type === 'parryStarted') {
        Object.assign(this.startPose, this.pose);
      }
    });
  }

  /** True once the sword is attached to an animated hand anchor. */
  get isMounted(): boolean {
    return this.mounted;
  }

  /**
   * Attaches the sword to a hand-bone anchor (see `ANCHORS.weaponGrip`). The anchor's local +Z must point along
   * the blade; its origin is the grip. The trail anchors ride along because they are children of the sword.
   */
  mountOn(anchor: THREE.Object3D): void {
    // A model that ships its own sword (a node named "Sword") replaces the placeholder blade; the invisible
    // pivot, sword group and trail anchors stay, so the trail keeps following the hand bone.
    let top: THREE.Object3D = anchor;
    while (top.parent) top = top.parent;
    if (top.getObjectByName('Sword')) for (const mesh of this.meshes) mesh.visible = false;

    this.pivot.removeFromParent();
    this.pivot.position.set(0, 0, 0);
    this.pivot.rotation.set(0, 0, 0, 'YXZ');
    anchor.add(this.pivot);
    this.mounted = true;
    this.trail.clear();
  }

  /** Only meaningful while mounted; the procedural path drives the trail from the combat hit window itself. */
  setTrailRecording(recording: boolean): void {
    if (this.mounted) this.trail.setRecording(recording);
  }

  /** Per frame, after the character has been updated. `alpha` is `physics.alpha`. */
  update(dt: number, alpha: number): void {
    if (this.mounted) {
      this.trail.update(this.combat.isInHitstop ? 0 : dt);
      return;
    }

    if (this.combat.state === 'riposte') {
      this.updateRiposte(dt, alpha);
      return;
    }

    const step = this.combat.currentStep;

    if (step) {
      const t = Math.min(
        step.duration,
        this.combat.attackTime + (this.combat.isInHitstop ? 0 : alpha * FIXED_DT),
      );
      this.sampleSwing(step, t);
      const [hit0, hit1] = step.hitWindow;
      this.trail.setRecording(t >= hit0 - TRAIL_LEAD && t <= hit1 + TRAIL_TAIL);
    } else {
      const state = this.combat.state;
      this.trail.setRecording(state === 'parry' && this.combat.isParryActive);
      const goal = state === 'parry'
        ? GUARD
        : state === 'dodge' || state === 'drink'
          ? TUCK
          : state === 'hitstun' || state === 'stagger'
            ? RECOIL
            : REST;
      const k = 1 - Math.exp(-POSE_DAMPING * dt);
      lerpPose(this.pose, this.pose, goal, k);
    }

    this.applyPose();
    this.trail.update(this.combat.isInHitstop ? 0 : dt);
  }

  dispose(): void {
    this.offEvents();
    this.trail.dispose();
    this.pivot.removeFromParent();
    for (const mesh of this.meshes) {
      mesh.geometry.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) for (const m of material) m.dispose();
      else material.dispose();
    }
  }

  /** Procedural riposte: the heavy swing timed around `riposteHitTime`, with the trail on while it cuts. */
  private updateRiposte(dt: number, alpha: number): void {
    const c = this.combat.config;
    const t = Math.min(c.riposteDuration, this.combat.riposteTime + (this.combat.isInHitstop ? 0 : alpha * FIXED_DT));
    const hit0 = Math.max(0.05, c.riposteHitTime - RIPOSTE_LEAD);
    const hit1 = c.riposteHitTime + RIPOSTE_TAIL;
    const swing = SWINGS['heavy-1'] ?? FALLBACK.heavy;
    if (t < hit0) {
      lerpPose(this.pose, this.startPose, swing.windup, easeInOut(t / hit0));
    } else if (t <= hit1) {
      lerpPose(this.pose, swing.windup, swing.strike, easeOut((t - hit0) / Math.max(hit1 - hit0, 1e-3)));
    } else {
      lerpPose(this.pose, swing.strike, REST, easeInOut((t - hit1) / Math.max(c.riposteDuration - hit1, 1e-3)));
    }
    this.trail.setRecording(t >= hit0 - TRAIL_LEAD && t <= hit1 + TRAIL_TAIL);
    this.applyPose();
    this.trail.update(this.combat.isInHitstop ? 0 : dt);
  }

  private sampleSwing(step: ComboStepConfig, t: number): void {
    const swing = SWINGS[step.id] ?? FALLBACK[step.kind];
    const [hit0, hit1] = step.hitWindow;
    if (t < hit0) {
      lerpPose(this.pose, this.startPose, swing.windup, easeInOut(hit0 > 0 ? t / hit0 : 1));
    } else if (t <= hit1) {
      lerpPose(this.pose, swing.windup, swing.strike, easeOut((t - hit0) / Math.max(hit1 - hit0, 1e-3)));
    } else {
      const recovery = Math.max(step.duration - hit1, 1e-3);
      lerpPose(this.pose, swing.strike, REST, easeInOut((t - hit1) / recovery));
    }
  }

  private applyPose(): void {
    this.pivot.rotation.set(this.pose.rx, this.pose.ry, this.pose.rz, 'YXZ');
  }
}