// src/ui/RunSummaryPanel.ts
import { DIFFICULTY_LABEL } from '@/ai/BossDifficulty';
import type { RunSummary } from '@/game/RunStats';

const STYLE_ID = 'sl-run-summary-style';

const CSS = `
.sl-sum{position:fixed;left:50%;bottom:11%;z-index:22;width:min(440px,86vw);transform:translate(-50%,12px);padding:16px 22px 14px;font-family:Georgia,'Times New Roman',serif;color:#e6dcc8;background:linear-gradient(rgba(8,6,6,.88),rgba(8,6,6,.8));border:1px solid rgba(214,190,140,.5);box-shadow:0 0 0 1px rgba(0,0,0,.85),0 0 40px rgba(0,0,0,.6);opacity:0;pointer-events:none;user-select:none;transition:opacity .6s ease,transform .6s ease}
.sl-sum.sl-on{opacity:1;transform:translate(-50%,0)}
.sl-sum-title{text-align:center;font-size:18px;letter-spacing:.22em;text-transform:uppercase;color:#d9b45a;text-shadow:0 1px 4px #000}
.sl-sum-sub{margin:4px 0 10px;text-align:center;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#bfb394}
.sl-sum-row{display:flex;justify-content:space-between;padding:3px 0;font-size:14px;border-bottom:1px solid rgba(214,190,140,.14)}
.sl-sum-row b{font-weight:400;color:#e6c27a}
.sl-sum-note{margin-top:10px;text-align:center;font-size:12px;letter-spacing:.06em;color:#bcd6ff}
`;

/** Seconds the panel waits (so the ENEMY FELLED banner lands first) and how long it then stays up. */
const SHOW_DELAY = 2.4;
const SHOW_TIME = 14;

const formatTime = (seconds: number): string => {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};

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
 * Victory run summary. `show()` fills it and schedules the fade-in; it fades out on its own after a while, or at once
 * on `reset()` (rest / respawn). Call `update(dt)` with real time every frame. Pure DOM, no pointer events.
 */
export class RunSummaryPanel {
  private readonly root: HTMLDivElement;
  private delay = 0;
  private remaining = 0;
  private pending = false;

  constructor(parent: HTMLElement = document.body) {
    injectStyle();
    this.root = div('sl-sum', parent);
  }

  show(summary: RunSummary, note?: string): void {
    this.root.replaceChildren();
    div('sl-sum-title', this.root, `${summary.bossName} felled`);
    const tags = [DIFFICULTY_LABEL[summary.difficulty]];
    if (summary.flawless) tags.push('Flawless');
    if (summary.practice) tags.push('Practice');
    div('sl-sum-sub', this.root, tags.join(' · '));

    const rows: ReadonlyArray<readonly [string, string]> = [
      ['Time', formatTime(summary.time)],
      ['Deaths', String(summary.deaths)],
      ['Damage taken', String(summary.damageTaken)],
      ['Hits landed', String(summary.hitsLanded)],
      ['Parries', String(summary.parries)],
      ['Critical ripostes', String(summary.ripostes)],
      ['Attacks dodged', String(summary.dodges)],
      ['Flasks used', String(summary.flasksUsed)],
      ['Phase 2 reached', summary.phase2At === null ? 'n/a' : formatTime(summary.phase2At)],
    ];
    for (const [label, value] of rows) {
      const row = div('sl-sum-row', this.root);
      div('', row, label);
      const b = document.createElement('b');
      b.textContent = value;
      row.appendChild(b);
    }
    const message = summary.practice ? 'Practice run: not recorded' : note;
    if (message) div('sl-sum-note', this.root, message);

    this.root.classList.remove('sl-on');
    this.delay = SHOW_DELAY;
    this.remaining = SHOW_TIME;
    this.pending = true;
  }

  update(dt: number): void {
    if (!this.pending) return;
    if (this.delay > 0) {
      this.delay -= dt;
      if (this.delay <= 0) this.root.classList.add('sl-on');
      return;
    }
    this.remaining -= dt;
    if (this.remaining <= 0) this.hide();
  }

  hide(): void {
    this.pending = false;
    this.delay = 0;
    this.remaining = 0;
    this.root.classList.remove('sl-on');
  }

  /** Rest / respawn: gone at once. */
  reset(): void {
    this.hide();
  }

  dispose(): void {
    this.root.remove();
    document.getElementById(STYLE_ID)?.remove();
  }
}