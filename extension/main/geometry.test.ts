import { describe, expect, it } from 'vitest'

import { FRAME_SIZE, SIDE_ROOM } from '../shared/stage-frame'
import { BASE_SIZE, containsPoint, dockFeet, feetOf, HOME_MARGIN, homeFeet, nearRect, sizeForScale, windowAt, workAreaForFeet } from './geometry'

describe('geometry', () => {
  it('tests a point against rectangles, with the right and bottom edge outside', () => {
    const rects = [{ x: 10, y: 10, width: 20, height: 20 }, { x: 100, y: 0, width: 5, height: 5 }]
    expect(containsPoint(rects, { x: 10, y: 10 })).toBe(true)
    expect(containsPoint(rects, { x: 29.9, y: 29.9 })).toBe(true)
    expect(containsPoint(rects, { x: 30, y: 20 })).toBe(false)
    expect(containsPoint(rects, { x: 102, y: 2 })).toBe(true)
    expect(containsPoint(rects, { x: 50, y: 50 })).toBe(false)
    expect(containsPoint([], { x: 0, y: 0 })).toBe(false)
  })

  it('finds a point near a rectangle', () => {
    const rect = { x: 100, y: 100, width: 50, height: 50 }
    expect(nearRect(rect, { x: 70, y: 100 }, 32)).toBe(true)
    expect(nearRect(rect, { x: 60, y: 100 }, 32)).toBe(false)
  })

  it('puts the frame of the home place at the bottom right of the work area', () => {
    const feet = homeFeet({ x: 0, y: 25, width: 1440, height: 800 }, 1)
    expect(feet).toEqual({ x: 1440 - HOME_MARGIN - FRAME_SIZE.width / 2, y: 825 })
    // Her soles are 2 points above the bottom of the window.
    expect(windowAt(feet, 1)).toEqual({ ...BASE_SIZE, x: 1440 - FRAME_SIZE.width - HOME_MARGIN - SIDE_ROOM, y: 825 + 2 - BASE_SIZE.height })
  })

  it('puts her on the Dock edge, and keeps the frame inside the work area', () => {
    const area = { x: 0, y: 25, width: 1440, height: 800 }
    expect(dockFeet(area, 1, 480)).toEqual({ x: 480, y: 825 })
    expect(dockFeet(area, 1, -50).x).toBe(FRAME_SIZE.width / 2)
    expect(dockFeet(area, 1, 5000).x).toBe(1440 - FRAME_SIZE.width / 2)
  })

  it('has the same feet in the window of every size, however often the size changes (PRO-1689)', () => {
    // A middle of a window that is not a whole point, and widths that are odd and even.
    const feet = { x: 700.5, y: 900 }
    const first = windowAt(feet, 1)
    for (let scale = 0.5; scale <= 2; scale += 0.013) {
      const window = windowAt(feet, scale)
      expect(Math.abs(feetOf(window).x - feet.x)).toBeLessThanOrEqual(0.5)
      expect(feetOf(window).y).toBe(feet.y)
    }
    expect(windowAt(feet, 1)).toEqual(first)
    // A seat line or an eased frame gives fractions. A window is at whole points.
    expect(windowAt({ x: 700.3, y: 899.7 }, 1.25)).toEqual({ ...sizeForScale(1.25), x: 300, y: 252 })
  })

  it('finds the display of a kept place: of two above each other the one whose Dock edge is nearest', () => {
    const lower = { x: 0, y: 25, width: 1440, height: 875 }
    const upper = { x: 0, y: -1055, width: 1440, height: 1055 }
    const areas = [lower, upper]
    expect(workAreaForFeet(areas, lower, 700, 0)).toBe(upper)
    // The Dock of the upper one is shown now, or hidden: the edge is not where it was.
    expect(workAreaForFeet(areas, lower, 700, -70)).toBe(upper)
    expect(workAreaForFeet(areas, lower, 700, 830)).toBe(lower)
    expect(workAreaForFeet(areas, lower, 700)).toBe(lower)
    expect(workAreaForFeet(areas, lower, 5000, 0)).toBe(lower)
  })
})
