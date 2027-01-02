import type { Rect } from './ports'
import { describe, expect, it } from 'vitest'

import { sizeForScale } from './geometry'
import { maxScaleFor, workAreaOfFeet } from './screen-fit'

const screen: Rect = { x: 0, y: 0, width: 1440, height: 900 }

describe('the largest size for a screen', () => {
  it.each([[900, 1.73], [870, 1.673], [1040, 2], [1440, 2.769]])('is the one whose window fits in %i points', (height, max) => {
    expect(maxScaleFor(height)).toBe(max)
    expect(sizeForScale(max).height).toBeLessThanOrEqual(height)
  })

  it('is the one of the screen with her feet, also when most of the window is above it', () => {
    const upper = { ...screen, y: -1440, height: 1440 }
    expect(workAreaOfFeet([upper, screen], upper, { x: 200, y: 140 }, 2)).toBe(screen)
    // On the Dock her feet are at the bottom of the work area, which is the next one above another display.
    expect(workAreaOfFeet([screen, upper], screen, { x: 200, y: 0 }, 1)).toBe(upper)
  })
})
