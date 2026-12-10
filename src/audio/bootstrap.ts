// src/audio/bootstrap.ts
import { AudioControls } from '../ui/AudioControls';
import { audio } from './AudioManager';
import { SFX_IDS } from './AudioTypes';
import type { AudioState, SfxId, SfxOptions } from './AudioTypes';
import { SFX_LIBRARY } from './SfxLibrary';

interface AudioDebug {
  readonly ids: readonly SfxId[];
  play(id: SfxId, options?: SfxOptions): void;
  demo(): Promise<void>;
  state(): AudioState;
}

declare global {
  interface Window {
    __audio?: AudioDebug;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

new AudioControls(audio);

window.__audio = {
  ids: SFX_IDS,
  play: (id, options) => {
    void audio.unlock().then(() => audio.play(id, options));
  },
  demo: async () => {
    await audio.unlock();
    for (const id of SFX_IDS) {
      console.info(`[audio] ${id}`);
      audio.play(id);
      await sleep(Math.min(SFX_LIBRARY[id].duration, 1.5) * 1000 + 250);
    }
  },
  state: () => audio.getState(),
};