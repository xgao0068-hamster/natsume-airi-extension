/**
 * Where she stands: the pure rules for the top edge of a window, and for a jump between windows.
 * The fall, the throw, and the push by a window are in `physics.ts`.
 *
 * All positions are screen points. The "box" is the character box (118 by 141 at size 1, times the
 * size multiplier). Its two sides are transparent, so the figure is only the middle part.
 */
import type { Rect } from './geometry'
import type { Segment } from './physics'

/** The left and right edge of the figure inside the box, at size 1. */
export const FIG = { l: 16, r: 103 } as const

function overlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

export type SeatFailure = 'card-too-narrow' | 'no-room-above' | 'would-cover-selection'

export type Placement
  = | { ok: true, x: number }
    | { ok: false, reason: SeatFailure }

export interface SeatOptions {
  /** The card. */
  card: Rect
  /** The usable area of the screen that has the card. */
  scr: Rect
  /** The left edge of the box now. */
  x: number
  /** The size multiplier. */
  k: number
  /** The height of the box. */
  bh: number
  /** The gap between the bottom of the box and the sole of the foot. */
  foot?: number
  /** A rectangle that she must not cover, such as the selection under an answer card. */
  avoid?: Rect
  /** `right` tries the right end of the card first. */
  prefer?: 'right'
}

/**
 * Where the left edge of the box goes when she sits on the top edge of a card. The foot is on the
 * outside of the top edge, so she does not hide the text or the buttons, and the figure stays within
 * the two sides of the card.
 */
export function seat(o: SeatOptions): Placement {
  const f = o.card
  const k = o.k
  const l = FIG.l * k
  const r = FIG.r * k
  const lo = f.x - l
  const hi = f.x + f.w - r
  if (hi < lo)
    return { ok: false, reason: 'card-too-narrow' }
  const foot = o.foot ?? 0
  const top = f.y + foot - o.bh
  if (top < o.scr.y)
    return { ok: false, reason: 'no-room-above' }
  const here = Math.max(lo, Math.min(hi, o.x))
  const candidates = o.prefer === 'right' ? [hi, here, lo] : [here, hi, lo]
  for (const x of candidates) {
    const figure: Rect = { x: x + l, y: top, w: r - l, h: o.bh - foot }
    if (!(o.avoid && overlap(figure, o.avoid)))
      return { ok: true, x }
  }
  return { ok: false, reason: 'would-cover-selection' }
}

/** The part of the left end of a top edge where she does not stand, because of the window buttons. */
export const LEFT = 90
/** The part of the right end of a top edge where she does not stand, because of the rounded corner. */
export const RIGHT = 20
/** A window narrower than this is not a place to stand. This module does not use the number. */
export const MINW = 300

export interface RangeOptions {
  win: Rect
  /** The usable area of the screen that has the top edge. */
  scr: Rect
  k: number
  bh: number
  foot?: number
}

export type RangeResult
  = | { ok: true, lo: number, hi: number }
    | { ok: false, reason: 'window-too-narrow' | 'no-room-above' }

/** The range of the left edge of the box on a window: the figure must be between `LEFT` and `RIGHT`. */
export function range(o: RangeOptions): RangeResult {
  const f = o.win
  const k = o.k
  const l = FIG.l * k
  const r = FIG.r * k
  const lo = f.x + LEFT - l
  const hi = f.x + f.w - RIGHT - r
  if (hi < lo)
    return { ok: false, reason: 'window-too-narrow' }
  if (f.y + (o.foot ?? 0) - o.bh < o.scr.y)
    return { ok: false, reason: 'no-room-above' }
  return { ok: true, lo, hi }
}

export type FollowResult
  = | { ok: true, x: number }
    | { ok: false, reason: 'window-too-narrow' | 'no-room-above' }

/** The window moved or changed its size. The left edge of the box keeps `dx` from the window's left edge, clamped to the range. */
export function follow(o: RangeOptions, dx: number): FollowResult {
  const r = range(o)
  if (!r.ok)
    return r
  return { ok: true, x: Math.max(r.lo, Math.min(r.hi, o.win.x + dx)) }
}

export type ShakeReason = 'too-fast' | 'back-and-forth'

export interface Shaker {
  readonly fast: number
  readonly window: number
  readonly turns: number
  /** Feeds the window position at time `t` in seconds. It returns a reason when the window is shaken off. */
  feed: (x: number, y: number, t: number) => ShakeReason | undefined
  reset: () => void
}

/**
 * Detects a window that is dragged too hard to keep her on it: the speed is over `fast` points per
 * second over a short span, or the horizontal direction changes `turns` times within `window` seconds.
 */
export function shaker(fast = 3000, window = 0.5, turns = 2): Shaker {
  const speedSpan = 0.05
  const samples: { x: number, y: number, t: number }[] = []
  let dir = 0
  let flips: number[] = []
  return {
    fast,
    window,
    turns,
    feed(x, y, t) {
      const last = samples.at(-1)
      if (last && t <= last.t)
        return undefined
      samples.push({ x, y, t })
      if (!last)
        return undefined

      // Window positions can arrive in batches. Compare with the nearest sample at least
      // 50 ms back so a short interval between snapshots cannot inflate the drag speed.
      while (samples[1] && t - samples[1].t >= speedSpan)
        samples.shift()
      const start = samples[0]!
      const elapsed = t - start.t
      if (elapsed >= speedSpan && Math.hypot(x - start.x, y - start.y) / elapsed > fast)
        return 'too-fast'

      const dx = x - last.x
      if (Math.abs(dx) >= 2) {
        const d = dx > 0 ? 1 : -1
        if (dir !== 0 && d !== dir)
          flips.push(t)
        dir = d
      }
      while (flips[0] !== undefined && t - flips[0] > window)
        flips.shift()
      if (flips.length >= turns)
        return 'back-and-forth'
      return undefined
    },
    reset() {
      samples.length = 0
      dir = 0
      flips = []
    },
  }
}

/** Returns true on the 1st, `n + 1`th, `2n + 1`th call, and so on: one call in `n` says something. */
export function every(n: number): () => boolean {
  let c = 0
  return () => {
    c = c + 1
    return c % n === 1
  }
}

/** The limits of a jump between windows. */
export const HOP = {
  /** The farthest horizontal reach. */
  reach: 500,
  /** The highest rise. */
  rise: 400,
  /** The deepest drop. */
  drop: 500,
  /** The duration in seconds. */
  sec: 0.4,
  /** How much higher than the higher end the top of the arc goes, at size 1. */
  lift: 40,
} as const

export interface HopTarget {
  segment: Segment
  /** The left edge of the box at the landing. */
  x: number
}

/**
 * Picks the nearest top edge that a jump can reach from the left edge `x` and the box bottom `y`.
 * It must belong to another window, be within `reach` horizontally and within `rise` and `drop`
 * vertically.
 */
export function hopTarget(segs: readonly Segment[], x: number, y: number, exceptId?: number): HopTarget | undefined {
  let best: Segment | undefined
  let bx = 0
  let bd: number | undefined
  for (const s of segs) {
    if (s.id !== exceptId && s.y >= y - HOP.rise && s.y <= y + HOP.drop) {
      const tx = Math.max(s.lo, Math.min(s.hi, x))
      const d = Math.abs(tx - x)
      if (d > 0 && d <= HOP.reach && (bd === undefined || d < bd)) {
        best = s
        bx = tx
        bd = d
      }
    }
  }
  return best ? { segment: best, x: bx } : undefined
}

/**
 * A point on the arc of a jump, for `t` from 0 to 1, from `(x0, y0)` to `(x1, y1)`. It is a quadratic
 * Bezier curve with the control point chosen so that the top of the arc is about `h` points above the
 * higher end.
 */
export function arc(x0: number, y0: number, x1: number, y1: number, t: number, h: number): [x: number, y: number] {
  const top = Math.min(y0, y1) - h
  const cy = 2 * top - (y0 + y1) / 2
  const u = 1 - t
  return [x0 + (x1 - x0) * t, u * u * y0 + 2 * u * t * cy + t * t * y1]
}

/** Fast at first, slow at the end. */
export function easeOut(t: number): number {
  return 1 - (1 - t) ** 3
}

/** Slow at first, fast at the end. */
export function easeIn(t: number): number {
  return t * t
}
