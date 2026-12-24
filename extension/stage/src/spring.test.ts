import { describe, expect, it } from 'vitest'

import { hasSettled, restingSpring, stepSpring } from './spring'

describe('a spring (PRO-1235)', () => {
  function follow(omega: number, step: number, until = 1000) {
    const spring = restingSpring()
    const values: number[] = []
    for (let at = step; at <= until; at += step)
      values.push(stepSpring(spring, 1, step, omega))
    return { spring, values }
  }

  it('starts gently, goes past once by about an eighth, and settles', () => {
    const { spring, values } = follow(20, 8)
    expect(values[0]).toBeLessThan(0.05)
    expect(Math.max(...values)).toBeGreaterThan(1.08)
    expect(Math.max(...values)).toBeLessThan(1.18)
    const after = values.slice(values.indexOf(Math.max(...values)))
    expect(Math.min(...after)).toBeGreaterThan(0.97)
    expect(hasSettled(spring, 1, 0.002)).toBe(true)
  })

  it('follows faster when it is stiffer', () => {
    const reach = (omega: number) => follow(omega, 4).values.findIndex(value => value >= 0.5)
    expect(reach(26)).toBeLessThan(reach(16))
  })

  it('gives the same after one long frame as after many short ones', () => {
    expect(follow(20, 100, 100).values[0]).toBeCloseTo(follow(20, 4, 100).values.at(-1)!, 9)
    expect(Math.abs(follow(40, 100, 5000).values.at(-1)! - 1)).toBeLessThan(0.001)
  })
})
