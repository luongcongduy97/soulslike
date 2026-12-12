// src/character/CharacterController.ts
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';
import type { InputManager, MoveAxis } from '@/input/InputManager';
import type { LockOnSystem } from '@/camera/LockOnSystem';
import type { CombatActor, MotionOverride } from '@/combat/CombatTypes';
import { dampAngle, wrapAngle } from '@/utils/math';

export interface CameraBasis {
  getHorizontalForward(out: THREE.Vector3): THREE.Vector3;
  getHorizontalRight(out: THREE.Vector3): THREE.Vector3;
}

export interface CharacterControllerOptions {
  id?: string;
  spawn?: THREE.Vector3;
  lockOn?: LockOnSystem;
  walkSpeed?: number;
  sprintSpeed?: number;
  jumpSpeed?: number;
  turnRate?: number;
}

const HALF_HEIGHT = 0.5;
const RADIUS = 0.35;
const CENTER_OFFSET = 0.85;
const GROUND_ACCEL = 60;
const AIR_ACCEL = 15;
const MOVE_EPSILON_SQ = 0.01;
const DEG = Math.PI / 180;
/** Turn rate (rad/s, exponential) and hard speed cap (rad/s) while facing a lock-on target. */
const LOCK_TURN_RATE = 10;
const LOCK_MAX_TURN_SPEED = 11;
/** Closer than this to the lock point the bearing is meaningless (it flips with every step), so facing is left alone. */
const LOCK_MIN_FACE_DISTANCE_SQ = 0.8 * 0.8;

export class CharacterController implements CombatActor {
  readonly id: string;
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  readonly physicsPosition = new THREE.Vector3();
  readonly inputDirection = new THREE.Vector3();
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  /** Set to `combat.motion`; while `active`, player input is ignored and this drives movement. */
  motionOverride: MotionOverride | null = null;
  /** When false, movement and jump input is ignored (resting, death and respawn). */
  inputEnabled = true;

  private readonly physics: PhysicsWorld;
  private readonly input: InputManager;
  private readonly basis: CameraBasis;
  private readonly mesh: THREE.Object3D;
  private readonly lockOn: LockOnSystem | undefined;
  private readonly walkSpeed: number;
  private readonly sprintSpeed: number;
  private readonly jumpSpeed: number;
  private readonly turnRate: number;
  private readonly kcc: RAPIER.KinematicCharacterController;

  private readonly previous = new THREE.Vector3();
  private readonly horizontal = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly axis: MoveAxis = { x: 0, y: 0 };
  private verticalSpeed = 0;
  private grounded = false;
  private sprinting = false;
  private facingLocked = false;
  private yaw: number;

  constructor(
    physics: PhysicsWorld,
    input: InputManager,
    basis: CameraBasis,
    mesh: THREE.Object3D,
    options: CharacterControllerOptions = {},
  ) {
    this.physics = physics;
    this.input = input;
    this.basis = basis;
    this.mesh = mesh;
    this.lockOn = options.lockOn;
    this.id = options.id ?? 'player';
    this.walkSpeed = options.walkSpeed ?? 4;
    this.sprintSpeed = options.sprintSpeed ?? 7;
    this.jumpSpeed = options.jumpSpeed ?? 8;
    this.turnRate = options.turnRate ?? 14;

    const spawn = options.spawn ?? new THREE.Vector3();
    const world = physics.world;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.x, spawn.y + CENTER_OFFSET, spawn.z),
    );
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);

    this.kcc = world.createCharacterController(0.01);
    this.kcc.setUp({ x: 0, y: 1, z: 0 });
    this.kcc.setSlideEnabled(true);
    this.kcc.setMaxSlopeClimbAngle(45 * DEG);
    this.kcc.setMinSlopeSlideAngle(50 * DEG);
    this.kcc.enableAutostep(0.4, 0.2, false);
    this.kcc.enableSnapToGround(0.3);

    this.physicsPosition.set(spawn.x, spawn.y + CENTER_OFFSET, spawn.z);
    this.previous.copy(this.physicsPosition);
    this.position.copy(this.physicsPosition);
    this.mesh.position.copy(this.position);
    this.yaw = mesh.rotation.y;
  }

  get isGrounded(): boolean { return this.grounded; }
  get facingYaw(): number { return this.yaw; }

  fixedUpdate(dt: number): void {
    this.previous.copy(this.physicsPosition);
    this.readInput();

    const mo = this.motionOverride;
    const override = mo !== null && mo.active ? mo : null;
    if (override) this.horizontal.set(override.velocity.x, 0, override.velocity.z);
    else this.accelerate(dt);
    this.stepVertical(dt, override === null && this.inputEnabled && (mo === null || mo.moveScale >= 1));

    this.desired.set(this.horizontal.x * dt, this.verticalSpeed * dt, this.horizontal.z * dt);
    this.kcc.computeColliderMovement(this.collider, this.desired);
    const move = this.kcc.computedMovement();
    this.grounded = this.kcc.computedGrounded();

    if (this.verticalSpeed > 0 && move.y < this.desired.y * 0.5) this.verticalSpeed = 0;
    if (this.grounded && this.verticalSpeed < 0) this.verticalSpeed = 0;

    this.physicsPosition.x += move.x;
    this.physicsPosition.y += move.y;
    this.physicsPosition.z += move.z;
    this.body.setNextKinematicTranslation(this.physicsPosition);
    this.velocity.set(move.x / dt, move.y / dt, move.z / dt);
  }

  update(dt: number, alpha: number): void {
    this.position.lerpVectors(this.previous, this.physicsPosition, alpha);
    this.mesh.position.copy(this.position);

    const mo = this.motionOverride;
    if (mo !== null && mo.active) {
      if (mo.facingYaw !== null) this.yaw = dampAngle(this.yaw, mo.facingYaw, mo.turnRate, dt);
    } else {
      const target = this.desiredYaw();
      if (target !== null) {
        this.yaw = this.facingLocked ? this.turnTowardLock(target, dt) : dampAngle(this.yaw, target, this.turnRate, dt);
      }
    }
    this.mesh.rotation.y = this.yaw;
  }

  /** Moves the character instantly to `feet`, clearing all momentum. */
  teleport(feet: THREE.Vector3, yaw?: number): void {
    this.physicsPosition.set(feet.x, feet.y + CENTER_OFFSET, feet.z);
    this.previous.copy(this.physicsPosition);
    this.position.copy(this.physicsPosition);
    this.body.setTranslation(this.physicsPosition, true);
    this.horizontal.set(0, 0, 0);
    this.velocity.set(0, 0, 0);
    this.verticalSpeed = 0;
    this.grounded = false;
    if (yaw !== undefined) this.yaw = yaw;
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.yaw;
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.kcc);
    this.physics.world.removeRigidBody(this.body);
  }

  private readInput(): void {
    if (this.inputEnabled) {
      this.input.moveAxis(this.axis);
    } else {
      this.axis.x = 0;
      this.axis.y = 0;
    }
    this.basis.getHorizontalForward(this.forward);
    this.basis.getHorizontalRight(this.right);
    this.inputDirection.set(0, 0, 0)
      .addScaledVector(this.forward, this.axis.y)
      .addScaledVector(this.right, this.axis.x);
    this.inputDirection.y = 0;
    if (this.inputDirection.lengthSq() > 1) this.inputDirection.normalize();
    this.sprinting = this.inputEnabled && this.input.isDown('sprint') && this.inputDirection.lengthSq() > MOVE_EPSILON_SQ;
  }

  private accelerate(dt: number): void {
    const scale = this.motionOverride?.moveScale ?? 1;
    const speed = (this.sprinting && scale >= 1 ? this.sprintSpeed : this.walkSpeed) * scale;
    this.tmp.copy(this.inputDirection).multiplyScalar(speed).sub(this.horizontal);
    const length = this.tmp.length();
    const step = (this.grounded ? GROUND_ACCEL : AIR_ACCEL) * dt;
    if (length <= step) this.horizontal.addScaledVector(this.tmp, 1);
    else this.horizontal.addScaledVector(this.tmp, step / length);
  }

  private stepVertical(dt: number, allowJump: boolean): void {
    if (allowJump && this.grounded && this.input.consumePressed('jump')) {
      this.verticalSpeed = this.jumpSpeed;
    } else if (this.grounded && this.verticalSpeed <= 0) {
      this.verticalSpeed = 0;
    } else {
      this.verticalSpeed += this.physics.world.gravity.y * dt;
    }
  }

  /** Eased turn toward the lock target with a hard angular speed cap, so a boss dash or pass-by never whips the hero round. */
  private turnTowardLock(target: number, dt: number): number {
    const delta = wrapAngle(target - this.yaw);
    const eased = delta * (1 - Math.exp(-LOCK_TURN_RATE * dt));
    const limit = LOCK_MAX_TURN_SPEED * dt;
    return wrapAngle(this.yaw + Math.max(-limit, Math.min(limit, eased)));
  }

  private desiredYaw(): number | null {
    this.facingLocked = false;
    const moving = this.inputDirection.lengthSq() > MOVE_EPSILON_SQ;
    if (this.lockOn && !(this.sprinting && moving) && this.lockOn.getTargetPoint(this.tmp)) {
      const dx = this.tmp.x - this.position.x;
      const dz = this.tmp.z - this.position.z;
      if (dx * dx + dz * dz > LOCK_MIN_FACE_DISTANCE_SQ) {
        this.facingLocked = true;
        return Math.atan2(dx, dz);
      }
    }
    return moving ? Math.atan2(this.inputDirection.x, this.inputDirection.z) : null;
  }
}