// src/world/ArenaAtmosphere.ts
import * as THREE from 'three/webgpu';
import { cos, float, fract, instanceIndex, length, mix, mod, oneMinus, positionLocal, sin, smoothstep, time, uniform, vec2, vec3 } from 'three/tsl';

export interface ArenaAtmosphereOptions {
  /** Particle capacity (default 720). `setDensity` can lower the live count below it. */
  count?: number;
}

/** Size of the box (metres) that follows the player; particles wrap inside it and fade out toward its edge. */
const BOX_X = 34;
const BOX_Y = 9;
const BOX_Z = 34;
const DEFAULT_COUNT = 720;
const TAU = Math.PI * 2;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * Ambient ash and ember motes. Every particle's position, size, colour and twinkle is computed in the TSL position
 * node from its instance index, so there is no per-particle CPU work: the CPU only advances three uniforms (the
 * player-following box centre, and two accumulated drift offsets that keep motion continuous when speeds change).
 *
 * `heat` (0..1) is the warm-up: 0 is cold grey ash drifting down, 1 is orange embers rising and swirling faster.
 * Each particle has its own ignition threshold, so the colour change spreads through the cloud instead of snapping.
 */
export class ArenaAtmosphere {
  readonly mesh: THREE.InstancedMesh;

  private readonly scene: THREE.Object3D;
  private readonly geometry = new THREE.OctahedronGeometry(1, 0);
  private readonly material: THREE.MeshBasicNodeMaterial;
  private readonly capacity: number;
  private readonly uCenter = uniform(new THREE.Vector3());
  private readonly uRise = uniform(0);
  private readonly uDrift = uniform(0);
  private readonly uWarmth = uniform(0);
  private readonly uIntensity = uniform(1);
  private warmth = 0;
  private rise = 0;
  private drift = 0;

  constructor(scene: THREE.Object3D, options: ArenaAtmosphereOptions = {}) {
    this.scene = scene;
    this.capacity = Math.max(1, Math.floor(options.count ?? DEFAULT_COUNT));

    const idx = float(instanceIndex);
    const rnd = (k: number) => fract(sin(idx.mul(12.9898).add(k * 78.233)).mul(43758.5453));
    const sx = rnd(1);
    const sy = rnd(2);
    const sz = rnd(3);
    const speed = rnd(4).mul(0.8).add(0.6);
    const sizeSeed = rnd(5);
    const emberSeed = rnd(6);
    const phase = rnd(7).mul(TAU);

    const c = this.uCenter;
    const rawX = sx.mul(BOX_X).add(this.uDrift.mul(speed)).add(sin(time.mul(0.45).add(phase)).mul(0.7));
    const rawZ = sz.mul(BOX_Z).sub(this.uDrift.mul(speed).mul(0.4)).add(cos(time.mul(0.37).add(phase)).mul(0.7));
    const rawY = sy.mul(BOX_Y).add(this.uRise.mul(speed));
    // x / z are relative to the box centre, wrapped into [-half, half); y wraps from the floor up.
    const x = mod(rawX.sub(c.x).add(BOX_X / 2), BOX_X).sub(BOX_X / 2);
    const z = mod(rawZ.sub(c.z).add(BOX_Z / 2), BOX_Z).sub(BOX_Z / 2);
    const y = mod(rawY, BOX_Y);

    const radial = length(vec2(x, z)).div(BOX_X / 2);
    const fade = oneMinus(smoothstep(0.55, 1.0, radial))
      .mul(smoothstep(0.0, 0.8, y))
      .mul(oneMinus(smoothstep(BOX_Y - 1.5, BOX_Y, y)));
    const hot = smoothstep(0.0, 0.12, this.uWarmth.sub(emberSeed));
    const twinkle = sin(time.mul(sizeSeed.mul(3.0).add(1.5)).add(phase)).mul(0.3).add(0.7);
    const size = sizeSeed.mul(0.01).add(0.006).mul(hot.mul(0.35).add(1.0));

    const ash = vec3(0.55, 0.6, 0.7);
    const ember = vec3(1.0, 0.42, 0.12);
    const brightness = mix(float(0.55), float(2.2), hot);

    this.material = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.material.positionNode = vec3(x.add(c.x), y, z.add(c.z)).add(positionLocal.mul(size));
    this.material.colorNode = mix(ash, ember, hot).mul(brightness).mul(this.uIntensity);
    this.material.opacityNode = fade.mul(twinkle).mul(mix(float(0.45), float(0.9), hot));

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    // The position node places every particle itself; identity matrices keep the instance transform out of the way.
    const identity = new THREE.Matrix4();
    for (let i = 0; i < this.capacity; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  /** 0 = cold ash, 1 = fully heated. Current warm-up level, for debugging / other systems. */
  get heat(): number {
    return this.warmth;
  }

  /** Once per frame. `focus` is the player's position; `heat` is the target warm-up (0..1). */
  update(dt: number, focus: THREE.Vector3Like, heat: number): void {
    this.warmth = clamp01(this.warmth + (clamp01(heat) - this.warmth) * (1 - Math.exp(-1.4 * dt)));
    if (Math.abs(heat - this.warmth) < 0.002) this.warmth = clamp01(heat);

    // Cold ash sinks slowly; as it heats the motes turn around and rise, and the sideways drift quickens.
    this.rise += dt * (-0.12 + 0.55 * this.warmth);
    this.drift += dt * (0.25 + 0.5 * this.warmth);

    this.uCenter.value.set(focus.x, 0, focus.z);
    this.uRise.value = this.rise;
    this.uDrift.value = this.drift;
    this.uWarmth.value = this.warmth;
  }

  /** Live particle share, 0.1..1 (hook for the quality presets). */
  setDensity(density: number): void {
    this.mesh.count = Math.max(1, Math.round(this.capacity * Math.min(1, Math.max(0.1, density))));
  }

  /** Back to cold ash immediately (rest / respawn / boss reset). */
  reset(): void {
    this.warmth = 0;
    this.uWarmth.value = 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}