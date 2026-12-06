// src/rendering/WeaponTrail.ts
import * as THREE from 'three/webgpu';
import {
  createWeaponTrailMaterial,
  type WeaponTrailMaterialHandle,
  type WeaponTrailMaterialOptions,
} from '@/rendering/shaders/SoulslikeShaders';

export interface WeaponTrailOptions extends WeaponTrailMaterialOptions {
  /** Ring-buffer capacity in samples (one sample per frame while active). */
  maxSamples?: number;
  /** Seconds a sample stays visible before it expires. */
  lifetime?: number;
  /** Minimum movement of base or tip before a new sample is recorded. */
  minSampleDistance?: number;
}

interface TrailSample {
  readonly base: THREE.Vector3;
  readonly tip: THREE.Vector3;
  age: number;
  /** First sample of a swing: not connected to the older sample behind it. */
  segmentStart: boolean;
}

export interface WeaponAnchors {
  base: THREE.Object3D;
  tip: THREE.Object3D;
}

export class WeaponTrail {
  readonly mesh: THREE.Mesh;
  readonly uniforms: WeaponTrailMaterialHandle['uniforms'];

  private readonly baseAnchor: THREE.Object3D;
  private readonly tipAnchor: THREE.Object3D;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly materialHandle: WeaponTrailMaterialHandle;
  private readonly samples: TrailSample[];
  private readonly capacity: number;
  private readonly lifetime: number;
  private readonly minDistanceSq: number;
  private readonly positionArray: Float32Array;
  private readonly uvArray: Float32Array;
  private readonly indexArray: Uint16Array;
  private readonly positionAttribute: THREE.BufferAttribute;
  private readonly uvAttribute: THREE.BufferAttribute;
  private readonly indexAttribute: THREE.BufferAttribute;
  private readonly tmpBase = new THREE.Vector3();
  private readonly tmpTip = new THREE.Vector3();
  private head = 0;
  private count = 0;
  private recording = false;
  private startNewSegment = true;

  /** `scene` is the object the world-space ribbon mesh is added to (keep it transform-free). */
  constructor(scene: THREE.Object3D, baseAnchor: THREE.Object3D, tipAnchor: THREE.Object3D, options: WeaponTrailOptions = {}) {
    this.baseAnchor = baseAnchor;
    this.tipAnchor = tipAnchor;
    this.capacity = Math.max(4, Math.min(options.maxSamples ?? 48, 4096));
    this.lifetime = Math.max(options.lifetime ?? 0.3, 1e-3);
    const minDistance = options.minSampleDistance ?? 0.03;
    this.minDistanceSq = minDistance * minDistance;

    this.samples = Array.from({ length: this.capacity }, () => ({
      base: new THREE.Vector3(),
      tip: new THREE.Vector3(),
      age: 0,
      segmentStart: true,
    }));

    this.positionArray = new Float32Array(this.capacity * 2 * 3);
    this.uvArray = new Float32Array(this.capacity * 2 * 2);
    this.indexArray = new Uint16Array((this.capacity - 1) * 6);
    this.positionAttribute = new THREE.BufferAttribute(this.positionArray, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttribute = new THREE.BufferAttribute(this.uvArray, 2).setUsage(THREE.DynamicDrawUsage);
    this.indexAttribute = new THREE.BufferAttribute(this.indexArray, 1).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttribute);
    this.geometry.setAttribute('uv', this.uvAttribute);
    this.geometry.setIndex(this.indexAttribute);
    this.geometry.setDrawRange(0, 0);

    this.materialHandle = createWeaponTrailMaterial(options);
    this.uniforms = this.materialHandle.uniforms;

    this.mesh = new THREE.Mesh(this.geometry, this.materialHandle.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Creates tip/base anchors under `parent` for a weapon that has no dedicated bones or sockets. */
  static createAnchors(parent: THREE.Object3D, baseLocal: THREE.Vector3, tipLocal: THREE.Vector3): WeaponAnchors {
    const base = new THREE.Object3D();
    const tip = new THREE.Object3D();
    base.position.copy(baseLocal);
    tip.position.copy(tipLocal);
    parent.add(base, tip);
    return { base, tip };
  }

  get isRecording(): boolean {
    return this.recording;
  }

  /** Drive from the active attack frames, e.g. `trail.setRecording(combat.hitboxActive)`. */
  setRecording(recording: boolean): void {
    if (recording === this.recording) return;
    this.recording = recording;
    if (recording) this.startNewSegment = true;
  }

  clear(): void {
    this.count = 0;
    this.startNewSegment = true;
    this.rebuild();
  }

  /** Call once per frame after the weapon anchors have moved. */
  update(dt: number): void {
    for (let k = 0; k < this.count; k++) this.at(k).age += dt;
    while (this.count > 0 && this.at(this.count - 1).age > this.lifetime) this.count--;
    if (this.recording) this.record();
    this.rebuild();
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.materialHandle.material.dispose();
  }

  private at(k: number): TrailSample {
    const sample = this.samples[(this.head - k + this.capacity) % this.capacity];
    if (!sample) throw new Error('WeaponTrail ring buffer index out of range');
    return sample;
  }

  private record(): void {
    this.baseAnchor.getWorldPosition(this.tmpBase);
    this.tipAnchor.getWorldPosition(this.tmpTip);

    if (!this.startNewSegment && this.count > 0) {
      const newest = this.at(0);
      if (
        this.tmpTip.distanceToSquared(newest.tip) < this.minDistanceSq
        && this.tmpBase.distanceToSquared(newest.base) < this.minDistanceSq
      ) return;
    }

    this.head = (this.head + 1) % this.capacity;
    const sample = this.at(0);
    sample.base.copy(this.tmpBase);
    sample.tip.copy(this.tmpTip);
    sample.age = 0;
    sample.segmentStart = this.startNewSegment;
    this.startNewSegment = false;
    this.count = Math.min(this.count + 1, this.capacity);
  }

  private rebuild(): void {
    const pos = this.positionArray;
    const uvs = this.uvArray;

    for (let k = 0; k < this.count; k++) {
      const sample = this.at(k);
      const age = Math.min(1, sample.age / this.lifetime);
      const v = k * 2;
      pos[v * 3] = sample.base.x;
      pos[v * 3 + 1] = sample.base.y;
      pos[v * 3 + 2] = sample.base.z;
      pos[(v + 1) * 3] = sample.tip.x;
      pos[(v + 1) * 3 + 1] = sample.tip.y;
      pos[(v + 1) * 3 + 2] = sample.tip.z;
      uvs[v * 2] = age;
      uvs[v * 2 + 1] = 0;
      uvs[(v + 1) * 2] = age;
      uvs[(v + 1) * 2 + 1] = 1;
    }

    let indices = 0;
    for (let k = 0; k < this.count - 1; k++) {
      if (this.at(k).segmentStart) continue;
      const a = k * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      this.indexArray[indices++] = a;
      this.indexArray[indices++] = b;
      this.indexArray[indices++] = c;
      this.indexArray[indices++] = b;
      this.indexArray[indices++] = d;
      this.indexArray[indices++] = c;
    }

    this.geometry.setDrawRange(0, indices);
    this.positionAttribute.needsUpdate = true;
    this.uvAttribute.needsUpdate = true;
    this.indexAttribute.needsUpdate = true;
    this.mesh.visible = indices > 0;
  }
}