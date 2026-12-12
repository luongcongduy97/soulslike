// src/utils/math.ts
const TAU = Math.PI * 2;

export const wrapAngle = (angle: number): number => {
  const a = (angle + Math.PI) % TAU;
  return (a < 0 ? a + TAU : a) - Math.PI;
};

export const dampAngle = (current: number, target: number, rate: number, dt: number): number =>
  current + wrapAngle(target - current) * (1 - Math.exp(-rate * dt));

export interface DampState {
  velocity: number;
}

/**
 * Critically damped spring toward `target` (Unity-style SmoothDamp): no overshoot, and the speed never exceeds
 * `maxSpeed`. Keep one `DampState` per damped value and pass it every frame.
 */
export const smoothDamp = (
  current: number,
  target: number,
  state: DampState,
  smoothTime: number,
  maxSpeed: number,
  dt: number,
): number => {
  if (dt <= 0) return current;
  const time = Math.max(1e-4, smoothTime);
  const omega = 2 / time;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const maxChange = maxSpeed * time;
  const change = Math.max(-maxChange, Math.min(maxChange, current - target));
  const adjustedTarget = current - change;
  const temp = (state.velocity + omega * change) * dt;
  state.velocity = (state.velocity - omega * temp) * decay;
  let out = adjustedTarget + (change + temp) * decay;
  if ((target - current > 0) === (out > target)) {
    out = target;
    state.velocity = (out - target) / dt;
  }
  return out;
};

/** `smoothDamp` for angles: always takes the short way round. */
export const smoothDampAngle = (
  current: number,
  target: number,
  state: DampState,
  smoothTime: number,
  maxSpeed: number,
  dt: number,
): number => wrapAngle(current + smoothDamp(0, wrapAngle(target - current), state, smoothTime, maxSpeed, dt));

export const turnToward = (current: number, target: number, maxStep: number): number => {
  const delta = wrapAngle(target - current);
  return Math.abs(delta) <= maxStep ? target : current + Math.sign(delta) * maxStep;
};