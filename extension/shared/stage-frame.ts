/**
 * The size of the stage window, and the frame in it.
 *
 * Her size and her place are those of the frame: a box of 360 by 520 points at the size 1, in the middle of the
 * window from left to right, on its bottom edge. The window is wider than the frame by the same room on each
 * side, so that hair that flies and a body that tilts are not cut at its sides. Nothing is drawn or clicked in
 * that room while she stands still.
 */

export const FRAME_SIZE = Object.freeze({ width: 360, height: 520 })

/**
 * The room on each side of the frame, in points at the size 1. At every size of the menu it is a whole number.
 * A quick shake of her head, and a flight, take her hair up to 80 points past the frame at the size 0.6, where
 * this is 84.
 */
export const SIDE_ROOM = 140

/** The room on each side of a window of this height. */
export function sideRoomFor(height: number): number {
  return Math.round(height * SIDE_ROOM / FRAME_SIZE.height)
}

export function windowSizeFor(scale: number): { width: number, height: number } {
  const height = Math.round(FRAME_SIZE.height * scale)
  return { width: Math.round(FRAME_SIZE.width * scale) + 2 * sideRoomFor(height), height }
}

/** The frame in a window of this size. A window of the shape of the frame, or narrower, is all frame. */
export function frameIn(window: { width: number, height: number }): { x: number, y: number, width: number, height: number } {
  const spare = window.width - window.height * FRAME_SIZE.width / FRAME_SIZE.height
  const side = spare > 1 ? Math.min(sideRoomFor(window.height), Math.round(spare / 2)) : 0
  return { x: side, y: 0, width: window.width - 2 * side, height: window.height }
}

/** The gap below her soles in the stage window, in points. It is the same at every size. */
export const FOOT_GAP = 2

/**
 * Where her feet are in a window of this size: the middle of her soles as she stands. A new size keeps this point
 * of the screen, so it is what the processes tell each other of her place.
 */
export function feetIn(window: { width: number, height: number }): { x: number, y: number } {
  return { x: window.width / 2, y: window.height - FOOT_GAP }
}

/** What the stage tells of her body. */
export interface Outline {
  rect: { x: number, y: number, width: number, height: number }
  sit?: { seatY: number, bottom: number }
  grip?: { x: number, y: number }
  chin?: number
  stride?: number
}

type Convert = (value: number) => number

function convert(outline: Outline, x: Convert, y: Convert, length: Convert): Outline {
  const { rect, sit, grip, chin, stride } = outline
  return {
    rect: { x: x(rect.x), y: y(rect.y), width: length(rect.width), height: length(rect.height) },
    ...(sit ? { sit: { seatY: y(sit.seatY), bottom: y(sit.bottom) } } : {}),
    ...(grip ? { grip: { x: x(grip.x), y: y(grip.y) } } : {}),
    ...(chin === undefined ? {} : { chin: y(chin) }),
    ...(stride === undefined ? {} : { stride: length(stride) }),
  }
}

/**
 * An outline in a window of this size, as the size 1 has it with her feet at the origin. It is rounded to a tenth,
 * so that the same body gives the same numbers in a window of any size.
 */
export function outlineFromWindow(outline: Outline, window: { width: number, height: number }): Outline {
  const feet = feetIn(window)
  const scale = window.height / FRAME_SIZE.height
  const length = (value: number) => Math.round(value / scale * 10) / 10
  return convert(outline, value => length(value - feet.x), value => length(value - feet.y), length)
}

/** Where an outline of the size 1 is in a window of this size. */
export function outlineInWindow(outline: Outline, window: { width: number, height: number }): Outline {
  const feet = feetIn(window)
  const scale = window.height / FRAME_SIZE.height
  return convert(outline, value => feet.x + value * scale, value => feet.y + value * scale, value => value * scale)
}
