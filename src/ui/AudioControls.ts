// src/ui/AudioControls.ts
import type { AudioManager } from '../audio/AudioManager';
import type { AudioState } from '../audio/AudioTypes';

export type ControlsCorner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

export interface AudioControlsOptions {
  /** Render in normal flow inside `parent` (e.g. `GameHUD.toolbar`) instead of fixed to a screen corner. */
  readonly inline?: boolean;
  readonly corner?: ControlsCorner;
  /** KeyboardEvent.code for the mute shortcut. Pass null to disable. Default 'KeyM'. */
  readonly muteKey?: string | null;
  readonly parent?: HTMLElement;
}

const STYLE_ID = 'sl-audio-controls-style';

const ICON_ON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
const ICON_OFF =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="m16 9 6 6"/><path d="m22 9-6 6"/></svg>';

const CSS = `
.sl-audio{position:fixed;z-index:60;display:flex;align-items:center;gap:8px;padding:6px 10px;
  background:rgba(12,10,8,.55);border:1px solid rgba(201,162,88,.35);border-radius:4px;
  color:#d8c9a3;backdrop-filter:blur(4px);user-select:none;pointer-events:auto}
.sl-audio--inline{position:relative;gap:8px;padding:4px 8px;border-radius:0;color:#e6dcc8;background:rgba(8,6,6,.8);
  border:1px solid rgba(214,190,140,.5);box-shadow:0 0 0 1px rgba(0,0,0,.85),inset 0 0 6px rgba(0,0,0,.9);backdrop-filter:none}
.sl-audio--inline .sl-audio__slider{accent-color:#d9b45a}
.sl-audio--top-right{top:12px;right:12px}
.sl-audio--top-left{top:12px;left:12px}
.sl-audio--bottom-right{bottom:12px;right:12px}
.sl-audio--bottom-left{bottom:12px;left:12px}
.sl-audio__btn{all:unset;cursor:pointer;display:flex;align-items:center;justify-content:center;width:24px;height:24px}
.sl-audio__btn:hover{color:#f2dfa8}
.sl-audio__btn:focus-visible{outline:1px solid #c9a258;outline-offset:2px}
.sl-audio__slider{width:0;opacity:0;margin:0;transition:width .2s ease,opacity .2s ease;accent-color:#c9a258;cursor:pointer}
.sl-audio:hover .sl-audio__slider,.sl-audio:focus-within .sl-audio__slider{width:84px;opacity:1}
`;

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

export class AudioControls {
  private readonly audio: AudioManager;
  private readonly root: HTMLDivElement;
  private readonly button: HTMLButtonElement;
  private readonly slider: HTMLInputElement;
  private readonly muteKey: string | null;
  private readonly unsubscribe: () => void;
  private lastIconOff: boolean | null = null;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.muteKey === null || event.code !== this.muteKey || event.repeat) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    void this.toggleMute();
  };

  constructor(audio: AudioManager, options: AudioControlsOptions = {}) {
    this.audio = audio;
    this.muteKey = options.muteKey === undefined ? 'KeyM' : options.muteKey;

    injectStyle();

    const root = document.createElement('div');
    root.className = options.inline ? 'sl-audio sl-audio--inline' : `sl-audio sl-audio--${options.corner ?? 'top-right'}`;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sl-audio__btn';

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.className = 'sl-audio__slider';
    slider.setAttribute('aria-label', 'Master volume');

    root.append(button, slider);
    (options.parent ?? document.body).appendChild(root);

    this.root = root;
    this.button = button;
    this.slider = slider;

    // Keep game input (camera drag, attacks, movement) from reacting to the widget.
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel', 'keydown'] as const) {
      root.addEventListener(type, (event) => event.stopPropagation());
    }

    button.addEventListener('click', () => {
      void this.toggleMute();
    });

    slider.addEventListener('input', () => {
      const value = Number(slider.value) / 100;
      if (value > 0 && this.audio.getState().muted) this.audio.setMuted(false);
      this.audio.setVolume(value);
    });
    slider.addEventListener('change', () => {
      void this.audio.unlock().then(() => this.audio.play('uiClick'));
    });
    slider.addEventListener('pointerup', () => slider.blur());

    window.addEventListener('keydown', this.onKeyDown);
    this.unsubscribe = audio.subscribe((state) => this.render(state));
  }

  destroy(): void {
    this.unsubscribe();
    window.removeEventListener('keydown', this.onKeyDown);
    this.root.remove();
  }

  private async toggleMute(): Promise<void> {
    await this.audio.unlock();
    this.audio.toggleMute();
    if (!this.audio.getState().muted) this.audio.play('uiClick');
    this.button.blur();
  }

  private render(state: AudioState): void {
    const off = state.muted || state.volume <= 0;
    if (this.lastIconOff !== off) {
      this.button.innerHTML = off ? ICON_OFF : ICON_ON;
      this.lastIconOff = off;
    }
    this.button.setAttribute('aria-pressed', String(state.muted));
    this.button.title = state.muted ? 'Unmute (M)' : 'Mute (M)';
    this.button.setAttribute('aria-label', state.muted ? 'Unmute audio' : 'Mute audio');
    this.slider.value = String(Math.round(state.volume * 100));
  }
}