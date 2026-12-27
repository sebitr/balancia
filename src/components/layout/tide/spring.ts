/** One value pulled towards a target by a damped spring. */
export type Spring = {
  /** Where it is. */
  x: number;
  /** How fast it is moving, per second. */
  v: number;
  /** Where it is going. Change it mid-move: the spring turns round, it never restarts. */
  to: number;
  stiffness: number;
  damping: number;
};

/** Longest slice of time integrated at once; larger ones make a stiff spring diverge. */
const MAX_STEP_S = 0.004;
/** A tab in the background returns with a huge gap: resume the move rather than skip it. */
const MAX_FRAME_S = 0.034;

export function createSpring(
  x: number,
  stiffness: number,
  damping: number,
): Spring {
  return { x, v: 0, to: x, stiffness, damping };
}

/** Moves every spring on by one frame of `seconds`. */
export function advanceSprings(springs: readonly Spring[], seconds: number) {
  let left = Math.min(MAX_FRAME_S, Math.max(0, seconds));
  while (left > 0) {
    const dt = Math.min(MAX_STEP_S, left);
    for (const spring of springs) {
      spring.v +=
        ((spring.to - spring.x) * spring.stiffness -
          spring.v * spring.damping) *
        dt;
      spring.x += spring.v * dt;
    }
    left -= dt;
  }
}

/** True once a spring is close enough to its target, and slow enough, to stop drawing it. */
export function isAtRest({ x, v, to }: Spring) {
  return Math.abs(v) <= 0.4 && Math.abs(to - x) <= 0.004;
}

/** Puts a spring on its target at once, with no movement left in it. */
export function settleSpring(spring: Spring) {
  spring.x = spring.to;
  spring.v = 0;
}
