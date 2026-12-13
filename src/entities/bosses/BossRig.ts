// src/entities/bosses/BossRig.ts
import * as THREE from 'three/webgpu';
import type { BossAttackConfig, BossState } from '@/ai/BossTypes';
import { createEnemyMaterial, type EnemyMaterialHandle } from '@/rendering/shaders/SoulslikeShaders';
import { WeaponTrail, type WeaponTrailOptions } from '@/rendering/WeaponTrail';

interface BossPose {
  /** Sword pivot pitch (positive lowers the tip), yaw (positive swings the tip to +x) and roll. */
  rx: number;
  ry: number;
  rz: number;
  /** Sword pivot offset from its rest position. */
  px: number;
  py: number;
  pz: number;
  /** Upper-body pitch (positive leans forward) and yaw twist. */
  lean: number;
  twist: number;
}

interface AttackPoses {
  windup: BossPose;
  strike: BossPose;
}

const POSE_KEYS = ['rx', 'ry', 'rz', 'px', 'py', 'pz', 'lean', 'twist'] as const;

const REST: BossPose = { rx: 0.75, ry: 0.1, rz: 0, px: 0, py: 0, pz: 0, lean: 0.06, twist: 0 };
const STAGGER_POSE: BossPose = { rx: 1.35, ry: 0.5, rz: 0.3, px: 0, py: -0.1, pz: -0.1, lean: -0.4, twist: 0.2 };
/** Greatsword held diagonally across the chest. */
const GUARD_POSE: BossPose = { rx: -0.6, ry: -0.9, rz: 0.9, px: 0.1, py: 0.35, pz: 0.25, lean: 0.12, twist: 0 };

const SWEEP: AttackPoses = {
  windup: { rx: 0.15, ry: -1.7, rz: 0.2, px: -0.25, py: 0.05, pz: -0.1, lean: 0.1, twist: -0.75 },
  strike: { rx: 0.1, ry: 1.7, rz: -0.1, px: 0.15, py: 0, pz: 0.25, lean: 0.28, twist: 0.85 },
};

const ATTACK_POSES: Readonly<Record<string, AttackPoses>> = {
  sweep: SWEEP,
  slam: {
    windup: { rx: -2.55, ry: 0, rz: 0, px: 0, py: 0.45, pz: -0.3, lean: -0.3, twist: 0 },
    strike: { rx: 0.55, ry: 0, rz: 0, px: 0, py: -0.25, pz: 0.55, lean: 0.5, twist: 0 },
  },
  thrust: {
    windup: { rx: -0.1, ry: 0.4, rz: 0, px: 0.05, py: 0, pz: -0.85, lean: -0.12, twist: 0.55 },
    strike: { rx: 0.05, ry: -0.05, rz: 0, px: 0, py: 0, pz: 0.95, lean: 0.4, twist: -0.3 },
  },
};

const SWORD_BASE = new THREE.Vector3(0.12, 0.4, 0.45);
const SHOULDER_L = new THREE.Vector3(-0.62, 0.88, 0);
const SHOULDER_R = new THREE.Vector3(0.62, 0.88, 0);
const HAND_A = new THREE.Vector3(0, 0, 0.12);
const HAND_B = new THREE.Vector3(0, 0, 0.42);
const UNIT_Y = new THREE.Vector3(0, 1, 0);

const RIM_NORMAL = new THREE.Color(0xc9884a);
const RIM_STAGGER = new THREE.Color(0x9ad0ff);

const lerpPose = (out: BossPose, a: BossPose, b: BossPose, t: number): void => {
  for (const key of POSE_KEYS) out[key] = a[key] + (b[key] - a[key]) * t;
};
const easeInOut = (t: number): number => t * t * (3 - 2 * t);
const easeOut = (t: number): number => 1 - (1 - t) * (1 - t);
const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

export interface BossRigFrame {
  state: BossState;
  stateTime: number;
  attack: BossAttackConfig | null;
  /** Measured horizontal speed in m/s, used for the walk cycle. */
  speed: number;
  /** True during hitstop: pose time is already frozen, so the trail and idle sway are held too. */
  frozen: boolean;
}

export interface BossRigOptions {
  trail?: WeaponTrailOptions;
}

/** Placeholder armoured warden with a greatsword, procedural poses, enemy materials and a weapon trail. */
export class BossRig {
  readonly root = new THREE.Group();
  readonly body: EnemyMaterialHandle;
  readonly blade: EnemyMaterialHandle;
  readonly trail: WeaponTrail;

  private readonly scene: THREE.Object3D;
  private readonly upper = new THREE.Group();
  private readonly swordPivot = new THREE.Group();
  private readonly sword = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly armL: THREE.Mesh;
  private readonly armR: THREE.Mesh;
  private readonly visor: THREE.Mesh;
  private readonly meshes: THREE.Mesh[] = [];
  private readonly visorMaterial = new THREE.MeshBasicMaterial({ color: 0xff7a2a });
  private readonly pose: BossPose = { ...REST };
  private readonly startPose: BossPose = { ...REST };
  private readonly attackPose: BossPose = { ...REST };
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private prevState: BossState = 'idle';
  private walkPhase = 0;
  private idleTime = 0;

  constructor(scene: THREE.Object3D, options: BossRigOptions = {}) {
    this.scene = scene;

    this.body = createEnemyMaterial({
      color: 0x2c2f38,
      metalness: 0.7,
      roughness: 0.5,
      rimColor: RIM_NORMAL,
      rimPower: 2.5,
      rimIntensity: 1.6,
      dissolve: { edgeColor: 0xff4a14, edgeWidth: 0.1, edgeIntensity: 6, noiseScale: 1.6, height: 2.9 },
    });
    this.blade = createEnemyMaterial({
      color: 0x8a8f99,
      metalness: 0.9,
      roughness: 0.3,
      rimColor: 0xffd9a0,
      rimPower: 3,
      rimIntensity: 1.2,
      dissolve: { edgeColor: 0xff4a14, edgeWidth: 0.1, edgeIntensity: 6, noiseScale: 1.6, height: 2.6 },
    });

    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D): THREE.Mesh => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      this.meshes.push(mesh);
      return mesh;
    };
    const armor = this.body.material;

    // Legs and pelvis (root space, feet at y = 0).
    for (const [leg, x] of [[this.legL, -0.26], [this.legR, 0.26]] as const) {
      leg.position.set(x, 1.3, 0);
      const limb = add(new THREE.CylinderGeometry(0.19, 0.15, 1.15, 10), armor, leg);
      limb.position.y = -0.575;
      const boot = add(new THREE.BoxGeometry(0.3, 0.18, 0.45), armor, leg);
      boot.position.set(0, -1.2, 0.08);
      this.root.add(leg);
    }
    const pelvis = add(new THREE.CylinderGeometry(0.46, 0.58, 0.45, 12), armor, this.root);
    pelvis.position.y = 1.38;

    // Upper body (origin at the waist).
    this.upper.position.y = 1.35;
    this.upper.rotation.order = 'YXZ';
    this.root.add(this.upper);
    add(new THREE.BoxGeometry(0.95, 0.9, 0.6), armor, this.upper).position.y = 0.5;
    add(new THREE.BoxGeometry(0.7, 0.35, 0.65), armor, this.upper).position.y = 0.72;
    for (const x of [-0.62, 0.62]) {
      const pauldron = add(new THREE.SphereGeometry(0.3, 12, 8), armor, this.upper);
      pauldron.scale.set(1, 0.7, 1.1);
      pauldron.position.set(x, 0.92, 0);
      const spike = add(new THREE.ConeGeometry(0.1, 0.4, 6), armor, this.upper);
      spike.position.set(x * 1.3, 1.12, 0);
      spike.rotation.z = -Math.sign(x) * 0.7;
    }
    add(new THREE.BoxGeometry(0.42, 0.5, 0.46), armor, this.upper).position.y = 1.28;
    add(new THREE.ConeGeometry(0.14, 0.5, 4), armor, this.upper).position.y = 1.78;
    this.visor = add(new THREE.BoxGeometry(0.28, 0.05, 0.04), this.visorMaterial, this.upper);
    this.visor.position.set(0, 1.3, 0.24);
    this.visor.castShadow = false;

    // Greatsword (axis +z, origin at the pommel).
    this.swordPivot.rotation.order = 'YXZ';
    this.swordPivot.add(this.sword);
    this.upper.add(this.swordPivot);
    const steel = this.blade.material;
    const grip = add(new THREE.CylinderGeometry(0.035, 0.035, 0.55, 8), armor, this.sword);
    grip.rotation.x = Math.PI / 2;
    grip.position.z = 0.275;
    add(new THREE.SphereGeometry(0.07, 10, 8), armor, this.sword);
    add(new THREE.BoxGeometry(0.7, 0.1, 0.14), armor, this.sword).position.z = 0.6;
    add(new THREE.BoxGeometry(0.22, 0.05, 1.9), steel, this.sword).position.z = 1.65;
    for (const hand of [HAND_A, HAND_B]) {
      add(new THREE.SphereGeometry(0.1, 10, 8), armor, this.sword).position.copy(hand);
    }

    const limbGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
    this.armL = add(limbGeometry, armor, this.upper);
    this.armR = add(limbGeometry, armor, this.upper);

    const anchors = WeaponTrail.createAnchors(this.sword, new THREE.Vector3(0, 0, 0.7), new THREE.Vector3(0, 0, 2.55));
    this.trail = new WeaponTrail(scene, anchors.base, anchors.tip, {
      color: 0xff5a2a,
      coreColor: 0xffe0b0,
      intensity: 3.2,
      lifetime: 0.4,
      minSampleDistance: 0.05,
      ...options.trail,
    });

    scene.add(this.root);
    this.applyPose(REST);
    this.placeArms();
  }

  get isDissolved(): boolean {
    return this.body.dissolveAmount >= 1;
  }

  trigger(strength = 1): void {
    this.body.trigger(strength);
    this.blade.trigger(strength);
  }

  startDissolve(duration: number): void {
    this.body.startDissolve(duration);
    this.blade.startDissolve(duration);
    this.trail.setRecording(false);
  }

  /** Restores a freshly spawned look: intact materials, visible, rest pose. */
  reset(): void {
    this.body.resetDissolve();
    this.blade.resetDissolve();
    this.setTelegraph(0);
    this.setStaggerLook(false);
    this.root.visible = true;
    this.visor.visible = true;
    this.trail.clear();
    this.trail.setRecording(false);
    Object.assign(this.pose, REST);
    Object.assign(this.startPose, REST);
    this.prevState = 'idle';
    this.applyPose(REST);
  }

  update(dt: number, frame: BossRigFrame): void {
    this.body.update(dt);
    this.blade.update(dt);

    const { state, attack } = frame;
    if (state === 'telegraph' && this.prevState !== 'telegraph') Object.assign(this.startPose, this.pose);
    const staggered = state === 'stagger';
    if (staggered !== (this.prevState === 'stagger')) this.setStaggerLook(staggered);
    this.prevState = state;

    let glow = 0;
    let recording = false;

    if (state === 'telegraph' && attack) {
      const p = clamp01(frame.stateTime / attack.telegraphTime);
      lerpPose(this.pose, this.startPose, this.windupOf(attack), easeInOut(p));
      glow = Math.pow(p, 1.5);
    } else if (state === 'attack' && attack) {
      const t = frame.stateTime;
      const { windup, strike } = this.posesOf(attack);
      if (t < attack.swingStart) {
        Object.assign(this.pose, windup);
      } else {
        const span = Math.max(attack.swingEnd - attack.swingStart, 1e-3);
        lerpPose(this.pose, windup, strike, easeOut(clamp01((t - attack.swingStart) / span)));
      }
      glow = clamp01(1 - (t - attack.swingStart) / 0.3);
      recording = t >= attack.swingStart - 0.02 && t <= attack.hitWindow[1] + 0.1;
    } else if (state === 'recovery' && attack) {
      const p = clamp01(frame.stateTime / attack.recoveryTime);
      lerpPose(this.pose, this.posesOf(attack).strike, REST, easeInOut(p));
    } else if (state === 'roar') {
      // Phase-2 roar: sword hoisted overhead while the armour heats up.
      lerpPose(this.pose, this.pose, (ATTACK_POSES['slam'] ?? SWEEP).windup, 1 - Math.exp(-6 * dt));
      glow = clamp01(frame.stateTime / 2);
    } else if (state === 'guard') {
      lerpPose(this.pose, this.pose, GUARD_POSE, 1 - Math.exp(-14 * dt));
      if (!frame.frozen) this.idleTime += dt;
    } else {
      const goal = state === 'stagger' || state === 'dead' ? STAGGER_POSE : REST;
      lerpPose(this.pose, this.pose, goal, 1 - Math.exp(-8 * dt));
      if (!frame.frozen) this.idleTime += dt;
    }

    const sway = Math.sin(this.idleTime * 1.6) * 0.012;
    Object.assign(this.attackPose, this.pose);
    this.attackPose.lean += state === 'idle' || state === 'chase' || state === 'strafe' ? sway : 0;
    this.applyPose(this.attackPose);

    this.setTelegraph(glow);
    this.visor.visible = this.body.dissolveAmount < 0.15;

    const swing = Math.min(1, frame.speed / 3.6) * 0.55;
    this.walkPhase += frame.speed * dt * 2.2;
    this.legL.rotation.x = Math.sin(this.walkPhase) * swing;
    this.legR.rotation.x = -Math.sin(this.walkPhase) * swing;

    this.root.updateMatrixWorld(true);
    this.placeArms();

    this.trail.setRecording(recording);
    this.trail.update(frame.frozen ? 0 : dt);

    if (this.isDissolved) this.root.visible = false;
  }

  dispose(): void {
    this.trail.dispose();
    this.root.removeFromParent();
    this.scene.remove(this.root);
    const disposed = new Set<THREE.BufferGeometry>();
    for (const mesh of this.meshes) {
      if (!disposed.has(mesh.geometry)) {
        disposed.add(mesh.geometry);
        mesh.geometry.dispose();
      }
    }
    this.body.dispose();
    this.blade.dispose();
    this.visorMaterial.dispose();
  }

  private posesOf(attack: BossAttackConfig): AttackPoses {
    return ATTACK_POSES[attack.animAs ?? attack.id] ?? SWEEP;
  }

  private windupOf(attack: BossAttackConfig): BossPose {
    return this.posesOf(attack).windup;
  }

  private setTelegraph(strength: number): void {
    this.body.setTelegraph(strength);
    this.blade.setTelegraph(strength);
    this.visorMaterial.color.setRGB(1, 0.48 + strength * 0.2, 0.17 + strength * 0.4);
  }

  private setStaggerLook(staggered: boolean): void {
    for (const handle of [this.body, this.blade]) {
      handle.uniforms.uRimColor.value.copy(staggered ? RIM_STAGGER : RIM_NORMAL);
      handle.uniforms.uRimIntensity.value = staggered ? 3.2 : 1.6;
    }
  }

  private applyPose(p: BossPose): void {
    this.upper.rotation.set(p.lean, p.twist, 0, 'YXZ');
    this.swordPivot.position.set(SWORD_BASE.x + p.px, SWORD_BASE.y + p.py, SWORD_BASE.z + p.pz);
    this.swordPivot.rotation.set(p.rx, p.ry, p.rz, 'YXZ');
  }

  private placeArms(): void {
    this.limb(this.armL, SHOULDER_L, HAND_A, 0.2);
    this.limb(this.armR, SHOULDER_R, HAND_B, 0.2);
  }

  /** Stretches a unit cylinder from a shoulder (upper-body space) to a hand point (sword space). */
  private limb(mesh: THREE.Mesh, shoulder: THREE.Vector3, hand: THREE.Vector3, thickness: number): void {
    this.tmpA.copy(hand).applyMatrix4(this.sword.matrixWorld);
    this.upper.worldToLocal(this.tmpA);
    this.tmpB.copy(this.tmpA).sub(shoulder);
    const length = Math.max(this.tmpB.length(), 1e-3);
    mesh.position.copy(shoulder).addScaledVector(this.tmpB, 0.5);
    mesh.scale.set(thickness, length, thickness);
    mesh.quaternion.setFromUnitVectors(UNIT_Y, this.tmpB.divideScalar(length));
  }
}