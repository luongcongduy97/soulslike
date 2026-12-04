import * as THREE from 'three/webgpu';

export interface EngineOptions {
  container?: HTMLElement;
  maxPixelRatio?: number;
  maxDeltaTime?: number;
}

export type UpdateCallback = (dt: number) => void;

export class Engine {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  update: UpdateCallback = () => {};

  private readonly container: HTMLElement;
  private readonly maxPixelRatio: number;
  private readonly maxDeltaTime: number;
  private frameId = 0;
  private lastTime = 0;
  private running = false;

  private constructor(renderer: THREE.WebGPURenderer, options: Required<EngineOptions>) {
    this.renderer = renderer;
    this.container = options.container;
    this.maxPixelRatio = options.maxPixelRatio;
    this.maxDeltaTime = options.maxDeltaTime;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 500);

    this.container.appendChild(renderer.domElement);
    window.addEventListener('resize', this.onResize);
    this.onResize();
  }

  static async create(options: EngineOptions = {}): Promise<Engine> {
    const resolved: Required<EngineOptions> = {
      container: options.container ?? document.body,
      maxPixelRatio: options.maxPixelRatio ?? 2,
      maxDeltaTime: options.maxDeltaTime ?? 0.05,
    };

    const renderer = new THREE.WebGPURenderer({ antialias: true });
    await renderer.init();

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    return new Engine(renderer, resolved);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.frameId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frameId);
  }

  dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.onResize);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.frameId = requestAnimationFrame(this.tick);

    const dt = Math.min((now - this.lastTime) / 1000, this.maxDeltaTime);
    this.lastTime = now;

    this.update(dt);
    this.renderer.render(this.scene, this.camera);
  };

  private readonly onResize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.maxPixelRatio));
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  };
}
