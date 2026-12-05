import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';

export interface PhysicsWorldOptions {
  gravity?: THREE.Vector3Like;
  fixedStep?: number;
  maxSubSteps?: number;
}

export interface StaticBody {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
}

export interface StaticBox extends StaticBody {
  mesh: THREE.Mesh;
}

export class PhysicsWorld {
  readonly world: RAPIER.World;

  private readonly scene: THREE.Object3D;
  private readonly fixedStep: number;
  private readonly maxSubSteps: number;
  private readonly boxMaterial = new THREE.MeshStandardMaterial({ color: 0x4a4540, roughness: 0.9 });
  private readonly boxMeshes: THREE.Mesh[] = [];
  private accumulator = 0;

  private constructor(world: RAPIER.World, scene: THREE.Object3D, fixedStep: number, maxSubSteps: number) {
    this.world = world;
    this.scene = scene;
    this.fixedStep = fixedStep;
    this.maxSubSteps = maxSubSteps;
    this.world.timestep = fixedStep;
  }

  static async create(scene: THREE.Object3D, options: PhysicsWorldOptions = {}): Promise<PhysicsWorld> {
    await RAPIER.init();
    const world = new RAPIER.World(options.gravity ?? { x: 0, y: -20, z: 0 });
    return new PhysicsWorld(world, scene, options.fixedStep ?? 1 / 60, options.maxSubSteps ?? 5);
  }

  get alpha(): number {
    return this.accumulator / this.fixedStep;
  }

  step(dt: number, onFixedStep?: (fixedDt: number) => void): void {
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= this.fixedStep && steps < this.maxSubSteps) {
      onFixedStep?.(this.fixedStep);
      this.world.step();
      this.accumulator -= this.fixedStep;
      steps++;
    }
    if (steps === this.maxSubSteps) this.accumulator %= this.fixedStep;
  }

  createGroundCollider(width: number, depth: number): StaticBody {
    const thickness = 0.5;
    const desc = RAPIER.ColliderDesc.cuboid(width / 2, thickness, depth / 2);
    return this.addStatic(desc, new THREE.Vector3(0, -thickness, 0), new THREE.Quaternion());
  }

  createStaticBox(size: THREE.Vector3, position: THREE.Vector3, rotation: THREE.Euler = new THREE.Euler()): StaticBox {
    const quaternion = new THREE.Quaternion().setFromEuler(rotation);
    const desc = RAPIER.ColliderDesc.cuboid(size.x / 2, size.y / 2, size.z / 2);
    const handle = this.addStatic(desc, position, quaternion);

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), this.boxMaterial);
    mesh.position.copy(position);
    mesh.quaternion.copy(quaternion);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.boxMeshes.push(mesh);

    return { ...handle, mesh };
  }

  createTrimeshFromMesh(mesh: THREE.Mesh, flags?: RAPIER.TriMeshFlags): StaticBody {
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position');
    if (!position) throw new Error('createTrimeshFromMesh: geometry has no position attribute');

    mesh.updateWorldMatrix(true, false);
    const vertex = new THREE.Vector3();
    const vertices = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).toArray(vertices, i * 3);
    }

    const indices = geometry.index
      ? new Uint32Array(geometry.index.array)
      : Uint32Array.from({ length: position.count }, (_, i) => i);

    const desc = RAPIER.ColliderDesc.trimesh(vertices, indices, flags);
    return this.addStatic(desc, new THREE.Vector3(), new THREE.Quaternion());
  }

  hasLineOfSight(from: THREE.Vector3Like, to: THREE.Vector3Like): boolean {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-4) return true;
    const ray = new RAPIER.Ray(from, { x: dx / length, y: dy / length, z: dz / length });
    return this.world.castRay(ray, length, true, RAPIER.QueryFilterFlags.ONLY_FIXED) === null;
  }

  dispose(): void {
    for (const mesh of this.boxMeshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.boxMeshes.length = 0;
    this.boxMaterial.dispose();
    this.world.free();
  }

  private addStatic(desc: RAPIER.ColliderDesc, position: THREE.Vector3, quaternion: THREE.Quaternion): StaticBody {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(position.x, position.y, position.z).setRotation(quaternion),
    );
    const collider = this.world.createCollider(desc, body);
    return { body, collider };
  }
}