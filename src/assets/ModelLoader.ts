// src/assets/ModelLoader.ts
import { Box3, Group, Vector3 } from 'three/webgpu';
import type { AnimationClip, Bone, Material, Mesh, Object3D, SkinnedMesh, Texture } from 'three/webgpu';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { normalizeBoneName, probeAsset } from '@/assets/AssetSource';
import type { AssetSource } from '@/assets/AssetSource';
import { applyTextureSet, disposeTextureSet, loadTextureSet, matchesBinding } from '@/assets/TextureUtils';
import type { LoadedTextureSet, TextureBinding } from '@/assets/TextureUtils';

export type Vec3Tuple = readonly [number, number, number];

export interface AnchorSpec {
  /** Bone name aliases, first match wins (case / separator / `mixamorig` insensitive). */
  readonly bones: readonly string[];
  /** Offset in metres, expressed in the bone's orientation. */
  readonly offset?: Vec3Tuple;
  /** Euler XYZ rotation in radians. */
  readonly rotation?: Vec3Tuple;
  /** Position in actor space used when there is no model or the bone is missing. */
  readonly fallback: Vec3Tuple;
}

export interface ModelSpec {
  readonly url: string;
  /** The model is uniformly scaled so its bounding box is this tall (metres). */
  readonly targetHeight: number;
  /** Where the actor's origin sits: at the feet, or at the body's centre (Rapier capsule centre). */
  readonly pivot: 'feet' | 'center';
  /** Extra yaw (radians) so the model faces the controller's forward axis. */
  readonly yawOffset: number;
  readonly textures: readonly TextureBinding[];
  readonly anchors: Readonly<Record<string, AnchorSpec>>;
}

export interface MeshMaterialContext {
  readonly mesh: Mesh;
  /** The material that came with the `.glb`. */
  readonly source: Material;
  readonly slot: number;
  /** First matching KTX2 set for this mesh, if any were found on disk. */
  readonly textures: LoadedTextureSet | null;
  /** Model height expressed in this mesh's own vertex units (e.g. 170 for a 1.7 m character authored in cm). */
  readonly localHeight: number;
  /** Metres per vertex unit of this mesh after normalisation (0.01 for a cm-authored mesh). */
  readonly unitScale: number;
}

/**
 * Return a replacement material (e.g. from `createEnemyMaterial`) or `null` to
 * keep a private clone of the `.glb` material. Replacements are owned by the
 * caller and are not disposed by `LoadedModel.dispose()`.
 */
export type MaterialRemap = (context: MeshMaterialContext) => Material | null;

export interface LoadModelOptions {
  readonly assets: AssetSource;
  readonly spec: ModelSpec;
  readonly remapMaterial?: MaterialRemap;
  /**
   * True (default) when nothing else shares the loaded glTF's geometry,
   * materials and textures, so `dispose()` may release them. Pass false if
   * `AssetLoader` caches and re-serves the same GLTF.
   */
  readonly ownsSource?: boolean;
}

export interface LoadedModel {
  /** Scaled / offset / yawed container; also the `AnimationMixer` root. */
  readonly root: Group;
  readonly clips: readonly AnimationClip[];
  readonly meshes: readonly Mesh[];
  findBone(aliases: readonly string[]): Object3D | null;
  dispose(): void;
}

function collectTextures(material: Material, into: Set<Texture>): void {
  for (const value of Object.values(material)) {
    if (value && (value as Texture).isTexture === true) into.add(value as Texture);
  }
}

/**
 * Loads `spec.url`. Resolves to `null` (never rejects) when the file is
 * missing or fails to parse, so callers can keep their placeholder mesh.
 */
export async function loadModel(options: LoadModelOptions): Promise<LoadedModel | null> {
  const { assets, spec } = options;
  const ownsSource = options.ownsSource ?? true;

  if (!(await probeAsset(spec.url))) {
    console.info(`[assets] ${spec.url} not found - using fallback mesh`);
    return null;
  }

  let gltf: GLTF;
  try {
    gltf = await assets.loadGLTF(spec.url);
  } catch (error) {
    console.warn(`[assets] failed to load ${spec.url} - using fallback mesh`, error);
    return null;
  }

  const scene = cloneSkinned(gltf.scene);
  const root = new Group();
  root.name = `model:${spec.url}`;
  root.add(scene);

  const meshes: Mesh[] = [];
  scene.traverse((object) => {
    if ((object as Mesh).isMesh) meshes.push(object as Mesh);
  });

  const sets = await Promise.all(
    spec.textures.map(async (binding) => ({ binding, loaded: await loadTextureSet(assets, binding.set) })),
  );

  // Normalise size and placement from the bind-pose bounds.
  scene.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(scene);
  const height = bounds.max.y - bounds.min.y;
  const scale = height > 1e-6 ? spec.targetHeight / height : 1;
  root.scale.setScalar(scale);
  root.position.y = -bounds.min.y * scale - (spec.pivot === 'center' ? spec.targetHeight / 2 : 0);
  root.rotation.y = spec.yawOffset;

  root.updateMatrixWorld(true);
  const meshScale = new Vector3();

  const ownedMaterials: Material[] = [];
  const sourceMaterials = new Set<Material>();
  const sourceTextures = new Set<Texture>();

  for (const mesh of meshes) {
    // Armature / node scales (e.g. 0.01 on Mixamo exports) decide how big one vertex unit is in metres.
    mesh.getWorldScale(meshScale);
    const unitScale = Math.max(meshScale.y, 1e-6);
    const localHeight = spec.targetHeight / unitScale;

    const wasArray = Array.isArray(mesh.material);
    const originals: Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

    const replaced = originals.map((source, slot) => {
      sourceMaterials.add(source);
      collectTextures(source, sourceTextures);

      const match = sets.find(({ binding }) => matchesBinding(binding, mesh.name, source.name));
      const replacement = options.remapMaterial?.({ mesh, source, slot, textures: match?.loaded ?? null, localHeight, unitScale }) ?? null;
      if (replacement) return replacement;

      const material = source.clone();
      if (match) applyTextureSet(material, match.loaded);
      ownedMaterials.push(material);
      return material;
    });

    mesh.material = wasArray ? replaced : (replaced[0] ?? originals[0] ?? mesh.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // Skinned bounds are computed from the bind pose and clip the animated mesh.
    if ((mesh as SkinnedMesh).isSkinnedMesh) mesh.frustumCulled = false;
  }

  const bones = new Map<string, Object3D>();
  scene.traverse((object) => {
    if ((object as Bone).isBone) bones.set(normalizeBoneName(object.name), object);
  });

  const findBone = (aliases: readonly string[]): Object3D | null => {
    const wanted = aliases.map(normalizeBoneName);
    for (const alias of wanted) {
      const hit = bones.get(alias);
      if (hit) return hit;
    }
    for (const alias of wanted) {
      for (const [key, bone] of bones) {
        if (key.endsWith(alias)) return bone;
      }
    }
    return null;
  };

  const dispose = (): void => {
    root.removeFromParent();
    for (const material of ownedMaterials) material.dispose();
    for (const { loaded } of sets) disposeTextureSet(loaded);

    scene.traverse((object) => {
      if ((object as SkinnedMesh).isSkinnedMesh) (object as SkinnedMesh).skeleton.dispose();
    });

    if (ownsSource) {
      for (const mesh of meshes) mesh.geometry.dispose();
      for (const material of sourceMaterials) material.dispose();
      for (const texture of sourceTextures) texture.dispose();
    }
  };

  return { root, clips: gltf.animations, meshes, findBone, dispose };
}