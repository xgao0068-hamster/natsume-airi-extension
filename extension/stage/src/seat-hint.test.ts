import { describe, expect, it } from 'vitest'

import { boardBox, boardThickness, ghostBox, HINT_LINE, hintLineInWindow, plankShapes, ropePlaces, SWING, swingShapes } from './seat-hint'

const window = { width: 360, height: 520 }

describe('the line in the stage window', () => {
  it('moves the line from screen points to the window, and puts the middle of its thickness on the edge', () => {
    const line = hintLineInWindow({ state: 'hint', x1: 1100, x2: 1300, y: 600 }, { x: 1000, y: 200 }, window)
    expect(line).toEqual({ state: 'hint', left: 100, top: 400 - HINT_LINE.thickness / 2, width: 200 })
  })

  it('keeps the state: dashed is a hint and solid is sure', () => {
    expect(hintLineInWindow({ state: 'sure', x1: 1100, x2: 1300, y: 600 }, { x: 1000, y: 200 }, window)?.state).toBe('sure')
  })

  it('cuts a line that is longer than the window to the window, with room at both ends', () => {
    const line = hintLineInWindow({ state: 'hint', x1: 0, x2: 5000, y: 300 }, { x: 1000, y: 200 }, window)
    expect(line?.left).toBe(HINT_LINE.inset)
    expect((line?.left ?? 0) + (line?.width ?? 0)).toBe(360 - HINT_LINE.inset)
  })

  it('takes the ends in any order', () => {
    expect(hintLineInWindow({ state: 'hint', x1: 1300, x2: 1100, y: 600 }, { x: 1000, y: 200 }, window))
      .toEqual(hintLineInWindow({ state: 'hint', x1: 1100, x2: 1300, y: 600 }, { x: 1000, y: 200 }, window))
  })

  it('draws nothing when the line is above or below the window, or beside it, or too short', () => {
    const origin = { x: 1000, y: 200 }
    expect(hintLineInWindow({ state: 'hint', x1: 1100, x2: 1300, y: 100 }, origin, window)).toBeUndefined()
    expect(hintLineInWindow({ state: 'hint', x1: 1100, x2: 1300, y: 900 }, origin, window)).toBeUndefined()
    expect(hintLineInWindow({ state: 'hint', x1: 100, x2: 300, y: 600 }, origin, window)).toBeUndefined()
    expect(hintLineInWindow({ state: 'hint', x1: 1100, x2: 1105, y: 600 }, origin, window)).toBeUndefined()
  })

  it('draws nothing for a value that is not a number', () => {
    expect(hintLineInWindow({ state: 'hint', x1: Number.NaN, x2: 1300, y: 600 }, { x: 1000, y: 200 }, window)).toBeUndefined()
    expect(hintLineInWindow({ state: 'hint', x1: 1100, x2: 1300, y: 600 }, { x: Number.NaN, y: 200 }, window)).toBeUndefined()
  })
})

describe('the board', () => {
  it('has its top on the seat line, and is centered under the figure and narrower than it', () => {
    const board = boardBox(window, { x: 40, y: 90, width: 280, height: 420 }, 300)
    expect(board.top).toBe(300)
    expect(board.height).toBe(boardThickness(board.width))
    expect(board.width).toBeLessThan(280)
    expect(board.left + board.width / 2).toBeCloseTo(180)
  })

  it('stays inside a window that is narrower than the figure', () => {
    const board = boardBox({ width: 100, height: 200 }, { x: 0, y: 0, width: 400, height: 200 }, 100)
    expect(board.left).toBeGreaterThanOrEqual(0)
    expect(board.left + board.width).toBeLessThanOrEqual(100)
  })
})

describe('the swing', () => {
  const box = boardBox(window, { x: 40, y: 90, width: 280, height: 420 }, 300)
  const paths = swingShapes(box).filter(shape => shape.tag === 'path').map(shape => String(shape.attrs.d))

  it('hangs on two ropes from above the window, inside the ends of the board', () => {
    const [left, right] = ropePlaces(box.width)
    expect(left).toBeGreaterThan(0)
    expect(right).toBeLessThan(box.width)
    for (const x of [left, right])
      expect(paths).toContain(`M ${x} ${-SWING.ropeAbove} V ${box.top + 1}`)
  })

  it('has a thick board with its top on the seat line, lit on top and dark in front', () => {
    const rects = swingShapes(box).filter(shape => shape.tag === 'rect')
    expect(rects.map(rect => rect.attrs.fill)).toEqual([SWING.woodFront, SWING.woodTop])
    expect(rects[0]?.attrs).toMatchObject({ y: 300, height: box.height })
    expect(box.height).toBeGreaterThanOrEqual(8)
  })

  it('is thicker when it is wider, within limits', () => {
    expect(boardThickness(60)).toBe(8)
    expect(boardThickness(180)).toBeGreaterThan(boardThickness(120))
    expect(boardThickness(2000)).toBe(16)
  })

  it('uses only presentation attributes, so the policy of the page allows it', () => {
    for (const shape of swingShapes(box))
      expect(Object.keys(shape.attrs)).not.toContain('style')
  })
})

describe('the see-through board of a sure seat', () => {
  const figure = { x: 40, y: 90, width: 280, height: 420 }

  it('is where the board of the swing will be when the window has moved to the seat', () => {
    const swing = boardBox(window, figure, 300)
    // The seat is at y = 700 on the screen, and its middle is where the middle of the figure will be.
    const hint = { state: 'sure' as const, x1: 1000, x2: 1360, y: 700 }
    expect(ghostBox(hint, { x: 1000, y: 400 }, window, figure)).toEqual(swing)
  })

  it('stays at the seat on the screen while the window is elsewhere, and goes when none of it is in the window', () => {
    const hint = { state: 'sure' as const, x1: 1000, x2: 1360, y: 700 }
    expect(ghostBox(hint, { x: 1100, y: 400 }, window, figure)?.left).toBeLessThan(0)
    expect(ghostBox(hint, { x: 2000, y: 400 }, window, figure)).toBeUndefined()
    expect(ghostBox(hint, { x: 1000, y: 800 }, window, figure)).toBeUndefined()
  })

  it('is the board of the swing without the rim', () => {
    const rects = plankShapes(200, 0, 14, false).filter(shape => shape.tag === 'rect')
    expect(rects.map(rect => rect.attrs.fill)).toEqual([SWING.woodFront, SWING.woodTop])
    for (const rect of rects)
      expect(rect.attrs).not.toHaveProperty('stroke')
  })
})
