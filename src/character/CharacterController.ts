import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { InputManager, MoveAxis } from '@/core/InputManager';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';

export interface CharacterControllerOptions {
  spawn?: THREE.Vector3;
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
  readonly velocity = new THREE.Vector3();

  private readonly physics: PhysicsWorld;
  private readonly input: InputManager;
  private readonly camera: THREE.Camera;
  private readonly mesh: THREE.Object3D;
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
  private readonly axis: MoveAxis = { x: 0, y: 0 };
  private readonly targetRotation = new THREE.Quaternion();
  private verticalVelocity = 0;
  private targetYaw = 0;
  private grounded = false;

  constructor(
    physics: PhysicsWorld,
    input: InputManager,
    camera: THREE.Camera,
    mesh: THREE.Object3D,
    options: CharacterControllerOptions = {},
  ) {
    this.physics = physics;
    this.input = input;
    this.camera = camera;
    this.mesh = mesh;
    this.walkSpeed = options.walkSpeed ?? 4;
    this.sprintSpeed = options.sprintSpeed ?? 7;
    this.jumpSpeed = options.jumpSpeed ?? 8;
    this.turnRate = options.turnRate ?? 14;

    const spawn = options.spawn ?? new THREE.Vector3();
    this.current.set(spawn.x, spawn.y + CENTER_OFFSET, spawn.z);
    this.previous.copy(this.current);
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

    this.camera.getWorldDirection(this.forward);
    this.forward.y = 0;
    if (this.forward.lengthSq() < 1e-6) this.forward.set(0, 0, -1);
    this.forward.normalize();
    this.right.crossVectors(this.forward, UP);

    this.wish.set(0, 0, 0).addScaledVector(this.forward, this.axis.y).addScaledVector(this.right, this.axis.x);
    if (this.wish.lengthSq() > 1) this.wish.normalize();
    if (this.wish.lengthSq() > 1e-4) this.targetYaw = Math.atan2(this.wish.x, this.wish.z);

    const speed = this.input.isDown('sprint') ? this.sprintSpeed : this.walkSpeed;
    this.wish.multiplyScalar(speed);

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
    this.targetRotation.setFromAxisAngle(UP, this.targetYaw);
    this.mesh.quaternion.slerp(this.targetRotation, 1 - Math.exp(-this.turnRate * dt));
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }
}