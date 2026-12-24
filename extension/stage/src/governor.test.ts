import { describe, expect, it } from 'vitest'

import { createGovernor, HEAVY_AFTER_MS, LIGHT_AFTER_MS, RATES } from './governor'

type Governor = ReturnType<typeof createGovernor>

/** Frames of one cost, 30 in a second, from `from` for `ms`. */
function run(governor: Governor, from: number, ms: number, cost: number): void {
  for (let at = from; at <= from + ms; at += 33)
    governor.frame(cost, at)
}

describe('what the stage lets itself cost (PRO-1256)', () => {
  it('is full on the charger or with no word of a battery', () => {
    const governor = createGovernor()
    expect(governor.tier).toBe('full')
    governor.setBattery({ charging: true, level: 0.05 })
    expect(governor.tier).toBe('full')
  })

  it('saves on the battery, and saves more when it is low', () => {
    const governor = createGovernor()
    governor.setBattery({ charging: false, level: 0.8 })
    expect(governor.tier).toBe('saving')
    governor.setBattery({ charging: false, level: 0.2 })
    expect(governor.tier).toBe('low')
    expect(RATES.saving.rest).toBeLessThan(RATES.full.rest)
    expect(RATES.saving.moving).toBe(RATES.full.moving)
    expect(RATES.low.moving).toBeLessThan(RATES.full.moving)
    expect(RATES.low.extras).toBe(false)
  })

  it('goes down when the frames stay heavy, and comes back only after they stayed light for long', () => {
    const governor = createGovernor()
    run(governor, 0, HEAVY_AFTER_MS - 500, 20)
    expect(governor.tier).toBe('full')
    run(governor, HEAVY_AFTER_MS - 467, 2000, 20)
    expect(governor.tier).toBe('low')
    const start = HEAVY_AFTER_MS + 1600
    run(governor, start, LIGHT_AFTER_MS - 2000, 2)
    expect(governor.tier).toBe('low')
    run(governor, start + LIGHT_AFTER_MS - 1967, 6000, 2)
    expect(governor.tier).toBe('full')
  })

  it('does not go down for a few slow frames', () => {
    const governor = createGovernor()
    run(governor, 0, 2000, 3)
    run(governor, 2033, 200, 60)
    run(governor, 2266, 8000, 3)
    expect(governor.tier).toBe('full')
  })
})
