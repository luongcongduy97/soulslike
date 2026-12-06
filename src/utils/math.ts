// src/utils/math.ts
const TAU = Math.PI * 2;

export const wrapAngle = (angle: number): number => {
  const a = (angle + Math.PI) % TAU;
  return (a < 0 ? a + TAU : a) - Math.PI;
};

export const dampAngle = (current: number, target: number, rate: number, dt: number): number =>
  current + wrapAngle(target - current) * (1 - Math.exp(-rate * dt));

export const turnToward = (current: number, target: number, maxStep: number): number => {
  const delta = wrapAngle(target - current);
  return Math.abs(delta) <= maxStep ? target : current + Math.sign(delta) * maxStep;
};