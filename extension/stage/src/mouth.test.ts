import { describe, expect, it } from 'vitest'

import { mouthOpenAt } from './mouth'

describe('mouthOpenAt', () => {
  it('is closed before the speech, after it, and for a speech without time', () => {
    expect(mouthOpenAt(-1, 1000)).toBe(0)
    expect(mouthOpenAt(1000, 1000)).toBe(0)
    expect(mouthOpenAt(5000, 1000)).toBe(0)
    expect(mouthOpenAt(100, 0)).toBe(0)
    expect(mouthOpenAt(Number.NaN, 1000)).toBe(0)
  })

  it('stays between 0 and 1 for the whole speech', () => {
    for (let elapsed = 0; elapsed < 4000; elapsed += 7) {
      const open = mouthOpenAt(elapsed, 4000)
      expect(open).toBeGreaterThanOrEqual(0)
      expect(open).toBeLessThanOrEqual(1)
    }
  })

  it('opens and closes during the speech', () => {
    const values: number[] = []
    for (let elapsed = 300; elapsed < 2000; elapsed += 5)
      values.push(mouthOpenAt(elapsed, 3000))

    expect(Math.max(...values)).toBeGreaterThan(0.4)
    expect(Math.min(...values)).toBeLessThan(0.05)
  })

  it('eases in at the start and out at the end', () => {
    expect(mouthOpenAt(0, 3000)).toBe(0)
    expect(mouthOpenAt(10, 3000)).toBeLessThan(0.1)
    expect(mouthOpenAt(2995, 3000)).toBeLessThan(0.05)
  })

  it('is the same for the same time, so a frame can be repeated', () => {
    expect(mouthOpenAt(777, 3000)).toBe(mouthOpenAt(777, 3000))
  })
})
