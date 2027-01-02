/**
 * The pure rules for windows: which window covers her, and whether two window positions are the same. The
 * tracker that follows the window she stands on is in `window-tracker.ts`.
 */
import type { Rect, WindowRect } from './geometry'

/**
 * In a native full-screen space, the menu bar can slide in. The application then opens its own toolbar
 * as a separate window in front of the full-screen window. That toolbar is the title bar of the window
 * she stands on, so it does not cover her. `h` allows room for tabs and a bookmarks bar. `top` is the
 * height that the sliding menu bar takes.
 */
export const TOOLBAR = { h: 160, top: 50 } as const

/** Whether `w` is the own toolbar of the window `seat`: the same process, the same left edge and width, short, and at the top. */
export function ownToolbar(seat: WindowRect, w: WindowRect): boolean {
  return seat.pid !== undefined && w.pid === seat.pid && Math.abs(w.x - seat.x) <= 1 && Math.abs(w.w - seat.w) <= 1
    && w.h <= TOOLBAR.h && w.y <= seat.y + TOOLBAR.top
}

/**
 * Whether one window of `front` covers at least half of the area of `seat`. A menu, a notice, the control bar
 * of a player, and a small window stay below that.
 */
export function coversMost(seat: Rect, front: readonly Rect[]): boolean {
  return front.some((w) => {
    const width = Math.min(seat.x + seat.w, w.x + w.w) - Math.max(seat.x, w.x)
    const height = Math.min(seat.y + seat.h, w.y + w.h) - Math.max(seat.y, w.y)
    return width > 0 && height > 0 && width * height * 2 >= seat.w * seat.h
  })
}

/** Whether two positions are nearly the same, by default within 2 points on each of the four numbers. */
export function same(a: Rect | undefined, b: Rect | undefined, tol = 2): boolean {
  return a !== undefined && b !== undefined
    && Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol
}

/** Whether the frame `f` covers the whole screen `full`, within 2 points. A borderless game window does. */
export function covers(f: Rect | undefined, full: Rect | undefined): boolean {
  if (!(f && full))
    return false
  const tol = 2
  return f.x <= full.x + tol && f.y <= full.y + tol && f.x + f.w >= full.x + full.w - tol && f.y + f.h >= full.y + full.h - tol
}
