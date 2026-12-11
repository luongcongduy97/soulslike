// src/ai/BossPhase.ts
import type { BossAttackConfig, BossConfig, BossHitShape } from '@/ai/BossTypes';

export interface Phase2Attacks {
  /** Phase-2 version of each attack, by id: faster recovery plus any per-attack scaling (the slam hits wider and harder). */
  readonly standard: ReadonlyMap<string, BossAttackConfig>;
  /** The same attacks with the shortened wind-up used when they are chained straight off another attack. */
  readonly chained: ReadonlyMap<string, BossAttackConfig>;
}

const scaleShape = (shape: BossHitShape, factor: number): BossHitShape => {
  switch (shape.kind) {
    case 'arc':
      return { ...shape, range: shape.range * factor };
    case 'circle':
      return { ...shape, radius: shape.radius * factor };
    case 'line':
      return { ...shape, length: shape.length * factor };
  }
};

/**
 * Builds the tuned copies once, up front. They are ordinary `BossAttackConfig`s (same ids, same hit windows), so every
 * consumer (the rig, the VFX, the audio) works on them unchanged and the telegraph, hit shape and visuals always agree.
 */
export const buildPhase2Attacks = (config: BossConfig): Phase2Attacks => {
  const p = config.phase2;
  const standard = new Map<string, BossAttackConfig>();
  const chained = new Map<string, BossAttackConfig>();

  for (const base of config.attacks) {
    const scale = p.attackScale[base.id];
    const tuned: BossAttackConfig = {
      ...base,
      recoveryTime: base.recoveryTime * p.recoveryScale,
      damage: base.damage * (scale?.damage ?? 1),
      poiseDamage: base.poiseDamage * (scale?.poise ?? 1),
      shape: scale?.size !== undefined ? scaleShape(base.shape, scale.size) : base.shape,
    };
    standard.set(base.id, tuned);
    chained.set(base.id, { ...tuned, telegraphTime: base.telegraphTime * p.chainTelegraphScale });
  }

  return { standard, chained };
};