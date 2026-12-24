import type { Slide, SlideState } from './slide'

import { describe, expect, it } from 'vitest'

import { K } from './physics'
import { createSlide, slideDistance, stateAt } from './slide'

/** The states of a slide at 144 Hz, to its end. */
function samples(slide: Slide): SlideState[] {
  const out: SlideState[] = []
  for (let i = 0; i < 1000; i++) {
    const state = stateAt(slide, i / 144)
    out.push(state)
    if (state.done)
      break
  }
  return out
}

describe('the slide after a landing', () => {
  it('goes about 90 points at 1000 and about 260 at 3000', () => {
    expect(slideDistance(1000)).toBeGreaterThan(75)
    expect(slideDistance(1000)).toBeLessThan(105)
    expect(slideDistance(3000)).toBeGreaterThan(240)
    expect(slideDistance(3000)).toBeLessThan(285)
  })

  it.each([300, 1000, 3000, -3000])('brakes smoothly from %i and stops', (vx) => {
    const slide = createSlide(vx, 800, K.g)!
    expect(slide.dir).toBe(Math.sign(vx))
    const all = samples(slide)
    expect(all[0]!.speed).toBeCloseTo(Math.abs(vx))
    for (let i = 1; i < all.length; i++) {
      expect(all[i]!.speed).toBeLessThanOrEqual(all[i - 1]!.speed)
      expect(all[i]!.distance).toBeGreaterThanOrEqual(all[i - 1]!.distance - 1e-9)
    }
    expect(all.at(-1)).toMatchObject({ speed: 0, height: 0, done: true })
    expect(all.at(-1)!.distance).toBeCloseTo(slideDistance(Math.abs(vx)))
    // Longer than the old stop of a tenth of a second, and over within a second.
    expect(slide.seconds).toBeGreaterThan(0.15)
    expect(slide.seconds).toBeLessThan(1)
  })

  it('hops only when it is very fast: once or twice, under 40 points, each lower than the one before', () => {
    expect(createSlide(1000, 1000, K.g)!.hops).toEqual([])
    expect(createSlide(1700, 500, K.g)!.hops).toHaveLength(1)
    const hops = createSlide(3000, 1500, K.g)!.hops
    expect(hops).toHaveLength(2)
    expect(hops[0]!.height).toBeLessThanOrEqual(40)
    expect(hops[1]!.height).toBeLessThan(hops[0]!.height)
    expect(createSlide(0, 2500, K.g)!.hops.length).toBeGreaterThan(0)
  })

  it('is no slide at all for a slow landing', () => {
    expect(createSlide(0, 1200, K.g)).toBeUndefined()
    expect(createSlide(40, 1200, K.g)).toBeUndefined()
  })
})
