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
  /**
   * Catmull-Rom subdivisions inserted between recorded samples, so fast swings render as smooth arcs instead of
   * a per-frame polyline. 1 draws the raw samples. Default 4.
   */
  smoothing?: number;
}

interface TrailSample {
  readonly base: THREE.Vector3;
  readonly tip: THREE.Vector3;
  age: number;
  /** First sample of a swing: not connected to the older sample behind it. */
  segmentStart: boolean;
}

const MAX_VERTICES = 65535;
const DEFAULT_SMOOTHING = 4;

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
  private readonly subdivisions: number;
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
  private readonly splineBase = new THREE.Vector3();
  private readonly splineTip = new THREE.Vector3();
  private readonly ghostBase0 = new THREE.Vector3();
  private readonly ghostTip0 = new THREE.Vector3();
  private readonly ghostBase3 = new THREE.Vector3();
  private readonly ghostTip3 = new THREE.Vector3();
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

    // Uint16 indices: keep (samples * subdivisions * 2) vertices under 65535.
    this.subdivisions = Math.max(
      1,
      Math.min(Math.round(options.smoothing ?? DEFAULT_SMOOTHING), Math.floor(MAX_VERTICES / (this.capacity * 2))),
    );
    const pairCapacity = this.capacity * this.subdivisions;
    this.positionArray = new Float32Array(pairCapacity * 2 * 3);
    this.uvArray = new Float32Array(pairCapacity * 2 * 2);
    this.indexArray = new Uint16Array((pairCapacity - 1) * 6);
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
    const sub = this.subdivisions;
    let pairs = 0;
    let indices = 0;
    // True when the next pair written continues the strip from the previous pair.
    let connected = false;

    for (let k = 0; k < this.count; k++) {
      const s1 = this.at(k);
      this.writePair(pairs, s1.base, s1.tip, Math.min(1, s1.age / this.lifetime));
      if (connected) indices = this.writeQuad(indices, pairs - 1, pairs);
      pairs++;
      connected = false;

      // sample k is the first of its swing: nothing older is connected to it.
      if (k >= this.count - 1 || s1.segmentStart) continue;

      if (sub > 1) {
        const s2 = this.at(k + 1);
        // Neighbours for the spline; extrapolate at the ends of a swing so the curve stays natural.
        const newer = k > 0 && !this.at(k - 1).segmentStart ? this.at(k - 1) : null;
        const older = k + 2 < this.count && !s2.segmentStart ? this.at(k + 2) : null;
        const b0 = newer ? newer.base : this.extrapolate(this.ghostBase0, s1.base, s2.base);
        const t0 = newer ? newer.tip : this.extrapolate(this.ghostTip0, s1.tip, s2.tip);
        const b3 = older ? older.base : this.extrapolate(this.ghostBase3, s2.base, s1.base);
        const t3 = older ? older.tip : this.extrapolate(this.ghostTip3, s2.tip, s1.tip);

        for (let i = 1; i < sub; i++) {
          const f = i / sub;
          this.spline(this.splineBase, b0, s1.base, s2.base, b3, f);
          this.spline(this.splineTip, t0, s1.tip, s2.tip, t3, f);
          const age = Math.min(1, (s1.age + (s2.age - s1.age) * f) / this.lifetime);
          this.writePair(pairs, this.splineBase, this.splineTip, age);
          indices = this.writeQuad(indices, pairs - 1, pairs);
          pairs++;
        }
      }
      connected = true;
    }

    this.geometry.setDrawRange(0, indices);
    this.positionAttribute.needsUpdate = true;
    this.uvAttribute.needsUpdate = true;
    this.indexAttribute.needsUpdate = true;
    this.mesh.visible = indices > 0;
  }

  /** `out = 2a - b`: a point continuing the line b -> a beyond a. */
  private extrapolate(out: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 {
    return out.copy(a).multiplyScalar(2).sub(b);
  }

  /** Uniform Catmull-Rom between p1 and p2 (p0 and p3 are the neighbours), t in 0..1. */
  private spline(out: THREE.Vector3, p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, t: number): void {
    const t2 = t * t;
    const t3 = t2 * t;
    out.set(
      0.5 * (2 * p1.x + (p2.x - p0.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (3 * p1.x - p0.x - 3 * p2.x + p3.x) * t3),
      0.5 * (2 * p1.y + (p2.y - p0.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (3 * p1.y - p0.y - 3 * p2.y + p3.y) * t3),
      0.5 * (2 * p1.z + (p2.z - p0.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (3 * p1.z - p0.z - 3 * p2.z + p3.z) * t3),
    );
  }

  /** Writes one base/tip vertex pair; pair `n` owns vertices `2n` (base) and `2n + 1` (tip). */
  private writePair(pair: number, base: THREE.Vector3, tip: THREE.Vector3, age: number): void {
    const pos = this.positionArray;
    const uvs = this.uvArray;
    const v = pair * 2;
    pos[v * 3] = base.x;
    pos[v * 3 + 1] = base.y;
    pos[v * 3 + 2] = base.z;
    pos[(v + 1) * 3] = tip.x;
    pos[(v + 1) * 3 + 1] = tip.y;
    pos[(v + 1) * 3 + 2] = tip.z;
    uvs[v * 2] = age;
    uvs[v * 2 + 1] = 0;
    uvs[(v + 1) * 2] = age;
    uvs[(v + 1) * 2 + 1] = 1;
  }

  /** Two triangles joining pair `a` to the older pair `b`; returns the new index count. */
  private writeQuad(indices: number, a: number, b: number): number {
    const i = this.indexArray;
    const A = a * 2;
    const B = b * 2;
    i[indices] = A;
    i[indices + 1] = A + 1;
    i[indices + 2] = B;
    i[indices + 3] = A + 1;
    i[indices + 4] = B + 1;
    i[indices + 5] = B;
    return indices + 6;
  }
}