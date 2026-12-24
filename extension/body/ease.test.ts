import type { Ease } from './ease'

import { describe, expect, it } from 'vitest'

import { EASE, offsetAt, settleSeconds } from './ease'

const settle = (dx: number, dy: number): Ease => ({ dx, dy, start: 0, seconds: settleSeconds(dx, dy), shape: 'settle' })

describe('the way of the window to her place', () => {
  it('takes 80 to 150 milliseconds, less for a short way', () => {
    expect(settleSeconds(0, 2)).toBeGreaterThanOrEqual(0.08)
    expect(settleSeconds(0, 20)).toBeLessThan(settleSeconds(0, 60))
    expect(settleSeconds(900, 500)).toBeCloseTo(0.15)
  })

  it('starts at the old place and ends at the new one', () => {
    const ease = settle(100, -40)
    expect(offsetAt(ease, 0)).toMatchObject({ x: 100, y: -40, done: false })
    expect(offsetAt(ease, ease.seconds)).toEqual({ x: 0, y: 0, done: true })
  })

  it('drops faster as it goes, and does not go past', () => {
    const ease = settle(0, -40)
    const at = [0, 0.25, 0.5, 0.75].map(p => offsetAt(ease, p * ease.seconds).y)
    expect(at[1]! - at[0]!).toBeLessThan(at[2]! - at[1]!)
    expect(Math.max(...at)).toBeLessThan(0)
  })

  it('pushes herself a little past an edge that she was below', () => {
    const ease = settle(0, 50)
    const all = Array.from({ length: 40 }, (_, i) => offsetAt(ease, ease.seconds * i / 40).y)
    expect(Math.min(...all)).toBeLessThan(0)
    expect(Math.min(...all)).toBeGreaterThanOrEqual(-EASE.push)
  })

  it('goes evenly between two samples of a window', () => {
    const ease: Ease = { dx: 30, dy: 0, start: 1, seconds: 0.02, shape: 'linear' }
    expect(offsetAt(ease, 1.01).x).toBeCloseTo(15)
  })
})
