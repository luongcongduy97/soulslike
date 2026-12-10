// src/assets/AssetSource.ts
import type { Texture } from 'three/webgpu';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

/**
 * The slice of `AssetLoader` that the Phase 7 modules rely on. `AssetLoader`
 * (an instance, or the class itself when the methods are static) satisfies it
 * structurally, so nothing here imports `core/AssetLoader` directly.
 */
export interface AssetSource {
  loadGLTF(url: string): Promise<GLTF>;
  loadKTX2(url: string): Promise<Texture>;
}

const probes = new Map<string, Promise<boolean>>();

/**
 * True when `url` serves a real file. Vite (and most SPA hosts) answer a
 * missing path with `index.html` and status 200, so the content type is
 * checked as well. Results are cached per URL.
 */
export function probeAsset(url: string): Promise<boolean> {
  const cached = probes.get(url);
  if (cached) return cached;

  const probe = fetch(url, { method: 'HEAD' })
    .then((response) => {
      // Hosts that reject HEAD: let the real loader decide.
      if (response.status === 405 || response.status === 501) return true;
      const type = response.headers.get('content-type') ?? '';
      return response.ok && !type.includes('text/html');
    })
    .catch(() => false);

  probes.set(url, probe);
  return probe;
}

/** Lower-case, alphanumeric-only key used for clip / bone alias matching. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Like `normalizeName`, but also strips the Mixamo `mixamorig` prefix. */
export function normalizeBoneName(name: string): string {
  return normalizeName(name).replace(/^mixamorig/, '');
}