import { describe, expect, it } from 'vitest'

import { buttonAt, CARD_GAP, placeCard } from './choice-layout'

const visible = { x: 0, y: 0, width: 800, height: 600 }
const body = { x: 300, y: 200, width: 200, height: 400 }
const size = { width: 180, height: 40 }

describe('the place of the card of choices', () => {
  it('is beside her on the side toward the middle of the screen, level with the top of her body', () => {
    expect(placeCard({ visible, body, bubble: undefined, towardCenter: 'right', size })).toEqual({ x: 500 + CARD_GAP, y: 200, ...size })
    expect(placeCard({ visible, body, bubble: undefined, towardCenter: 'left', size })).toEqual({ x: 300 - CARD_GAP - 180, y: 200, ...size })
  })

  it('goes under a bubble that is in that place', () => {
    const bubble = { x: 506, y: 180, width: 200, height: 60 }
    expect(placeCard({ visible, body, bubble, towardCenter: 'right', size })).toEqual({ x: 506, y: 240 + CARD_GAP, ...size })
  })

  it('goes under the bubble when the window has no room beside her', () => {
    const narrow = { x: 0, y: 0, width: 520, height: 600 }
    const bubble = { x: 200, y: 120, width: 200, height: 60 }
    expect(placeCard({ visible: narrow, body, bubble, towardCenter: 'right', size })).toEqual({ x: 200, y: 200, ...size })
  })

  // A card with two long buttons, in a window with no room for it beside her or under the bubble.
  const wide = { width: 404, height: 190 }

  it('leaves a long bubble free when there is room above it, and covers none of her there', () => {
    const right = { x: 420, y: 200, width: 280, height: 300 }
    expect(placeCard({ visible, body, bubble: right, towardCenter: 'right', size: wide })).toEqual({ x: 396, y: 4, ...wide })
    const left = { x: 100, y: 200, width: 280, height: 300 }
    expect(placeCard({ visible, body, bubble: left, towardCenter: 'left', size: wide })).toEqual({ x: 0, y: 4, ...wide })
  })

  it('takes the other side of the bubble when the only room is there', () => {
    const low = { x: 0, y: 0, width: 900, height: 420 }
    const right = { x: 430, y: 100, width: 280, height: 200 }
    expect(placeCard({ visible: low, body: { x: 440, y: 150, width: 100, height: 270 }, bubble: right, towardCenter: 'right', size: wide })).toEqual({ x: 20, y: 150, ...wide })
    const left = { x: 190, y: 100, width: 280, height: 200 }
    expect(placeCard({ visible: low, body: { x: 360, y: 150, width: 100, height: 270 }, bubble: left, towardCenter: 'left', size: wide })).toEqual({ x: 476, y: 150, ...wide })
  })

  it('stays over her, inside the window, when no side of the bubble has room', () => {
    const bubble = { x: 300, y: 150, width: 280, height: 300 }
    expect(placeCard({ visible, body, bubble, towardCenter: 'right', size: wide })).toEqual({ x: 396, y: 200, ...wide })
  })

  it('uses room that is free of the bubble but too small for the gap', () => {
    const bubble = { x: 300, y: 194, width: 280, height: 300 }
    expect(placeCard({ visible, body, bubble, towardCenter: 'right', size: wide })).toEqual({ x: 396, y: 4, ...wide })
  })

  it('stays inside the visible part', () => {
    const narrow = { x: 0, y: 0, width: 520, height: 220 }
    const card = placeCard({ visible: narrow, body, bubble: undefined, towardCenter: 'right', size })
    expect(card.x + card.width).toBeLessThanOrEqual(520)
    expect(card.y + card.height).toBeLessThanOrEqual(220)
  })
})

describe('the button that a click picks', () => {
  const buttons = [{ x: 0, y: 0, width: 50, height: 30 }, { x: 56, y: 0, width: 50, height: 30 }]

  it('is the one under it, or within two points', () => {
    expect(buttonAt(buttons, 10, 10)).toBe(0)
    expect(buttonAt(buttons, 57, 10)).toBe(1)
    expect(buttonAt(buttons, 52, 10)).toBe(0)
    expect(buttonAt(buttons, 54, 10)).toBe(1)
    expect(buttonAt(buttons, 10, 32)).toBe(0)
  })

  it('is none in the middle of the gap, and none farther away', () => {
    expect(buttonAt(buttons, 53, 10)).toBeUndefined()
    expect(buttonAt(buttons, 10, 33)).toBeUndefined()
  })
})
