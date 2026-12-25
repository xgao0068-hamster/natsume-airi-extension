/**
 * Where the card of choices goes, and which button a click picks. The place follows `Ch.place` of
 * `choice.lua`: beside her body, on the side toward the middle of the screen, level with the top of the body.
 * The card is in her window, so where there is no room beside her it goes under the bubble.
 */
import type { Rect, Size } from './geometry'

import { clamp, rectBottom, rectRight, rectsOverlap } from './geometry'

/** The gap to the body and to the bubble. */
export const CARD_GAP = 6
/** A click this close to a button picks it. The buttons are 6 apart, so the middle of a gap picks none. */
export const NEAR = 2

export interface CardLayoutInput {
  /** The part of the window that is on the screen. */
  visible: Rect
  body: Rect | undefined
  bubble: Rect | undefined
  towardCenter: 'left' | 'right'
  size: Size
}

export function placeCard(input: CardLayoutInput): Rect {
  const { visible, body, bubble, towardCenter, size } = input
  const fit = (x: number, y: number): Rect => ({
    x: Math.round(clamp(x, visible.x, Math.max(visible.x, rectRight(visible) - size.width))),
    y: Math.round(clamp(y, visible.y, Math.max(visible.y, rectBottom(visible) - size.height))),
    width: size.width,
    height: size.height,
  })
  const anchor = body ?? visible
  const beside = towardCenter === 'right' ? rectRight(anchor) + CARD_GAP : anchor.x - CARD_GAP - size.width
  const room = beside >= visible.x && beside + size.width <= rectRight(visible)
  if (room) {
    const level = fit(beside, anchor.y)
    if (!bubble || !rectsOverlap(level, bubble))
      return level
    const under = fit(beside, rectBottom(bubble) + CARD_GAP)
    if (!rectsOverlap(under, bubble))
      return under
  }
  if (bubble) {
    const x = towardCenter === 'right' ? bubble.x : rectRight(bubble) - size.width
    const under = fit(x, Math.max(anchor.y, rectBottom(bubble) + CARD_GAP))
    if (!rectsOverlap(under, bubble))
      return under
  }
  // No room beside her and none under the bubble: over her body, as low as the top of it.
  return fit(beside, anchor.y)
}

/** The index of the button under the click, or of the nearest one within `NEAR`. */
export function buttonAt(buttons: readonly Rect[], x: number, y: number): number | undefined {
  let best: number | undefined
  let distance = Number.POSITIVE_INFINITY
  buttons.forEach((rect, index) => {
    const away = Math.hypot(Math.max(rect.x - x, 0, x - rectRight(rect)), Math.max(rect.y - y, 0, y - rectBottom(rect)))
    if (away <= NEAR && away < distance) {
      best = index
      distance = away
    }
  })
  return best
}
