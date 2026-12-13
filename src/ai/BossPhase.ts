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
    const speed = p.attackSpeedScale;
    const quicker = (seconds: number): number => seconds / speed;
    const tuned: BossAttackConfig = {
      ...base,
      // Everything that plays out in time runs `speed` times faster, so the telegraph, the strike and the clip fitted
      // to it all agree. The forward step keeps its distance: speed up by the same factor it is shortened by.
      telegraphTime: quicker(base.telegraphTime),
      duration: quicker(base.duration),
      swingStart: quicker(base.swingStart),
      swingEnd: quicker(base.swingEnd),
      hitWindow: [quicker(base.hitWindow[0]), quicker(base.hitWindow[1])],
      stepSpeed: base.stepSpeed * speed,
      stepStart: quicker(base.stepStart),
      stepDuration: quicker(base.stepDuration),
      recoveryTime: base.recoveryTime * p.recoveryScale,
      damage: base.damage * (scale?.damage ?? 1),
      poiseDamage: base.poiseDamage * (scale?.poise ?? 1),
      shape: scale?.size !== undefined ? scaleShape(base.shape, scale.size) : base.shape,
    };
    standard.set(base.id, tuned);
    // A chained follow-up winds up quicker still, but never faster than `minChainTelegraph` (and never slower than the standard one).
    const chainedTelegraph = Math.min(tuned.telegraphTime, Math.max(p.minChainTelegraph, tuned.telegraphTime * p.chainTelegraphScale));
    chained.set(base.id, { ...tuned, telegraphTime: chainedTelegraph });
  }

  // Phase-2-only attacks are authored at phase-2 speed already: they join the pool as they are, and never chain.
  for (const extra of p.extraAttacks) standard.set(extra.id, extra);

  return { standard, chained };
};