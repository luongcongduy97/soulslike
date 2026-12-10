// src/character/AnimationRig.ts
import { AnimationMixer, LoopOnce, LoopRepeat } from 'three/webgpu';
import type { AnimationAction, AnimationClip, Object3D } from 'three/webgpu';
import { normalizeName } from '@/assets/AssetSource';
import { ProceduralPose } from '@/character/ProceduralPose';
import type { ProceduralKind } from '@/character/ProceduralPose';

export type { ProceduralKind };

/** Normalised (0..1) span of a state's timeline, e.g. the frames a hitbox is live. */
export interface WindowSpec {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** Only evaluated for this variant (combo index). Omit for all variants. */
  readonly variant?: number;
}

export interface MarkerSpec {
  readonly name: string;
  readonly at: number;
  readonly variant?: number;
}

export interface StateSpec<S extends string> {
  /**
   * One alias list per variant (e.g. combo step). Aliases are tried in order:
   * exact (case / separator insensitive) first, then substring. A variant with
   * no matching clip reuses the first variant that has one.
   */
  readonly clips: readonly (readonly string[])[];
  readonly loop: boolean;
  /** Default crossfade into this state, seconds. */
  readonly fade: number;
  /** Base playback speed multiplier. */
  readonly speed?: number;
  /** State whose clip is borrowed when this one has none. */
  readonly fallbackTo?: S;
  /** Pose used when no clip is available at all. */
  readonly procedural: ProceduralKind;
  /** Authored length (seconds) of the procedural version. */
  readonly fallbackDuration: number;
  readonly windows?: readonly WindowSpec[];
  readonly markers?: readonly MarkerSpec[];
}

export interface AnimationConfig<S extends string> {
  readonly initial: S;
  readonly states: Readonly<Record<S, StateSpec<S>>>;
  /** Bones whose horizontal translation is locked so clips cannot drift the actor. */
  readonly rootMotionBones?: readonly string[];
}

export interface PlayOptions {
  /** Crossfade seconds; defaults to the state's `fade`. */
  readonly fade?: number;
  /** Multiplier on the state's base speed. Ignored when `duration` is set. */
  readonly speed?: number;
  /** Fit the whole clip into this many seconds (match CombatController timings). */
  readonly duration?: number;
  /** Combo / variant index (wraps around the available clips). */
  readonly variant?: number;
  /** Restart even if this state and variant are already playing. */
  readonly restart?: boolean;
  /** Start offset, normalised 0..1. */
  readonly startAt?: number;
  /** Replaces the state's configured windows for this play (e.g. the exact hit window of a combo step). */
  readonly windows?: readonly WindowSpec[];
}

export type AnimationEvent<S extends string> =
  | { readonly type: 'changed'; readonly from: S; readonly to: S }
  | { readonly type: 'window'; readonly state: S; readonly name: string; readonly active: boolean }
  | { readonly type: 'marker'; readonly state: S; readonly name: string }
  | { readonly type: 'finished'; readonly state: S };

export type AnimationListener<S extends string> = (event: AnimationEvent<S>) => void;

export interface AnimationRigOptions<S extends string> {
  readonly config: AnimationConfig<S>;
  readonly clips: readonly AnimationClip[];
  /** Object whose descendants the clips animate (null for meshes without a skeleton). */
  readonly mixerRoot: Object3D | null;
  /** Node the procedural pose drives. Owned by the rig. */
  readonly pivot: Object3D;
  readonly height: number;
  /** +1 when the actor faces +Z, -1 when it faces -Z. */
  readonly forward: 1 | -1;
  /** Refresh world matrices after animating so trails / anchors read this frame's pose. Default true. */
  readonly syncWorldMatrices?: boolean;
}

interface Playback {
  readonly actions: readonly AnimationAction[];
  /** True when the state has no clip of its own and runs the procedural pose. */
  readonly procedural: boolean;
}

const NO_PLAYBACK: Playback = { actions: [], procedural: true };

export function findClip(clips: readonly AnimationClip[], aliases: readonly string[]): AnimationClip | null {
  const table = clips.map((clip) => ({ clip, key: normalizeName(clip.name) }));
  const wanted = aliases.map(normalizeName).filter((alias) => alias.length > 0);

  for (const alias of wanted) {
    const hit = table.find((entry) => entry.key === alias);
    if (hit) return hit.clip;
  }
  for (const alias of wanted) {
    const hit = table.find((entry) => entry.key.includes(alias));
    if (hit) return hit.clip;
  }
  return null;
}

/** Clone of `clip` with horizontal translation of the root bones pinned to frame 0. */
function stripRootMotion(clip: AnimationClip, bones: readonly string[]): AnimationClip {
  const wanted = bones.map(normalizeName);
  const copy = clip.clone();

  for (const track of copy.tracks) {
    const dot = track.name.lastIndexOf('.');
    if (dot < 0 || track.name.slice(dot + 1) !== 'position') continue;

    const node = normalizeName(track.name.slice(0, dot));
    if (!wanted.some((bone) => node === bone || node.endsWith(bone))) continue;

    const values = track.values;
    const x0 = values[0] ?? 0;
    const z0 = values[2] ?? 0;
    for (let i = 0; i + 2 < values.length; i += 3) {
      values[i] = x0;
      values[i + 2] = z0;
    }
  }
  return copy;
}

/**
 * State-driven animation for one actor (player or boss): crossfades between
 * clips, scales playback speed, reports timeline windows / markers, and falls
 * back to a procedural pose when a clip is missing. Gameplay timing stays in
 * `CombatController` / `ArenaBoss`; the rig's windows exist to sync visuals
 * (trails, sparks, telegraphs) to the pose that is actually on screen.
 */
export class AnimationRig<S extends string> {
  readonly mixer: AnimationMixer | null;
  /** Global time scale for this rig (set to 0 during hit-stop). */
  timeScale = 1;

  private readonly states: Readonly<Record<S, StateSpec<S>>>;
  private readonly initial: S;
  private readonly pivot: Object3D;
  private readonly syncWorld: boolean;
  private readonly pose: ProceduralPose;
  private readonly playback = new Map<S, Playback>();
  private readonly listeners = new Set<AnimationListener<S>>();
  private readonly activeWindows = new Set<string>();

  private current: S;
  private variant = 0;
  private currentAction: AnimationAction | null = null;
  private procedural = true;
  private baseRate = 1;
  private speedMultiplier = 1;
  private stateSeconds = 0;
  private previousProgress = -1;
  private finished = false;
  private entryCount = 0;
  private windowOverride: readonly WindowSpec[] | null = null;

  constructor(options: AnimationRigOptions<S>) {
    const { config } = options;
    this.states = config.states;
    this.initial = config.initial;
    this.current = config.initial;
    this.pivot = options.pivot;
    this.syncWorld = options.syncWorldMatrices ?? true;
    this.pose = new ProceduralPose(options.pivot, options.height, options.forward);

    const rootBones = config.rootMotionBones ?? [];
    const clips =
      rootBones.length > 0 ? options.clips.map((clip) => stripRootMotion(clip, rootBones)) : [...options.clips];

    this.mixer = options.mixerRoot && clips.length > 0 ? new AnimationMixer(options.mixerRoot) : null;

    for (const state of Object.keys(config.states) as S[]) {
      this.playback.set(state, this.resolvePlayback(state, clips));
    }

    this.enter(config.initial, {}, null);
  }

  get state(): S {
    return this.current;
  }

  get currentVariant(): number {
    return this.variant;
  }

  /** Progress through the current state, 0..1. */
  get normalizedTime(): number {
    return this.progress();
  }

  /** True when at least one state is driven by real clips. */
  get hasClips(): boolean {
    for (const playback of this.playback.values()) {
      if (!playback.procedural) return true;
    }
    return false;
  }

  /** True when `state` plays a real clip (its own or a borrowed fallback). */
  hasClip(state: S): boolean {
    return this.playback.get(state)?.procedural === false;
  }

  isWindowActive(name: string): boolean {
    return this.activeWindows.has(name);
  }

  addListener(listener: AnimationListener<S>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Crossfades into `state`. No-op if that state and variant are already playing. */
  fadeTo(state: S, options: PlayOptions = {}): void {
    const variant = options.variant ?? 0;
    if (state === this.current && variant === this.variant && !options.restart) return;
    this.enter(state, options, this.current);
  }

  /** Alias of `fadeTo`. */
  crossFadeTo(state: S, options: PlayOptions = {}): void {
    this.fadeTo(state, options);
  }

  /** Live speed multiplier for the current state (e.g. sync run cycle to ground speed). Reset on state change. */
  setSpeed(multiplier: number): void {
    this.speedMultiplier = Math.max(0, multiplier);
    this.applyRate();
  }

  update(dt: number): void {
    const step = dt * this.timeScale;
    this.mixer?.update(step);

    const spec = this.states[this.current];
    if (this.procedural) this.stateSeconds += step * this.baseRate * this.speedMultiplier;

    const progress = this.progress();
    this.evaluateEvents(progress);
    this.pose.update(step, this.procedural ? spec.procedural : 'none', progress, this.stateSeconds);

    if (this.syncWorld) this.pivot.updateWorldMatrix(true, true);
  }

  dispose(): void {
    this.listeners.clear();
    this.activeWindows.clear();
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.mixer.getRoot());
    }
    this.pose.reset();
  }

  // ---------------------------------------------------------------------

  private resolvePlayback(state: S, clips: readonly AnimationClip[]): Playback {
    const own = this.collectActions(state, clips, new Set<S>());
    if (own.length > 0) return { actions: own, procedural: false };

    // No clip anywhere in the fallback chain: keep the initial (idle) clip
    // running underneath and let the procedural pose supply the motion.
    const hold = state === this.initial ? [] : this.collectActions(this.initial, clips, new Set<S>());
    return { actions: hold, procedural: true };
  }

  private collectActions(state: S, clips: readonly AnimationClip[], visited: Set<S>): AnimationAction[] {
    if (!this.mixer || visited.has(state)) return [];
    visited.add(state);

    const spec = this.states[state];
    const mixer = this.mixer;
    const groups = spec.clips.map((aliases) => {
      const clip = findClip(clips, aliases);
      return clip ? mixer.clipAction(clip) : null;
    });
    // Variant indices stay aligned with the alias groups; a missing variant reuses the first clip that exists.
    const first = groups.find((action): action is AnimationAction => action !== null);
    if (first) return groups.map((action) => action ?? first);

    return spec.fallbackTo ? this.collectActions(spec.fallbackTo, clips, visited) : [];
  }

  private enter(state: S, options: PlayOptions, from: S | null): void {
    const spec = this.states[state];
    const playback = this.playback.get(state) ?? NO_PLAYBACK;
    const variant = options.variant ?? 0;
    const startAt = options.startAt ?? 0;
    const fade = options.fade ?? spec.fade;
    const previous = this.currentAction;
    const next =
      playback.actions.length > 0 ? (playback.actions[variant % playback.actions.length] ?? null) : null;

    const pending: AnimationEvent<S>[] = [];
    if (from !== null) {
      for (const name of this.activeWindows) pending.push({ type: 'window', state: from, name, active: false });
    }
    this.activeWindows.clear();

    this.entryCount += 1;
    this.current = state;
    this.variant = variant;
    this.procedural = playback.procedural;
    this.finished = false;
    this.previousProgress = -1;
    this.speedMultiplier = 1;
    this.windowOverride = options.windows ?? null;

    const authored =
      !playback.procedural && next ? next.getClip().duration : spec.fallbackDuration;
    const length = authored > 0 ? authored : 1;
    this.baseRate =
      options.duration !== undefined && options.duration > 0
        ? length / options.duration
        : (spec.speed ?? 1) * (options.speed ?? 1);
    this.stateSeconds = startAt * length;

    if (next === null) {
      previous?.fadeOut(fade);
      this.currentAction = null;
    } else if (playback.procedural && next === previous) {
      // The held idle clip is already running; leave it alone.
    } else {
      // A held idle clip (procedural state) always loops underneath the pose.
      const clipLoops = playback.procedural || spec.loop;
      next.reset();
      next.setLoop(clipLoops ? LoopRepeat : LoopOnce, clipLoops ? Infinity : 1);
      next.clampWhenFinished = !clipLoops;
      next.time = playback.procedural ? 0 : startAt * length;
      next.setEffectiveWeight(1);
      next.setEffectiveTimeScale(playback.procedural ? 1 : this.baseRate);
      next.play();

      if (previous && previous !== next) {
        if (fade > 0) previous.crossFadeTo(next, fade, false);
        else previous.stop();
      }
      this.currentAction = next;
    }

    this.applyRate();

    if (from !== null) pending.push({ type: 'changed', from, to: state });
    for (const event of pending) this.emit(event);
  }

  private applyRate(): void {
    if (this.currentAction && !this.procedural) {
      this.currentAction.setEffectiveTimeScale(this.baseRate * this.speedMultiplier);
    }
  }

  private progress(): number {
    const spec = this.states[this.current];

    if (this.procedural || !this.currentAction) {
      const length = spec.fallbackDuration > 0 ? spec.fallbackDuration : 1;
      return spec.loop ? (this.stateSeconds % length) / length : Math.min(this.stateSeconds / length, 1);
    }

    const duration = this.currentAction.getClip().duration;
    return duration > 0 ? Math.min(this.currentAction.time / duration, 1) : 1;
  }

  private evaluateEvents(progress: number): void {
    const state = this.current;
    const spec = this.states[state];
    const token = this.entryCount;
    const previous = this.previousProgress;
    const looped = spec.loop && previous > progress;

    for (const window of this.windowOverride ?? spec.windows ?? []) {
      if (window.variant !== undefined && window.variant !== this.variant) continue;

      const inside = progress >= window.start && progress < window.end;
      const active = this.activeWindows.has(window.name);
      const skipped = !looped && !inside && !active && previous < window.start && progress >= window.end;

      if (inside && !active) {
        this.activeWindows.add(window.name);
        this.emit({ type: 'window', state, name: window.name, active: true });
      } else if (!inside && active) {
        this.activeWindows.delete(window.name);
        this.emit({ type: 'window', state, name: window.name, active: false });
      } else if (skipped) {
        // Whole window fell inside one long frame: still report it.
        this.emit({ type: 'window', state, name: window.name, active: true });
        if (token === this.entryCount) this.emit({ type: 'window', state, name: window.name, active: false });
      }
      if (token !== this.entryCount) return; // a listener changed state
    }

    for (const marker of spec.markers ?? []) {
      if (marker.variant !== undefined && marker.variant !== this.variant) continue;
      const crossed = looped
        ? marker.at > previous || marker.at <= progress
        : marker.at > previous && marker.at <= progress;
      if (!crossed) continue;
      this.emit({ type: 'marker', state, name: marker.name });
      if (token !== this.entryCount) return;
    }

    this.previousProgress = progress;

    if (!spec.loop && progress >= 1 && !this.finished) {
      this.finished = true;
      this.emit({ type: 'finished', state });
    }
  }

  private emit(event: AnimationEvent<S>): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}