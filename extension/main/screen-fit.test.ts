import type { Rect } from './ports'
import { describe, expect, it } from 'vitest'

import { sizeForScale } from './geometry'
import { maxScaleFor, outlineAt, workAreaOfFeet } from './screen-fit'

const screen: Rect = { x: 0, y: 0, width: 1440, height: 900 }

describe('the largest size for a screen', () => {
  it.each([[900, 1.73], [870, 1.673], [1040, 2], [1440, 2.769]])('is the one whose window fits in %i points', (height, max) => {
    expect(maxScaleFor(height)).toBe(max)
    expect(sizeForScale(max).height).toBeLessThanOrEqual(height)
  })

  it('is the one of the screen with her feet, also when most of the window is above it', () => {
    const upper = { ...screen, y: -1440, height: 1440 }
    expect(workAreaOfFeet([screen, upper], screen, { x: 0, y: -900, width: 400, height: 1040 })).toBe(screen)
  })
})

describe('the outline in a window of another size', () => {
  it('is scaled by the height around the middle, and keeps the room below her soles', () => {
    const from = { width: 640, height: 520 }
    const outline = { figure: { x: 220, y: 98, width: 200, height: 420 }, sit: { seatY: 318, bottom: 468 }, stride: 40 }
    expect(outlineAt(outline, from, from)).toEqual(outline)
    expect(outlineAt(outline, from, { width: 960, height: 780 })).toEqual({
      figure: { x: 330, y: 148, width: 300, height: 630 },
      sit: { seatY: 478, bottom: 703 },
      stride: 60,
    })
  })
})
