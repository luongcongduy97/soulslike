// src/ai/BossDifficulty.ts
import { DEFAULT_BOSS_CONFIG, createBossConfig } from '@/ai/BossTypes';
import type { BossAttackConfig, BossConfig } from '@/ai/BossTypes';

/** `innerWarden` is the New Game+ boss: unlocked by the first (non-practice) clear. */
export type GameDifficulty = 'standard' | 'innerWarden';

export const DIFFICULTY_LABEL: Readonly<Record<GameDifficulty, string>> = {
  standard: 'Ashen Warden',
  innerWarden: 'Inner Warden (NG+)',
};

/** Hits harder and winds up a little faster; the telegraph stays readable (never below ~0.6 s for the base moves). */
const sharpen = (attack: BossAttackConfig): BossAttackConfig => ({
  ...attack,
  telegraphTime: attack.telegraphTime * 0.9,
  damage: Math.round(attack.damage * 1.3),
  poiseDamage: Math.round(attack.poiseDamage * 1.15),
});

/**
 * Builds the boss tuning for a difficulty. Attack ids, stagger length, move speeds and the roar length are left
 * alone on purpose: the boss rig and its animation clips were fitted to them.
 */
export const buildBossConfig = (difficulty: GameDifficulty): BossConfig => {
  if (difficulty === 'standard') return createBossConfig();
  const base = DEFAULT_BOSS_CONFIG;
  return createBossConfig({
    name: 'Inner Warden',
    maxHp: Math.round(base.maxHp * 1.5),
    maxPoise: Math.round(base.maxPoise * 1.15),
    poiseRegenPerSec: base.poiseRegenPerSec * 1.25,
    attackCooldown: [base.attackCooldown[0] * 0.75, base.attackCooldown[1] * 0.75],
    attacks: base.attacks.map(sharpen),
    guard: {
      ...base.guard,
      chance: Math.min(0.85, base.guard.chance + 0.15),
      cooldown: base.guard.cooldown * 0.8,
    },
    phase2: {
      ...base.phase2,
      hpFraction: 0.6,
      chainChance: 0.75,
      extraAttacks: base.phase2.extraAttacks.map(sharpen),
      burst: { ...base.phase2.burst, damage: Math.round(base.phase2.burst.damage * 1.3) },
    },
  });
};