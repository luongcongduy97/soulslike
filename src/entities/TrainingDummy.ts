// src/entities/TrainingDummy.ts
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';
import type { Damageable, DamageResult, DamageSource } from '@/combat/CombatTypes';
import { createEnemyMaterial, type EnemyMaterialHandle } from '@/rendering/shaders/SoulslikeShaders';

export interface TrainingDummyOptions {
  maxHp?: number;
  maxPoise?: number;
  /** Seconds between the end of the death dissolve and the respawn. */
  respawnDelay?: number;
  /** Death dissolve length in seconds. */
  dissolveDuration?: number;
  /** Capsule radius (default 0.4). */
  radius?: number;
  /** Capsule cylinder length, excluding the end caps (default 1.2). */
  length?: number;
  color?: number;
}

export class TrainingDummy implements Damageable {
  readonly id: string;
  readonly position: THREE.Vector3;
  readonly object: THREE.Mesh;
  readonly lockOffset = new THREE.Vector3(0, 0.3, 0);
  readonly hurtRadius: number;
  readonly collider: RAPIER.Collider;
  hp: number;
  onDied: (() => void) | null = null;
  onRespawned: (() => void) | null = null;

  private readonly physics: PhysicsWorld;
  private readonly scene: THREE.Object3D;
  private readonly body: RAPIER.RigidBody;
  private readonly materialHandle: EnemyMaterialHandle;
  private readonly maxHp: number;
  private readonly maxPoise: number;
  private readonly respawnDelay: number;
  private readonly dissolveDuration: number;
  private readonly wobble = new THREE.Vector3();
  private poise: number;
  private respawnTimer = 0;
  private alive = true;

  /** `position` is the capsule center. */
  constructor(
    physics: PhysicsWorld,
    scene: THREE.Object3D,
    id: string,
    position: THREE.Vector3,
    options: TrainingDummyOptions = {},
  ) {
    this.physics = physics;
    this.scene = scene;
    this.id = id;
    this.position = position.clone();
    this.maxHp = options.maxHp ?? 100;
    this.maxPoise = options.maxPoise ?? 40;
    this.respawnDelay = options.respawnDelay ?? 2.5;
    this.dissolveDuration = options.dissolveDuration ?? 1.4;
    this.hp = this.maxHp;
    this.poise = this.maxPoise;

    const radius = options.radius ?? 0.4;
    const length = options.length ?? 1.2;
    this.hurtRadius = radius;

    this.materialHandle = createEnemyMaterial({
      color: options.color ?? 0x7a3b2e,
      dissolve: { verticalBias: 0.3, height: length + radius * 2 },
    });
    this.object = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 8, 16), this.materialHandle.material);
    this.object.castShadow = true;
    this.object.receiveShadow = true;
    this.object.position.copy(this.position);
    scene.add(this.object);

    this.body = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z),
    );
    this.collider = physics.world.createCollider(RAPIER.ColliderDesc.capsule(length / 2, radius), this.body);
  }

  get isAlive(): boolean { return this.alive; }
  get isLockable(): boolean { return this.alive; }

  applyDamage(amount: number, poiseDamage: number, hitDirection: THREE.Vector3, _source: DamageSource): DamageResult {
    const result: DamageResult = { applied: 0, dodged: false, staggered: false, killed: false };
    if (!this.alive) return result;

    result.applied = Math.min(this.hp, amount);
    this.hp -= result.applied;
    this.poise -= poiseDamage;
    if (this.poise <= 0) {
      result.staggered = true;
      this.poise = this.maxPoise;
    }
    this.materialHandle.trigger(result.staggered ? 1 : 0.8);
    this.wobble.copy(hitDirection).multiplyScalar(result.staggered ? 0.6 : 0.25);

    if (this.hp <= 0) {
      result.killed = true;
      this.alive = false;
      this.collider.setEnabled(false);
      this.materialHandle.startDissolve(this.dissolveDuration);
      this.respawnTimer = this.dissolveDuration + this.respawnDelay;
      this.onDied?.();
    }
    return result;
  }

  /** Restores full health; a dead dummy respawns immediately. */
  reset(): void {
    if (!this.alive) {
      this.respawn();
      return;
    }
    this.hp = this.maxHp;
    this.poise = this.maxPoise;
    this.wobble.set(0, 0, 0);
  }

  update(dt: number): void {
    this.materialHandle.update(dt);
    this.wobble.multiplyScalar(Math.exp(-12 * dt));
    this.object.position.copy(this.position).add(this.wobble);

    if (!this.alive) {
      if (this.materialHandle.dissolveAmount >= 1) this.object.visible = false;
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) this.respawn();
    }
  }

  dispose(): void {
    this.physics.world.removeRigidBody(this.body);
    this.scene.remove(this.object);
    this.object.geometry.dispose();
    this.materialHandle.dispose();
  }

  private respawn(): void {
    this.hp = this.maxHp;
    this.poise = this.maxPoise;
    this.alive = true;
    this.materialHandle.resetDissolve();
    this.object.visible = true;
    this.collider.setEnabled(true);
    this.onRespawned?.();
  }
}