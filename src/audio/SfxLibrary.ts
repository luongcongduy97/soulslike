// src/audio/SfxLibrary.ts
import type { SfxId, SfxRecipe, SfxRuntime } from './AudioTypes';
import { noise, tone } from './SfxPrimitives';

type PlayFn = (rt: SfxRuntime, t: number, p: number) => void;

function def(duration: number, cooldownMs: number, pitchJitter: number, play: PlayFn): SfxRecipe {
  return { duration, cooldownMs, pitchJitter, play };
}

export const SFX_LIBRARY: Record<SfxId, SfxRecipe> = {
  swordSwingLight: def(0.3, 60, 0.06, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.2, gain: 0.45, attack: 0.05, filter: { type: 'bandpass', from: 700 * p, to: 2600 * p, q: 1.1 } });
    noise(rt, { start: t, duration: 0.14, gain: 0.12, attack: 0.03, filter: { type: 'highpass', from: 3500 * p } });
  }),

  swordSwingHeavy: def(0.5, 100, 0.05, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.4, gain: 0.7, attack: 0.12, filter: { type: 'bandpass', from: 260 * p, to: 1500 * p, q: 0.9 } });
    noise(rt, { start: t, duration: 0.25, gain: 0.1, attack: 0.08, filter: { type: 'highpass', from: 2800 * p } });
    tone(rt, { type: 'sawtooth', from: 150 * p, to: 65 * p, start: t, duration: 0.38, gain: 0.12, attack: 0.1, filter: { type: 'lowpass', from: 600 } });
  }),

  hitFlesh: def(0.35, 40, 0.08, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.16, gain: 0.75, attack: 0.002, filter: { type: 'lowpass', from: 2200 * p, to: 280 * p } });
    tone(rt, { type: 'sine', from: 150 * p, to: 45 * p, start: t, duration: 0.22, gain: 0.85, attack: 0.002 });
    noise(rt, { color: 'brown', start: t + 0.02, duration: 0.18, gain: 0.35, attack: 0.01, filter: { type: 'lowpass', from: 500 } });
  }),

  hitArmor: def(0.5, 40, 0.07, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.07, gain: 0.55, attack: 0.001, filter: { type: 'highpass', from: 2400 * p } });
    const partials: ReadonlyArray<readonly [number, number]> = [
      [1, 0.16],
      [1.504, 0.11],
      [2.17, 0.08],
      [2.93, 0.05],
    ];
    for (const [ratio, gain] of partials) {
      tone(rt, { type: 'triangle', from: 820 * p * ratio, start: t, duration: 0.32, gain, attack: 0.001 });
    }
    tone(rt, { type: 'sine', from: 120 * p, to: 55 * p, start: t, duration: 0.14, gain: 0.6, attack: 0.002 });
  }),

  parry: def(0.95, 120, 0.03, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.06, gain: 0.7, attack: 0.001, filter: { type: 'highpass', from: 3000 * p } });
    const partials: ReadonlyArray<readonly [number, number]> = [
      [1, 0.3],
      [2.76, 0.18],
      [5.4, 0.1],
      [8.93, 0.06],
    ];
    partials.forEach(([ratio, gain], i) => {
      tone(rt, { type: 'sine', from: 1250 * p * ratio, start: t, duration: 0.85 - i * 0.15, gain, attack: 0.001 });
    });
    tone(rt, { type: 'sine', from: 90 * p, to: 50 * p, start: t, duration: 0.18, gain: 0.5, attack: 0.002 });
  }),

  stagger: def(0.6, 200, 0.04, (rt, t, p) => {
    tone(rt, { type: 'sawtooth', from: 320 * p, to: 70 * p, start: t, duration: 0.5, gain: 0.3, attack: 0.01, filter: { type: 'lowpass', from: 1400, to: 200, q: 2 } });
    noise(rt, { color: 'brown', start: t, duration: 0.4, gain: 0.5, attack: 0.005, filter: { type: 'lowpass', from: 600, to: 120 } });
    tone(rt, { type: 'sine', from: 100 * p, to: 38 * p, start: t, duration: 0.5, gain: 0.7, attack: 0.003 });
  }),

  postureBreak: def(1.1, 250, 0.03, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.09, gain: 0.7, attack: 0.001, filter: { type: 'highpass', from: 2600 * p } });
    const shards: ReadonlyArray<readonly [number, number]> = [
      [1, 0.2],
      [1.5, 0.15],
      [2.41, 0.11],
      [3.87, 0.06],
    ];
    shards.forEach(([ratio, gain], i) => {
      tone(rt, { type: 'sine', from: 2100 * p * ratio, to: 1450 * p * ratio, start: t, duration: 0.75 - i * 0.12, gain, attack: 0.001 });
    });
    tone(rt, { type: 'sine', from: 120 * p, to: 40 * p, start: t, duration: 0.4, gain: 0.8, attack: 0.002 });
    noise(rt, { color: 'brown', start: t, duration: 0.35, gain: 0.45, attack: 0.004, filter: { type: 'lowpass', from: 900, to: 120 } });
  }),

  riposte: def(1.5, 250, 0.02, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.1, gain: 0.9, attack: 0.001, filter: { type: 'highpass', from: 2000 * p } });
    tone(rt, { type: 'sine', from: 96 * p, to: 26 * p, start: t, duration: 1.0, gain: 1.0, attack: 0.003 });
    tone(rt, { type: 'triangle', from: 240 * p, to: 60 * p, start: t, duration: 0.3, gain: 0.5, attack: 0.002 });
    noise(rt, { color: 'brown', start: t, duration: 0.8, gain: 0.7, attack: 0.004, filter: { type: 'lowpass', from: 1500 * p, to: 80, q: 0.8 } });
    const ring: ReadonlyArray<readonly [number, number]> = [
      [1, 0.18],
      [1.504, 0.12],
      [2.17, 0.08],
    ];
    ring.forEach(([ratio, gain], i) => {
      tone(rt, { type: 'triangle', from: 640 * p * ratio, start: t, duration: 0.9 - i * 0.2, gain, attack: 0.001 });
    });
  }),

  exhausted: def(0.6, 500, 0.05, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.45, gain: 0.5, attack: 0.12, filter: { type: 'bandpass', from: 700 * p, to: 350 * p, q: 0.9 } });
    noise(rt, { color: 'brown', start: t, duration: 0.3, gain: 0.3, attack: 0.05, filter: { type: 'lowpass', from: 500 } });
    tone(rt, { type: 'sine', from: 120 * p, to: 70 * p, start: t, duration: 0.3, gain: 0.3, attack: 0.01 });
  }),

  // One thump of the low-HP heartbeat (LowHealthVfx plays it twice per beat: lub, then a softer dub).
  heartbeat: def(0.35, 110, 0.02, (rt, t, p) => {
    tone(rt, { type: 'sine', from: 70 * p, to: 42 * p, start: t, duration: 0.24, gain: 0.85, attack: 0.006 });
    tone(rt, { type: 'triangle', from: 140 * p, to: 84 * p, start: t, duration: 0.12, gain: 0.18, attack: 0.004 });
    noise(rt, { color: 'brown', start: t, duration: 0.14, gain: 0.3, attack: 0.006, filter: { type: 'lowpass', from: 260, to: 90 } });
  }),

  guardBlock: def(0.5, 60, 0.05, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.06, gain: 0.6, attack: 0.001, filter: { type: 'highpass', from: 2800 * p } });
    const partials: ReadonlyArray<readonly [number, number]> = [
      [1, 0.2],
      [2.76, 0.12],
      [5.4, 0.07],
    ];
    partials.forEach(([ratio, gain], i) => {
      tone(rt, { type: 'sine', from: 900 * p * ratio, start: t, duration: 0.4 - i * 0.08, gain, attack: 0.001 });
    });
    tone(rt, { type: 'sine', from: 130 * p, to: 60 * p, start: t, duration: 0.15, gain: 0.5, attack: 0.002 });
  }),

  deflect: def(0.3, 80, 0.05, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.03, gain: 0.3, attack: 0.001, filter: { type: 'highpass', from: 3500 * p } });
    tone(rt, { type: 'triangle', from: 2300 * p, start: t, duration: 0.14, gain: 0.1, attack: 0.001 });
    tone(rt, { type: 'sine', from: 3450 * p, start: t, duration: 0.1, gain: 0.05, attack: 0.001 });
  }),

  dodgeRoll: def(0.5, 150, 0.05, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.3, gain: 0.35, attack: 0.1, filter: { type: 'bandpass', from: 350 * p, to: 1100 * p, q: 0.8 } });
    noise(rt, { start: t, duration: 0.25, gain: 0.08, attack: 0.08, filter: { type: 'highpass', from: 4500 * p } });
    tone(rt, { type: 'sine', from: 95 * p, to: 48 * p, start: t + 0.24, duration: 0.14, gain: 0.45, attack: 0.002 });
    noise(rt, { color: 'brown', start: t + 0.24, duration: 0.12, gain: 0.25, attack: 0.003, filter: { type: 'lowpass', from: 500 } });
  }),

  backstep: def(0.3, 150, 0.05, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.18, gain: 0.25, attack: 0.05, filter: { type: 'bandpass', from: 500 * p, to: 1400 * p, q: 0.9 } });
    tone(rt, { type: 'sine', from: 90 * p, to: 50 * p, start: t + 0.15, duration: 0.1, gain: 0.3, attack: 0.002 });
    noise(rt, { color: 'brown', start: t + 0.15, duration: 0.09, gain: 0.2, attack: 0.002, filter: { type: 'lowpass', from: 450 } });
  }),

  footstep: def(0.2, 90, 0.12, (rt, t, p) => {
    noise(rt, { start: t, duration: 0.08, gain: 0.3, attack: 0.002, filter: { type: 'lowpass', from: 1100 * p, to: 220 * p, q: 0.7 } });
    tone(rt, { type: 'sine', from: 85 * p, to: 48 * p, start: t, duration: 0.1, gain: 0.4, attack: 0.002 });
    noise(rt, { start: t, duration: 0.03, gain: 0.05, attack: 0.001, filter: { type: 'highpass', from: 3000 } });
  }),

  flaskDrink: def(1.2, 400, 0.02, (rt, t, p) => {
    for (let i = 0; i < 3; i++) {
      const s = t + i * 0.14;
      tone(rt, { type: 'sine', from: (380 + i * 60) * p, to: (720 + i * 60) * p, start: s, duration: 0.1, gain: 0.22, attack: 0.01 });
      noise(rt, { start: s, duration: 0.08, gain: 0.12, attack: 0.01, filter: { type: 'bandpass', from: (500 + i * 80) * p, to: (900 + i * 80) * p, q: 2 } });
    }
    const shimmer = [880, 1318.5, 1760] as const;
    shimmer.forEach((freq, i) => {
      tone(rt, { type: 'sine', from: freq * p, start: t + 0.42 + i * 0.05, duration: 0.65, gain: 0.07, attack: 0.05 });
    });
  }),

  flaskEmpty: def(0.2, 200, 0.03, (rt, t, p) => {
    tone(rt, { type: 'square', from: 180 * p, to: 120 * p, start: t, duration: 0.06, gain: 0.12, attack: 0.002, filter: { type: 'lowpass', from: 900 } });
    noise(rt, { start: t, duration: 0.03, gain: 0.1, attack: 0.001, filter: { type: 'highpass', from: 2000 * p } });
  }),

  bossTelegraph: def(1.0, 400, 0.03, (rt, t, p) => {
    for (const detune of [-12, 12]) {
      tone(rt, { type: 'sawtooth', from: 52 * p, to: 104 * p, start: t, duration: 0.9, gain: 0.32, attack: 0.35, detune, filter: { type: 'lowpass', from: 160, to: 700, q: 3 } });
    }
    noise(rt, { color: 'brown', start: t, duration: 0.9, gain: 0.35, attack: 0.4, filter: { type: 'bandpass', from: 180, to: 520, q: 1.5 } });
  }),

  bossSlam: def(1.6, 300, 0.02, (rt, t, p) => {
    tone(rt, { type: 'sine', from: 78 * p, to: 26 * p, start: t, duration: 1.3, gain: 1.0, attack: 0.004 });
    tone(rt, { type: 'triangle', from: 160 * p, to: 50 * p, start: t, duration: 0.35, gain: 0.4, attack: 0.003 });
    noise(rt, { start: t, duration: 0.12, gain: 0.8, attack: 0.001, filter: { type: 'highpass', from: 1800 } });
    noise(rt, { color: 'brown', start: t + 0.01, duration: 1.0, gain: 0.7, attack: 0.005, filter: { type: 'lowpass', from: 1400 * p, to: 70, q: 0.8 } });
    noise(rt, { start: t + 0.12, duration: 0.6, gain: 0.18, attack: 0.05, filter: { type: 'bandpass', from: 500, to: 200, q: 1 } });
  }),

  bossRoar: def(2.0, 800, 0.03, (rt, t, p) => {
    for (const detune of [-14, 14]) {
      tone(rt, {
        type: 'sawtooth',
        from: 65 * p,
        to: 95 * p,
        start: t,
        duration: 1.8,
        gain: 0.28,
        attack: 0.15,
        detune,
        vibrato: { rate: 13, depth: 5 },
        filter: { type: 'lowpass', from: 500, to: 1100, q: 5 },
      });
    }
    tone(rt, { type: 'sine', from: 50 * p, to: 40 * p, start: t, duration: 1.6, gain: 0.5, attack: 0.1 });
    noise(rt, { start: t, duration: 1.7, gain: 0.22, attack: 0.2, filter: { type: 'bandpass', from: 700, to: 300, q: 1.2 } });
  }),

  graceRest: def(3.4, 1500, 0, (rt, t, p) => {
    const chord = [196, 246.94, 293.66, 392] as const;
    chord.forEach((freq, i) => {
      tone(rt, { type: 'sine', from: freq * p, start: t + i * 0.08, duration: 3.0, gain: 0.13, attack: 0.7, detune: (i - 1.5) * 4, filter: { type: 'lowpass', from: 1800 } });
    });
    tone(rt, { type: 'sine', from: 784 * p, start: t + 0.4, duration: 2.6, gain: 0.05, attack: 0.6 });
    tone(rt, { type: 'sine', from: 1174.66 * p, start: t + 0.7, duration: 2.4, gain: 0.035, attack: 0.6 });
    noise(rt, { color: 'brown', start: t, duration: 2.4, gain: 0.08, attack: 0.8, filter: { type: 'lowpass', from: 400 } });
  }),

  victory: def(3.7, 3000, 0, (rt, t, p) => {
    const swell = [130.81, 196, 261.63, 329.63] as const;
    for (const freq of swell) {
      tone(rt, { type: 'sawtooth', from: freq * p, start: t, duration: 3.4, gain: 0.09, attack: 0.35, filter: { type: 'lowpass', from: 600, to: 2200, q: 0.8 } });
    }
    tone(rt, { type: 'sine', from: 523.25 * p, start: t + 0.25, duration: 3.2, gain: 0.08, attack: 0.3 });
    tone(rt, { type: 'sine', from: 1046.5 * p, start: t + 0.5, duration: 2.5, gain: 0.04, attack: 0.2 });
    tone(rt, { type: 'sine', from: 98 * p, to: 46 * p, start: t, duration: 0.6, gain: 0.8, attack: 0.003 });
    noise(rt, { color: 'brown', start: t, duration: 0.4, gain: 0.3, attack: 0.003, filter: { type: 'lowpass', from: 300 } });
  }),

  death: def(4.0, 3000, 0, (rt, t, p) => {
    tone(rt, { type: 'sine', from: 62 * p, to: 28 * p, start: t, duration: 3.4, gain: 0.9, attack: 0.02 });
    tone(rt, { type: 'sawtooth', from: 110 * p, to: 44 * p, start: t, duration: 3.8, gain: 0.22, attack: 0.25, filter: { type: 'lowpass', from: 500, to: 90, q: 2 } });
    tone(rt, { type: 'sawtooth', from: 155.56 * p, to: 62 * p, start: t, duration: 3.8, gain: 0.12, attack: 0.25, filter: { type: 'lowpass', from: 500, to: 90, q: 2 } });
    noise(rt, { color: 'brown', start: t, duration: 3.2, gain: 0.4, attack: 0.02, filter: { type: 'lowpass', from: 700, to: 60 } });
  }),

  uiClick: def(0.12, 30, 0.02, (rt, t, p) => {
    tone(rt, { type: 'sine', from: 740 * p, to: 520 * p, start: t, duration: 0.07, gain: 0.16, attack: 0.002 });
    tone(rt, { type: 'triangle', from: 1480 * p, start: t, duration: 0.04, gain: 0.05, attack: 0.001 });
  }),
};