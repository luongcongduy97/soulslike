// src/audio/AudioTypes.ts

export const SFX_IDS = [
  'swordSwingLight',
  'swordSwingHeavy',
  'hitFlesh',
  'hitArmor',
  'parry',
  'stagger',
  'postureBreak',
  'riposte',
  'exhausted',
  'heartbeat',
  'deflect',
  'guardBlock',
  'dodgeRoll',
  'backstep',
  'footstep',
  'flaskDrink',
  'flaskEmpty',
  'bossTelegraph',
  'bossSlam',
  'bossRoar',
  'graceRest',
  'victory',
  'death',
  'uiClick',
] as const;

export type SfxId = (typeof SFX_IDS)[number];

export interface SfxOptions {
  /** Per-voice gain multiplier, 0..2 (default 1). */
  readonly volume?: number;
  /** Pitch multiplier applied to every frequency in the recipe (default 1). */
  readonly pitch?: number;
  /** Stereo pan, -1 (left) .. 1 (right). Omitted = centred. */
  readonly pan?: number;
}

export interface AudioState {
  readonly volume: number;
  readonly muted: boolean;
  readonly unlocked: boolean;
}

export type AudioListener = (state: AudioState) => void;

export interface SfxRuntime {
  readonly ctx: AudioContext;
  /** Per-voice input node; everything a recipe creates connects here. */
  readonly out: AudioNode;
  readonly whiteNoise: AudioBuffer;
  readonly brownNoise: AudioBuffer;
}

export interface SfxRecipe {
  /** Seconds until the last scheduled node has finished. */
  readonly duration: number;
  /** Minimum milliseconds between two plays of this id. */
  readonly cooldownMs: number;
  /** Random pitch variation, +/- fraction (0.05 = +/-5%). */
  readonly pitchJitter: number;
  play(rt: SfxRuntime, t: number, pitch: number): void;
}