// src/ui/CombatHud.ts
import type { CombatController } from '@/combat/CombatController';

const MAX_LOG_LINES = 8;

const makeEl = (parent: HTMLElement, css: string): HTMLDivElement => {
  const el = document.createElement('div');
  el.style.cssText = css;
  parent.appendChild(el);
  return el;
};

export class CombatHud {
  private readonly root: HTMLDivElement;
  private readonly hpFill: HTMLDivElement;
  private readonly staminaFill: HTMLDivElement;
  private readonly poiseFill: HTMLDivElement;
  private readonly stateEl: HTMLDivElement;
  private readonly logEl: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly lines: string[] = [];
  private vignetteTimer = 0;

  constructor(parent: HTMLElement = document.body) {
    this.root = makeEl(parent, 'position:fixed;left:16px;top:16px;width:260px;font:12px/1.4 monospace;color:#eee;pointer-events:none;user-select:none;z-index:10');
    const bar = (color: string, height: number): HTMLDivElement => {
      const track = makeEl(this.root, `height:${height}px;margin-bottom:4px;background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.25)`);
      return makeEl(track, `height:100%;width:100%;background:${color}`);
    };
    this.hpFill = bar('#b3262d', 14);
    this.staminaFill = bar('#3fae5b', 10);
    this.poiseFill = bar('#c9a227', 4);
    this.stateEl = makeEl(this.root, 'margin:4px 0 8px;text-shadow:0 1px 2px #000');
    this.logEl = makeEl(this.root, 'white-space:pre;text-shadow:0 1px 2px #000;opacity:.9');
    this.vignette = makeEl(document.body, 'position:fixed;inset:0;pointer-events:none;opacity:0;z-index:9;box-shadow:inset 0 0 160px 40px rgba(200,0,0,.65)');
  }

  update(combat: CombatController, dt: number): void {
    const { config } = combat;
    this.hpFill.style.width = `${(100 * combat.hp) / config.maxHp}%`;
    this.staminaFill.style.width = `${(100 * combat.stamina) / config.maxStamina}%`;
    this.staminaFill.style.background = combat.stamina <= 0 ? '#8a8a8a' : '#3fae5b';
    this.poiseFill.style.width = `${(100 * combat.poise) / config.maxPoise}%`;
    this.stateEl.textContent = `${combat.state.toUpperCase()}${combat.currentStep ? ` (${combat.currentStep.id})` : ''}${combat.isInvulnerable ? ' [I-FRAMES]' : ''}${combat.isInHitstop ? ' [HITSTOP]' : ''}`;
    if (this.vignetteTimer > 0) {
      this.vignetteTimer = Math.max(0, this.vignetteTimer - dt);
      this.vignette.style.opacity = String(this.vignetteTimer / 0.35);
    }
  }

  log(message: string): void {
    this.lines.push(message);
    if (this.lines.length > MAX_LOG_LINES) this.lines.shift();
    this.logEl.textContent = this.lines.join('\n');
    console.debug(`[combat] ${message}`);
  }

  flashDamage(): void {
    this.vignetteTimer = 0.35;
  }

  dispose(): void {
    this.root.remove();
    this.vignette.remove();
  }
}