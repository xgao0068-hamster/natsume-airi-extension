import { describe, expect, it } from 'vitest'

import { FRAME_SIZE, SIDE_ROOM } from '../shared/stage-frame'
import { BASE_SIZE, containsPoint, dockBounds, HOME_MARGIN, homeBounds, nearRect, resizeAroundFeet, sizeForScale } from './geometry'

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
    const home = homeBounds({ x: 0, y: 25, width: 1440, height: 800 }, 1)
    expect(home).toEqual({ ...BASE_SIZE, x: 1440 - FRAME_SIZE.width - HOME_MARGIN - SIDE_ROOM, y: 25 + 800 - BASE_SIZE.height })
  })

  it('puts the frame on the Dock edge at a left side, and keeps it inside the work area', () => {
    const area = { x: 0, y: 25, width: 1440, height: 800 }
    expect(dockBounds(area, 1, 300)).toEqual({ ...BASE_SIZE, x: 300 - SIDE_ROOM, y: 25 + 800 - BASE_SIZE.height })
    expect(dockBounds(area, 1, -50).x).toBe(0 - SIDE_ROOM)
    expect(dockBounds(area, 1, 5000).x).toBe(1440 - FRAME_SIZE.width - SIDE_ROOM)
    // A frame wider than the work area starts at its left side.
    expect(dockBounds({ x: 10, y: 0, width: 200, height: 800 }, 1, 100).x).toBe(10 - SIDE_ROOM)
  })

  it('scales the size', () => {
    expect(sizeForScale(2)).toEqual({ width: BASE_SIZE.width * 2, height: BASE_SIZE.height * 2 })
  })

  it('keeps the bottom center when the size changes', () => {
    const before = { x: 500, y: 300, width: 640, height: 520 }
    const after = resizeAroundFeet(before, 0.5)
    // The frame of 180 points, with 70 on each side.
    expect(after.width).toBe(320)
    expect(after.height).toBe(260)
    expect(after.x + after.width / 2).toBe(before.x + before.width / 2)
    expect(after.y + after.height).toBe(before.y + before.height)
  })
})
