import { describe, expect, it } from 'vitest'

import { BASE_SIZE, containsPoint, HOME_MARGIN, homeBounds, nearRect, resizeAroundFeet, sizeForScale } from './geometry'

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

  it('puts the home place at the bottom right of the work area', () => {
    const home = homeBounds({ x: 0, y: 25, width: 1440, height: 800 }, 1)
    expect(home).toEqual({ ...BASE_SIZE, x: 1440 - BASE_SIZE.width - HOME_MARGIN, y: 25 + 800 - BASE_SIZE.height })
  })

  it('scales the size', () => {
    expect(sizeForScale(2)).toEqual({ width: BASE_SIZE.width * 2, height: BASE_SIZE.height * 2 })
  })

  it('keeps the bottom center when the size changes', () => {
    const before = { x: 500, y: 300, width: 360, height: 520 }
    const after = resizeAroundFeet(before, 0.5)
    expect(after.width).toBe(180)
    expect(after.height).toBe(260)
    expect(after.x + after.width / 2).toBe(before.x + before.width / 2)
    expect(after.y + after.height).toBe(before.y + before.height)
  })
})
