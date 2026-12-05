import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { InputManager, MoveAxis } from '@/input/InputManager';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';
import type { LockOnSystem } from '@/camera/LockOnSystem';

const DEFAULTS = {
  distance: 4.5,
  minDistance: 0.3,
  minPitch: THREE.MathUtils.degToRad(-25),
  maxPitch: THREE.MathUtils.degToRad(70),
  initialYaw: 0,
  initialPitch: THREE.MathUtils.degToRad(15),
  lockOnPitch: THREE.MathUtils.degToRad(16),
  followDamping: 10,
  orbitDamping: 18,
  lockOnDamping: 6,
  collisionPullIn: 40,
  collisionRelease: 4,
  collisionRadius: 0.25,
  mouseSensitivity: 0.0025,
  keyOrbitSpeed: 2.2,
};

type CameraSettings = typeof DEFAULTS;

export interface ThirdPersonCameraOptions extends Partial<CameraSettings> {
  target: THREE.Object3D;
  physics: PhysicsWorld;
  input: InputManager;
  lockOn?: LockOnSystem;
  pivotOffset?: THREE.Vector3;
}

const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 };

function wrapAngle(angle: number): number {
  return angle - Math.PI * 2 * Math.floor((angle + Math.PI) / (Math.PI * 2));
}

export class ThirdPersonCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly target: THREE.Object3D;
  private readonly physics: PhysicsWorld;
  private readonly input: InputManager;
  private readonly lockOn: LockOnSystem | undefined;
  private readonly settings: CameraSettings;
  private readonly pivotOffset: THREE.Vector3;
  private readonly shape: RAPIER.Ball;

  private readonly pivot = new THREE.Vector3();
  private readonly desiredPivot = new THREE.Vector3();
  private readonly viewDirection = new THREE.Vector3();
  private readonly castDirection = new THREE.Vector3();
  private readonly lockPoint = new THREE.Vector3();
  private readonly toLock = new THREE.Vector3();

  private yaw: number;
  private pitch: number;
  private targetYaw: number;
  private targetPitch: number;
  private currentDistance: number;

  private readonly mouseDelta: MoveAxis = { x: 0, y: 0 };

  constructor(camera: THREE.PerspectiveCamera, options: ThirdPersonCameraOptions) {
    this.camera = camera;
    this.target = options.target;
    this.physics = options.physics;
    this.input = options.input;
    this.lockOn = options.lockOn;
    this.settings = { ...DEFAULTS, ...options };
    this.pivotOffset = options.pivotOffset?.clone() ?? new THREE.Vector3(0, 0.55, 0);
    this.shape = new RAPIER.Ball(this.settings.collisionRadius);

    this.yaw = this.targetYaw = this.settings.initialYaw;
    this.pitch = this.targetPitch = this.settings.initialPitch;
    this.currentDistance = this.settings.distance;

    this.snap();
  }

  getHorizontalForward(out: THREE.Vector3): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  getHorizontalRight(out: THREE.Vector3): THREE.Vector3 {
    return out.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
  }

  snap(): void {
    this.target.getWorldPosition(this.pivot).add(this.pivotOffset);
    this.yaw = this.targetYaw;
    this.pitch = this.targetPitch;
    this.currentDistance = this.computeAllowedDistance();
    this.place();
  }

  update(dt: number): void {
    this.updateOrientation(dt);

    this.target.getWorldPosition(this.desiredPivot).add(this.pivotOffset);
    this.pivot.lerp(this.desiredPivot, 1 - Math.exp(-this.settings.followDamping * dt));

    this.updateViewDirection();
    const allowed = this.computeAllowedDistance();
    const rate = allowed < this.currentDistance ? this.settings.collisionPullIn : this.settings.collisionRelease;
    this.currentDistance += (allowed - this.currentDistance) * (1 - Math.exp(-rate * dt));
    this.place();
  }

  dispose(): void {
    this.input.exitPointerLock();
  }

  private updateOrientation(dt: number): void {
    const s = this.settings;
    const mouse = this.input.consumeMouseDelta(this.mouseDelta);
    const lockPoint = this.lockOn?.getTargetPoint(this.lockPoint) ?? null;

    if (lockPoint) {
      this.toLock.subVectors(lockPoint, this.pivot);
      const horizontal = Math.hypot(this.toLock.x, this.toLock.z);
      if (horizontal > 0.05) {
        const desiredYaw = Math.atan2(-this.toLock.x, -this.toLock.z);
        const desiredPitch = THREE.MathUtils.clamp(
          s.lockOnPitch - Math.atan2(this.toLock.y, horizontal) * 0.6,
          s.minPitch,
          s.maxPitch,
        );
        const blend = 1 - Math.exp(-s.lockOnDamping * dt);
        this.yaw = wrapAngle(this.yaw + wrapAngle(desiredYaw - this.yaw) * blend);
        this.pitch += (desiredPitch - this.pitch) * blend;
      }
      this.targetYaw = this.yaw;
      this.targetPitch = this.pitch;
      return;
    }

    const keyYaw = Number(this.input.isDown('lookLeft')) - Number(this.input.isDown('lookRight'));
    const keyPitch = Number(this.input.isDown('lookDown')) - Number(this.input.isDown('lookUp'));
    this.targetYaw = wrapAngle(this.targetYaw + keyYaw * s.keyOrbitSpeed * dt - mouse.x * s.mouseSensitivity);
    this.targetPitch = THREE.MathUtils.clamp(
      this.targetPitch + keyPitch * s.keyOrbitSpeed * 0.6 * dt + mouse.y * s.mouseSensitivity,
      s.minPitch,
      s.maxPitch,
    );

    const blend = 1 - Math.exp(-s.orbitDamping * dt);
    this.yaw = wrapAngle(this.yaw + wrapAngle(this.targetYaw - this.yaw) * blend);
    this.pitch += (this.targetPitch - this.pitch) * blend;
  }

  private updateViewDirection(): void {
    const cosPitch = Math.cos(this.pitch);
    this.viewDirection.set(-Math.sin(this.yaw) * cosPitch, -Math.sin(this.pitch), -Math.cos(this.yaw) * cosPitch);
  }

  private computeAllowedDistance(): number {
    this.updateViewDirection();
    const { distance, minDistance } = this.settings;
    this.castDirection.copy(this.viewDirection).negate();
    const hit = this.physics.world.castShape(
      this.pivot,
      IDENTITY_ROTATION,
      this.castDirection,
      this.shape,
      0,
      distance,
      true,
      RAPIER.QueryFilterFlags.ONLY_FIXED,
    );
    return hit ? THREE.MathUtils.clamp(hit.time_of_impact, minDistance, distance) : distance;
  }

  private place(): void {
    this.updateViewDirection();
    this.camera.position.copy(this.pivot).addScaledVector(this.viewDirection, -this.currentDistance);
    this.camera.lookAt(this.pivot);
  }
}