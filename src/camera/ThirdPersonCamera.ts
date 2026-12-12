// src/camera/ThirdPersonCamera.ts
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { InputManager, MoveAxis } from '@/input/InputManager';
import type { PhysicsWorld } from '@/physics/PhysicsWorld';
import type { LockOnSystem } from '@/camera/LockOnSystem';
import { smoothDamp, smoothDampAngle } from '@/utils/math';
import type { DampState } from '@/utils/math';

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
  /** Lock-on pitch is kept inside this range so a close or overhead boss can never flip the view. */
  lockMinPitch: THREE.MathUtils.degToRad(-6),
  lockMaxPitch: THREE.MathUtils.degToRad(38),
  /** How quickly the smoothed focus point follows the boss (a dash or lunge is eased, not tracked 1:1). */
  lockFocusDamping: 7,
  /** Yaw spring: smooth time (s) and top speed (rad/s) with the boss far / close. */
  lockYawSmoothTime: 0.16,
  lockYawSmoothTimeClose: 0.42,
  lockYawMaxSpeed: 6,
  lockYawMaxSpeedClose: 2.4,
  lockPitchSmoothTime: 0.25,
  lockPitchMaxSpeed: 2.5,
  /** Flat distance from the pivot to the boss: at or below `lockHoldDistance` the yaw holds still, fully tracked from `lockTrustDistance`. */
  lockHoldDistance: 0.6,
  lockTrustDistance: 1.8,
  /** Below `lockCloseDistance` the camera is at its slowest and widest; from `lockFarDistance` it is at its fastest. */
  lockCloseDistance: 1.2,
  lockFarDistance: 4,
  /** Pitch is computed as if the boss were at least this far away, so point-blank targets do not tilt the view. */
  lockPitchRefDistance: 2.5,
  /** Extra camera distance (m) at point-blank range so both fighters stay in frame. */
  lockZoomOut: 0.9,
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

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const smoothstep = (t: number): number => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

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

  /** Low-passed copy of the lock point, and the springs that turn the camera toward it. */
  private readonly focus = new THREE.Vector3();
  private focusValid = false;
  private readonly yawState: DampState = { velocity: 0 };
  private readonly pitchState: DampState = { velocity: 0 };
  private distanceBoost = 0;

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
    this.resetLockState();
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
      this.updateLockOn(lockPoint, dt);
      this.targetYaw = this.yaw;
      this.targetPitch = this.pitch;
      return;
    }
    this.releaseLockOn(dt);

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

  /**
   * Locked-on aiming. The camera never chases the raw boss position: it aims at a low-passed focus point, through
   * speed-limited critically damped springs, so dashes and lunges are eased instead of tracked 1:1. Up close (the boss
   * almost on top of the pivot, or passing overhead) the bearing is unreliable, so the yaw slows down and finally
   * holds still, the pitch is clamped, and the camera backs off a little.
   */
  private updateLockOn(raw: THREE.Vector3, dt: number): void {
    const s = this.settings;
    if (this.focusValid) {
      this.focus.lerp(raw, 1 - Math.exp(-s.lockFocusDamping * dt));
    } else {
      this.focus.copy(raw);
      this.focusValid = true;
    }

    this.toLock.subVectors(this.focus, this.pivot);
    const horizontal = Math.hypot(this.toLock.x, this.toLock.z);
    const trust = smoothstep(clamp01((horizontal - s.lockHoldDistance) / Math.max(s.lockTrustDistance - s.lockHoldDistance, 1e-3)));
    const far = smoothstep(clamp01((horizontal - s.lockCloseDistance) / Math.max(s.lockFarDistance - s.lockCloseDistance, 1e-3)));

    const bearing = Math.atan2(-this.toLock.x, -this.toLock.z);
    const desiredYaw = this.yaw + wrapAngle(bearing - this.yaw) * trust;
    this.yaw = smoothDampAngle(
      this.yaw,
      desiredYaw,
      this.yawState,
      lerp(s.lockYawSmoothTimeClose, s.lockYawSmoothTime, far),
      lerp(s.lockYawMaxSpeedClose, s.lockYawMaxSpeed, far),
      dt,
    );

    const flat = Math.max(horizontal, s.lockPitchRefDistance);
    const desiredPitch = THREE.MathUtils.clamp(
      s.lockOnPitch - Math.atan2(this.toLock.y, flat) * 0.6,
      s.lockMinPitch,
      s.lockMaxPitch,
    );
    this.pitch = smoothDamp(this.pitch, desiredPitch, this.pitchState, s.lockPitchSmoothTime, s.lockPitchMaxSpeed, dt);

    this.distanceBoost += ((1 - far) * s.lockZoomOut - this.distanceBoost) * (1 - Math.exp(-4 * dt));
  }

  /** Lock-on ended (toggle, boss death, rest): forget the spring state and ease the extra distance away. */
  private releaseLockOn(dt: number): void {
    this.focusValid = false;
    this.yawState.velocity = 0;
    this.pitchState.velocity = 0;
    this.distanceBoost = this.distanceBoost > 1e-3 ? this.distanceBoost * Math.exp(-4 * dt) : 0;
  }

  private resetLockState(): void {
    this.focusValid = false;
    this.yawState.velocity = 0;
    this.pitchState.velocity = 0;
    this.distanceBoost = 0;
  }

  private updateViewDirection(): void {
    const cosPitch = Math.cos(this.pitch);
    this.viewDirection.set(-Math.sin(this.yaw) * cosPitch, -Math.sin(this.pitch), -Math.cos(this.yaw) * cosPitch);
  }

  private computeAllowedDistance(): number {
    this.updateViewDirection();
    const distance = this.settings.distance + this.distanceBoost;
    const minDistance = this.settings.minDistance;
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