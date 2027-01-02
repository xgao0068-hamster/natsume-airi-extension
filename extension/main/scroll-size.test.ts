import { describe, expect, it } from 'vitest'

import { SCROLL_END_MS, ScrollSize, scrollScale } from './scroll-size'
import { FakeClock } from './test-support'

describe('the size after a scroll', () => {
  it('changes a little for one line of a wheel, and with the travel of a trackpad', () => {
    expect(scrollScale(1, 1, false)).toBe(1.04)
    expect(scrollScale(1, -1, false)).toBe(0.96)
    expect(scrollScale(1, 0.1, false)).toBe(1.04)
    expect(scrollScale(1, 40, false)).toBe(1.12)
    expect(scrollScale(1, 10, true)).toBe(1.02)
    expect(scrollScale(1, -500, true)).toBe(0.88)
    expect(scrollScale(1, 0, true)).toBe(1)
  })

  it('stops at both ends of the range of the menu bar', () => {
    expect(scrollScale(1.99, 3, false)).toBe(2)
    expect(scrollScale(2, 1, false)).toBe(2)
    expect(scrollScale(0.51, -3, false)).toBe(0.5)
    expect(scrollScale(0.5, -1, false)).toBe(0.5)
  })

  it('does not pull back a size of the slider that is outside that range', () => {
    expect(scrollScale(3, 1, false)).toBe(3)
    expect(scrollScale(3, -1, false)).toBe(2.96)
  })
})

describe('a run of scrolls', () => {
  function make() {
    const clock = new FakeClock()
    const state = { scale: 1, can: true, applied: [] as number[], begins: 0, ends: [] as boolean[] }
    const scroll = new ScrollSize({
      clock,
      scale: () => state.scale,
      apply: (scale) => {
        if (!state.can)
          return false
        state.scale = scale
        state.applied.push(scale)
        return true
      },
      begin: () => void (state.begins += 1),
      end: changed => void state.ends.push(changed),
    })
    return { clock, state, scroll }
  }

  it('gives a new size at most once in 33 ms, and loses no scroll', () => {
    const { clock, state, scroll } = make()
    for (let i = 0; i < 4; i += 1)
      scroll.scroll(1, false)
    expect(state.applied).toEqual([1.04])
    clock.advance(33)
    expect(state.applied).toEqual([1.04, 1.16])
  })

  it('ends once when the scrolls stop', () => {
    const { clock, state, scroll } = make()
    scroll.scroll(1, false)
    clock.advance(SCROLL_END_MS - 1)
    scroll.scroll(1, false)
    clock.advance(SCROLL_END_MS - 1)
    expect(state.ends).toEqual([])
    clock.advance(1)
    expect(state).toMatchObject({ begins: 1, ends: [true] })
    expect(clock.pending).toBe(0)
  })

  it('tells of no change at an end of the range, or when she cannot be resized', () => {
    const { clock, state, scroll } = make()
    state.scale = 2
    scroll.scroll(1, false)
    clock.advance(SCROLL_END_MS)
    state.can = false
    scroll.scroll(-1, false)
    clock.advance(SCROLL_END_MS)
    expect(state.applied).toEqual([])
    expect(state.ends).toEqual([false, false])
  })

  it('drops what waits when the size is chosen elsewhere', () => {
    const { clock, state, scroll } = make()
    scroll.scroll(1, false)
    scroll.scroll(1, false)
    scroll.cancel()
    clock.advance(1000)
    expect(state.applied).toEqual([1.04])
    expect(state.ends).toEqual([false])
  })
})
