// src/character/ProceduralPose.ts
import type { Object3D } from 'three/webgpu';

/**
 * Pose archetypes for states that have no clip. Each state in an
 * `AnimationConfig` names one; `'none'` leaves the pivot at identity.
 */
export type ProceduralKind =
  | 'none'
  | 'idle'
  | 'walk'
  | 'run'
  | 'roll'
  | 'windup'
  | 'strike'
  | 'recoil'
  | 'collapse'
  | 'drink';

type OneShotKind = Exclude<ProceduralKind, 'none' | 'idle' | 'walk' | 'run'>;

/** y / z are fractions of actor height, angles are radians, sy is a scale delta. */
interface Pose {
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  roll: number;
  sy: number;
}

type Keys = readonly (readonly [number, number])[];

interface Channels {
  readonly y: Keys;
  readonly z: Keys;
  readonly pitch: Keys;
  readonly yaw: Keys;
  readonly roll: Keys;
  readonly sy: Keys;
}

const FLAT: Keys = [
  [0, 0],
  [1, 0],
];

const channels = (partial: Partial<Channels>): Channels => ({
  y: FLAT,
  z: FLAT,
  pitch: FLAT,
  yaw: FLAT,
  roll: FLAT,
  sy: FLAT,
  ...partial,
});

// Positive pitch / z lean toward the actor's forward direction.
const ONE_SHOT: Readonly<Record<OneShotKind, Channels>> = {
  roll: channels({
    pitch: [[0, 0], [1, Math.PI * 2]],
    y: [[0, 0], [0.5, -0.14], [1, 0]],
    sy: [[0, 0], [0.5, -0.2], [1, 0]],
  }),
  windup: channels({
    pitch: [[0, 0], [0.7, -0.3], [1, -0.3]],
    z: [[0, 0], [1, -0.05]],
    y: [[0, 0], [1, 0.03]],
    sy: [[0, 0], [1, 0.04]],
  }),
  strike: channels({
    pitch: [[0, 0], [0.3, -0.3], [0.45, 0.55], [0.7, 0.25], [1, 0]],
    z: [[0, 0], [0.3, -0.06], [0.45, 0.18], [0.7, 0.1], [1, 0]],
    yaw: [[0, 0], [0.3, 0.35], [0.45, -0.45], [1, 0]],
  }),
  recoil: channels({
    pitch: [[0, 0], [0.15, -0.45], [0.5, -0.2], [1, 0]],
    z: [[0, 0], [0.15, -0.12], [1, 0]],
    roll: [[0, 0], [0.15, 0.15], [0.5, -0.08], [1, 0]],
  }),
  collapse: channels({
    pitch: [[0, 0], [0.45, -0.7], [1, -1.45]],
    y: [[0, 0], [1, -0.3]],
    z: [[0, 0], [1, -0.2]],
  }),
  drink: channels({
    pitch: [[0, 0], [0.3, -0.12], [0.8, -0.12], [1, 0]],
    y: [[0, 0], [0.3, -0.04], [0.8, -0.04], [1, 0]],
  }),
};

const BLEND_SECONDS = 0.1;
const TWO_PI = Math.PI * 2;

const identity = (): Pose => ({ y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, sy: 0 });
const wrapAngle = (angle: number): number => angle - TWO_PI * Math.round(angle / TWO_PI);

/** Smoothstep-interpolated keyframe lookup over phase 0..1. */
function curve(keys: Keys, phase: number): number {
  const x = Math.min(Math.max(phase, 0), 1);
  let previousPhase = 0;
  let previousValue = 0;
  let first = true;

  for (const [keyPhase, keyValue] of keys) {
    if (first) {
      first = false;
      if (x <= keyPhase) return keyValue;
    } else if (x <= keyPhase) {
      const span = keyPhase - previousPhase;
      const t = span > 0 ? (x - previousPhase) / span : 1;
      return previousValue + (keyValue - previousValue) * (t * t * (3 - 2 * t));
    }
    previousPhase = keyPhase;
    previousValue = keyValue;
  }
  return previousValue;
}

function evaluate(kind: ProceduralKind, phase: number, seconds: number, out: Pose): void {
  out.y = 0;
  out.z = 0;
  out.pitch = 0;
  out.yaw = 0;
  out.roll = 0;
  out.sy = 0;

  switch (kind) {
    case 'none':
      return;
    case 'idle': {
      const breath = Math.sin(seconds * 1.8);
      out.y = breath * 0.006;
      out.pitch = breath * 0.012;
      return;
    }
    case 'walk': {
      const step = Math.sin(seconds * 7);
      out.y = Math.abs(step) * 0.02;
      out.pitch = 0.08;
      out.roll = step * 0.04;
      return;
    }
    case 'run': {
      const step = Math.sin(seconds * 10);
      out.y = Math.abs(step) * 0.03;
      out.pitch = 0.2;
      out.roll = step * 0.05;
      return;
    }
    default: {
      const c = ONE_SHOT[kind];
      out.y = curve(c.y, phase);
      out.z = curve(c.z, phase);
      out.pitch = curve(c.pitch, phase);
      out.yaw = curve(c.yaw, phase);
      out.roll = curve(c.roll, phase);
      out.sy = curve(c.sy, phase);
    }
  }
}

/**
 * Drives the transform of a dedicated pivot node with code-authored motion.
 * Used for any state whose clip is missing, and for placeholder meshes that
 * have no skeleton at all. Switching kinds cross-blends from the last pose.
 */
export class ProceduralPose {
  private readonly target: Object3D;
  private readonly height: number;
  private readonly forward: 1 | -1;

  private kind: ProceduralKind = 'none';
  private blend = 1;
  private readonly from: Pose = identity();
  private readonly current: Pose = identity();
  private readonly goal: Pose = identity();

  constructor(target: Object3D, height: number, forward: 1 | -1) {
    this.target = target;
    this.height = height;
    this.forward = forward;
  }

  /**
   * @param phase   0..1 progress through the state (one-shot kinds)
   * @param seconds seconds spent in the state, scaled by playback rate (looping kinds)
   */
  update(dt: number, kind: ProceduralKind, phase: number, seconds: number): void {
    if (kind !== this.kind) {
      this.kind = kind;
      this.blend = 0;
      this.from.y = this.current.y;
      this.from.z = this.current.z;
      this.from.pitch = wrapAngle(this.current.pitch);
      this.from.yaw = wrapAngle(this.current.yaw);
      this.from.roll = wrapAngle(this.current.roll);
      this.from.sy = this.current.sy;
    }

    this.blend = Math.min(1, this.blend + dt / BLEND_SECONDS);
    evaluate(kind, phase, seconds, this.goal);

    const w = this.blend * this.blend * (3 - 2 * this.blend);
    const { from, goal, current } = this;
    current.y = from.y + (goal.y - from.y) * w;
    current.z = from.z + (goal.z - from.z) * w;
    current.pitch = from.pitch + (goal.pitch - from.pitch) * w;
    current.yaw = from.yaw + (goal.yaw - from.yaw) * w;
    current.roll = from.roll + (goal.roll - from.roll) * w;
    current.sy = from.sy + (goal.sy - from.sy) * w;

    const scaleY = Math.max(1 + current.sy, 0.05);
    const scaleXZ = 1 / Math.sqrt(scaleY);
    this.target.position.set(0, current.y * this.height, current.z * this.height * this.forward);
    this.target.rotation.set(current.pitch * this.forward, current.yaw, current.roll);
    this.target.scale.set(scaleXZ, scaleY, scaleXZ);
  }

  reset(): void {
    this.kind = 'none';
    this.blend = 1;
    for (const pose of [this.from, this.current, this.goal]) Object.assign(pose, identity());
    this.target.position.set(0, 0, 0);
    this.target.rotation.set(0, 0, 0);
    this.target.scale.set(1, 1, 1);
  }
}