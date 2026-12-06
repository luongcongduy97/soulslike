// src/ui/BossHud.ts
export interface BossHudSource {
  readonly name: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly poise: number;
  readonly maxPoise: number;
  readonly isEngaged: boolean;
}

const makeEl = (parent: HTMLElement, css: string): HTMLDivElement => {
  const el = document.createElement('div');
  el.style.cssText = css;
  parent.appendChild(el);
  return el;
};

/** Bottom-centre boss health and poise bars plus a centre-screen banner. */
export class BossHud {
  private readonly root: HTMLDivElement;
  private readonly nameEl: HTMLDivElement;
  private readonly lagFill: HTMLDivElement;
  private readonly hpFill: HTMLDivElement;
  private readonly poiseFill: HTMLDivElement;
  private readonly bannerEl: HTMLDivElement;
  private lag = 1;
  private bannerTimer = 0;

  constructor(parent: HTMLElement = document.body) {
    this.root = makeEl(
      parent,
      'position:fixed;left:50%;bottom:48px;width:min(560px,70vw);transform:translateX(-50%);opacity:0;transition:opacity .4s;pointer-events:none;user-select:none;z-index:10;font:13px/1.4 Georgia,serif;color:#e6dcc8',
    );
    this.nameEl = makeEl(this.root, 'margin-bottom:4px;letter-spacing:.12em;text-shadow:0 1px 3px #000');
    const track = makeEl(this.root, 'position:relative;height:12px;background:rgba(0,0,0,.65);border:1px solid rgba(230,220,200,.35)');
    this.lagFill = makeEl(track, 'position:absolute;inset:0 auto 0 0;width:100%;background:#c9a24a');
    this.hpFill = makeEl(track, 'position:absolute;inset:0 auto 0 0;width:100%;background:#9b1c1c');
    const poiseTrack = makeEl(this.root, 'height:4px;margin-top:3px;background:rgba(0,0,0,.55)');
    this.poiseFill = makeEl(poiseTrack, 'height:100%;width:100%;background:#7fb2e8');
    this.bannerEl = makeEl(
      parent,
      'position:fixed;left:0;right:0;top:38%;text-align:center;font:600 40px Georgia,serif;letter-spacing:.2em;color:#d9b45a;text-shadow:0 0 18px #000,0 2px 4px #000;opacity:0;transition:opacity .8s;pointer-events:none;z-index:11',
    );
  }

  update(source: BossHudSource, dt: number): void {
    this.root.style.opacity = source.isEngaged ? '1' : '0';
    this.nameEl.textContent = source.name.toUpperCase();
    const hp = source.hp / source.maxHp;
    this.hpFill.style.width = `${hp * 100}%`;
    this.lag = hp < this.lag ? Math.max(hp, this.lag - dt * 0.25) : hp;
    this.lagFill.style.width = `${this.lag * 100}%`;
    this.poiseFill.style.width = `${(source.poise / source.maxPoise) * 100}%`;

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.style.opacity = '0';
    }
  }

  banner(text: string, seconds = 3.5): void {
    this.bannerEl.textContent = text;
    this.bannerEl.style.opacity = '1';
    this.bannerTimer = seconds;
  }

  dispose(): void {
    this.root.remove();
    this.bannerEl.remove();
  }
}