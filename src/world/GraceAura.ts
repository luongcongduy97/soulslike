// src/world/GraceAura.ts
import * as THREE from 'three/webgpu';
import { createGraceAuraMaterials } from '@/rendering/shaders/GraceAuraShaders';
import type { GraceAuraHandle } from '@/rendering/shaders/GraceAuraShaders';
import type { ShockwaveRing } from '@/rendering/ShockwaveRing';
import type { AmbientEmitter, SparkSystem } from '@/rendering/SparkSystem';
import type { SiteOfGrace } from '@/world/SiteOfGrace';

export interface GraceAuraOptions {
  haloRadius?: number;
  shaftHeight?: number;
  shaftRadius?: number;
  color?: THREE.ColorRepresentation;
}

const UP = new THREE.Vector3(0, 1, 0);
/** Proximity glow eases in/out at this rate (1/s). */
const PROXIMITY_RATE = 4;
/** The rest flare fades over roughly 1 / this many seconds. */
const FLARE_DECAY = 0.9;

/**
 * Atmosphere around a `SiteOfGrace`: a rippling halo on the floor, a faint light shaft, slow golden motes,
 * a gentle brightening when the player is close enough to rest, and a flare (shockwave rings, rising motes, brighter
 * flame and light) when they do. It drives `grace.boost`, so the flame and light follow without extra wiring.
 */
export class GraceAura {
  private readonly grace: SiteOfGrace;
  private readonly sparks: SparkSystem;
  private readonly waves: ShockwaveRing;
  private readonly materials: GraceAuraHandle;
  private readonly halo: THREE.Mesh;
  private readonly shaft: THREE.Mesh;
  private readonly motes: AmbientEmitter;
  private readonly origin = new THREE.Vector3();
  private near = false;
  private proximity = 0;
  private flare = 0;

  constructor(scene: THREE.Object3D, grace: SiteOfGrace, sparks: SparkSystem, waves: ShockwaveRing, options: GraceAuraOptions = {}) {
    this.grace = grace;
    this.sparks = sparks;
    this.waves = waves;
    this.materials = createGraceAuraMaterials({ color: options.color });

    const p = grace.group.position;
    const haloRadius = options.haloRadius ?? 1.7;
    const haloGeometry = new THREE.PlaneGeometry(haloRadius * 2, haloRadius * 2);
    haloGeometry.rotateX(-Math.PI / 2);
    this.halo = new THREE.Mesh(haloGeometry, this.materials.haloMaterial);
    this.halo.position.set(p.x, p.y + 0.03, p.z);
    this.halo.renderOrder = 2;

    const shaftHeight = options.shaftHeight ?? 3;
    const shaftRadius = options.shaftRadius ?? 0.6;
    const shaftGeometry = new THREE.CylinderGeometry(shaftRadius * 0.7, shaftRadius, shaftHeight, 28, 1, true);
    this.shaft = new THREE.Mesh(shaftGeometry, this.materials.shaftMaterial);
    this.shaft.position.set(p.x, p.y + shaftHeight / 2, p.z);
    this.shaft.renderOrder = 3;

    scene.add(this.halo, this.shaft);

    // Large, slow motes on top of the grace's own small embers.
    this.motes = sparks.addAmbientEmitter(new THREE.Vector3(p.x, p.y + 0.1, p.z), {
      radius: 0.9,
      rate: 8,
      color: 0xffe3a0,
      intensity: 1.2,
      size: 0.022,
      life: [3, 6],
      rise: [0.15, 0.45],
    });
  }

  /** True while the player is close enough to rest. Call every frame (cheap). */
  setNear(near: boolean): void {
    this.near = near;
  }

  /** The player rested: flare the light and fling motes and rings outward. */
  rest(): void {
    this.flare = 1;
    const p = this.grace.group.position;
    this.origin.set(p.x, p.y, p.z);
    this.waves.spawn(this.origin, { radius: 3.6, life: 1.3, color: 0xffd27a, intensity: 2.2 });
    this.waves.spawn(this.origin, { radius: 1.8, life: 0.8, color: 0xffe9b0, intensity: 1.6 });
    this.origin.y += 0.3;
    this.sparks.burst(this.origin, UP, {
      count: 70,
      speed: [1.2, 4],
      spread: 0.8,
      life: [1, 2],
      thickness: 0.025,
      color: 0xffd27a,
      hotColor: 0xfff3d0,
      intensity: 2.6,
      gravity: -0.15,
    });
  }

  update(dt: number): void {
    this.proximity += ((this.near ? 1 : 0) - this.proximity) * (1 - Math.exp(-PROXIMITY_RATE * dt));
    this.flare = Math.max(0, this.flare - FLARE_DECAY * dt);
    const flare = this.flare * this.flare;

    this.grace.boost = (1 + 0.25 * this.proximity) * (1 + 1.4 * flare);
    this.materials.setIntensity((0.85 + 0.3 * this.proximity) * (1 + 1.5 * flare));
  }

  dispose(): void {
    this.motes.remove();
    this.grace.boost = 1;
    for (const mesh of [this.halo, this.shaft]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.materials.dispose();
  }
}