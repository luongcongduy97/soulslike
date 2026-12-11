// src/world/SiteOfGrace.ts
import * as THREE from 'three/webgpu';
import {
  createGraceFlameCards,
  createGraceFlameMaterial,
  disposeGraceFlameCards,
  type GraceFlameHandle,
  type GraceFlameOptions,
} from '@/rendering/shaders/SoulslikeShaders';

export interface SiteOfGraceOptions {
  lightColor?: THREE.ColorRepresentation;
  lightIntensity?: number;
  lightDistance?: number;
  flameWidth?: number;
  flameHeight?: number;
  flame?: GraceFlameOptions;
}

/** A golden flame on a stone plinth with a flickering warm point light. Decorative: no collider. */
export class SiteOfGrace {
  readonly group = new THREE.Group();
  readonly light: THREE.PointLight;
  readonly flame: GraceFlameHandle;
  /** Temporary brightness multiplier for the flame and light (rest flare, proximity glow). 1 = normal. */
  boost = 1;

  private readonly cards: THREE.Group;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly baseLightIntensity: number;
  private readonly baseFlameIntensity: number;
  private readonly phase = Math.random() * 100;
  private time = 0;

  constructor(scene: THREE.Object3D, position: THREE.Vector3, options: SiteOfGraceOptions = {}) {
    const stone = new THREE.MeshStandardMaterial({ color: 0x4a463f, roughness: 0.95 });
    this.materials.push(stone);

    const plinthGeometry = new THREE.CylinderGeometry(0.55, 0.7, 0.16, 24);
    this.geometries.push(plinthGeometry);
    const plinth = new THREE.Mesh(plinthGeometry, stone);
    plinth.position.y = 0.08;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    this.group.add(plinth);

    const shardGeometry = new THREE.BoxGeometry(0.16, 1, 0.12);
    this.geometries.push(shardGeometry);
    const shards = 5;
    for (let i = 0; i < shards; i++) {
      const angle = (i / shards) * Math.PI * 2 + 0.4;
      const height = 0.4 + ((i * 37) % 10) / 10 * 0.4;
      const shard = new THREE.Mesh(shardGeometry, stone);
      shard.scale.y = height;
      shard.position.set(Math.cos(angle) * 0.95, height / 2, Math.sin(angle) * 0.95);
      shard.rotation.set(((i * 13) % 7) * 0.025, -angle, ((i * 17) % 5) * 0.03 - 0.05);
      shard.castShadow = true;
      shard.receiveShadow = true;
      this.group.add(shard);
    }

    this.flame = createGraceFlameMaterial(options.flame);
    this.materials.push(this.flame.material);
    this.baseFlameIntensity = this.flame.uniforms.uIntensity.value;
    this.cards = createGraceFlameCards(this.flame.material, {
      width: options.flameWidth ?? 1.0,
      height: options.flameHeight ?? 1.9,
      cards: 3,
    });
    this.cards.position.y = 0.14;
    this.group.add(this.cards);

    this.baseLightIntensity = options.lightIntensity ?? 45;
    this.light = new THREE.PointLight(options.lightColor ?? 0xffb04a, this.baseLightIntensity, options.lightDistance ?? 14, 2);
    this.light.position.set(0, 1.0, 0);
    this.group.add(this.light);

    this.group.position.copy(position);
    scene.add(this.group);
  }

  update(dt: number): void {
    this.time += dt;
    const t = this.time + this.phase;
    const flicker = 0.82 + 0.1 * Math.sin(t * 11.3) + 0.06 * Math.sin(t * 23.7) + 0.04 * Math.sin(t * 5.1);
    this.light.intensity = this.baseLightIntensity * flicker * this.boost;
    this.light.position.x = Math.sin(t * 9) * 0.03;
    this.light.position.z = Math.cos(t * 7.7) * 0.03;
    this.flame.uniforms.uIntensity.value = this.baseFlameIntensity * (0.9 + (flicker - 0.82) * 0.8) * this.boost;
  }

  dispose(): void {
    disposeGraceFlameCards(this.cards);
    this.group.removeFromParent();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
  }
}