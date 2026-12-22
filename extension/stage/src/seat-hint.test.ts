import { describe, expect, it } from 'vitest'

import { BOARD_OPEN_MS, BOARD_THICKNESS, boardBox, boardOpenProgress, HINT_LINE, hintLineInWindow } from './seat-hint'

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
    expect(board.height).toBe(BOARD_THICKNESS)
    expect(board.width).toBeLessThan(280)
    expect(board.left + board.width / 2).toBeCloseTo(180)
  })

  it('stays inside a window that is narrower than the figure', () => {
    const board = boardBox({ width: 100, height: 200 }, { x: 0, y: 0, width: 400, height: 200 }, 100)
    expect(board.left).toBeGreaterThanOrEqual(0)
    expect(board.left + board.width).toBeLessThanOrEqual(100)
  })

  it('opens in 0.17 seconds', () => {
    expect(BOARD_OPEN_MS).toBe(170)
    expect(boardOpenProgress(0, false)).toBe(0)
    expect(boardOpenProgress(85, false)).toBeCloseTo(0.5)
    expect(boardOpenProgress(170, false)).toBe(1)
    expect(boardOpenProgress(5000, false)).toBe(1)
  })

  it('is open at once with reduced motion', () => {
    expect(boardOpenProgress(0, true)).toBe(1)
    expect(boardOpenProgress(10, true)).toBe(1)
  })
})
