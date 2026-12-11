// src/rendering/shaders/GraceAuraShaders.ts
import * as THREE from 'three/webgpu';
import { length, oneMinus, saturate, sin, smoothstep, time, uniform, uv } from 'three/tsl';

export interface GraceAuraMaterialOptions {
  color?: THREE.ColorRepresentation;
}

export interface GraceAuraHandle {
  /** Flat ground glow with slow ripples; use on a plane lying on the floor (UVs 0..1). */
  readonly haloMaterial: THREE.MeshBasicNodeMaterial;
  /** Faint vertical light shaft; use on an open-ended cylinder (v = 0 at the bottom). */
  readonly shaftMaterial: THREE.MeshBasicNodeMaterial;
  /** Brightness of both materials (1 = default). */
  setIntensity(value: number): void;
  dispose(): void;
}

const TAU = Math.PI * 2;

const makeMaterial = (): THREE.MeshBasicNodeMaterial =>
  new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });

export const createGraceAuraMaterials = (options: GraceAuraMaterialOptions = {}): GraceAuraHandle => {
  const uColor = uniform(new THREE.Color(options.color ?? 0xffb04a));
  const uIntensity = uniform(1.0);
  const rgb = uColor.mul(uIntensity);

  // Ground halo: soft radial glow, slow outward ripples and a thin marker ring.
  const p = uv().sub(0.5).mul(2.0);
  const r = length(p);
  const glow = oneMinus(smoothstep(0.0, 1.0, r)).pow(2.2);
  const ripple = sin(r.mul(16.0).sub(time.mul(1.8))).mul(0.5).add(0.5);
  const ring = smoothstep(0.5, 0.58, r).mul(oneMinus(smoothstep(0.58, 0.68, r)));
  const haloMaterial = makeMaterial();
  haloMaterial.colorNode = rgb;
  haloMaterial.opacityNode = saturate(glow.mul(0.7).add(ripple.mul(glow).mul(glow).mul(0.35)).add(ring.mul(0.25)));

  // Light shaft: bright at the base, fading upward, with slowly drifting vertical streaks.
  // The streak frequency is a whole number of turns (7 * TAU) so the cylinder seam is invisible.
  const coord = uv();
  const h = coord.y;
  const streak = sin(coord.x.mul(7 * TAU).add(h.mul(2.5)).sub(time.mul(0.45))).mul(0.5).add(0.5);
  const fade = oneMinus(h).pow(1.7).mul(smoothstep(0.0, 0.06, h));
  const shaftMaterial = makeMaterial();
  shaftMaterial.colorNode = rgb;
  shaftMaterial.opacityNode = fade.mul(streak.mul(0.6).add(0.4)).mul(0.22);

  return {
    haloMaterial,
    shaftMaterial,
    setIntensity: (value: number) => {
      uIntensity.value = value;
    },
    dispose: () => {
      haloMaterial.dispose();
      shaftMaterial.dispose();
    },
  };
};