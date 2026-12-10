// src/audio/SfxPrimitives.ts
import type { SfxRuntime } from './AudioTypes';

const FLOOR = 0.0001;

export interface FilterSpec {
  readonly type: BiquadFilterType;
  readonly from: number;
  readonly to?: number;
  readonly q?: number;
}

export interface ToneParams {
  readonly type: OscillatorType;
  readonly from: number;
  readonly to?: number;
  readonly start: number;
  readonly duration: number;
  readonly gain: number;
  readonly attack?: number;
  /** Detune in cents. */
  readonly detune?: number;
  readonly filter?: FilterSpec;
  readonly vibrato?: { readonly rate: number; readonly depth: number };
}

export interface NoiseParams {
  readonly color?: 'white' | 'brown';
  readonly start: number;
  readonly duration: number;
  readonly gain: number;
  readonly attack?: number;
  readonly filter?: FilterSpec;
  readonly filter2?: FilterSpec;
}

function envelope(param: AudioParam, start: number, duration: number, peak: number, attack: number): void {
  const a = Math.min(attack, duration * 0.5);
  param.setValueAtTime(FLOOR, start);
  param.linearRampToValueAtTime(Math.max(peak, FLOOR), start + a);
  param.exponentialRampToValueAtTime(FLOOR, start + duration);
}

function filterNode(ctx: AudioContext, spec: FilterSpec, start: number, end: number): BiquadFilterNode {
  const filter = ctx.createBiquadFilter();
  filter.type = spec.type;
  filter.Q.value = spec.q ?? 1;
  filter.frequency.setValueAtTime(Math.max(spec.from, 10), start);
  if (spec.to !== undefined) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(spec.to, 10), end);
  }
  return filter;
}

function chain(nodes: readonly AudioNode[]): void {
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    if (a && b) a.connect(b);
  }
}

export function tone(rt: SfxRuntime, p: ToneParams): void {
  const { ctx } = rt;
  const end = p.start + p.duration;

  const osc = ctx.createOscillator();
  osc.type = p.type;
  osc.frequency.setValueAtTime(Math.max(p.from, 1), p.start);
  if (p.to !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(p.to, 1), end);
  }
  if (p.detune !== undefined) osc.detune.value = p.detune;

  const amp = ctx.createGain();
  envelope(amp.gain, p.start, p.duration, p.gain, p.attack ?? 0.005);

  const nodes: AudioNode[] = [osc];
  if (p.filter) nodes.push(filterNode(ctx, p.filter, p.start, end));
  nodes.push(amp);
  chain(nodes);
  amp.connect(rt.out);

  if (p.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = p.vibrato.rate;
    const depth = ctx.createGain();
    depth.gain.value = p.vibrato.depth;
    lfo.connect(depth);
    depth.connect(osc.frequency);
    lfo.start(p.start);
    lfo.stop(end + 0.05);
  }

  osc.start(p.start);
  osc.stop(end + 0.05);
}

export function noise(rt: SfxRuntime, p: NoiseParams): void {
  const { ctx } = rt;
  const end = p.start + p.duration;
  const buffer = p.color === 'brown' ? rt.brownNoise : rt.whiteNoise;

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const offset = Math.random() * Math.max(0, buffer.duration - p.duration - 0.05);

  const amp = ctx.createGain();
  envelope(amp.gain, p.start, p.duration, p.gain, p.attack ?? 0.005);

  const nodes: AudioNode[] = [src];
  if (p.filter) nodes.push(filterNode(ctx, p.filter, p.start, end));
  if (p.filter2) nodes.push(filterNode(ctx, p.filter2, p.start, end));
  nodes.push(amp);
  chain(nodes);
  amp.connect(rt.out);

  src.start(p.start, offset);
  src.stop(end + 0.05);
}