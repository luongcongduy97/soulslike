// src/rendering/SparkSystem.ts
import * as THREE from 'three/webgpu';

export interface SparkBurstOptions {
  count?: number;
  /** Initial speed range in m/s. */
  speed?: readonly [min: number, max: number];
  /** How far sparks scatter from `direction` (0 = straight along it). */
  spread?: number;
  /** Lifetime range in seconds. */
  life?: readonly [min: number, max: number];
  thickness?: number;
  color?: THREE.ColorRepresentation;
  /** Some sparks are mixed toward this hot color. */
  hotColor?: THREE.ColorRepresentation;
  intensity?: number;
  /** Multiplier on world gravity. */
  gravity?: number;
}

export interface AmbientEmitterOptions {
  radius?: number;
  /** Embers spawned per second. */
  rate?: number;
  color?: THREE.ColorRepresentation;
  intensity?: number;
  size?: number;
  life?: readonly [min: number, max: number];
  /** Upward speed range in m/s. */
  rise?: readonly [min: number, max: number];
}

export interface AmbientEmitter {
  readonly position: THREE.Vector3;
  remove(): void;
}

type ParticleKind = 'spark' | 'ember';

interface Particle {
  active: boolean;
  kind: ParticleKind;
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly color: THREE.Color;
  age: number;
  life: number;
  thickness: number;
  intensity: number;
  gravity: number;
  phase: number;
}

interface EmitterState {
  readonly position: THREE.Vector3;
  readonly options: Required<AmbientEmitterOptions>;
  accumulator: number;
  removed: boolean;
}

const GRAVITY = 9.8;
const SPARK_DRAG = 1.6;
const UNIT_Z = new THREE.Vector3(0, 0, 1);
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const BLACK = new THREE.Color(0, 0, 0);

const range = (r: readonly [number, number]): number => r[0] + Math.random() * (r[1] - r[0]);

/**
 * Pooled InstancedMesh particles: velocity-stretched sparks for hits and slow rising embers for ambience.
 * One draw call, additive, CPU-simulated.
 */
export class SparkSystem {
  readonly mesh: THREE.InstancedMesh;

  private readonly scene: THREE.Object3D;
  private readonly geometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly material: THREE.MeshBasicNodeMaterial;
  private readonly particles: Particle[];
  private readonly emitters = new Set<EmitterState>();
  private readonly capacity: number;
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpRandom = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly hotColor = new THREE.Color();
  private cursor = 0;

  constructor(scene: THREE.Object3D, capacity = 384) {
    this.scene = scene;
    this.capacity = capacity;
    this.material = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });

    this.particles = Array.from({ length: capacity }, () => ({
      active: false,
      kind: 'spark' as ParticleKind,
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      color: new THREE.Color(),
      age: 0,
      life: 1,
      thickness: 0.02,
      intensity: 1,
      gravity: 1,
      phase: 0,
    }));

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, ZERO_MATRIX);
      this.mesh.setColorAt(i, BLACK);
    }
    this.mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);
  }

  /** Short spark spray from a hit; `direction` is the general travel direction (need not be normalised). */
  burst(origin: THREE.Vector3Like, direction: THREE.Vector3, options: SparkBurstOptions = {}): void {
    const count = options.count ?? 18;
    const speed = options.speed ?? [3, 8];
    const spread = options.spread ?? 0.9;
    const life = options.life ?? [0.22, 0.5];
    const thickness = options.thickness ?? 0.022;
    const intensity = options.intensity ?? 3;
    const gravity = options.gravity ?? 1;
    const base = new THREE.Color(options.color ?? 0xffb347);
    this.hotColor.set(options.hotColor ?? 0xfff3d0);

    for (let i = 0; i < count; i++) {
      const p = this.acquire();
      this.randomUnit(this.tmpRandom);
      this.tmpDir.copy(direction).addScaledVector(this.tmpRandom, spread);
      if (this.tmpDir.lengthSq() < 1e-6) this.tmpDir.set(0, 1, 0);
      this.tmpDir.normalize();

      p.kind = 'spark';
      p.position.set(origin.x, origin.y, origin.z).addScaledVector(this.tmpRandom, 0.05);
      p.velocity.copy(this.tmpDir).multiplyScalar(range(speed));
      p.color.copy(base).lerp(this.hotColor, Math.random() * 0.7);
      p.age = 0;
      p.life = range(life);
      p.thickness = thickness * (0.6 + Math.random() * 0.8);
      p.intensity = intensity;
      p.gravity = gravity;
      p.phase = 0;
    }
  }

  /** Continuous rising embers around `position` (e.g. a Site of Grace). Call `remove()` to stop. */
  addAmbientEmitter(position: THREE.Vector3Like, options: AmbientEmitterOptions = {}): AmbientEmitter {
    const state: EmitterState = {
      position: new THREE.Vector3(position.x, position.y, position.z),
      options: {
        radius: options.radius ?? 0.5,
        rate: options.rate ?? 14,
        color: options.color ?? 0xffa21f,
        intensity: options.intensity ?? 1.6,
        size: options.size ?? 0.03,
        life: options.life ?? [2.5, 4.5],
        rise: options.rise ?? [0.3, 0.8],
      },
      accumulator: 0,
      removed: false,
    };
    this.emitters.add(state);
    return {
      position: state.position,
      remove: () => {
        state.removed = true;
        this.emitters.delete(state);
      },
    };
  }

  update(dt: number): void {
    for (const emitter of this.emitters) this.runEmitter(emitter, dt);

    let touched = false;
    for (let i = 0; i < this.capacity; i++) {
      const p = this.particles[i];
      if (!p || !p.active) continue;
      touched = true;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.mesh.setMatrixAt(i, ZERO_MATRIX);
        this.mesh.setColorAt(i, BLACK);
        continue;
      }

      const u = p.age / p.life;
      let fade: number;
      if (p.kind === 'spark') {
        p.velocity.y -= GRAVITY * p.gravity * dt;
        p.velocity.multiplyScalar(Math.exp(-SPARK_DRAG * dt));
        p.position.addScaledVector(p.velocity, dt);
        if (p.position.y < 0.02) {
          p.position.y = 0.02;
          p.velocity.y *= -0.35;
          p.velocity.x *= 0.6;
          p.velocity.z *= 0.6;
        }
        fade = Math.pow(1 - u, 1.5);

        const speed = p.velocity.length();
        if (speed > 1e-3) this.quaternion.setFromUnitVectors(UNIT_Z, this.tmpDir.copy(p.velocity).divideScalar(speed));
        else this.quaternion.identity();
        const length = THREE.MathUtils.clamp(speed * 0.035, p.thickness, 0.45) * (0.4 + 0.6 * fade);
        this.scale.set(p.thickness * fade, p.thickness * fade, length);
      } else {
        p.position.addScaledVector(p.velocity, dt);
        p.position.x += Math.cos(p.age * 1.7 + p.phase) * 0.12 * dt;
        p.position.z += Math.sin(p.age * 1.3 + p.phase) * 0.12 * dt;
        fade = Math.min(u * 6, 1) * (1 - u);
        this.quaternion.identity();
        this.scale.setScalar(p.thickness * (0.5 + 0.5 * fade));
      }

      this.matrix.compose(p.position, this.quaternion, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
      this.tmpColor.copy(p.color).multiplyScalar(p.intensity * fade);
      this.mesh.setColorAt(i, this.tmpColor);
    }

    if (touched) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Removes live particles (rest / respawn). Ambient embers, such as the Site of Grace's, are kept unless
   * `includeAmbient` is true; emitters themselves are never touched.
   */
  clear(includeAmbient = false): void {
    for (let i = 0; i < this.capacity; i++) {
      const p = this.particles[i];
      if (!p || !p.active) continue;
      if (!includeAmbient && p.kind === 'ember') continue;
      p.active = false;
      this.mesh.setMatrixAt(i, ZERO_MATRIX);
      this.mesh.setColorAt(i, BLACK);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.emitters.clear();
    this.mesh.removeFromParent();
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }

  private acquire(): Particle {
    const p = this.particles[this.cursor];
    if (!p) throw new Error('SparkSystem particle pool is empty');
    this.cursor = (this.cursor + 1) % this.capacity;
    p.active = true;
    return p;
  }

  private randomUnit(out: THREE.Vector3): THREE.Vector3 {
    out.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
    if (out.lengthSq() < 1e-6) out.set(0, 1, 0);
    return out.normalize();
  }

  private runEmitter(emitter: EmitterState, dt: number): void {
    const o = emitter.options;
    emitter.accumulator += o.rate * dt;
    while (emitter.accumulator >= 1) {
      emitter.accumulator -= 1;
      const p = this.acquire();
      const angle = Math.random() * Math.PI * 2;
      const radius = Math.sqrt(Math.random()) * o.radius;
      p.kind = 'ember';
      p.position.set(
        emitter.position.x + Math.cos(angle) * radius,
        emitter.position.y + Math.random() * 0.15,
        emitter.position.z + Math.sin(angle) * radius,
      );
      p.velocity.set((Math.random() - 0.5) * 0.15, range(o.rise), (Math.random() - 0.5) * 0.15);
      p.color.set(o.color);
      p.age = 0;
      p.life = range(o.life);
      p.thickness = o.size * (0.6 + Math.random() * 0.8);
      p.intensity = o.intensity;
      p.gravity = 0;
      p.phase = Math.random() * Math.PI * 2;
    }
  }
}