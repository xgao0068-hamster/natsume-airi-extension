/**
 * The rules for dropping her on the edge of a window by hand: which top edge takes her, when the
 * hint becomes sure, and how fast she is thrown. Sizes are at size 1 and are multiplied by `k`.
 * Speeds are screen points per second.
 *
 * Only the rules are here. `character.ts` calls them while she is held, and the stage draws the
 * hint line and the board (`stage/src/seat-hint.ts`).
 */
import type { Rect, WindowRect } from './geometry'
import type { TrailPoint } from './physics'

import { exposed, velocity as releaseVelocity } from './physics'

export const SEAT = {
  /** The palm is this far above the fingertip in the older art. */
  contactDepth: 8,
  dragHead: 141,
  boardWidth: 121,
  boardDepth: 113,
  /** The opening time of the board, in seconds. */
  openTime: 0.17,
  /** The room above a top edge that she needs to stand on it: `97 + contactDepth`. */
  headroom: 97 + 8,
} as const

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** What the rules need to know from the outside. Both are false when not given. */
export interface SeatEnvironment {
  /** She stays on her own desktop. A full-screen app is then another desktop, not her place. */
  stayActive?: boolean
  /** Whether the front window of the screen is in a native full-screen space. */
  frontFullscreen?: (screen: ScreenFrames) => boolean
  /**
   * The highest places that she can reach, where the system keeps her window below the top of the work area:
   * `head` for the top of her head while she is held, and `seat` for the seat line while she sits.
   */
  reach?: { head: number, seat: number }
}

export interface ScreenFrames {
  /** The usable area, without the menu bar and the Dock. */
  frame: Rect
  /** The full screen. It defaults to `frame`. */
  fullFrame?: Rect
}

export interface Viewport extends Rect {
  fullscreen?: boolean
}

/**
 * The area that the seats use. A native full-screen space and a borderless window that covers the
 * whole screen both use the full screen. Other cases use the usable area. While she stays on her own
 * desktop, a full-screen app in front does not change the area of her desktop.
 */
export function viewport(screen: ScreenFrames, windows?: readonly WindowRect[], env: SeatEnvironment = {}): Viewport & { fullscreen: boolean } {
  let f = screen.frame
  const full = screen.fullFrame ?? f
  let fullscreen = !env.stayActive && (env.frontFullscreen?.(screen) ?? false)
  if (!fullscreen) {
    for (const w of windows ?? []) {
      if (w.opaque !== false && Math.abs(w.x - full.x) <= 1 && Math.abs(w.y - full.y) <= 1
        && Math.abs(w.w - full.w) <= 1 && Math.abs(w.h - full.h) <= 1) {
        fullscreen = true
        break
      }
    }
  }
  if (fullscreen)
    f = full
  return { x: f.x, y: f.y, w: f.w, h: f.h, fullscreen }
}

export interface SeatWindow extends WindowRect {
  /** The seat needs a window that can be stood on. */
  stand?: boolean
}

export interface SeatTarget {
  id: number
  pid?: number
  win: SeatWindow
  /** The centre of the character box. */
  x: number
  /** The top of the board, or the top edge when she sits on the edge. */
  y: number
  /** `true` when she sits on a board below the top edge, for a window at the top of the screen. */
  below: boolean
  viewport: Viewport
  fullscreen: boolean
  lo: number
  hi: number
  spanLo: number
  spanHi: number
}

/**
 * The seat that one exposed span of a window's top edge can offer, or `undefined`. `x` is the centre
 * of the character box. `heldHead` is the top of the head while she is held; leave it out when she
 * already sits there. `feet` is the sole of the foot. `boundId` limits the seat to one window.
 * `fixedBelow` forces the board (`true`) or the edge (`false`).
 */
export function target(
  wins: readonly SeatWindow[],
  scr: Viewport,
  k: number,
  x: number,
  heldHead: number | undefined,
  feet: number,
  boundId?: number,
  fixedBelow?: boolean,
  env: SeatEnvironment = {},
): SeatTarget | undefined {
  // A full-screen desktop is not her place while she stays on her own desktop.
  if (scr.fullscreen && env.stayActive)
    return undefined
  let best: SeatTarget | undefined
  let bestCost: number | undefined
  const half = SEAT.boardWidth * k / 2
  const width = half + 8 * k
  for (const [i, w] of wins.entries()) {
    const gap = w.y - scr.y
    // Too near the top for her head, or for her window: she sits on the board below the edge.
    const room = Math.max(SEAT.headroom * k, env.reach ? env.reach.seat - scr.y : 0)
    let below = fixedBelow ?? gap < room
    if (scr.fullscreen)
      below = true
    const y = below ? Math.max(w.y + SEAT.boardDepth * k, env.reach?.seat ?? Number.NEGATIVE_INFINITY) : w.y
    const minY = below ? w.y : w.y - SEAT.headroom * k
    const maxY = y + 48 * k
    // The distance limit is 22 for the board, which is not scaled by `k`, and 60 * k for the edge.
    // For the board her head is near the top edge of the window. An edge that she cannot reach counts from the
    // highest place of her head, so a head between the edge and that place is on it.
    const lowest = Math.max(w.y, env.reach?.head ?? w.y)
    const dist = heldHead !== undefined ? (below ? Math.max(w.y - heldHead, heldHead - lowest, 0) : Math.abs(feet - w.y)) : 0
    if (w.stand && w.opaque !== false && gap >= -1 && (below || gap >= SEAT.headroom * k)
      && (boundId === undefined || w.id === boundId) && maxY <= scr.y + scr.h && maxY <= w.y + w.h
      && dist <= (below ? 22 : 60 * k)) {
      const spans = exposed(wins, i, Math.max(scr.x, w.x), Math.min(scr.x + scr.w, w.x + w.w), minY, maxY)
      for (const span of spans) {
        const lo = span[0] + width
        const hi = span[1] - width
        if (lo <= hi) {
          const cx = clamp(x, lo, hi)
          const dx = Math.abs(cx - x)
          const cost = dx + dist
          if (dx <= 24 * k && (bestCost === undefined || cost < bestCost)) {
            bestCost = cost
            best = {
              id: w.id,
              pid: w.pid,
              win: w,
              x: cx,
              y,
              below,
              viewport: scr,
              fullscreen: scr.fullscreen === true,
              lo,
              hi,
              spanLo: span[0],
              spanHi: span[1],
            }
          }
        }
      }
    }
  }
  return best
}

export interface Pending {
  /** The pointer position when the wait began. */
  x: number
  y: number
  /** The time when the wait began, in seconds. */
  since: number
  target: SeatTarget
  /** `true` after the pointer has stayed for 0.15 seconds. */
  ready: boolean
}

/**
 * The hint becomes sure when the pointer stays for 0.15 seconds. The wait starts again when the
 * target is lost, when the window, the board or the edge changes, when the span no longer overlaps
 * the earlier one, or when the pointer moves more than 8 points. It updates `pending` in place and
 * returns it, or returns a new object when the wait starts again.
 */
export function confirm(pending: Pending | undefined, tgt: SeatTarget | undefined, pointer: { x: number, y: number }, t: number): Pending | undefined {
  if (!tgt)
    return undefined
  let p = pending
  if (!p || p.target.id !== tgt.id || p.target.pid !== tgt.pid || p.target.below !== tgt.below
    || Math.abs(p.target.y - tgt.y) > 1
    || Math.max(p.target.spanLo, tgt.spanLo) >= Math.min(p.target.spanHi, tgt.spanHi)
    || (pointer.x - p.x) ** 2 + (pointer.y - p.y) ** 2 > 8 ** 2) {
    p = { x: pointer.x, y: pointer.y, since: t, target: tgt, ready: false }
  }
  p.target = tgt
  p.ready = t - p.since + 1e-9 >= 0.15
  return p
}

/**
 * The throw velocity from the recent trail, faded to zero when the pointer has stopped: it is full
 * until 25 ms after the last point and zero after 115 ms, with a smooth step in between.
 */
export function velocity(trail: readonly TrailPoint[], t: number): [vx: number, vy: number] {
  const last = trail[trail.length - 1]
  if (!last)
    return [0, 0]
  const [vx, vy] = releaseVelocity(trail)
  const p = clamp((t - last.t - 0.025) / 0.09, 0, 1)
  const fresh = 1 - p * p * (3 - 2 * p)
  return [vx * fresh, vy * fresh]
}
