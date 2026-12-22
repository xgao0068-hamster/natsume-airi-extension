import { describe, expect, it } from 'vitest'

import { BUBBLE_MAX_HOLD_MS, BUBBLE_MIN_HOLD_MS, bubbleHoldMs, scrollOffsetAt } from './bubble-text'

describe('bubbleHoldMs', () => {
  it('holds a short line for 2.5 seconds', () => {
    expect(bubbleHoldMs('')).toBe(BUBBLE_MIN_HOLD_MS)
    expect(bubbleHoldMs('……别闹。')).toBe(BUBBLE_MIN_HOLD_MS)
  })

  it('holds a longer text for more time', () => {
    expect(bubbleHoldMs('字'.repeat(30))).toBeGreaterThan(bubbleHoldMs('字'.repeat(10)))
    expect(bubbleHoldMs('字'.repeat(100))).toBe(1500 + 130 * 100)
  })

  it('counts a character, not a code unit', () => {
    expect(bubbleHoldMs('𠮷'.repeat(100))).toBe(bubbleHoldMs('字'.repeat(100)))
  })

  it('stops at the longest time that the message channel allows', () => {
    expect(bubbleHoldMs('字'.repeat(2000))).toBe(BUBBLE_MAX_HOLD_MS)
  })
})

describe('scrollOffsetAt', () => {
  it('does not move a text that fits', () => {
    expect(scrollOffsetAt(3000, 6000, 80, 100, false)).toBe(0)
    expect(scrollOffsetAt(3000, 6000, 100, 100, false)).toBe(0)
  })

  it('waits at the start, moves up at an even speed, and rests at the end', () => {
    const hold = 10_000
    const at = (time: number) => scrollOffsetAt(time, hold, 300, 100, false)

    expect(at(0)).toBe(0)
    expect(at(1000)).toBe(0)
    expect(at(5000)).toBeGreaterThan(at(3000))
    expect(at(5000) - at(3000)).toBeCloseTo(at(7000) - at(5000), 6)
    expect(at(9500)).toBe(200)
    expect(at(10_000)).toBe(200)
    expect(at(99_000)).toBe(200)
  })

  it('shows the last line before the bubble goes', () => {
    expect(scrollOffsetAt(60_000 - 800, 60_000, 1000, 120, false)).toBe(880)
  })

  it('turns pages and does not slide when the system asks for reduced motion', () => {
    const at = (time: number) => scrollOffsetAt(time, 9000, 300, 100, true)

    expect(at(0)).toBe(0)
    expect(at(2999)).toBe(0)
    expect(at(3000)).toBe(100)
    expect(at(6000)).toBe(200)
    expect(at(9000)).toBe(200)
  })

  it('never moves past the end of the text', () => {
    expect(scrollOffsetAt(8000, 9000, 250, 100, true)).toBe(150)
  })

  it('does not move for a bad size or time', () => {
    expect(scrollOffsetAt(100, 0, 300, 100, false)).toBe(0)
    expect(scrollOffsetAt(100, 5000, 300, 0, false)).toBe(0)
    expect(scrollOffsetAt(-50, 5000, 300, 100, false)).toBe(0)
  })
})
