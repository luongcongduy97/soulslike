// src/camera/LockOnSystem.ts
import * as THREE from 'three/webgpu';

export interface LockTarget {
  id: string;
  object: THREE.Object3D;
  lockOffset?: THREE.Vector3;
  isLockable?: boolean;
  /** Body radius in metres; the 3D lock-on ring is sized from it. */
  hurtRadius?: number;
}

export interface LockOnIndicator {
  visible: boolean;
  x: number;
  y: number;
  ndcX: number;
  ndcY: number;
}

export type LineOfSightTest = (from: THREE.Vector3, to: THREE.Vector3) => boolean;

export interface LockOnOptions {
  maxDistance?: number;
  acquireNdcRadius?: number;
  switchNdcRadius?: number;
  breakDistanceFactor?: number;
  lineOfSightGrace?: number;
}

interface Candidate {
  target: LockTarget;
  ndcX: number;
  ndcY: number;
  radius: number;
  distance: number;
}

const ZERO = new THREE.Vector3();

export class LockOnSystem {
  readonly indicator: LockOnIndicator = { visible: false, x: 0.5, y: 0.5, ndcX: 0, ndcY: 0 };

  private readonly targets = new Map<string, LockTarget>();
  private readonly maxDistance: number;
  private readonly acquireNdcRadius: number;
  private readonly switchNdcRadius: number;
  private readonly breakDistanceFactor: number;
  private readonly lineOfSightGrace: number;

  private readonly originOffset = new THREE.Vector3();
  private readonly from = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly ndc = new THREE.Vector3();
  private originObject: THREE.Object3D | null = null;
  private active: LockTarget | null = null;
  private lineOfSightLostFor = 0;

  constructor(options: LockOnOptions = {}) {
    this.maxDistance = options.maxDistance ?? 25;
    this.acquireNdcRadius = options.acquireNdcRadius ?? 0.6;
    this.switchNdcRadius = options.switchNdcRadius ?? 1;
    this.breakDistanceFactor = options.breakDistanceFactor ?? 1.3;
    this.lineOfSightGrace = options.lineOfSightGrace ?? 1.5;
  }

  get activeTarget(): LockTarget | null {
    return this.active;
  }

  setOrigin(object: THREE.Object3D | null, offset?: THREE.Vector3): void {
    this.originObject = object;
    this.originOffset.copy(offset ?? ZERO);
  }

  register(target: LockTarget): void {
    this.targets.set(target.id, target);
  }

  unregister(id: string): void {
    this.targets.delete(id);
    if (this.active?.id === id) this.clear();
  }

  getTargetPoint(out: THREE.Vector3): THREE.Vector3 | null {
    if (!this.active) return null;
    return this.worldPoint(this.active, out);
  }

  findBestTarget(
    camera: THREE.PerspectiveCamera,
    maxDistance = this.maxDistance,
    maxNdcRadius = this.acquireNdcRadius,
    hasLineOfSight?: LineOfSightTest,
  ): LockTarget | null {
    this.prepare(camera);
    let best: Candidate | null = null;
    for (const candidate of this.gather(camera, maxDistance, maxNdcRadius, null, hasLineOfSight)) {
      if (!best || candidate.radius < best.radius || (candidate.radius === best.radius && candidate.distance < best.distance)) {
        best = candidate;
      }
    }
    return best?.target ?? null;
  }

  toggleLockOn(
    camera: THREE.PerspectiveCamera,
    maxDistance?: number,
    maxNdcRadius?: number,
    hasLineOfSight?: LineOfSightTest,
  ): LockTarget | null {
    if (this.active) {
      this.clear();
      return null;
    }
    const best = this.findBestTarget(camera, maxDistance, maxNdcRadius, hasLineOfSight);
    if (best) this.setActive(best);
    return this.active;
  }

  cycleTarget(
    direction: -1 | 1,
    camera: THREE.PerspectiveCamera,
    maxDistance = this.maxDistance,
    maxNdcRadius = this.switchNdcRadius,
    hasLineOfSight?: LineOfSightTest,
  ): LockTarget | null {
    if (!this.active) return this.toggleLockOn(camera, maxDistance, undefined, hasLineOfSight);

    this.prepare(camera);
    const current = this.measure(this.active, camera);
    const originX = current?.ndcX ?? 0;
    const originY = current?.ndcY ?? 0;

    let best: Candidate | null = null;
    let bestScore = Infinity;
    for (const candidate of this.gather(camera, maxDistance, maxNdcRadius, this.active, hasLineOfSight)) {
      const side = (candidate.ndcX - originX) * direction;
      if (side <= 1e-3) continue;
      const score = side + Math.abs(candidate.ndcY - originY) * 0.5;
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    if (best) this.setActive(best.target);
    return this.active;
  }

  clear(): void {
    this.active = null;
    this.lineOfSightLostFor = 0;
    this.indicator.visible = false;
  }

  update(camera: THREE.PerspectiveCamera, dt: number, hasLineOfSight?: LineOfSightTest): void {
    const active = this.active;
    if (!active) {
      this.indicator.visible = false;
      return;
    }
    if (this.targets.get(active.id) !== active || active.isLockable === false) {
      this.clear();
      return;
    }

    this.prepare(camera);
    const measured = this.measure(active, camera);
    if (!measured || measured.distance > this.maxDistance * this.breakDistanceFactor) {
      this.clear();
      return;
    }

    if (hasLineOfSight) {
      this.lineOfSightLostFor = hasLineOfSight(this.from, this.point) ? 0 : this.lineOfSightLostFor + dt;
      if (this.lineOfSightLostFor > this.lineOfSightGrace) {
        this.clear();
        return;
      }
    }

    const { indicator } = this;
    indicator.ndcX = measured.ndcX;
    indicator.ndcY = measured.ndcY;
    indicator.x = (measured.ndcX + 1) / 2;
    indicator.y = (1 - measured.ndcY) / 2;
    indicator.visible = Math.abs(measured.ndcX) <= 1 && Math.abs(measured.ndcY) <= 1;
  }

  private setActive(target: LockTarget): void {
    this.active = target;
    this.lineOfSightLostFor = 0;
  }

  private prepare(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    if (this.originObject) this.originObject.getWorldPosition(this.from).add(this.originOffset);
    else camera.getWorldPosition(this.from);
  }

  private worldPoint(target: LockTarget, out: THREE.Vector3): THREE.Vector3 {
    return target.object.localToWorld(out.copy(target.lockOffset ?? ZERO));
  }

  private measure(target: LockTarget, camera: THREE.PerspectiveCamera): Candidate | null {
    this.worldPoint(target, this.point);
    this.view.copy(this.point).applyMatrix4(camera.matrixWorldInverse);
    if (this.view.z >= 0) return null;
    this.ndc.copy(this.point).project(camera);
    return {
      target,
      ndcX: this.ndc.x,
      ndcY: this.ndc.y,
      radius: Math.hypot(this.ndc.x, this.ndc.y),
      distance: this.from.distanceTo(this.point),
    };
  }

  private gather(
    camera: THREE.PerspectiveCamera,
    maxDistance: number,
    maxNdcRadius: number,
    exclude: LockTarget | null,
    hasLineOfSight?: LineOfSightTest,
  ): Candidate[] {
    const candidates: Candidate[] = [];
    for (const target of this.targets.values()) {
      if (target === exclude || target.isLockable === false) continue;
      const candidate = this.measure(target, camera);
      if (!candidate || candidate.distance > maxDistance || candidate.radius > maxNdcRadius) continue;
      if (hasLineOfSight && !hasLineOfSight(this.from, this.point)) continue;
      candidates.push(candidate);
    }
    return candidates;
  }
}