import type { Pace } from './frame-rate'

import { describe, expect, it } from 'vitest'

import { createFramePacer, paceOf, strideOf } from './frame-rate'

/** The times of the frames that are drawn in one second of a display. */
function second(hertz: number, pace: Pace) {
  const pacer = createFramePacer()
  const drawn: Array<{ at: number, delta: number }> = []
  for (let index = 0; index <= Math.round(hertz); index += 1) {
    const at = index * 1000 / hertz
    const delta = pacer.tick(at, pace)
    if (delta !== undefined)
      drawn.push({ at, delta })
  }
  return { drawn, pacer }
}

describe('the frame rate (PRO-1256)', () => {
  it('draws whole refreshes apart: 72 on 144 hertz while something moves, and 30 while she only breathes', () => {
    expect([60, 59.94, 75, 120, 119.88, 144, 240].map(hertz => strideOf('moving', hertz))).toEqual([1, 1, 1, 2, 2, 2, 4])
    expect([60, 120, 144].map(hertz => strideOf('rest', hertz))).toEqual([2, 4, 5])
    expect([60, 144, 240].map(hertz => strideOf('fast', hertz))).toEqual([1, 1, 2])
  })

  it.each([
    [144, 'moving', 73, 1000 / 72],
    [144, 'fast', 145, 1000 / 144],
    [60, 'moving', 61, 1000 / 60],
    [60, 'rest', 31, 1000 / 30],
  ] as const)('on %d hertz, %s: %d frames in a second, evenly apart', (hertz, pace, count, apart) => {
    const { drawn, pacer } = second(hertz, pace)
    expect(drawn).toHaveLength(count)
    expect(pacer.hertz).toBeCloseTo(hertz, 6)
    for (const frame of drawn.slice(1))
      expect(frame.delta).toBeCloseTo(apart, 6)
  })

  it('keeps every frame of a display whose refreshes are not exactly apart', () => {
    const pacer = createFramePacer()
    for (let index = 0; index < 120; index += 1)
      expect(pacer.tick(index * 1000 / 60 + (index % 2), 'moving')).not.toBeUndefined()
  })

  it('draws at the next due refresh when something starts to move', () => {
    const pacer = createFramePacer()
    for (let index = 0; index <= 20; index += 1)
      pacer.tick(index * 1000 / 60, 'rest')
    expect(pacer.tick(21 * 1000 / 60, 'moving')).not.toBeUndefined()
  })

  it('reads the rate of the display from refreshes in a row only, not across a sleep (PRO-1275)', () => {
    const pacer = createFramePacer()
    for (let index = 0; index <= 40; index += 1)
      pacer.tick(index * 1000 / 144, 'rest')
    // One refresh seen after each sleep of a thirtieth of a second.
    for (let index = 1; index <= 40; index += 1)
      pacer.tick((40 + 5 * index) * 1000 / 144, 'rest', undefined, false)
    expect(pacer.hertz).toBeCloseTo(144, 6)
  })

  it('lets the loop sleep only at rest, once the rate is read (PRO-1275)', () => {
    const pacer = createFramePacer()
    pacer.tick(0, 'rest')
    expect(pacer.sleepMs(0, 'rest')).toBe(0)
    let drawnAt = 0
    for (let index = 1; index <= 40; index += 1) {
      if (pacer.tick(index * 1000 / 144, 'rest') !== undefined)
        drawnAt = index * 1000 / 144
    }
    // Up to just after the fourth refresh, so that the fifth, which is due, is the next one seen.
    expect(pacer.sleepMs(drawnAt, 'rest')).toBeCloseTo(4000 / 144 + 1, 6)
    expect(pacer.sleepMs(drawnAt, 'moving')).toBe(0)
    expect(pacer.sleepMs(drawnAt, 'fast')).toBe(0)
    // The rate was read long ago by now.
    expect(pacer.sleepMs(drawnAt + 6000, 'rest')).toBe(0)
  })

  it('is at rest only when nothing moves', () => {
    expect(paceOf({ thrown: false, moving: [false, false] })).toBe('rest')
    expect(paceOf({ thrown: false, moving: [false, true] })).toBe('moving')
    expect(paceOf({ thrown: true, moving: [] })).toBe('fast')
  })
})

describe('the rates that may be lowered (PRO-1256)', () => {
  it('draws at a whole part of the display at the lower rates too', () => {
    const rates = { rest: 20, moving: 30, fast: 60 }
    expect(strideOf('rest', 60, rates)).toBe(3)
    expect(strideOf('moving', 60, rates)).toBe(2)
    expect(strideOf('moving', 59.94, rates)).toBe(2)
    expect(strideOf('fast', 144, rates)).toBe(2)
    expect(strideOf('rest', 144, rates)).toBe(7)
  })
})

describe('a rest rate that the display is not divided by (PRO-1275)', () => {
  /** The refreshes of a display of 60 hertz after which a frame was drawn, seen one after the other. */
  const drawn = (fps: number, uneven: boolean): number[] => {
    const pacer = createFramePacer()
    const rates = { rest: fps, moving: 60, fast: 144, uneven }
    const at: number[] = []
    for (let refresh = 0; refresh < 600; refresh += 1) {
      if (pacer.tick(refresh * 1000 / 60, 'rest', rates) !== undefined)
        at.push(refresh)
    }
    return at
  }

  it('draws 24 a second after 2 and 3 refreshes in turn', () => {
    const at = drawn(24, true)
    const gaps = at.slice(1).map((refresh, i) => refresh - at[i]!)
    expect(new Set(gaps)).toEqual(new Set([2, 3]))
    // Ten seconds of them.
    expect(at.length).toBeGreaterThanOrEqual(239)
    expect(at.length).toBeLessThanOrEqual(241)
  })

  it('draws 20 a second after every third refresh', () => {
    expect(drawn(20, true).slice(0, 4)).toEqual([0, 3, 6, 9])
    expect(strideOf('rest', 59.94, { rest: 20, moving: 60, fast: 144, uneven: true })).toBe(3)
    expect(strideOf('rest', 60, { rest: 24, moving: 60, fast: 144, uneven: true })).toBeCloseTo(2.5)
  })
})
