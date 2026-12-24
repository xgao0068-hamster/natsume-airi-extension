import { describe, expect, it } from 'vitest'

import { DAY_TINT, EVENING_TINT, NIGHT_TINT, tintAt } from './light'

describe('the light of the hour (PRO-1256)', () => {
  it('is none by day, warm in the evening, and cool late at night', () => {
    expect(tintAt(12)).toEqual(DAY_TINT)
    expect(tintAt(20)).toEqual(EVENING_TINT)
    expect(tintAt(1)).toEqual(NIGHT_TINT)
    expect(EVENING_TINT.r).toBeGreaterThan(EVENING_TINT.b)
    expect(NIGHT_TINT.b).toBeGreaterThan(NIGHT_TINT.r)
  })

  it('stays faint, and goes over without a step through the whole day', () => {
    let before = tintAt(0)
    for (let hour = 0; hour <= 24; hour += 1 / 60) {
      const now = tintAt(hour)
      for (const key of ['r', 'g', 'b'] as const) {
        expect(now[key]).toBeGreaterThanOrEqual(0.9)
        expect(now[key]).toBeLessThanOrEqual(1)
        expect(Math.abs(now[key] - before[key])).toBeLessThan(0.004)
      }
      before = now
    }
  })
})
