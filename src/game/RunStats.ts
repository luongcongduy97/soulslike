// src/game/RunStats.ts
import type { GameDifficulty } from '@/ai/BossDifficulty';
import type { BossEvent } from '@/ai/BossTypes';
import type { CombatController } from '@/combat/CombatController';
import type { CombatEvent } from '@/combat/CombatTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import type { GameModes } from '@/game/GameModes';

/** Everything the victory panel shows, and what Step 10.3 will compare against the saved records. */
export interface RunSummary {
  readonly bossName: string;
  readonly difficulty: GameDifficulty;
  readonly practice: boolean;
  /** Seconds from the boss waking up to its death (this attempt only). */
  readonly time: number;
  /** Times the player died fighting the boss before this win. */
  readonly deaths: number;
  readonly damageTaken: number;
  readonly hitsLanded: number;
  readonly parries: number;
  readonly ripostes: number;
  /** Attacks avoided with roll i-frames. */
  readonly dodges: number;
  readonly flasksUsed: number;
  /** Seconds into the fight when phase 2 began, or null if the boss died first. */
  readonly phase2At: number | null;
  readonly flawless: boolean;
}

export interface RunStatsOptions {
  combat: CombatController;
  boss: ArenaBoss;
  modes: GameModes;
  onVictory: (summary: RunSummary) => void;
}

/**
 * Collects the numbers for the victory panel from combat and boss events. The clock runs while the boss is awake.
 * The finished summary is built one `update()` after the boss dies, because the killing blow's own `hit` /
 * `riposteHit` event fires just after the boss's `died` event. Death count survives the respawn (it is the
 * "attempts before this win"); everything else restarts with the world, and a win clears the death count too.
 */
export class RunStats {
  private readonly o: RunStatsOptions;
  private readonly offCombat: () => void;
  private readonly offBoss: () => void;

  private fighting = false;
  private victoryPending = false;
  private won = false;
  private deaths = 0;
  private time = 0;
  private damageTaken = 0;
  private hits = 0;
  private parries = 0;
  private ripostes = 0;
  private dodges = 0;
  private flasks = 0;
  private phase2At: number | null = null;

  constructor(options: RunStatsOptions) {
    this.o = options;
    this.offCombat = options.combat.onEvent((event) => this.onCombat(event));
    this.offBoss = options.boss.onEvent((event) => this.onBoss(event));
  }

  /** Once per frame, after the physics step (that is where combat and boss events fire). */
  update(dt: number): void {
    if (this.victoryPending) {
      this.victoryPending = false;
      this.finish();
      return;
    }
    if (this.fighting) this.time += dt;
  }

  /** Rest / respawn: a fresh attempt. The death count is kept until a win has been reported. */
  reset(): void {
    this.fighting = false;
    this.victoryPending = false;
    this.time = 0;
    this.damageTaken = 0;
    this.hits = 0;
    this.parries = 0;
    this.ripostes = 0;
    this.dodges = 0;
    this.flasks = 0;
    this.phase2At = null;
    if (this.won) {
      this.won = false;
      this.deaths = 0;
    }
  }

  dispose(): void {
    this.offCombat();
    this.offBoss();
  }

  private onCombat(e: CombatEvent): void {
    // A pending victory still counts: the killing blow's `hit` / `riposteHit` fires right after the boss's `died`.
    if (!this.fighting && !this.victoryPending) return;
    switch (e.type) {
      case 'hit':
        if (e.target.id === this.o.boss.id && !e.result.dodged) this.hits += 1;
        break;
      case 'riposteHit':
        this.ripostes += 1;
        break;
      case 'damaged':
        this.damageTaken += e.amount;
        break;
      case 'parried':
        this.parries += 1;
        break;
      case 'dodgedAttack':
        this.dodges += 1;
        break;
      case 'flaskStarted':
        this.flasks += 1;
        break;
      case 'died':
        this.deaths += 1;
        this.fighting = false;
        break;
      default:
        break;
    }
  }

  private onBoss(e: BossEvent): void {
    switch (e.type) {
      case 'aggro':
        if (!this.won) this.fighting = true;
        break;
      case 'phaseTransition':
        if (this.fighting && this.phase2At === null) this.phase2At = this.time;
        break;
      case 'died':
        if (this.fighting) {
          this.fighting = false;
          this.victoryPending = true;
        }
        break;
      default:
        break;
    }
  }

  private finish(): void {
    const { boss, modes, onVictory } = this.o;
    this.won = true;
    onVictory({
      bossName: boss.name,
      difficulty: modes.difficulty,
      practice: modes.practice,
      time: this.time,
      deaths: this.deaths,
      damageTaken: Math.round(this.damageTaken),
      hitsLanded: this.hits,
      parries: this.parries,
      ripostes: this.ripostes,
      dodges: this.dodges,
      flasksUsed: this.flasks,
      phase2At: this.phase2At,
      flawless: this.damageTaken <= 0,
    });
  }
}