import type { Rect } from './ports'
import type { StageWindowPort } from './stage-window'
import { describe, expect, it } from 'vitest'

import { sizeForScale } from './geometry'
import { forgetPlace, maxScaleFor, placedBounds, placeWindow, workAreaOfFeet } from './screen-fit'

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

describe('the place that a window was asked to take', () => {
  function fake() {
    let bounds: Rect = { x: 0, y: 0, width: 100, height: 100 }
    return {
      window: {
        getBounds: () => ({ ...bounds }),
        setBounds: (next: Rect) => { bounds = { ...next } },
      } as StageWindowPort,
      move: (next: Rect) => { bounds = { ...next } },
    }
  }
  const asked = { x: 10, y: -50, width: 400, height: 600 }

  it('stands when the system pushed the window down', () => {
    const { window, move } = fake()
    placeWindow(window, asked)
    move({ ...asked, y: 30 })
    expect(placedBounds(window)).toEqual(asked)
  })

  it.each([{ x: 11, y: 30 }, { x: 10, y: -60 }])('gives way to a window that was moved another way: %o', (moved) => {
    const { window, move } = fake()
    placeWindow(window, asked)
    move({ ...asked, ...moved })
    expect(placedBounds(window)).toEqual({ ...asked, ...moved })
  })

  it('is gone once it is forgotten', () => {
    const { window, move } = fake()
    placeWindow(window, asked)
    move({ ...asked, y: 30 })
    forgetPlace(window)
    expect(placedBounds(window)).toEqual({ ...asked, y: 30 })
  })
})
