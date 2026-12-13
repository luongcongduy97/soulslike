// src/ui/ModeHud.ts
import { DIFFICULTY_LABEL } from '@/ai/BossDifficulty';
import type { GameDifficulty } from '@/ai/BossDifficulty';

export interface ModeHudState {
  readonly difficulty: GameDifficulty;
  readonly practice: boolean;
  readonly innerWardenUnlocked: boolean;
}

export interface ModeHudOptions {
  /** `N`: flip the difficulty. Return false when it is still locked (the row shakes). */
  onToggleDifficulty: () => boolean;
  /** `T`: flip practice mode. */
  onTogglePractice: () => void;
  parent?: HTMLElement;
}

const STYLE_ID = 'sl-mode-hud-style';

const CSS = `
.sl-mode-tag{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:21;padding:3px 14px;font:12px Georgia,'Times New Roman',serif;letter-spacing:.2em;text-transform:uppercase;color:#e6c27a;background:rgba(8,6,6,.72);border:1px solid rgba(214,190,140,.4);text-shadow:0 1px 3px #000;pointer-events:none;user-select:none;opacity:0;transition:opacity .3s}
.sl-mode-tag.sl-on{opacity:1}
.sl-mode-menu{position:fixed;left:50%;bottom:215px;transform:translateX(-50%);z-index:21;min-width:360px;padding:10px 18px;font:14px Georgia,'Times New Roman',serif;letter-spacing:.05em;color:#e6dcc8;background:linear-gradient(90deg,transparent,rgba(0,0,0,.7) 12%,rgba(0,0,0,.7) 88%,transparent);text-shadow:0 1px 3px #000;pointer-events:none;user-select:none;opacity:0;transition:opacity .25s}
.sl-mode-menu.sl-on{opacity:1}
.sl-mode-row{display:flex;align-items:center;gap:12px;padding:2px 0}
.sl-mode-key{min-width:22px;padding:1px 6px;text-align:center;font:600 14px monospace;color:#16110a;background:#e6c27a;border-radius:3px}
.sl-mode-label{flex:1}
.sl-mode-value{color:#e6c27a}
.sl-mode-value.sl-locked{color:#8f8672}
.sl-mode-hint{margin-top:5px;text-align:center;font-size:11px;letter-spacing:.1em;color:#a89f8a}
.sl-mode-row.sl-deny{animation:sl-mode-deny .3s ease-out}
@keyframes sl-mode-deny{0%{transform:translateX(0)}25%{transform:translateX(-6px)}55%{transform:translateX(5px)}80%{transform:translateX(-2px)}100%{transform:translateX(0)}}
`;

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

const div = (className: string, parent: HTMLElement, text?: string): HTMLDivElement => {
  const node = document.createElement('div');
  node.className = className;
  if (text !== undefined) node.textContent = text;
  parent.appendChild(node);
  return node;
};

/**
 * Mode UI: a small tag at the top of the screen while a non-default mode is active, and a menu above the grace prompt
 * while the player can rest. While the menu is open `N` / `T` call back into the game (it listens on `window`, like
 * the audio controls' `M`). Call `update(state, menuOpen)` every frame; it only touches the DOM when something changed.
 */
export class ModeHud {
  private readonly o: ModeHudOptions;
  private readonly tag: HTMLDivElement;
  private readonly menu: HTMLDivElement;
  private readonly difficultyRow: HTMLDivElement;
  private readonly difficultyValue: HTMLDivElement;
  private readonly practiceValue: HTMLDivElement;
  private open = false;
  private lastKey = '';

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.open || event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.code === 'KeyN') {
      if (!this.o.onToggleDifficulty()) this.deny();
    } else if (event.code === 'KeyT') {
      this.o.onTogglePractice();
    }
  };

  constructor(options: ModeHudOptions) {
    this.o = options;
    injectStyle();
    const parent = options.parent ?? document.body;

    this.tag = div('sl-mode-tag', parent);
    this.menu = div('sl-mode-menu', parent);

    this.difficultyRow = div('sl-mode-row', this.menu);
    div('sl-mode-key', this.difficultyRow, 'N');
    div('sl-mode-label', this.difficultyRow, 'Difficulty');
    this.difficultyValue = div('sl-mode-value', this.difficultyRow);
    this.difficultyRow.addEventListener('animationend', () => this.difficultyRow.classList.remove('sl-deny'));

    const practiceRow = div('sl-mode-row', this.menu);
    div('sl-mode-key', practiceRow, 'T');
    div('sl-mode-label', practiceRow, 'Practice (no death, auto-refill)');
    this.practiceValue = div('sl-mode-value', practiceRow);

    div('sl-mode-hint', this.menu, 'Changing a mode also rests you at the Site of Grace');
    window.addEventListener('keydown', this.onKeyDown);
  }

  update(state: ModeHudState, menuOpen: boolean): void {
    this.open = menuOpen;
    this.menu.classList.toggle('sl-on', menuOpen);

    const key = `${state.difficulty}|${state.practice}|${state.innerWardenUnlocked}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    this.difficultyValue.textContent = state.innerWardenUnlocked
      ? DIFFICULTY_LABEL[state.difficulty]
      : 'Locked: fell the Ashen Warden first';
    this.difficultyValue.classList.toggle('sl-locked', !state.innerWardenUnlocked);
    this.practiceValue.textContent = state.practice ? 'On' : 'Off';

    const tags: string[] = [];
    if (state.difficulty === 'innerWarden') tags.push('Inner Warden');
    if (state.practice) tags.push('Practice');
    this.tag.textContent = tags.join(' · ');
    this.tag.classList.toggle('sl-on', tags.length > 0);
  }

  /** Hides the menu (rest / respawn). The tag stays: modes are settings, not per-run state. */
  reset(): void {
    this.open = false;
    this.menu.classList.remove('sl-on');
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    this.tag.remove();
    this.menu.remove();
    document.getElementById(STYLE_ID)?.remove();
  }

  private deny(): void {
    this.difficultyRow.classList.remove('sl-deny');
    void this.difficultyRow.offsetWidth; // restart the animation if it is already running
    this.difficultyRow.classList.add('sl-deny');
  }
}