import type { Point, Rect } from './ports'

import { feetIn, frameIn, windowSizeFor } from '../shared/stage-frame'

/** The window size at scale 1, in points. The stage draws the body in the frame in its middle (see `stage-frame.ts`). */
export const BASE_SIZE = Object.freeze(windowSizeFor(1))

/** The gap between the home position and the edge of the work area, in points. */
export const HOME_MARGIN = 24

export function containsPoint(rects: readonly Rect[], point: Point): boolean {
  return rects.some(rect =>
    point.x >= rect.x && point.x < rect.x + rect.width
    && point.y >= rect.y && point.y < rect.y + rect.height,
  )
}

/** Whether a point is inside a rectangle that is grown by a margin on every side. */
export function nearRect(rect: Rect, point: Point, margin: number): boolean {
  return point.x >= rect.x - margin && point.x < rect.x + rect.width + margin
    && point.y >= rect.y - margin && point.y < rect.y + rect.height + margin
}

export function sizeForScale(scale: number): { width: number, height: number } {
  return windowSizeFor(scale)
}

/** The stage window of this size for her feet at a point of the screen. The window is never asked where she is. */
export function windowAt(feet: Point, scale: number): Rect {
  const size = sizeForScale(scale)
  const inside = feetIn(size)
  return { ...size, x: Math.round(feet.x - inside.x), y: Math.round(feet.y - inside.y) }
}

/** Her feet in a window that is somewhere already: one that the system moved with its display. */
export function feetOf(window: Rect): Point {
  const inside = feetIn(window)
  return { x: window.x + inside.x, y: window.y + inside.y }
}

/** The home place: the frame in the bottom right corner of the work area of the main display. */
export function homeFeet(workArea: Rect, scale: number): Point {
  const frame = frameIn(sizeForScale(scale))
  return { x: workArea.x + workArea.width - HOME_MARGIN - frame.width / 2, y: workArea.y + workArea.height }
}

/**
 * Her feet on the Dock edge, as near to `x` as the frame stays inside the work area. The room at the sides of the
 * window may be outside of it.
 */
export function dockFeet(workArea: Rect, scale: number, x: number): Point {
  const half = frameIn(sizeForScale(scale)).width / 2
  const lowest = workArea.x + half
  const highest = Math.max(lowest, workArea.x + workArea.width - half)
  return { x: Math.max(lowest, Math.min(highest, x)), y: workArea.y + workArea.height }
}

/** Whether a point is in a work area, its edges too. */
function inside(area: Rect, x: number, y: number): boolean {
  return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height
}

/** The work area of the display that has the center of a window. Without one it is the one of the main display. */
export function workAreaFor(areas: readonly Rect[], primary: Rect, window: Rect): Rect {
  const x = window.x + window.width / 2
  const y = window.y + window.height / 2
  return areas.find(area => inside(area, x, y)) ?? primary
}

/**
 * The work area of the display that she stood on the Dock of. `x` says which displays it can be, and of two above
 * each other it is the one whose Dock edge is nearest to `y`. Without one it is the main display when it can be.
 */
export function workAreaForFeet(areas: readonly Rect[], primary: Rect, x: number, y?: number): Rect {
  const has = (area: Rect): boolean => x >= area.x && x < area.x + area.width
  const off = (area: Rect): number => y === undefined ? 0 : Math.abs(area.y + area.height - y)
  const first = has(primary) ? [primary] : []
  return [...first, ...areas.filter(has)].sort((a, b) => off(a) - off(b))[0] ?? primary
}
