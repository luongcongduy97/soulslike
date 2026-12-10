// src/camera/CameraShake.ts
import * as THREE from 'three/webgpu';

export interface CameraShakeOptions {
  /** Peak positional offset in metres at full trauma. */
  maxOffset?: number;
  /** Peak rotation in radians at full trauma. */
  maxAngle?: number;
  /** Trauma lost per second. */
  decay?: number;
  /** Noise speed in Hz-ish. */
  frequency?: number;
}

const TAU = Math.PI * 2;

/**
 * Trauma-style shake (trauma^2 drives amplitude). It never owns the camera: call `undo(camera)` before the
 * camera controller updates and `apply(camera, dt)` once everything else that reads the camera has run, so the
 * controller (and lock-on projection) always sees the clean, un-shaken pose.
 */
export class CameraShake {
  /** Global multiplier, 0 disables. Defaults to 0.3 when the OS asks for reduced motion. */
  scale = 1;

  private readonly maxOffset: number;
  private readonly maxAngle: number;
  private readonly decay: number;
  private readonly frequency: number;

  private trauma = 0;
  private time = Math.random() * 100;
  private hasApplied = false;
  private readonly appliedOffset = new THREE.Vector3();
  private readonly appliedRotation = new THREE.Quaternion();
  private readonly offset = new THREE.Vector3();
  private readonly euler = new THREE.Euler();
  private readonly rotation = new THREE.Quaternion();

  constructor(options: CameraShakeOptions = {}) {
    this.maxOffset = options.maxOffset ?? 0.14;
    this.maxAngle = options.maxAngle ?? 0.022;
    this.decay = options.decay ?? 1.8;
    this.frequency = options.frequency ?? 22;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.scale = 0.3;
    }
  }

  get current(): number {
    return this.trauma;
  }

  /** Adds trauma (0..1 total). Typical values: footstep 0.05, light hit 0.1, big hit taken 0.4, slam 0.6. */
  add(amount: number): void {
    this.trauma = Math.min(1, this.trauma + Math.max(0, amount));
  }

  clear(): void {
    this.trauma = 0;
  }

  /** Removes last frame's shake from the camera. Call before the camera controller updates. */
  undo(camera: THREE.Camera): void {
    if (!this.hasApplied) return;
    camera.position.sub(this.appliedOffset);
    camera.quaternion.multiply(this.rotation.copy(this.appliedRotation).invert());
    this.hasApplied = false;
  }

  /** Adds this frame's shake and decays trauma. Call at the end of the frame's update. */
  apply(camera: THREE.Camera, dt: number): void {
    this.time += dt;
    this.trauma = Math.max(0, this.trauma - this.decay * dt);
    const shake = this.trauma * this.trauma * this.scale;
    if (shake < 1e-4) return;

    const t = this.time * this.frequency;
    this.offset
      .set(this.noise(t, 0) * this.maxOffset * shake, this.noise(t, 1) * this.maxOffset * shake, 0)
      .applyQuaternion(camera.quaternion);
    camera.position.add(this.offset);
    this.appliedOffset.copy(this.offset);

    this.euler.set(
      this.noise(t, 2) * this.maxAngle * shake,
      this.noise(t, 3) * this.maxAngle * shake,
      this.noise(t, 4) * this.maxAngle * shake * 1.5,
    );
    this.appliedRotation.setFromEuler(this.euler);
    camera.quaternion.multiply(this.appliedRotation);
    this.hasApplied = true;
  }

  /** Smooth pseudo-noise in [-1, 1]; each channel uses different frequencies and phases. */
  private noise(t: number, channel: number): number {
    const p = channel * 1.7 + 0.3;
    return (Math.sin(t * 0.9 + p * TAU) + 0.6 * Math.sin(t * 1.9 + p * 7.1) + 0.3 * Math.sin(t * 3.7 + p * 3.3)) / 1.9;
  }
}