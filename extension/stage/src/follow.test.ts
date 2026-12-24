import { describe, expect, it } from 'vitest'

import { createFollowers } from './follow'

const LINK = { omega: 10, damping: 0.5, gain: 1 }

describe('when a row of springs still moves (PRO-1275)', () => {
  it('counts ten times the place of rest without a threshold of its own', () => {
    const row = createFollowers([LINK], { limit: 1, still: 0.002 })
    row.kick(0.05)
    row.step(0, 16)
    expect(row.awake).toBe(true)
  })

  it('counts from the threshold that it is given, and moves on as it did', () => {
    const plain = createFollowers([LINK], { limit: 1, still: 0.002 })
    const coarse = createFollowers([LINK], { limit: 1, still: 0.002, seen: 0.06 })
    for (const row of [plain, coarse]) {
      row.kick(0.05)
      row.step(0, 16)
    }
    expect(coarse.awake).toBe(false)
    expect(coarse.values[0]).toBe(plain.values[0])
    expect(coarse.values[0]).toBeGreaterThan(0.02)
  })
})
