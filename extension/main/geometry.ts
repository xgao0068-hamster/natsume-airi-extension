import type { Point, Rect } from './ports'

import { frameIn, windowSizeFor } from '../shared/stage-frame'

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

/** The home place: the frame in the bottom right corner of the work area of the main display. */
export function homeBounds(workArea: Rect, scale: number): Rect {
  const size = sizeForScale(scale)
  return {
    ...size,
    x: Math.round(workArea.x + workArea.width - frameIn(size).width - HOME_MARGIN) - frameIn(size).x,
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

/**
 * The window on the Dock edge with the left side of its frame at `left`, the frame kept inside the work area.
 * The room at the sides of the window may be outside of it.
 */
export function dockBounds(workArea: Rect, scale: number, left: number): Rect {
  const size = sizeForScale(scale)
  const frame = frameIn(size)
  const lowest = workArea.x
  const highest = Math.max(lowest, workArea.x + workArea.width - frame.width)
  return {
    ...size,
    x: Math.round(Math.max(lowest, Math.min(highest, left))) - frame.x,
    y: Math.round(workArea.y + workArea.height - size.height),
  }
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
 * Find the display containing the saved frame center. For an old file or a changed layout,
 * fall back to the horizontal match, preferring the main display in a tie.
 */
export function workAreaForDock(areas: readonly Rect[], primary: Rect, scale: number, dockX: number, dockY?: number): Rect {
  const middle = dockX + frameIn(sizeForScale(scale)).width / 2
  const has = (area: Rect): boolean => middle >= area.x && middle < area.x + area.width
  if (dockY !== undefined) {
    const match = areas.find(area => has(area) && dockY >= area.y && dockY < area.y + area.height)
    if (match)
      return match
  }
  return has(primary) ? primary : (areas.find(has) ?? primary)
}
