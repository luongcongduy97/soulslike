// src/ui/GameHUD.ts
export interface PlayerHudState {
  readonly hp: number;
  readonly maxHp: number;
  readonly stamina: number;
  readonly maxStamina: number;
  /** Stamina hit 0 and is still refilling: the bar dims and pulses, and a marker shows the refill threshold. */
  readonly exhausted?: boolean;
  /** Stamina fraction (0..1) at which an exhausted player can act again. */
  readonly staminaRecover?: number;
  readonly flasks: number;
  readonly maxFlasks: number;
}

export interface BossBarState {
  readonly name: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly poise: number;
  readonly maxPoise: number;
  /** Posture is broken: the bar locks full and glows. */
  readonly broken?: boolean;
  /** ...and a critical riposte is currently available. */
  readonly riposteReady?: boolean;
  /** The boss has its guard up. */
  readonly guarding?: boolean;
}

/** Normalised screen position, origin top-left (matches `LockOnSystem.indicator`). */
export interface ReticleState {
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
}

export interface GameHudFrame {
  player: PlayerHudState;
  /** Pass null to hide the boss bar (not aggroed, dead or reset). */
  boss: BossBarState | null;
  reticle: ReticleState;
  /** Interaction prompt such as "[E] Rest at Site of Grace", or null for none. */
  prompt: string | null;
}

export type BannerKind = 'death' | 'felled' | 'grace';
export type ControlEntry = readonly [keys: string, action: string];

export interface GameHudOptions {
  parent?: HTMLElement;
  controls?: readonly ControlEntry[];
  showControls?: boolean;
  flaskName?: string;
}

const BANNERS: Readonly<Record<BannerKind, { text: string; fadeIn: number; hold: number; fadeOut: number }>> = {
  death: { text: 'YOU DIED', fadeIn: 1.4, hold: 1.6, fadeOut: 0.9 },
  felled: { text: 'ENEMY FELLED', fadeIn: 1.2, hold: 2.6, fadeOut: 1.2 },
  grace: { text: 'GRACE RESTORED', fadeIn: 0.5, hold: 1.1, fadeOut: 0.8 },
};

const DEFAULT_CONTROLS: readonly ControlEntry[] = [
  ['WASD', 'Move'],
  ['Shift', 'Sprint'],
  ['Space', 'Dodge roll'],
  ['C', 'Parry (just before a hit lands)'],
  ['F / Left click', 'Light attack'],
  ['G / Right click', 'Heavy attack'],
  ['F / G at a broken boss', 'Critical riposte'],
  ['R', 'Crimson Flask'],
  ['E', 'Interact'],
  ['V', 'Jump'],
  ['Q / Tab / Middle click', 'Lock on'],
  ['Z / X', 'Switch target'],
  ['Mouse drag / IJKL', 'Look'],
  ['H', 'Toggle controls'],
  ['M', 'Mute / unmute audio'],
  ['P / B / O', 'Debug: test hit / reset boss / heal'],
];

const FLASK_SVG =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">'
  + '<path d="M9 2h6v2h-1v4.2l4.6 8.1A3 3 0 0 1 16 21H8a3 3 0 0 1-2.6-4.7L10 8.200V4H9z" fill="#3a0d10" stroke="#e6c27a" stroke-width="1.2" stroke-linejoin="round"/>'
  + '<path d="M7.600 15.500h8.800l1.100 1.900A1.600 1.600 0 0 1 16 19.500H8a1.600 1.600 0 0 1-1.500-2.100z" fill="#d12a2a"/>'
  + '</svg>';

const STYLE = `
.gh-root{position:fixed;inset:0;pointer-events:none;user-select:none;z-index:20;font-family:Georgia,'Times New Roman',serif;color:#e6dcc8;overflow:hidden}
.gh-root *{box-sizing:border-box}
.gh-player{position:absolute;left:24px;top:20px;display:flex;flex-direction:column;gap:6px}
.gh-bar{position:relative;background:rgba(8,6,6,.8);border:1px solid rgba(214,190,140,.5);box-shadow:0 0 0 1px rgba(0,0,0,.85),inset 0 0 6px rgba(0,0,0,.9)}
.gh-bar>div{position:absolute;top:0;bottom:0;left:0;width:100%}
.gh-hp{width:340px;height:16px}
.gh-stamina{width:250px;height:10px}
.gh-trail{background:linear-gradient(#f0b94d,#b9781a)}
.gh-hp-fill{background:linear-gradient(#e03030,#7b0e12)}
.gh-ticks{background:repeating-linear-gradient(90deg,transparent 0 33px,rgba(0,0,0,.45) 33px 34px)}
.gh-sta-fill{background:linear-gradient(90deg,#1f9d6b,#d8bd4a)}
.gh-exhausted .gh-sta-fill{background:linear-gradient(90deg,#6c6c6c,#8a5a3a)}
.gh-bar>.gh-sta-trail{background:rgba(255,236,170,.55)}
.gh-bar>.gh-sta-mark{width:2px;background:#f3e3b0;opacity:0;transition:opacity .2s}
.gh-exhausted>.gh-sta-mark{opacity:.95}
.gh-stamina.gh-exhausted{animation:gh-exh .55s ease-in-out infinite alternate}
.gh-stamina.gh-deny{animation:gh-deny .34s ease-out}
@keyframes gh-exh{from{box-shadow:0 0 0 1px rgba(0,0,0,.85),0 0 3px rgba(190,60,40,.2)}to{box-shadow:0 0 0 1px rgba(0,0,0,.85),0 0 9px 2px rgba(210,70,40,.75)}}
@keyframes gh-deny{0%{transform:translateX(0);box-shadow:0 0 0 1px rgba(0,0,0,.85),0 0 12px 4px rgba(230,50,35,.95)}20%{transform:translateX(-5px)}45%{transform:translateX(4px)}70%{transform:translateX(-2px)}100%{transform:translateX(0);box-shadow:0 0 0 1px rgba(0,0,0,.85)}}
.gh-flask{display:flex;align-items:center;gap:8px;margin-top:2px;font-size:14px;letter-spacing:.05em;text-shadow:0 1px 3px #000}
.gh-flask.gh-empty{opacity:.45}
.gh-log{margin-top:8px;font:12px/1.45 monospace;color:#c9c2b2;text-shadow:0 1px 2px #000}
.gh-boss{position:absolute;left:50%;bottom:52px;width:min(620px,72vw);transform:translateX(-50%);opacity:0;transition:opacity .45s}
.gh-boss.gh-on{opacity:1}
.gh-boss-name{margin-bottom:5px;font-size:17px;letter-spacing:.18em;text-transform:uppercase;text-shadow:0 1px 4px #000}
.gh-boss-hp{height:13px;width:100%}
.gh-poise{height:4px;margin-top:3px;background:rgba(0,0,0,.55)}
.gh-poise>div{width:0;height:100%;background:#7fb2e8;transition:width .15s linear}
.gh-poise.gh-hot>div{background:#e8b66a}
.gh-poise.gh-broken{height:8px;box-shadow:0 0 12px rgba(255,236,180,.85);animation:gh-broken .3s ease-in-out infinite alternate}
.gh-poise.gh-broken>div{background:#fff2c4}
@keyframes gh-broken{from{box-shadow:0 0 6px rgba(255,236,180,.5)}to{box-shadow:0 0 16px 3px rgba(255,246,210,.95)}}
.gh-poise-label{margin-top:5px;text-align:center;font-size:13px;letter-spacing:.34em;text-transform:uppercase;color:#f3e3b0;text-shadow:0 0 8px rgba(255,236,180,.8),0 1px 3px #000;opacity:0;transition:opacity .15s}
.gh-poise-label.gh-on{opacity:1}
.gh-poise-label.gh-guard{color:#bcd6ff;text-shadow:0 0 8px rgba(160,200,255,.7),0 1px 3px #000}
.gh-prompt{position:absolute;left:50%;bottom:150px;transform:translateX(-50%);padding:7px 26px;font-size:18px;letter-spacing:.08em;white-space:nowrap;background:linear-gradient(90deg,transparent,rgba(0,0,0,.65) 20%,rgba(0,0,0,.65) 80%,transparent);opacity:0;transition:opacity .25s;text-shadow:0 1px 3px #000}
.gh-prompt.gh-on{opacity:1}
.gh-key{display:inline-block;min-width:26px;margin-right:10px;padding:1px 7px;text-align:center;font:600 15px monospace;color:#16110a;background:#e6c27a;border-radius:3px}
.gh-reticle{position:absolute;left:0;top:0;width:0;height:0;display:none;will-change:transform}
.gh-reticle::before{content:'';position:absolute;left:-11px;top:-11px;width:22px;height:22px;border:2px solid #f3e3b0;transform:rotate(45deg);box-shadow:0 0 8px rgba(243,227,176,.8),inset 0 0 4px rgba(0,0,0,.6)}
.gh-reticle::after{content:'';position:absolute;left:-2px;top:-2px;width:4px;height:4px;border-radius:50%;background:#fff;box-shadow:0 0 5px #fff}
.gh-banner{position:absolute;left:0;right:0;top:38%;height:150px;display:flex;align-items:center;justify-content:center;opacity:0;background:linear-gradient(transparent,rgba(0,0,0,.72) 28%,rgba(0,0,0,.72) 72%,transparent)}
.gh-banner-text{font-size:64px;font-weight:600;letter-spacing:.28em;padding-left:.28em;color:#d9b45a;text-shadow:0 0 22px rgba(0,0,0,.9),0 2px 5px #000}
.gh-banner.gh-death .gh-banner-text{color:#a31414;text-shadow:0 0 26px rgba(120,0,0,.8),0 2px 5px #000}
.gh-banner.gh-grace .gh-banner-text{color:#ecdca0;font-size:44px}
.gh-flash{position:absolute;inset:0;opacity:0}
.gh-flash-damage{box-shadow:inset 0 0 160px 50px rgba(190,10,10,.7)}
.gh-flash-heal{background:radial-gradient(ellipse at center,transparent 45%,rgba(255,190,90,.42) 100%)}
.gh-lowhp{position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at center,transparent 50%,rgba(110,0,10,.5) 80%,rgba(60,0,6,.88) 100%)}
.gh-fade{position:absolute;inset:0;background:#000;opacity:0}
.gh-controls{position:absolute;left:24px;bottom:18px;font-size:13px;text-shadow:0 1px 3px #000}
.gh-controls-title{opacity:.75;letter-spacing:.08em}
.gh-controls-list{display:none;margin-top:6px;padding:8px 12px;background:rgba(0,0,0,.55);border:1px solid rgba(214,190,140,.25)}
.gh-controls.gh-open .gh-controls-list{display:block}
.gh-controls-row{display:flex;gap:14px;line-height:1.55}
.gh-controls-row b{min-width:170px;font-weight:600;color:#e6c27a}
.gh-toolbar{position:absolute;right:24px;top:20px;display:flex;align-items:center;gap:10px;pointer-events:auto}
`;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
const pct = (v: number): string => `${(clamp01(v) * 100).toFixed(2)}%`;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent: HTMLElement,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  parent.appendChild(node);
  return node;
};

/** Delayed damage trail: holds after a drop, then drains toward the current value. */
class TrailingValue {
  private trail = 1;
  private last = 1;
  private delay = 0;

  step(value: number, dt: number): number {
    if (value < this.last - 1e-4) this.delay = 0.55;
    this.last = value;
    if (value >= this.trail) {
      this.trail = value;
    } else if (this.delay > 0) {
      this.delay -= dt;
    } else {
      this.trail = Math.max(value, this.trail - dt * 0.35);
    }
    return this.trail;
  }

  snap(value: number): void {
    this.trail = value;
    this.last = value;
    this.delay = 0;
  }
}

interface LogLine {
  readonly node: HTMLDivElement;
  age: number;
}

/** Dark-fantasy HUD overlay built from plain DOM and one injected stylesheet. */
export class GameHUD {
  /** Top-right strip for small interactive widgets such as the audio controls. Receives pointer events. */
  readonly toolbar: HTMLDivElement;

  private readonly style: HTMLStyleElement;
  private readonly root: HTMLDivElement;
  private readonly flaskName: string;
  private readonly hpFill: HTMLDivElement;
  private readonly hpTrail: HTMLDivElement;
  private readonly staminaBar: HTMLDivElement;
  private readonly staminaFill: HTMLDivElement;
  private readonly staminaTrail: HTMLDivElement;
  private readonly staminaMark: HTMLDivElement;
  private readonly flaskBadge: HTMLDivElement;
  private readonly flaskLabel: HTMLSpanElement;
  private readonly logEl: HTMLDivElement;
  private readonly bossEl: HTMLDivElement;
  private readonly bossName: HTMLDivElement;
  private readonly bossFill: HTMLDivElement;
  private readonly bossTrail: HTMLDivElement;
  private readonly bossPoise: HTMLDivElement;
  private readonly bossPoiseTrack: HTMLDivElement;
  private readonly bossPoiseLabel: HTMLDivElement;
  private readonly promptEl: HTMLDivElement;
  private readonly reticleEl: HTMLDivElement;
  private readonly bannerEl: HTMLDivElement;
  private readonly bannerText: HTMLDivElement;
  private readonly damageEl: HTMLDivElement;
  private readonly healEl: HTMLDivElement;
  private readonly lowHpEl: HTMLDivElement;
  private readonly fadeEl: HTMLDivElement;
  private readonly controlsEl: HTMLDivElement;
  private readonly hpTrailing = new TrailingValue();
  private readonly bossTrailing = new TrailingValue();
  private readonly staminaTrailing = new TrailingValue();
  private readonly lines: LogLine[] = [];
  private bossVisible = false;
  private bossNameText = '';
  private flaskText = '';
  private promptText: string | null = null;
  private activeBanner: { kind: BannerKind; time: number } | null = null;
  private damageFlash = 0;
  private healFlash = 0;

  constructor(options: GameHudOptions = {}) {
    const parent = options.parent ?? document.body;
    this.flaskName = options.flaskName ?? 'Crimson Flask';

    this.style = document.createElement('style');
    this.style.dataset['gameHud'] = 'true';
    this.style.textContent = STYLE;
    document.head.appendChild(this.style);

    this.root = el('div', 'gh-root', parent);

    const player = el('div', 'gh-player', this.root);
    const hpBar = el('div', 'gh-bar gh-hp', player);
    this.hpTrail = el('div', 'gh-trail', hpBar);
    this.hpFill = el('div', 'gh-hp-fill', hpBar);
    el('div', 'gh-ticks', hpBar);
    this.staminaBar = el('div', 'gh-bar gh-stamina', player);
    this.staminaTrail = el('div', 'gh-trail gh-sta-trail', this.staminaBar);
    this.staminaFill = el('div', 'gh-sta-fill', this.staminaBar);
    this.staminaMark = el('div', 'gh-sta-mark', this.staminaBar);
    this.staminaBar.addEventListener('animationend', (event) => {
      if (event.animationName === 'gh-deny') this.staminaBar.classList.remove('gh-deny');
    });
    this.flaskBadge = el('div', 'gh-flask', player);
    const icon = el('span', 'gh-flask-icon', this.flaskBadge);
    icon.innerHTML = FLASK_SVG;
    this.flaskLabel = el('span', 'gh-flask-label', this.flaskBadge);
    this.logEl = el('div', 'gh-log', player);

    this.bossEl = el('div', 'gh-boss', this.root);
    this.bossName = el('div', 'gh-boss-name', this.bossEl);
    const bossBar = el('div', 'gh-bar gh-boss-hp', this.bossEl);
    this.bossTrail = el('div', 'gh-trail', bossBar);
    this.bossFill = el('div', 'gh-hp-fill', bossBar);
    el('div', 'gh-ticks', bossBar);
    const poiseTrack = el('div', 'gh-poise', this.bossEl);
    this.bossPoiseTrack = poiseTrack;
    this.bossPoise = el('div', '', poiseTrack);
    this.bossPoiseLabel = el('div', 'gh-poise-label', this.bossEl, 'Posture broken');

    this.promptEl = el('div', 'gh-prompt', this.root);
    this.reticleEl = el('div', 'gh-reticle', this.root);
    this.lowHpEl = el('div', 'gh-lowhp', this.root);
    this.damageEl = el('div', 'gh-flash gh-flash-damage', this.root);
    this.healEl = el('div', 'gh-flash gh-flash-heal', this.root);
    this.bannerEl = el('div', 'gh-banner', this.root);
    this.bannerText = el('div', 'gh-banner-text', this.bannerEl);
    this.fadeEl = el('div', 'gh-fade', this.root);

    this.toolbar = el('div', 'gh-toolbar', this.root);
    this.controlsEl = el('div', 'gh-controls', this.root);
    el('div', 'gh-controls-title', this.controlsEl, '[H] Controls');
    const list = el('div', 'gh-controls-list', this.controlsEl);
    for (const [keys, action] of options.controls ?? DEFAULT_CONTROLS) {
      const row = el('div', 'gh-controls-row', list);
      el('b', '', row, keys);
      el('span', '', row, action);
    }
    this.controlsEl.classList.toggle('gh-open', options.showControls ?? true);
  }

  update(frame: GameHudFrame, dt: number): void {
    this.updatePlayer(frame.player, dt);
    this.updateBoss(frame.boss, dt);
    this.updateReticle(frame.reticle);
    this.updatePrompt(frame.prompt);
    this.updateBanner(dt);
    this.updateFlashes(dt);
    this.updateLog(dt);
  }

  log(message: string): void {
    const node = el('div', '', this.logEl, message);
    this.lines.push({ node, age: 0 });
    while (this.lines.length > 6) this.lines.shift()?.node.remove();
    console.debug(`[game] ${message}`);
  }

  /** Full-screen fade-in / hold / fade-out banner; replaces any banner already showing. */
  banner(kind: BannerKind, text?: string): void {
    this.bannerText.textContent = text ?? BANNERS[kind].text;
    this.bannerEl.className = `gh-banner gh-${kind}`;
    this.bannerEl.style.opacity = '0';
    this.activeBanner = { kind, time: 0 };
  }

  toggleControls(): boolean {
    return this.controlsEl.classList.toggle('gh-open');
  }

  setControlsVisible(visible: boolean): void {
    this.controlsEl.classList.toggle('gh-open', visible);
  }

  flashDamage(): void {
    this.damageFlash = 1;
  }

  flashHeal(): void {
    this.healFlash = 1;
  }

  /**
   * Low-HP edge vignette. `strength` (0..1) is how deep the warning is, `pulse` (0..1) is the current heartbeat
   * envelope; the overlay breathes between 40% and 100% of its strength. Pass 0 to hide it.
   */
  setLowHealth(strength: number, pulse: number): void {
    const s = clamp01(strength);
    this.lowHpEl.style.opacity = s <= 0 ? '0' : (s * (0.4 + 0.6 * clamp01(pulse))).toFixed(3);
  }

  /** Red shake on the stamina bar: an action was refused for lack of stamina (or the player just ran dry). */
  pulseStamina(): void {
    this.staminaBar.classList.remove('gh-deny');
    void this.staminaBar.offsetWidth; // restart the animation if it is already running
    this.staminaBar.classList.add('gh-deny');
  }

  /** Black overlay used for the death-to-respawn transition (0 = clear, 1 = black). */
  setScreenFade(alpha: number): void {
    this.fadeEl.style.opacity = String(clamp01(alpha));
  }

  dispose(): void {
    this.root.remove();
    this.style.remove();
  }

  private updatePlayer(p: PlayerHudState, dt: number): void {
    const hp = p.maxHp > 0 ? p.hp / p.maxHp : 0;
    this.hpFill.style.width = pct(hp);
    this.hpTrail.style.width = pct(this.hpTrailing.step(clamp01(hp), dt));

    const stamina = p.maxStamina > 0 ? p.stamina / p.maxStamina : 0;
    this.staminaFill.style.width = pct(stamina);
    this.staminaTrail.style.width = pct(this.staminaTrailing.step(clamp01(stamina), dt));
    this.staminaMark.style.left = pct(p.staminaRecover ?? 0);
    this.staminaBar.classList.toggle('gh-exhausted', p.exhausted ?? p.stamina <= 0.5);

    const text = `${this.flaskName}: ${p.flasks}/${p.maxFlasks} [R]`;
    if (text !== this.flaskText) {
      this.flaskText = text;
      this.flaskLabel.textContent = text;
    }
    this.flaskBadge.classList.toggle('gh-empty', p.flasks <= 0);
  }

  private updateBoss(boss: BossBarState | null, dt: number): void {
    const visible = boss !== null;
    if (boss) {
      const hp = clamp01(boss.maxHp > 0 ? boss.hp / boss.maxHp : 0);
      if (!this.bossVisible) this.bossTrailing.snap(hp);
      if (boss.name !== this.bossNameText) {
        this.bossNameText = boss.name;
        this.bossName.textContent = boss.name;
      }
      this.bossFill.style.width = pct(hp);
      this.bossTrail.style.width = pct(this.bossTrailing.step(hp, dt));
      // Posture builds up: the bar fills as the poise meter drains, glows hot near the break and locks full while broken.
      const broken = boss.broken === true;
      const posture = broken ? 1 : boss.maxPoise > 0 ? 1 - boss.poise / boss.maxPoise : 0;
      this.bossPoise.style.width = pct(posture);
      this.bossPoiseTrack.classList.toggle('gh-broken', broken);
      this.bossPoiseTrack.classList.toggle('gh-hot', !broken && posture >= 0.7);
      const guarding = boss.guarding === true && !broken;
      this.bossPoiseLabel.classList.toggle('gh-on', broken || guarding);
      this.bossPoiseLabel.classList.toggle('gh-guard', guarding);
      this.bossPoiseLabel.textContent = broken
        ? (boss.riposteReady === true ? 'Critical open' : 'Posture broken')
        : 'Guarding';
    }
    if (visible !== this.bossVisible) {
      this.bossVisible = visible;
      this.bossEl.classList.toggle('gh-on', visible);
    }
  }

  private updateReticle(r: ReticleState): void {
    this.reticleEl.style.display = r.visible ? 'block' : 'none';
    if (r.visible) {
      this.reticleEl.style.transform = `translate(${r.x * window.innerWidth}px, ${r.y * window.innerHeight}px)`;
    }
  }

  private updatePrompt(prompt: string | null): void {
    if (prompt !== this.promptText) {
      this.promptText = prompt;
      if (prompt !== null) {
        this.promptEl.textContent = '';
        const match = /^\[(.+?)\]\s*(.*)$/.exec(prompt);
        if (match) {
          el('span', 'gh-key', this.promptEl, match[1] ?? '');
          this.promptEl.appendChild(document.createTextNode(match[2] ?? ''));
        } else {
          this.promptEl.textContent = prompt;
        }
      }
    }
    this.promptEl.classList.toggle('gh-on', prompt !== null);
  }

  private updateBanner(dt: number): void {
    const current = this.activeBanner;
    if (!current) return;
    current.time += dt;
    const spec = BANNERS[current.kind];
    const total = spec.fadeIn + spec.hold + spec.fadeOut;
    const t = current.time;
    let opacity: number;
    if (t < spec.fadeIn) opacity = t / spec.fadeIn;
    else if (t < spec.fadeIn + spec.hold) opacity = 1;
    else if (t < total) opacity = 1 - (t - spec.fadeIn - spec.hold) / spec.fadeOut;
    else opacity = 0;
    this.bannerEl.style.opacity = opacity.toFixed(3);
    this.bannerText.style.transform = `scale(${(1 + 0.05 * Math.min(1, t / total)).toFixed(4)})`;
    if (t >= total) this.activeBanner = null;
  }

  private updateFlashes(dt: number): void {
    if (this.damageFlash > 0) {
      this.damageFlash = Math.max(0, this.damageFlash - dt * 3);
      this.damageEl.style.opacity = this.damageFlash.toFixed(3);
    }
    if (this.healFlash > 0) {
      this.healFlash = Math.max(0, this.healFlash - dt * 1.6);
      this.healEl.style.opacity = this.healFlash.toFixed(3);
    }
  }

  private updateLog(dt: number): void {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const line = this.lines[i];
      if (!line) continue;
      line.age += dt;
      if (line.age > 6.5) {
        line.node.remove();
        this.lines.splice(i, 1);
      } else {
        line.node.style.opacity = line.age > 5 ? String(Math.max(0, 1 - (line.age - 5) / 1.5)) : '1';
      }
    }
  }
}