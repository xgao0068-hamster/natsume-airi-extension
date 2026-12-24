/** The drawing of the seat of each time of day: under her, and as the see-through hint. */
import type { Size } from './geometry'
import type { BoardBox, Shape } from './seat-hint'
import type { SeatKind } from './seat-hint-time'

import { plankShapes, swingShapes } from './seat-hint'
import { cushionShapes, vineShapes } from './seat-hint-garland'
import { moonHintShapes, moonShapes } from './seat-hint-moon'

/**
 * The seat under her, back to front. The origin is the left end of the board at the top of the window. `id` keeps
 * the names of the gradients apart between two drawings on one page.
 */
export function seatShapes(kind: SeatKind, box: BoardBox, window: Size, id: string): Shape[] {
  if (kind === 'night')
    return moonShapes(box, window, id)
  const swing = swingShapes(box)
  // The vines are around the ropes and behind the board.
  const board = swing.findIndex(shape => shape.tag === 'rect')
  return [...swing.slice(0, board), ...vineShapes(box), ...swing.slice(board), ...cushionShapes(box)]
}

/** The see-through hint of a sure seat. The origin is the top left corner of the board box. */
export function seatHintShapes(kind: SeatKind, box: BoardBox, window: Size, id: string): Shape[] {
  return kind === 'night' ? moonHintShapes(box, window, id) : plankShapes(box.width, 0, box.height, false)
}
