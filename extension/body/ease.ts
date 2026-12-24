/**
 * The way of the window from where it is to where she is now. Where she stands changes at once, and
 * the window gets there in a moment, so nothing jumps. The offset is what is still to go.
 */

export interface Ease {
  /** The place that she left, minus the place where she is, in points. `y` grows downward. */
  dx: number
  dy: number
  /** The clock at the start, in seconds. */
  start: number
  seconds: number
  /**
   * `settle` is a short move of its own: a drop falls faster as it goes, and a rise pushes a
   * little past the edge. `linear` fills the time between two samples of a window that moves.
   */
  shape: 'settle' | 'linear'
}

export const EASE = {
  shortest: 0.08,
  longest: 0.15,
  /** A move this long, in points, takes the longest time. */
  full: 120,
  /** How far a rise goes past its end, in points. */
  push: 6,
} as const

/** The time of a `settle` over this distance. */
export function settleSeconds(dx: number, dy: number): number {
  const share = Math.min(1, Math.hypot(dx, dy) / EASE.full)
  return EASE.shortest + (EASE.longest - EASE.shortest) * share
}

export function offsetAt(ease: Ease, now: number): { x: number, y: number, done: boolean } {
  const t = ease.seconds > 0 ? (now - ease.start) / ease.seconds : 1
  if (t >= 1 - 1e-9)
    return { x: 0, y: 0, done: true }
  const p = Math.max(0, t)
  if (ease.shape === 'linear')
    return { x: ease.dx * (1 - p), y: ease.dy * (1 - p), done: false }
  const side = 1 - p * p * (3 - 2 * p)
  // Above the end she drops. Below it she pushes herself up, a little past it.
  const y = ease.dy < 0 ? ease.dy * (1 - p * p) : ease.dy * side - (ease.dy > 1 ? EASE.push * Math.sin(Math.PI * p) * p : 0)
  return { x: ease.dx * side, y, done: false }
}
