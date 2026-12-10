// src/rendering/shaders/ImpactShaders.ts
import * as THREE from 'three/webgpu';
import { abs, length, mx_noise_float, oneMinus, saturate, smoothstep, uv, vec3 } from 'three/tsl';

/**
 * Additive "impact star": hot radial core, soft halo and a four-point cross of streaks.
 * Colour and brightness come from the InstancedMesh instance colour (see `ImpactFlash`), so one material serves
 * every flash; this node graph only shapes the alpha. Expects a unit plane with standard 0..1 UVs.
 */
export const createImpactFlashMaterial = (): THREE.MeshBasicNodeMaterial => {
  const p = uv().sub(0.5).mul(2.0);
  const r = length(p);
  const ax = abs(p.x);
  const ay = abs(p.y);

  const core = oneMinus(smoothstep(0.0, 0.5, r)).pow(2.0);
  const halo = oneMinus(smoothstep(0.0, 1.0, r)).pow(3.0).mul(0.4);
  const streakH = oneMinus(smoothstep(0.0, 0.1, ay)).mul(oneMinus(smoothstep(0.05, 1.0, ax)));
  const streakV = oneMinus(smoothstep(0.0, 0.1, ax)).mul(oneMinus(smoothstep(0.05, 1.0, ay)));
  const alpha = saturate(core.add(halo).add(streakH.mul(0.85)).add(streakV.mul(0.85)));

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    // Contact points sit on the target's surface; ignore depth so the flash is never half-buried in the mesh.
    depthTest: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  material.opacityNode = alpha;
  return material;
};

/**
 * Expanding ground shockwave: a sharp leading edge with a soft trailing gradient and a ragged, noisy rim.
 * Use on a unit plane lying flat (see `ShockwaveRing`); the ring radius is the plane's half-size, so the
 * wave grows by scaling the instance. Colour and brightness come from the instance colour.
 */
export const createShockwaveMaterial = (): THREE.MeshBasicNodeMaterial => {
  const p = uv().sub(0.5).mul(2.0);
  const r = length(p);

  const front = smoothstep(0.55, 0.93, r).mul(oneMinus(smoothstep(0.93, 1.0, r)));
  const ragged = mx_noise_float(vec3(p.x.mul(3.0), p.y.mul(3.0), 0.0)).mul(0.25).add(0.8);
  const alpha = saturate(front.mul(ragged));

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  material.opacityNode = alpha;
  return material;
};