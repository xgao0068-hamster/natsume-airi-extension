import type { Rect, Size } from './geometry'

/**
 * The line that shows where she will sit, and the board under her when she sits below the top edge of a window.
 *
 * The rules of the seat (which edge takes her, and when the line is sure) are in `body/window-seat.ts`, and the
 * body process sends the line in screen points. This file only turns it into places in the stage window, so
 * a test can run it. The page draws it with CSS (`seat-hint-view.ts`).
 */

/** The look of the line, in CSS pixels. A dashed line is a hint, and a solid one is sure. */
export const HINT_LINE = Object.freeze({
  thickness: 2,
  /** The ends of the line do not touch the sides of the window, so the line is not cut by it. */
  inset: 2,
  /** A line shorter than this is not drawn. */
  minWidth: 12,
})

/** The time that the board needs to open, in milliseconds (`windowseat` of the design). */
export const BOARD_OPEN_MS = 170
/** The thickness of the board, in CSS pixels. */
export const BOARD_THICKNESS = 6
/** The share of the width of her figure that the board takes. */
export const BOARD_FIGURE_SHARE = 0.85

export interface ScreenHint {
  state: 'hint' | 'sure'
  /** The ends and the height of the line, in screen points. */
  x1: number
  x2: number
  y: number
}

export interface HintLine {
  state: 'hint' | 'sure'
  /** The line in the stage window, in CSS pixels. `top` is the top of the line. */
  left: number
  top: number
  width: number
}

/**
 * The line in the stage window for a line in screen points, or `undefined` when none of it is in the window.
 * `origin` is the top left corner of the window in screen points. The line is cut to the window.
 */
export function hintLineInWindow(hint: ScreenHint, origin: { x: number, y: number }, window: Size): HintLine | undefined {
  if (![hint.x1, hint.x2, hint.y, origin.x, origin.y].every(Number.isFinite))
    return undefined
  const left = Math.max(HINT_LINE.inset, Math.min(hint.x1, hint.x2) - origin.x)
  const right = Math.min(window.width - HINT_LINE.inset, Math.max(hint.x1, hint.x2) - origin.x)
  const top = hint.y - origin.y - HINT_LINE.thickness / 2
  if (right - left < HINT_LINE.minWidth)
    return undefined
  if (top + HINT_LINE.thickness <= 0 || top >= window.height)
    return undefined
  return { state: hint.state, left, top, width: right - left }
}

export interface BoardBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * The board under her when she sits below the top edge of a window. Its top is the seat line of the sit pose,
 * and it is centered under her figure, a little narrower than the figure. Like the line, it stays inside the
 * window, so a side of it is not cut off.
 */
export function boardBox(window: Size, figure: Rect, seatY: number): BoardBox {
  const width = Math.min(window.width - 2 * HINT_LINE.inset, figure.width * BOARD_FIGURE_SHARE)
  const centered = figure.x + (figure.width - width) / 2
  return {
    left: Math.max(HINT_LINE.inset, Math.min(window.width - HINT_LINE.inset - width, centered)),
    top: seatY,
    width,
    height: BOARD_THICKNESS,
  }
}

/** How far the board is open at `elapsedMs` after it began to open, from 0 to 1. With reduced motion it is open at once. */
export function boardOpenProgress(elapsedMs: number, reducedMotion: boolean): number {
  if (reducedMotion || !(elapsedMs > 0))
    return reducedMotion ? 1 : 0
  return Math.min(1, elapsedMs / BOARD_OPEN_MS)
}
