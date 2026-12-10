// src/rendering/shaders/ImpactShaders.ts
import * as THREE from 'three/webgpu';
import { abs, length, oneMinus, saturate, smoothstep, uv } from 'three/tsl';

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