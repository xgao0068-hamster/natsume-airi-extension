import type { Point, Rect } from './ports'

/** The window size at scale 1, in points. The stage draws the body in it. */
export const BASE_SIZE = Object.freeze({ width: 360, height: 520 })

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
  return { width: Math.round(BASE_SIZE.width * scale), height: Math.round(BASE_SIZE.height * scale) }
}

/** The home place: the bottom right corner of the work area of the main display. */
export function homeBounds(workArea: Rect, scale: number): Rect {
  const size = sizeForScale(scale)
  return {
    ...size,
    x: Math.round(workArea.x + workArea.width - size.width - HOME_MARGIN),
    y: Math.round(workArea.y + workArea.height - size.height),
  }
}

/** A new size around the same bottom center, so the feet of the body stay where they are. */
export function resizeAroundFeet(bounds: Rect, scale: number): Rect {
  const size = sizeForScale(scale)
  return {
    ...size,
    x: Math.round(bounds.x + bounds.width / 2 - size.width / 2),
    y: Math.round(bounds.y + bounds.height - size.height),
  }
}

/** The window on the Dock edge with its left side at `x`, kept inside the work area. */
export function dockBounds(workArea: Rect, scale: number, x: number): Rect {
  const size = sizeForScale(scale)
  const lowest = workArea.x
  const highest = Math.max(lowest, workArea.x + workArea.width - size.width)
  return {
    ...size,
    x: Math.round(Math.max(lowest, Math.min(highest, x))),
    y: Math.round(workArea.y + workArea.height - size.height),
  }
}
