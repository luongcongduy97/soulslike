// src/character/AnimatedActor.ts
import {
  CapsuleGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Vector3,
} from 'three/webgpu';
import type { AssetSource } from '@/assets/AssetSource';
import { loadModel } from '@/assets/ModelLoader';
import type { LoadedModel, MaterialRemap, ModelSpec } from '@/assets/ModelLoader';
import { AnimationRig } from '@/character/AnimationRig';
import type { AnimationConfig, AnimationListener } from '@/character/AnimationRig';

export interface AnimatedActorOptions<S extends string> {
  readonly assets: AssetSource;
  readonly spec: ModelSpec;
  readonly animation: AnimationConfig<S>;
  /** Builds the existing placeholder mesh. Used when the `.glb` is missing or fails to load. */
  readonly fallback?: () => Object3D;
  /** Swap `.glb` materials, e.g. for `createEnemyMaterial` on bosses. */
  readonly remapMaterial?: MaterialRemap;
  /** +1 if the controller faces +Z (default), -1 if it faces -Z. Only affects the procedural pose. */
  readonly forward?: 1 | -1;
  /** See `LoadModelOptions.ownsSource`. */
  readonly ownsSource?: boolean;
  readonly onEvent?: AnimationListener<S>;
}

const scratch = new Vector3();

function createCapsuleFallback(spec: ModelSpec): Object3D {
  const radius = spec.targetHeight * 0.2;
  const mesh = new Mesh(
    new CapsuleGeometry(radius, Math.max(spec.targetHeight - radius * 2, 0.01), 4, 12),
    new MeshStandardMaterial({ color: 0x777777, roughness: 0.8 }),
  );
  mesh.position.y = spec.pivot === 'feet' ? spec.targetHeight / 2 : 0;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'fallback-capsule';
  return mesh;
}

function buildAnchors(
  spec: ModelSpec,
  pivot: Object3D,
  model: LoadedModel | null,
): Map<string, Object3D> {
  const anchors = new Map<string, Object3D>();
  pivot.updateWorldMatrix(true, true);

  for (const [name, anchorSpec] of Object.entries(spec.anchors)) {
    const anchor = new Object3D();
    anchor.name = `anchor:${name}`;
    const bone = model ? model.findBone(anchorSpec.bones) : null;

    if (bone) {
      bone.add(anchor);
      bone.updateWorldMatrix(true, false);
      bone.getWorldScale(scratch);

      // Glb skeletons are often scaled (0.01 rigs etc.). Compensate so offsets
      // are in metres and anything parented to the anchor keeps its size.
      const sx = scratch.x || 1;
      const sy = scratch.y || 1;
      const sz = scratch.z || 1;
      const [ox, oy, oz] = anchorSpec.offset ?? [0, 0, 0];
      const [rx, ry, rz] = anchorSpec.rotation ?? [0, 0, 0];
      anchor.scale.set(1 / sx, 1 / sy, 1 / sz);
      anchor.position.set(ox / sx, oy / sy, oz / sz);
      anchor.rotation.set(rx, ry, rz);
    } else {
      const [fx, fy, fz] = anchorSpec.fallback;
      pivot.add(anchor);
      anchor.position.set(fx, fy, fz);
    }
    anchors.set(name, anchor);
  }
  return anchors;
}

/**
 * One visible, animated character: a `.glb` model when available, otherwise
 * the placeholder mesh, both under the same pivot so the rig can animate
 * either. `root` is what the controller positions / rotates.
 */
export class AnimatedActor<S extends string> {
  readonly root: Group;
  readonly pivot: Group;
  readonly rig: AnimationRig<S>;
  readonly model: LoadedModel | null;
  private readonly anchors: Map<string, Object3D>;

  private constructor(
    root: Group,
    pivot: Group,
    rig: AnimationRig<S>,
    model: LoadedModel | null,
    anchors: Map<string, Object3D>,
  ) {
    this.root = root;
    this.pivot = pivot;
    this.rig = rig;
    this.model = model;
    this.anchors = anchors;
  }

  /** True when a `.glb` was loaded; false when running on the fallback mesh. */
  get usingModel(): boolean {
    return this.model !== null;
  }

  /** Builds an actor from the `.glb`, or from `fallback` / a capsule when the model is unavailable. */
  static async create<S extends string>(options: AnimatedActorOptions<S>): Promise<AnimatedActor<S>> {
    const model = await AnimatedActor.load(options);
    return AnimatedActor.assemble(options, model);
  }

  /** Like `create`, but resolves to `null` when the `.glb` is unavailable (the caller keeps its own placeholder). */
  static async tryCreate<S extends string>(options: AnimatedActorOptions<S>): Promise<AnimatedActor<S> | null> {
    const model = await AnimatedActor.load(options);
    return model ? AnimatedActor.assemble(options, model) : null;
  }

  private static load<S extends string>(options: AnimatedActorOptions<S>): Promise<LoadedModel | null> {
    return loadModel({
      assets: options.assets,
      spec: options.spec,
      remapMaterial: options.remapMaterial,
      ownsSource: options.ownsSource,
    });
  }

  private static assemble<S extends string>(
    options: AnimatedActorOptions<S>,
    model: LoadedModel | null,
  ): AnimatedActor<S> {
    const { spec } = options;

    const root = new Group();
    root.name = 'actor';
    const pivot = new Group();
    pivot.name = 'actor-pivot';
    root.add(pivot);

    if (model) pivot.add(model.root);
    else pivot.add(options.fallback ? options.fallback() : createCapsuleFallback(spec));

    const anchors = buildAnchors(spec, pivot, model);

    const rig = new AnimationRig<S>({
      config: options.animation,
      clips: model?.clips ?? [],
      mixerRoot: model?.root ?? null,
      pivot,
      height: spec.targetHeight,
      forward: options.forward ?? 1,
    });
    if (options.onEvent) rig.addListener(options.onEvent);

    return new AnimatedActor<S>(root, pivot, rig, model, anchors);
  }

  /** Attachment point declared in the model spec (weapon grip, trail ends, head...). */
  anchor(name: string): Object3D {
    const anchor = this.anchors.get(name);
    if (!anchor) throw new Error(`[AnimatedActor] no anchor "${name}" in the model spec`);
    return anchor;
  }

  hasAnchor(name: string): boolean {
    return this.anchors.has(name);
  }

  /** Call once per rendered frame, before anything that samples anchors (WeaponTrail). */
  update(dt: number): void {
    this.rig.update(dt);
  }

  dispose(): void {
    this.rig.dispose();
    this.model?.dispose();
    this.root.removeFromParent();
  }
}