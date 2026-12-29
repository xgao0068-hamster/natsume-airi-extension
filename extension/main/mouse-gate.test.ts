import type { Point, Rect } from './ports'

import { describe, expect, it } from 'vitest'

import { createGuard } from './guard'
import { MouseGate } from './mouse-gate'
import { FakeClock, MemoryLogger } from './test-support'

function setup() {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const state = { cursor: { x: 0, y: 0 } as Point, bounds: { x: 1000, y: 500, width: 360, height: 520 } as Rect }
  const calls: boolean[] = []
  const gate = new MouseGate({
    clock,
    guard: createGuard({ clock, logger }),
    getCursor: () => state.cursor,
    getBounds: () => state.bounds,
    setIgnoreMouse: ignore => calls.push(ignore),
  })
  return { clock, logger, state, calls, gate }
}

const body: Rect = { x: 100, y: 240, width: 160, height: 280 }

describe('mouse gate', () => {
  it('starts by letting every click through', () => {
    const t = setup()
    t.gate.start()
    expect(t.calls).toEqual([true])
    expect(t.gate.ignoringMouse).toBe(true)
  })

  it('takes the mouse over the body and lets it through over the transparent part', () => {
    const t = setup()
    t.gate.start()
    t.gate.setRects([body])
    // The cursor is in screen points. The rectangle is in window points.
    t.state.cursor = { x: 1000 + 150, y: 500 + 300 }
    t.clock.advance(16)
    expect(t.gate.ignoringMouse).toBe(false)
    t.state.cursor = { x: 1000 + 10, y: 500 + 10 }
    t.clock.advance(16)
    expect(t.gate.ignoringMouse).toBe(true)
    expect(t.calls).toEqual([true, false, true])
  })

  it('calls the window only when the answer changes', () => {
    const t = setup()
    t.gate.start()
    t.gate.setRects([body])
    t.state.cursor = { x: 1150, y: 800 }
    t.clock.advance(16 * 20)
    expect(t.calls).toEqual([true, false])
  })

  it('follows the window when it moves', () => {
    const t = setup()
    t.gate.start()
    t.gate.setRects([body])
    t.state.cursor = { x: 1150, y: 800 }
    t.clock.advance(16)
    expect(t.gate.ignoringMouse).toBe(false)
    t.state.bounds = { ...t.state.bounds, x: 0 }
    t.clock.advance(16)
    expect(t.gate.ignoringMouse).toBe(true)
  })

  it('keeps the mouse while a drag runs, even when the pointer leaves the body', () => {
    const t = setup()
    t.gate.start()
    t.gate.setRects([body])
    t.state.cursor = { x: 1150, y: 800 }
    t.clock.advance(16)
    t.gate.setDragging(true)
    t.state.cursor = { x: 0, y: 0 }
    t.clock.advance(100)
    expect(t.gate.ignoringMouse).toBe(false)
    t.gate.setDragging(false)
    expect(t.gate.ignoringMouse).toBe(true)
  })

  it('answers at once when the stage reports new rectangles', () => {
    const t = setup()
    t.gate.start()
    t.state.cursor = { x: 1150, y: 800 }
    t.clock.advance(16)
    expect(t.gate.ignoringMouse).toBe(true)
    t.gate.setRects([body])
    expect(t.gate.ignoringMouse).toBe(false)
  })

  it('checks slowly while the pointer is far from the window', () => {
    const t = setup()
    t.gate.start()
    t.gate.setRects([body])
    t.state.cursor = { x: 0, y: 0 }
    t.clock.advance(16)
    // Now the next check is 100 ms away. The pointer comes to the body in between.
    t.state.cursor = { x: 1150, y: 800 }
    t.clock.advance(50)
    expect(t.gate.ignoringMouse).toBe(true)
    t.clock.advance(50)
    expect(t.gate.ignoringMouse).toBe(false)
  })

  it('counts the room at the sides of the window as far (PRO-1245)', () => {
    const t = setup()
    t.state.bounds = { x: 1000, y: 500, width: 640, height: 520 }
    t.gate.start()
    t.gate.setRects([body])
    // 100 points left of the frame, but inside the window.
    t.state.cursor = { x: 1040, y: 800 }
    t.clock.advance(16)
    t.state.cursor = { x: 1000 + body.x + 1, y: 500 + body.y + 1 }
    t.clock.advance(50)
    expect(t.gate.ignoringMouse).toBe(true)
    t.clock.advance(50)
    expect(t.gate.ignoringMouse).toBe(false)
  })

  it('stops: no timer is left', () => {
    const t = setup()
    t.gate.start()
    t.gate.stop()
    expect(t.clock.pending).toBe(0)
  })
})

describe('mouse gate: where the pointer is', () => {
  it('passes through in games despite new rectangles, a pass or a late drag', () => {
    const seen: Point[] = []
    const clock = new FakeClock()
    const gate = new MouseGate({
      clock,
      guard: createGuard({ clock, logger: new MemoryLogger() }),
      getCursor: () => ({ x: 1150, y: 800 }),
      getBounds: () => ({ x: 1000, y: 500, width: 360, height: 520 }),
      setIgnoreMouse: () => {},
      onPointer: point => seen.push(point),
    })
    gate.start()
    gate.setRects([body])
    expect(gate.ignoringMouse).toBe(false)
    gate.setGame(true)
    const count = seen.length
    gate.passUntilLeft()
    gate.setRects([body])
    gate.setDragging(true)
    clock.advance(2000)
    expect(seen).toHaveLength(count)
    expect(gate.ignoringMouse).toBe(true)
    gate.setGame(false)
    expect(gate.ignoringMouse).toBe(false)
    gate.setRects([])
    expect(gate.ignoringMouse).toBe(true)
  })

  it('tells it in window coordinates, and not while a drag runs', () => {
    const clock = new FakeClock()
    const seen: Point[] = []
    const gate = new MouseGate({
      clock,
      guard: createGuard({ clock, logger: new MemoryLogger() }),
      getCursor: () => ({ x: 1150, y: 800 }),
      getBounds: () => ({ x: 1000, y: 500, width: 360, height: 520 }),
      setIgnoreMouse: () => {},
      onPointer: point => seen.push(point),
    })
    gate.start()
    clock.advance(16)
    expect(seen.at(-1)).toEqual({ x: 150, y: 300 })
    gate.setDragging(true)
    const count = seen.length
    clock.advance(100)
    expect(seen).toHaveLength(count)
  })
})

describe('mouse gate: she came down by herself', () => {
  const over = { x: 1150, y: 800 }
  const beside = { x: 0, y: 0 }

  function onHer() {
    const t = setup()
    t.gate.start()
    t.gate.setRects([body])
    /** Moves the pointer and waits for a check. */
    const move = (cursor: Point) => {
      t.state.cursor = cursor
      t.clock.advance(200)
      return t.gate.ignoringMouse
    }
    return { ...t, move }
  }

  it('lets clicks go through her until the pointer on her has left', () => {
    const t = onHer()
    expect(t.move(over)).toBe(false)
    t.gate.passUntilLeft()
    expect(t.gate.ignoringMouse).toBe(true)
    expect(t.move(over)).toBe(true)
    expect(t.move(beside)).toBe(true)
    expect(t.move(over)).toBe(false)
  })

  it('waits for the first visit when the pointer was not on her', () => {
    const t = onHer()
    t.move(beside)
    t.gate.passUntilLeft()
    expect(t.move(beside)).toBe(true)
    expect(t.move(over)).toBe(true)
    t.move(beside)
    expect(t.move(over)).toBe(false)
  })
})
