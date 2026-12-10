// src/assets/TextureUtils.ts
import { NoColorSpace, RepeatWrapping, SRGBColorSpace } from 'three/webgpu';
import type { Material, MeshStandardMaterial, Texture } from 'three/webgpu';
import { probeAsset } from '@/assets/AssetSource';
import type { AssetSource } from '@/assets/AssetSource';

/**
 * A PBR texture set authored as `.ktx2` files.
 *  - `map` / `emissiveMap` are colour data  -> sRGB
 *  - `normalMap` / `orm` are linear data    -> NoColorSpace
 *  - `orm` is glTF-packed: R = occlusion, G = roughness, B = metalness
 */
export interface TextureSetSpec {
  readonly map?: string;
  readonly normalMap?: string;
  readonly orm?: string;
  readonly emissiveMap?: string;
  readonly repeat?: readonly [number, number];
  readonly anisotropy?: number;
  readonly normalScale?: number;
}

export interface TextureBinding {
  /** Substring matched against mesh and material names. `null` matches everything. */
  readonly match: string | null;
  readonly set: TextureSetSpec;
}

export interface LoadedTextureSet {
  readonly map: Texture | null;
  readonly normalMap: Texture | null;
  readonly orm: Texture | null;
  readonly emissiveMap: Texture | null;
  readonly normalScale: number;
  /** Every texture this set owns (what `disposeTextureSet` releases). */
  readonly textures: readonly Texture[];
}

export function isStandardMaterial(material: Material): material is MeshStandardMaterial {
  return (material as MeshStandardMaterial).isMeshStandardMaterial === true;
}

/** Wrap mode, colour space, tiling and anisotropy for a freshly loaded texture. */
export function configureTexture(
  texture: Texture,
  srgb: boolean,
  repeat?: readonly [number, number],
  anisotropy = 8,
): Texture {
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  if (repeat) texture.repeat.set(repeat[0], repeat[1]);
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

async function loadSlot(
  assets: AssetSource,
  url: string | undefined,
  srgb: boolean,
  spec: TextureSetSpec,
): Promise<Texture | null> {
  if (!url || !(await probeAsset(url))) return null;
  try {
    const texture = await assets.loadKTX2(url);
    return configureTexture(texture, srgb, spec.repeat, spec.anisotropy);
  } catch (error) {
    console.warn(`[assets] KTX2 load failed, skipping ${url}`, error);
    return null;
  }
}

/** Loads every slot that exists; missing or broken files are skipped silently. */
export async function loadTextureSet(assets: AssetSource, spec: TextureSetSpec): Promise<LoadedTextureSet> {
  const [map, normalMap, orm, emissiveMap] = await Promise.all([
    loadSlot(assets, spec.map, true, spec),
    loadSlot(assets, spec.normalMap, false, spec),
    loadSlot(assets, spec.orm, false, spec),
    loadSlot(assets, spec.emissiveMap, true, spec),
  ]);

  const textures: Texture[] = [];
  for (const texture of [map, normalMap, orm, emissiveMap]) {
    if (texture) textures.push(texture);
  }

  return { map, normalMap, orm, emissiveMap, normalScale: spec.normalScale ?? 1, textures };
}

/** Assigns the loaded slots to a standard material. Other material types are left alone. */
export function applyTextureSet(material: Material, set: LoadedTextureSet): void {
  if (!isStandardMaterial(material) || set.textures.length === 0) return;

  if (set.map) material.map = set.map;
  if (set.normalMap) {
    material.normalMap = set.normalMap;
    material.normalScale.setScalar(set.normalScale);
  }
  if (set.orm) {
    material.aoMap = set.orm;
    material.roughnessMap = set.orm;
    material.metalnessMap = set.orm;
    // The packed map carries the real values; the scalars must not darken them.
    material.roughness = 1;
    material.metalness = 1;
  }
  if (set.emissiveMap) {
    material.emissiveMap = set.emissiveMap;
    material.emissive.setScalar(1);
  }
  material.needsUpdate = true;
}

export function disposeTextureSet(set: LoadedTextureSet): void {
  for (const texture of set.textures) texture.dispose();
}

export function matchesBinding(binding: TextureBinding, ...names: readonly string[]): boolean {
  if (binding.match === null) return true;
  const wanted = binding.match.toLowerCase();
  return names.some((name) => name.toLowerCase().includes(wanted));
}