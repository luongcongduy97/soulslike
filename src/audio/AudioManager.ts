// src/audio/AudioManager.ts
import { SFX_LIBRARY } from './SfxLibrary';
import type { AudioListener, AudioState, SfxId, SfxOptions, SfxRuntime } from './AudioTypes';

const STORAGE_KEY = 'soulslike.audio.v1';
const NOISE_SECONDS = 5;
const MAX_VOICES = 28;
const DEFAULT_VOLUME = 0.7;
const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchend'] as const;

interface StoredSettings {
  volume: number;
  muted: boolean;
}

function isStoredSettings(value: unknown): value is StoredSettings {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['volume'] === 'number' && typeof record['muted'] === 'boolean';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class AudioManager {
  private ctx: AudioContext | null = null;
  private sfxBus: GainNode | null = null;
  private master: GainNode | null = null;
  private whiteNoise: AudioBuffer | null = null;
  private brownNoise: AudioBuffer | null = null;

  private volume = DEFAULT_VOLUME;
  private muted = false;
  private unlocked = false;
  private activeVoices = 0;

  private readonly lastPlayed = new Map<SfxId, number>();
  private readonly voices = new Set<{ readonly id: SfxId; readonly gain: GainNode }>();
  private readonly listeners = new Set<AudioListener>();

  private readonly onGesture = (): void => {
    void this.unlock();
  };

  private readonly onVisibility = (): void => {
    const ctx = this.ctx;
    if (!ctx || !this.unlocked) return;
    if (document.hidden) {
      ctx.suspend().catch(() => undefined);
    } else {
      ctx.resume().catch(() => undefined);
    }
  };

  constructor() {
    this.loadSettings();
    // Capture phase so UI that stops propagation can't swallow the unlock gesture.
    for (const type of UNLOCK_EVENTS) {
      window.addEventListener(type, this.onGesture, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  getState(): AudioState {
    return { volume: this.volume, muted: this.muted, unlocked: this.unlocked };
  }

  subscribe(listener: AudioListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Creates (if needed) and resumes the AudioContext. Safe to call repeatedly; call from user gestures. */
  async unlock(): Promise<void> {
    if (!this.ctx) this.createGraph();
    const ctx = this.ctx;
    if (!ctx) return;

    if (!this.isRunning(ctx)) {
      try {
        await ctx.resume();
      } catch {
        return;
      }
    }

    if (this.isRunning(ctx) && !this.unlocked) {
      this.unlocked = true;
      for (const type of UNLOCK_EVENTS) {
        window.removeEventListener(type, this.onGesture, true);
      }
      this.emit();
    }
  }

  setVolume(value: number): void {
    this.volume = clamp(value, 0, 1);
    this.applyMasterGain();
    this.saveSettings();
    this.emit();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
    this.saveSettings();
    this.emit();
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  play(id: SfxId, options: SfxOptions = {}): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const white = this.whiteNoise;
    const brown = this.brownNoise;
    if (!ctx || !bus || !white || !brown) return;
    if (this.muted || this.volume <= 0.001 || !this.isRunning(ctx)) return;

    const recipe = SFX_LIBRARY[id];
    const nowMs = performance.now();
    const last = this.lastPlayed.get(id);
    if (last !== undefined && nowMs - last < recipe.cooldownMs) return;
    if (this.activeVoices >= MAX_VOICES) return;
    this.lastPlayed.set(id, nowMs);

    const pitch = (options.pitch ?? 1) * (1 + (Math.random() * 2 - 1) * recipe.pitchJitter);

    const voice = ctx.createGain();
    voice.gain.value = clamp(options.volume ?? 1, 0, 2);

    let panner: StereoPannerNode | null = null;
    if (options.pan !== undefined && typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = clamp(options.pan, -1, 1);
      voice.connect(panner);
      panner.connect(bus);
    } else {
      voice.connect(bus);
    }

    const runtime: SfxRuntime = { ctx, out: voice, whiteNoise: white, brownNoise: brown };
    recipe.play(runtime, ctx.currentTime + 0.005, pitch);

    this.activeVoices += 1;
    const entry = { id, gain: voice };
    this.voices.add(entry);
    const owned = panner;
    window.setTimeout(() => {
      this.activeVoices -= 1;
      this.voices.delete(entry);
      voice.disconnect();
      if (owned) owned.disconnect();
    }, (recipe.duration + 0.2) * 1000);
  }

  /**
   * Fades out sounds that are still playing: only the given ids, or everything when `ids` is omitted. Used when the
   * world resets so a boss roar or a stinger never carries over into the next attempt.
   */
  stop(ids?: readonly SfxId[], fadeSeconds = 0.12): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const entry of this.voices) {
      if (ids && !ids.includes(entry.id)) continue;
      entry.gain.gain.cancelScheduledValues(now);
      entry.gain.gain.setTargetAtTime(0, now, Math.max(fadeSeconds, 0.01) / 3);
      this.voices.delete(entry);
    }
  }

  private isRunning(ctx: AudioContext): boolean {
    return ctx.state === 'running';
  }

  private targetGain(): number {
    return this.muted ? 0 : this.volume * this.volume;
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.master) return;
    this.master.gain.setTargetAtTime(this.targetGain(), this.ctx.currentTime, 0.03);
  }

  private createGraph(): void {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      return;
    }

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 20;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.22;

    const master = ctx.createGain();
    master.gain.value = this.targetGain();

    const bus = ctx.createGain();
    bus.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    this.ctx = ctx;
    this.master = master;
    this.sfxBus = bus;
    this.whiteNoise = this.makeNoise(ctx, 'white');
    this.brownNoise = this.makeNoise(ctx, 'brown');
  }

  private makeNoise(ctx: AudioContext, color: 'white' | 'brown'): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * NOISE_SECONDS);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      if (color === 'white') {
        data[i] = white;
      } else {
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.5;
      }
    }
    return buffer;
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  private loadSettings(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (isStoredSettings(parsed)) {
        this.volume = clamp(parsed.volume, 0, 1);
        this.muted = parsed.muted;
      }
    } catch {
      // Storage unavailable or corrupt: keep defaults.
    }
  }

  private saveSettings(): void {
    try {
      const data: StoredSettings = { volume: this.volume, muted: this.muted };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Ignore (private mode, quota, etc.).
    }
  }
}

export const audio = new AudioManager();