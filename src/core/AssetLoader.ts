import * as THREE from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';

export interface AssetLoaderOptions {
  transcoderPath?: string;
  workerLimit?: number;
}

export class AssetLoader {
  readonly manager: THREE.LoadingManager;

  private readonly ktx2Loader: KTX2Loader;
  private readonly gltfLoader: GLTFLoader;

  private constructor(manager: THREE.LoadingManager, ktx2Loader: KTX2Loader) {
    this.manager = manager;
    this.ktx2Loader = ktx2Loader;
    this.gltfLoader = new GLTFLoader(manager).setKTX2Loader(ktx2Loader);
  }

  static async create(renderer: THREE.WebGPURenderer, options: AssetLoaderOptions = {}): Promise<AssetLoader> {
    await renderer.init();

    const manager = new THREE.LoadingManager();
    const ktx2Loader = new KTX2Loader(manager)
      .setTranscoderPath(options.transcoderPath ?? '/basis/')
      .setWorkerLimit(options.workerLimit ?? 4)
      .detectSupport(renderer);

    return new AssetLoader(manager, ktx2Loader);
  }

  async loadGLTF(url: string): Promise<GLTF> {
    const gltf = await this.gltfLoader.loadAsync(url);
    gltf.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });
    return gltf;
  }

  loadKTX2(url: string): Promise<THREE.CompressedTexture> {
    return this.ktx2Loader.loadAsync(url);
  }

  dispose(): void {
    this.ktx2Loader.dispose();
  }
}