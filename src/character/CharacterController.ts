import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { LockOnSystem } from '@/camera/LockOnSystem';
import type { InputManager, MoveAxis } from '@/input/InputManager';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';

export interface CameraBasis {
  getHorizontalForward(out: THREE.Vector3): THREE.Vector3;
  getHorizontalRight(out: THREE.Vector3): THREE.Vector3;
}

export interface CharacterControllerOptions {
  spawn?: THREE.Vector3;
  lockOn?: LockOnSystem;
  walkSpeed?: number;
  sprintSpeed?: number;
  jumpSpeed?: number;
  turnRate?: number;
}

const HALF_HEIGHT = 0.5;
const RADIUS = 0.35;
const CENTER_OFFSET = HALF_HEIGHT + RADIUS;
const GROUND_ACCEL = 60;
const AIR_ACCEL = 15;
const UP = new THREE.Vector3(0, 1, 0);

export class CharacterController {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();

  private readonly physics: PhysicsWorld;
  private readonly input: InputManager;
  private readonly basis: CameraBasis;
  private readonly mesh: THREE.Object3D;
  private readonly lockOn: LockOnSystem | undefined;
  private readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;

  private readonly walkSpeed: number;
  private readonly sprintSpeed: number;
  private readonly jumpSpeed: number;
  private readonly turnRate: number;

  private readonly previous = new THREE.Vector3();
  private readonly current = new THREE.Vector3();
  private readonly planarVelocity = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly wish = new THREE.Vector3();
  private readonly delta = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly lockPoint = new THREE.Vector3();
  private readonly axis: MoveAxis = { x: 0, y: 0 };
  private readonly targetRotation = new THREE.Quaternion();
  private verticalVelocity = 0;
  private moveYaw = 0;
  private sprinting = false;
  private grounded = false;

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
    this.walkSpeed = options.walkSpeed ?? 4;
    this.sprintSpeed = options.sprintSpeed ?? 7;
    this.jumpSpeed = options.jumpSpeed ?? 8;
    this.turnRate = options.turnRate ?? 14;

    const spawn = options.spawn ?? new THREE.Vector3();
    this.current.set(spawn.x, spawn.y + CENTER_OFFSET, spawn.z);
    this.previous.copy(this.current);
    this.position.copy(this.current);
    this.mesh.position.copy(this.current);

    const { world } = physics;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.current.x, this.current.y, this.current.z),
    );
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);

    this.controller = world.createCharacterController(0.01);
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.setSlideEnabled(true);
    this.controller.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(45));
    this.controller.setMinSlopeSlideAngle(THREE.MathUtils.degToRad(50));
    this.controller.enableAutostep(0.4, 0.2, false);
    this.controller.enableSnapToGround(0.3);
  }

  get isGrounded(): boolean {
    return this.grounded;
  }

  fixedUpdate(dt: number): void {
    this.input.moveAxis(this.axis);
    this.basis.getHorizontalForward(this.forward);
    this.basis.getHorizontalRight(this.right);

    this.wish.set(0, 0, 0).addScaledVector(this.forward, this.axis.y).addScaledVector(this.right, this.axis.x);
    if (this.wish.lengthSq() > 1) this.wish.normalize();
    const moving = this.wish.lengthSq() > 1e-4;
    if (moving) this.moveYaw = Math.atan2(this.wish.x, this.wish.z);
    this.sprinting = moving && this.input.isDown('sprint');

    this.wish.multiplyScalar(this.sprinting ? this.sprintSpeed : this.walkSpeed);

    this.delta.subVectors(this.wish, this.planarVelocity);
    const maxChange = (this.grounded ? GROUND_ACCEL : AIR_ACCEL) * dt;
    const change = this.delta.length();
    if (change <= maxChange) this.planarVelocity.copy(this.wish);
    else this.planarVelocity.addScaledVector(this.delta, maxChange / change);

    if (this.grounded && this.verticalVelocity < 0) this.verticalVelocity = 0;
    if (this.grounded && this.input.consumePressed('jump')) this.verticalVelocity = this.jumpSpeed;
    this.verticalVelocity += this.physics.world.gravity.y * dt;

    this.desired.set(this.planarVelocity.x * dt, this.verticalVelocity * dt, this.planarVelocity.z * dt);
    this.controller.computeColliderMovement(this.collider, this.desired);
    const movement = this.controller.computedMovement();

    if (this.verticalVelocity > 0 && movement.y < this.desired.y - 1e-4) this.verticalVelocity = 0;

    this.previous.copy(this.current);
    this.current.x += movement.x;
    this.current.y += movement.y;
    this.current.z += movement.z;
    this.body.setNextKinematicTranslation(this.current);

    this.velocity.set(movement.x, movement.y, movement.z).divideScalar(dt);
    this.grounded = this.controller.computedGrounded();
  }

  update(dt: number, alpha: number): void {
    this.mesh.position.lerpVectors(this.previous, this.current, alpha);
    this.position.copy(this.mesh.position);
    this.targetRotation.setFromAxisAngle(UP, this.facingYaw());
    this.mesh.quaternion.slerp(this.targetRotation, 1 - Math.exp(-this.turnRate * dt));
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }

  private facingYaw(): number {
    const lockPoint = this.lockOn?.getTargetPoint(this.lockPoint);
    if (lockPoint && !this.sprinting) {
      const dx = lockPoint.x - this.position.x;
      const dz = lockPoint.z - this.position.z;
      if (dx * dx + dz * dz > 1e-4) return Math.atan2(dx, dz);
    }
    return this.moveYaw;
  }
}