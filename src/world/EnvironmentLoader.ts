// src/world/EnvironmentLoader.ts
import { Group } from 'three/webgpu';
import type { Material, Mesh, Object3D, Texture } from 'three/webgpu';
import { probeAsset } from '@/assets/AssetSource';
import type { AssetSource } from '@/assets/AssetSource';
import type { Vec3Tuple } from '@/assets/ModelLoader';
import { applyTextureSet, disposeTextureSet, loadTextureSet, matchesBinding } from '@/assets/TextureUtils';
import type { TextureBinding } from '@/assets/TextureUtils';

export interface EnvironmentSpec {
  readonly url: string;
  readonly scale: number;
  readonly position: Vec3Tuple;
  /**
   * 'all'   - every mesh becomes a static trimesh collider.
   * 'proxy' - only meshes whose name starts with `colliderPrefix` do; they are
   *           hidden. Falls back to 'all' (with a warning) if none exist.
   */
  readonly colliders: 'all' | 'proxy';
  readonly colliderPrefix: string;
  /** Meshes whose name starts with this are visual only. */
  readonly noColliderPrefix: string;
  readonly textures: readonly TextureBinding[];
}

export interface LoadedEnvironment {
  readonly root: Group;
  readonly meshes: readonly Mesh[];
  readonly colliderMeshes: readonly Mesh[];
  dispose(): void;
}

/**
 * Loads a static level `.glb` into `parent`. `registerCollider` is called once
 * per collider mesh after world matrices are up to date - pass a function that
 * forwards to your existing `createTrimeshFromMesh` / `PhysicsWorld` call.
 * Resolves to `null` when the file is absent so the caller keeps its test arena.
 */
export async function loadEnvironment(
  assets: AssetSource,
  parent: Object3D,
  spec: EnvironmentSpec,
  registerCollider: (mesh: Mesh) => void,
): Promise<LoadedEnvironment | null> {
  if (!(await probeAsset(spec.url))) {
    console.info(`[assets] ${spec.url} not found - keeping placeholder environment`);
    return null;
  }

  let scene: Object3D;
  try {
    scene = (await assets.loadGLTF(spec.url)).scene;
  } catch (error) {
    console.warn(`[assets] failed to load ${spec.url} - keeping placeholder environment`, error);
    return null;
  }

  const sets = await Promise.all(
    spec.textures.map(async (binding) => ({ binding, loaded: await loadTextureSet(assets, binding.set) })),
  );

  const meshes: Mesh[] = [];
  scene.traverse((object) => {
    if ((object as Mesh).isMesh) meshes.push(object as Mesh);
  });

  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  for (const mesh of meshes) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const list: Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of list) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value && (value as Texture).isTexture === true) textures.add(value as Texture);
      }
      for (const { binding, loaded } of sets) {
        if (matchesBinding(binding, mesh.name, material.name)) applyTextureSet(material, loaded);
      }
    }
  }

  const root = new Group();
  root.name = `environment:${spec.url}`;
  root.scale.setScalar(spec.scale);
  root.position.set(spec.position[0], spec.position[1], spec.position[2]);
  root.add(scene);
  parent.add(root);
  root.updateMatrixWorld(true);

  const skip = spec.noColliderPrefix.toLowerCase();
  const prefix = spec.colliderPrefix.toLowerCase();
  const candidates = meshes.filter((mesh) => skip === '' || !mesh.name.toLowerCase().startsWith(skip));

  let colliderMeshes = candidates;
  if (spec.colliders === 'proxy') {
    const proxies = candidates.filter((mesh) => mesh.name.toLowerCase().startsWith(prefix));
    if (proxies.length > 0) {
      for (const proxy of proxies) proxy.visible = false;
      colliderMeshes = proxies;
    } else {
      console.warn(`[assets] ${spec.url}: no meshes prefixed "${spec.colliderPrefix}" - using every mesh as collider`);
    }
  }

  for (const mesh of colliderMeshes) registerCollider(mesh);

  return {
    root,
    meshes,
    colliderMeshes,
    dispose: () => {
      root.removeFromParent();
      for (const mesh of meshes) mesh.geometry.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
      for (const { loaded } of sets) disposeTextureSet(loaded);
    },
  };
}