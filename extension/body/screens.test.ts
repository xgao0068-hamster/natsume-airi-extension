import type { World } from './physics'
import type { Screen } from './screens'

import { describe, expect, it } from 'vitest'

import { across, screenAt } from './screens'

const FIGURE = { bh: 240, foot: 2, middle: 100 }

/** A display of 1920 by 1080 points at this place, for a figure from 40 to 160 in the box. `dock` is the height of a Dock. */
function screen(x: number, y = 0, dock = 0): Screen {
  const world: World = { left: x - 40, right: x + 1920 - 160, top: y + 60, bh: 240, floor: y + 1080 - dock + 2 }
  return { bounds: { x, y, w: 1920, h: 1080 }, world }
}

describe('the displays as one desktop', () => {
  const three = [screen(0, 0, 70), screen(-1920), screen(1920)]

  it('has walls only at the outer edges when the displays are side by side', () => {
    for (const x of [-1000, 500, 2500])
      expect(across(three, x, 700, FIGURE)).toMatchObject({ left: -1960, right: 3840 - 160 })
  })

  it('takes the floor of the display of the middle of her figure', () => {
    expect(across(three, 500, 700, FIGURE).floor).toBe(1012)
    expect(across(three, 2500, 700, FIGURE).floor).toBe(1082)
    expect(screenAt(three, -1, 500).bounds.x).toBe(-1920)
  })

  it('goes from a display with no Dock onto one with a Dock at the height of the Dock', () => {
    expect(across(three, 2500, 1082, FIGURE).left).toBe(-1960)
  })

  it('keeps a wall where two staggered displays do not touch', () => {
    const staggered = [screen(0), screen(1920, 500)]
    expect(across(staggered, 500, 400, FIGURE).right).toBe(1920 - 160)
    expect(across(staggered, 500, 900, FIGURE).right).toBe(3840 - 160)
    expect(across(staggered, 2500, 1500, FIGURE).left).toBe(1920 - 40)
  })

  it('takes displays of different sizes', () => {
    const small: Screen = { bounds: { x: 1920, y: 0, w: 1440, h: 900 }, world: { left: 1880, right: 3200, top: 60, bh: 240, floor: 902 } }
    expect(across([screen(0), small], 500, 700, FIGURE).right).toBe(3200)
    expect(across([screen(0), small], 500, 1082, FIGURE).right).toBe(1920 - 160)
  })

  it('does not join displays with a gap between them', () => {
    expect(across([screen(0), screen(2000)], 500, 700, FIGURE).right).toBe(1920 - 160)
  })
})
