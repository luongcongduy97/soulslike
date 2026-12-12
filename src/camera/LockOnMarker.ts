// src/camera/LockOnMarker.ts
import * as THREE from 'three/webgpu';
import type { LockOnSystem, LockTarget } from '@/camera/LockOnSystem';

/** `danger`: the target is winding up an attack. `broken`: its posture is broken and a riposte is open. */
export type LockOnMood = 'normal' | 'danger' | 'broken';

const COLORS: Readonly<Record<LockOnMood, THREE.Color>> = {
  normal: new THREE.Color(0xf3e3b0),
  danger: new THREE.Color(0xff6a4a),
  broken: new THREE.Color(0xfff2c4),
};
const SPIN_RATE: Readonly<Record<LockOnMood, number>> = { normal: 0.7, danger: 1.6, broken: 2.8 };
const PULSE_RATE: Readonly<Record<LockOnMood, number>> = { normal: 5, danger: 9, broken: 14 };

/** Ring radius beyond the target's body radius, in metres. */
const RING_MARGIN = 0.55;
/** Lift above the floor so the ring does not z-fight with the ground. */
const GROUND_LIFT = 0.04;
const ARC_COUNT = 4;

/**
 * Floor ring drawn around the locked target (the 3D half of the lock-on indicator; the HUD reticle is the on-screen
 * half). Four spinning arcs plus a faint full ring: it eases in with a shrinking "acquire" flare, pulses, and tints
 * with `mood`. It sits at the target object's origin (the boss's feet) and is sized from `LockTarget.hurtRadius`.
 * Pure visual; call `update` with real (not hit-stopped) time every frame and `clear()` on rest / respawn.
 */
export class LockOnMarker {
  readonly root = new THREE.Group();

  private readonly scene: THREE.Object3D;
  private readonly spinner = new THREE.Group();
  private readonly arcGeometry = new THREE.RingGeometry(0.9, 1, 14, 1, 0, Math.PI / 3);
  private readonly baseGeometry = new THREE.RingGeometry(0.97, 1, 64);
  private readonly arcMaterial: THREE.MeshBasicMaterial;
  private readonly baseMaterial: THREE.MeshBasicMaterial;
  private readonly color = new THREE.Color().copy(COLORS.normal);
  private readonly position = new THREE.Vector3();
  private current: LockTarget | null = null;
  private amount = 0;
  private acquire = 0;
  private spin = 0;
  private clock = 0;

  constructor(scene: THREE.Object3D) {
    this.scene = scene;

    const make = (opacity: number): THREE.MeshBasicMaterial =>
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
    this.arcMaterial = make(0.8);
    this.baseMaterial = make(0.25);

    // The ring geometry faces +z; tilt it flat so it lies on the floor.
    const tilt = new THREE.Group();
    tilt.rotation.x = -Math.PI / 2;
    tilt.add(this.spinner);
    for (let i = 0; i < ARC_COUNT; i++) {
      const arc = new THREE.Mesh(this.arcGeometry, this.arcMaterial);
      arc.rotation.z = (i * Math.PI * 2) / ARC_COUNT;
      arc.renderOrder = 4;
      this.spinner.add(arc);
    }
    const base = new THREE.Mesh(this.baseGeometry, this.baseMaterial);
    base.renderOrder = 4;
    tilt.add(base);

    this.root.add(tilt);
    this.root.visible = false;
    scene.add(this.root);
  }

  update(dt: number, lockOn: LockOnSystem, mood: LockOnMood = 'normal'): void {
    const target = lockOn.activeTarget;
    this.clock += dt;

    if (!target) {
      this.current = null;
      this.amount = Math.max(0, this.amount - dt * 6);
      if (this.amount <= 0) {
        this.root.visible = false;
        return;
      }
    } else if (target !== this.current) {
      // New (or switched) target: restart the flare, and snap the ring to the new target's size and place.
      this.current = target;
      this.acquire = 1;
    }

    const held = this.current;
    if (held) {
      held.object.getWorldPosition(this.position);
      this.root.position.set(this.position.x, this.position.y + GROUND_LIFT, this.position.z);
      const radius = (held.hurtRadius ?? 0.5) + RING_MARGIN;
      this.root.scale.setScalar(radius * (1 + this.acquire * 0.7));
      this.amount += (1 - this.amount) * (1 - Math.exp(-10 * dt));
    }

    this.acquire = Math.max(0, this.acquire - dt * 3.5);
    this.spin += dt * SPIN_RATE[mood];
    this.spinner.rotation.z = this.spin;

    this.color.lerp(COLORS[mood], 1 - Math.exp(-12 * dt));
    this.arcMaterial.color.copy(this.color);
    this.baseMaterial.color.copy(this.color);
    const pulse = 0.5 + 0.5 * Math.sin(this.clock * PULSE_RATE[mood]);
    const flare = 1 + this.acquire * 0.8;
    this.arcMaterial.opacity = Math.min(1, (0.55 + 0.4 * pulse) * this.amount * flare);
    this.baseMaterial.opacity = (0.18 + 0.12 * pulse) * this.amount;
    this.root.visible = this.amount > 0.01;
  }

  /** Hides the ring at once (rest / respawn). */
  clear(): void {
    this.current = null;
    this.amount = 0;
    this.acquire = 0;
    this.root.visible = false;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.scene.remove(this.root);
    this.arcGeometry.dispose();
    this.baseGeometry.dispose();
    this.arcMaterial.dispose();
    this.baseMaterial.dispose();
  }
}