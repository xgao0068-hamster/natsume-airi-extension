import type { Rect, Size } from './geometry'

import { describe, expect, it } from 'vitest'

import { placeBubble, sideTowardCenter, visibleAreaInWindow } from './bubble-layout'
import { rectBottom, rectRight, rectsOverlap } from './geometry'

/** The window at scale 1. */
const win: Rect = { x: 0, y: 0, width: 360, height: 520 }
/** A head near the top and the middle of the window, leaving room above it and at its sides. */
const face: Rect = { x: 130, y: 100, width: 100, height: 110 }

/** A measure for a text of a given length: 14 px characters on 20 px lines, with 28 px of padding and border. */
function measureText(chars: number): (maxWidth: number) => Size {
  return (maxWidth) => {
    const room = Math.max(14, maxWidth - 28)
    const perLine = Math.max(1, Math.floor(room / 14))
    const lines = Math.max(1, Math.ceil(chars / perLine))
    const textWidth = Math.min(chars, perLine) * 14
    return { width: Math.min(maxWidth, textWidth + 28), height: lines * 20 + 20 }
  }
}

function place(chars: number, overrides: Partial<Parameters<typeof placeBubble>[0]> = {}) {
  return placeBubble({ visible: win, keepClear: face, towardCenter: 'right', measure: measureText(chars), ...overrides })!
}

function insideWindow(rect: Rect, area: Rect = win): boolean {
  return rect.x >= area.x && rect.y >= area.y && rectRight(rect) <= rectRight(area) && rectBottom(rect) <= rectBottom(area)
}

describe('placeBubble', () => {
  it('puts a short line above the head and never over the face', () => {
    const placement = place(6)

    expect(placement.spot).toBe('above')
    expect(placement.scrolls).toBe(false)
    expect(rectBottom(placement.rect)).toBeLessThanOrEqual(face.y)
    expect(insideWindow(placement.rect)).toBe(true)
  })

  it('grows toward the middle of the screen: to the right in a window on the left of the screen', () => {
    const placement = place(6, { towardCenter: 'right' })

    expect(placement.rect.x).toBeCloseTo(face.x, 6)
  })

  it('grows toward the middle of the screen: to the left in a window on the right of the screen', () => {
    const placement = place(6, { towardCenter: 'left' })

    expect(rectRight(placement.rect)).toBeCloseTo(rectRight(face), 6)
  })

  it('moves a longer text beside the head, on the side toward the middle of the screen', () => {
    const placement = place(60, { towardCenter: 'right' })

    expect(placement.spot).toBe('near-side')
    expect(placement.rect.x).toBeGreaterThanOrEqual(rectRight(face))
    expect(rectsOverlap(placement.rect, face)).toBe(false)
    expect(insideWindow(placement.rect)).toBe(true)
  })

  it('uses the other side when the near side is too narrow', () => {
    // The head is near the left edge, so the left side has no room, and the middle of the screen is on the left.
    const nearLeftEdge: Rect = { x: 20, y: 100, width: 100, height: 110 }
    const placement = place(60, { towardCenter: 'left', keepClear: nearLeftEdge })

    expect(placement.spot).toBe('far-side')
    expect(placement.rect.x).toBeGreaterThanOrEqual(rectRight(nearLeftEdge))
    expect(rectsOverlap(placement.rect, nearLeftEdge)).toBe(false)
  })

  it('puts a long text below the head, over the body, when the sides are too small', () => {
    const placement = place(160)

    expect(placement.spot).toBe('below')
    expect(placement.scrolls).toBe(false)
    expect(placement.rect.y).toBeGreaterThanOrEqual(rectBottom(face))
    expect(insideWindow(placement.rect)).toBe(true)
  })

  it('scrolls a text that no place can hold and takes the largest place', () => {
    const placement = place(2000)

    expect(placement.scrolls).toBe(true)
    expect(placement.spot).toBe('below')
    expect(rectsOverlap(placement.rect, face)).toBe(false)
    expect(insideWindow(placement.rect)).toBe(true)
  })

  it('stays inside the part of the window that is on the screen', () => {
    // The window hangs 140 points over the left edge of the screen.
    const visible: Rect = { x: 140, y: 0, width: 220, height: 520 }
    const placement = place(6, { visible, keepClear: { x: 190, y: 100, width: 100, height: 110 } })

    expect(insideWindow(placement.rect, visible)).toBe(true)
  })

  it('keeps the gap to the edge of the visible area', () => {
    const placement = place(2000, { margin: 8 })

    expect(placement.rect.x).toBeGreaterThanOrEqual(8)
    expect(rectRight(placement.rect)).toBeLessThanOrEqual(352)
    expect(rectBottom(placement.rect)).toBeLessThanOrEqual(512)
  })

  it('has a place for a window with no known face', () => {
    const placement = place(6, { keepClear: undefined })

    expect(placement.spot).toBe('above')
    expect(insideWindow(placement.rect)).toBe(true)
  })

  it('still gives a rectangle when the visible area is almost nothing', () => {
    const placement = place(6, { visible: { x: 0, y: 0, width: 20, height: 20 } })

    expect(placement.rect.width).toBeGreaterThan(0)
    expect(placement.rect.height).toBeGreaterThan(0)
    expect(placement.scrolls).toBe(true)
  })

  it('keeps the whole bubble inside a visible area that is narrower than the margins', () => {
    const areas: Rect[] = [
      { x: 200, y: 300, width: 10, height: 10 },
      { x: 350, y: 40, width: 10, height: 400 },
      { x: 40, y: 510, width: 300, height: 10 },
    ]
    for (const visible of areas) {
      const placement = place(6, { visible })

      expect(insideWindow(placement.rect, visible), JSON.stringify(visible)).toBe(true)
      expect(placement.rect.width).toBeGreaterThan(0)
      expect(placement.rect.height).toBeGreaterThan(0)
    }
  })

  it('keeps a clipped long bubble beside the face even if only a narrow strip is free', () => {
    const visible = { x: 130, y: 110, width: 156, height: 75 }
    const placement = place(300, { visible })
    expect(placement.spot).toBe('near-side')
    expect(placement.scrolls).toBe(true)
    expect(insideWindow(placement.rect, visible)).toBe(true)
    expect(rectsOverlap(placement.rect, face)).toBe(false)
  })

  it('has no placement when the entire visible area is occupied by the face', () => {
    const visible = { x: 140, y: 110, width: 80, height: 70 }
    expect(placeBubble({ visible, keepClear: face, towardCenter: 'right', measure: measureText(300) })).toBeUndefined()
  })

  it('does not change a placement when it is asked twice with the same input', () => {
    expect(place(40)).toEqual(place(40))
  })
})

describe('visibleAreaInWindow', () => {
  const screenArea: Rect = { x: 0, y: 25, width: 1440, height: 800 }

  it('is the whole window when the window is on the screen', () => {
    expect(visibleAreaInWindow({ x: 500, y: 300, width: 360, height: 520 }, screenArea))
      .toEqual({ x: 0, y: 0, width: 360, height: 520 })
  })

  it('cuts the part that hangs over the left edge, in window coordinates', () => {
    expect(visibleAreaInWindow({ x: -140, y: 300, width: 360, height: 520 }, screenArea))
      .toEqual({ x: 140, y: 0, width: 220, height: 520 })
  })

  it('cuts the part under the work area', () => {
    expect(visibleAreaInWindow({ x: 500, y: 500, width: 360, height: 520 }, screenArea))
      .toEqual({ x: 0, y: 0, width: 360, height: 325 })
  })

  it('cuts the part above the work area, such as under the menu bar', () => {
    expect(visibleAreaInWindow({ x: 500, y: -20, width: 360, height: 520 }, screenArea))
      .toEqual({ x: 0, y: 45, width: 360, height: 475 })
  })

  it('takes the whole window when it is not on the screen at all', () => {
    expect(visibleAreaInWindow({ x: 5000, y: 5000, width: 360, height: 520 }, screenArea))
      .toEqual({ x: 0, y: 0, width: 360, height: 520 })
  })
})

describe('sideTowardCenter', () => {
  const screenArea: Rect = { x: 0, y: 25, width: 1440, height: 800 }

  it('is right for a window on the left half of the screen', () => {
    expect(sideTowardCenter({ x: 24, y: 300, width: 360, height: 520 }, screenArea)).toBe('right')
  })

  it('is left for a window on the right half of the screen', () => {
    expect(sideTowardCenter({ x: 1056, y: 300, width: 360, height: 520 }, screenArea)).toBe('left')
  })

  it('counts from the left edge of a screen that is not the first', () => {
    const second: Rect = { x: 1440, y: 0, width: 1920, height: 1080 }

    expect(sideTowardCenter({ x: 1500, y: 300, width: 360, height: 520 }, second)).toBe('right')
    expect(sideTowardCenter({ x: 2900, y: 300, width: 360, height: 520 }, second)).toBe('left')
  })
})
