// src/entities/bosses/BossSkin.ts
import type { Material } from 'three/webgpu';
import type { MaterialRemap } from '@/assets/ModelLoader';
import { isStandardMaterial } from '@/assets/TextureUtils';
import { createEnemyMaterial } from '@/rendering/shaders/SoulslikeShaders';
import type { EnemyMaterialHandle, EnemyMaterialOptions } from '@/rendering/shaders/SoulslikeShaders';

/**
 * Gives every material of the boss `.glb` the `createEnemyMaterial` treatment
 * (hit flash, rim light, telegraph glow, dissolve) while keeping the model's
 * own albedo / normal / ORM maps (or the `.ktx2` set bound in ModelSpecs).
 * One enemy material is created per source material, and all of them are
 * driven together through the `EnemyMaterialHandle`-style methods below.
 *
 * Pass `skin.remap` as `AnimatedActorOptions.remapMaterial`.
 */
export class BossSkin {
  private readonly handles = new Map<Material, EnemyMaterialHandle>();
  private readonly options: EnemyMaterialOptions;

  constructor(options: EnemyMaterialOptions = {}) {
    this.options = options;
  }

  readonly remap: MaterialRemap = (context) => {
    const existing = this.handles.get(context.source);
    if (existing) return existing.material;

    const standard = isStandardMaterial(context.source) ? context.source : null;
    const map = this.options.map ?? context.textures?.map ?? standard?.map ?? null;
    const normalMap = this.options.normalMap ?? context.textures?.normalMap ?? standard?.normalMap ?? null;
    const orm = this.options.orm ?? context.textures?.orm ?? null;
    const dissolve = this.options.dissolve ?? {};

    const handle = createEnemyMaterial({
      ...this.options,
      // Textured materials are tinted by the map only; untextured ones keep the glb's colour.
      color: this.options.color ?? (map ? 0xffffff : standard?.color ?? 0x7a3b2e),
      map,
      normalMap,
      orm,
      emissive: this.options.emissive ?? standard?.emissive,
      emissiveIntensity: this.options.emissiveIntensity ?? standard?.emissiveIntensity,
      roughness: this.options.roughness ?? standard?.roughness,
      metalness: this.options.metalness ?? standard?.metalness,
      // Dissolve noise and height gradient are sampled in model units, so rescale them to metres.
      dissolve: {
        ...dissolve,
        height: dissolve.height ?? context.localHeight,
        noiseScale: (dissolve.noiseScale ?? 2.4) * context.unitScale,
      },
    });
    this.handles.set(context.source, handle);
    return handle.material;
  };

  get isEmpty(): boolean {
    return this.handles.size === 0;
  }

  /** True once every material has fully dissolved. */
  get isDissolved(): boolean {
    if (this.handles.size === 0) return false;
    for (const handle of this.handles.values()) {
      if (handle.dissolveAmount < 1) return false;
    }
    return true;
  }

  trigger(strength = 1): void {
    for (const handle of this.handles.values()) handle.trigger(strength);
  }

  setTelegraph(strength: number): void {
    for (const handle of this.handles.values()) handle.setTelegraph(strength);
  }

  startDissolve(duration: number): void {
    for (const handle of this.handles.values()) handle.startDissolve(duration);
  }

  resetDissolve(): void {
    for (const handle of this.handles.values()) handle.resetDissolve();
  }

  update(dt: number): void {
    for (const handle of this.handles.values()) handle.update(dt);
  }

  dispose(): void {
    for (const handle of this.handles.values()) handle.dispose();
    this.handles.clear();
  }
}