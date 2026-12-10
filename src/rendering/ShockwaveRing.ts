// src/rendering/ShockwaveRing.ts
import * as THREE from 'three/webgpu';
import { createShockwaveMaterial } from '@/rendering/shaders/ImpactShaders';

export interface ShockwaveOptions {
  /** Final radius in metres. */
  radius?: number;
  /** Seconds from spawn to fully faded. */
  life?: number;
  color?: THREE.ColorRepresentation;
  /** HDR multiplier on `color` (additive blending). */
  intensity?: number;
}

interface Wave {
  active: boolean;
  readonly position: THREE.Vector3;
  readonly color: THREE.Color;
  radius: number;
  life: number;
  age: number;
  intensity: number;
}

const IDENTITY = new THREE.Quaternion();
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const BLACK = new THREE.Color(0, 0, 0);
/** Lifts the ring off the floor so it does not z-fight with the ground. */
const GROUND_LIFT = 0.04;

/** Pooled flat shockwave rings: one draw call, CPU-animated, no allocation after construction. */
export class ShockwaveRing {
  readonly mesh: THREE.InstancedMesh;

  private readonly scene: THREE.Object3D;
  private readonly geometry = new THREE.PlaneGeometry(1, 1);
  private readonly material: THREE.MeshBasicNodeMaterial;
  private readonly waves: Wave[];
  private readonly capacity: number;
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private cursor = 0;

  constructor(scene: THREE.Object3D, capacity = 8) {
    this.scene = scene;
    this.capacity = capacity;
    this.geometry.rotateX(-Math.PI / 2);
    this.material = createShockwaveMaterial();

    this.waves = Array.from({ length: capacity }, () => ({
      active: false,
      position: new THREE.Vector3(),
      color: new THREE.Color(),
      radius: 1,
      life: 0.5,
      age: 0,
      intensity: 1,
    }));

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, ZERO_MATRIX);
      this.mesh.setColorAt(i, BLACK);
    }
    this.mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
  }

  /** `position` is the ground point at the centre of the wave. */
  spawn(position: THREE.Vector3Like, options: ShockwaveOptions = {}): void {
    const wave = this.waves[this.cursor];
    if (!wave) return;
    this.cursor = (this.cursor + 1) % this.capacity;

    wave.active = true;
    wave.position.set(position.x, position.y + GROUND_LIFT, position.z);
    wave.color.set(options.color ?? 0xffa14a);
    wave.radius = options.radius ?? 3;
    wave.life = Math.max(options.life ?? 0.5, 1e-3);
    wave.age = 0;
    wave.intensity = options.intensity ?? 2.5;
  }

  update(dt: number): void {
    let touched = false;
    for (let i = 0; i < this.capacity; i++) {
      const wave = this.waves[i];
      if (!wave || !wave.active) continue;
      touched = true;

      wave.age += dt;
      if (wave.age >= wave.life) {
        wave.active = false;
        this.mesh.setMatrixAt(i, ZERO_MATRIX);
        this.mesh.setColorAt(i, BLACK);
        continue;
      }

      const u = wave.age / wave.life;
      // Fast out, slow settle; brightness fades faster than the ring grows.
      const grown = 1 - Math.pow(1 - u, 3);
      const fade = Math.pow(1 - u, 1.5);
      const diameter = Math.max(wave.radius * grown * 2, 1e-3);

      this.position.copy(wave.position);
      this.scale.set(diameter, 1, diameter);
      this.matrix.compose(this.position, IDENTITY, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
      this.tmpColor.copy(wave.color).multiplyScalar(wave.intensity * fade);
      this.mesh.setColorAt(i, this.tmpColor);
    }

    if (touched) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Ends every wave immediately (rest / respawn). */
  clear(): void {
    for (let i = 0; i < this.capacity; i++) {
      const wave = this.waves[i];
      if (!wave || !wave.active) continue;
      wave.active = false;
      this.mesh.setMatrixAt(i, ZERO_MATRIX);
      this.mesh.setColorAt(i, BLACK);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}