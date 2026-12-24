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

  it('turns the light on her hair and cloth off before the pieces of the hair (PRO-1261)', () => {
    const governor = createGovernor()
    run(governor, 0, HEAVY_AFTER_MS - 500, 20)
    expect(governor.tier).toBe('full')
    run(governor, HEAVY_AFTER_MS - 467, 2000, 20)
    expect(governor.tier).toBe('plain')
    expect(RATES[governor.tier]).toEqual({ ...RATES.full, sheen: false })
    run(governor, HEAVY_AFTER_MS + 1566, HEAVY_AFTER_MS, 20)
    expect(governor.tier).toBe('low')
    expect(RATES.low.segments).toBe(false)
    // On the battery the light is off too, while the pieces of the hair stay.
    expect(RATES.saving.sheen).toBe(false)
    expect(RATES.saving.segments).toBe(true)
  })

  it('comes back one step at a time, and only after the frames stayed light for long', () => {
    const governor = createGovernor()
    run(governor, 0, 2 * HEAVY_AFTER_MS + 3000, 20)
    expect(governor.tier).toBe('low')
    let at = 2 * HEAVY_AFTER_MS + 3033
    run(governor, at, LIGHT_AFTER_MS - 2000, 2)
    expect(governor.tier).toBe('low')
    at += LIGHT_AFTER_MS - 1967
    run(governor, at, 6000, 2)
    expect(governor.tier).toBe('plain')
    run(governor, at + 6033, LIGHT_AFTER_MS + 1000, 2)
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
