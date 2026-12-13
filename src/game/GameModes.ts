// src/game/GameModes.ts
import type { GameDifficulty } from '@/ai/BossDifficulty';

export interface ModeSnapshot {
  readonly difficulty: GameDifficulty;
  /** Sparring: the player cannot die, vitals refill, and nothing earned counts. */
  readonly practice: boolean;
  /** The boss has been felled outside practice: Inner Warden (NG+) is unlocked. */
  readonly cleared: boolean;
}

type ModeListener = (snapshot: ModeSnapshot) => void;

/**
 * The player's mode settings. They are settings, not per-run state, so they deliberately survive rest and respawn:
 * `main.ts` applies them to the boss and the combat controller from the world-reset hook. `cleared` is in-memory
 * for now (Step 10.3 persists it). `reset()` returns everything to defaults and is for tests / hot reload only.
 */
export class GameModes {
  private _difficulty: GameDifficulty = 'standard';
  private _practice = false;
  private _cleared = false;
  private readonly listeners = new Set<ModeListener>();

  get difficulty(): GameDifficulty { return this._difficulty; }
  get practice(): boolean { return this._practice; }
  get cleared(): boolean { return this._cleared; }

  get snapshot(): ModeSnapshot {
    return { difficulty: this._difficulty, practice: this._practice, cleared: this._cleared };
  }

  onChange(listener: ModeListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Flips Ashen Warden / Inner Warden. Returns false (and changes nothing) while Inner Warden is still locked. */
  toggleDifficulty(): boolean {
    if (!this._cleared) return false;
    this._difficulty = this._difficulty === 'standard' ? 'innerWarden' : 'standard';
    this.emit();
    return true;
  }

  togglePractice(): boolean {
    this._practice = !this._practice;
    this.emit();
    return this._practice;
  }

  /** First real clear: unlocks Inner Warden. */
  markCleared(): void {
    if (this._cleared) return;
    this._cleared = true;
    this.emit();
  }

  reset(): void {
    this._difficulty = 'standard';
    this._practice = false;
    this._cleared = false;
    this.emit();
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(): void {
    const snapshot = this.snapshot;
    for (const listener of this.listeners) listener(snapshot);
  }
}