// src/rendering/ImpactFlash.ts
import * as THREE from 'three/webgpu';
import { createImpactFlashMaterial } from '@/rendering/shaders/ImpactShaders';

export interface ImpactFlashOptions {
  /** Full-size diameter in metres. */
  size?: number;
  /** Seconds the flash lives. */
  life?: number;
  color?: THREE.ColorRepresentation;
  /** HDR multiplier on `color` (additive blending, so values above 1 bloom). */
  intensity?: number;
}

interface Flash {
  active: boolean;
  readonly position: THREE.Vector3;
  readonly color: THREE.Color;
  size: number;
  life: number;
  age: number;
  intensity: number;
  angle: number;
}

const UNIT_Z = new THREE.Vector3(0, 0, 1);
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const BLACK = new THREE.Color(0, 0, 0);

/** Pooled billboard flashes: one draw call, CPU-animated, never allocates after construction. */
export class ImpactFlash {
  readonly mesh: THREE.InstancedMesh;

  private readonly scene: THREE.Object3D;
  private readonly geometry = new THREE.PlaneGeometry(1, 1);
  private readonly material: THREE.MeshBasicNodeMaterial;
  private readonly flashes: Flash[];
  private readonly capacity: number;
  private readonly matrix = new THREE.Matrix4();
  private readonly cameraQuaternion = new THREE.Quaternion();
  private readonly spin = new THREE.Quaternion();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private cursor = 0;

  constructor(scene: THREE.Object3D, capacity = 16) {
    this.scene = scene;
    this.capacity = capacity;
    this.material = createImpactFlashMaterial();

    this.flashes = Array.from({ length: capacity }, () => ({
      active: false,
      position: new THREE.Vector3(),
      color: new THREE.Color(),
      size: 1,
      life: 0.12,
      age: 0,
      intensity: 1,
      angle: 0,
    }));

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, ZERO_MATRIX);
      this.mesh.setColorAt(i, BLACK);
    }
    this.mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    scene.add(this.mesh);
  }

  spawn(position: THREE.Vector3Like, options: ImpactFlashOptions = {}): void {
    const flash = this.flashes[this.cursor];
    if (!flash) return;
    this.cursor = (this.cursor + 1) % this.capacity;

    flash.active = true;
    flash.position.set(position.x, position.y, position.z);
    flash.color.set(options.color ?? 0xffe2a0);
    flash.size = options.size ?? 0.8;
    flash.life = Math.max(options.life ?? 0.14, 1e-3);
    flash.age = 0;
    flash.intensity = options.intensity ?? 3;
    flash.angle = Math.random() * Math.PI;
  }

  /** Per frame. Flashes face `camera`; pass real (not hit-stopped) time so they play out during the freeze. */
  update(dt: number, camera: THREE.Camera): void {
    camera.getWorldQuaternion(this.cameraQuaternion);

    let touched = false;
    for (let i = 0; i < this.capacity; i++) {
      const flash = this.flashes[i];
      if (!flash || !flash.active) continue;
      touched = true;

      flash.age += dt;
      if (flash.age >= flash.life) {
        flash.active = false;
        this.mesh.setMatrixAt(i, ZERO_MATRIX);
        this.mesh.setColorAt(i, BLACK);
        continue;
      }

      const u = flash.age / flash.life;
      const fade = (1 - u) * (1 - u);
      this.spin.setFromAxisAngle(UNIT_Z, flash.angle + u * 0.8);
      this.quaternion.copy(this.cameraQuaternion).multiply(this.spin);
      this.scale.setScalar(flash.size * (0.55 + 0.75 * Math.sqrt(u)));

      this.matrix.compose(flash.position, this.quaternion, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
      this.tmpColor.copy(flash.color).multiplyScalar(flash.intensity * fade);
      this.mesh.setColorAt(i, this.tmpColor);
    }

    if (touched) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Ends every flash immediately (rest / respawn). */
  clear(): void {
    for (let i = 0; i < this.capacity; i++) {
      const flash = this.flashes[i];
      if (!flash || !flash.active) continue;
      flash.active = false;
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