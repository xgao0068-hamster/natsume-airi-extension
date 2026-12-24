import { describe, expect, it } from 'vitest'

import { GROOVE_MOVES } from '../../shared/performances'
import { createGroove } from './groove'

/** The frames of `ms` milliseconds at 30 a second. */
function run(groove: ReturnType<typeof createGroove>, from: number, ms: number, held = false) {
  const frames = []
  for (let at = from; at <= from + ms; at += 1000 / 30)
    frames.push(groove.step(at, held))
  return frames
}

const size = (frame: ReturnType<ReturnType<typeof createGroove>['step']>) =>
  Object.values({ ...frame.values, ...frame.body }).reduce<number>((sum, value) => sum + Math.abs(value ?? 0), 0)

describe('a move to a song', () => {
  it('is nothing until it is asked for', () => {
    const groove = createGroove()
    expect(groove.awake).toBe(false)
    expect(run(groove, 0, 1000).every(frame => size(frame) === 0)).toBe(true)
  })

  it('comes and goes softly, for every move', () => {
    for (const move of GROOVE_MOVES) {
      const groove = createGroove()
      groove.set({ move, bpm: 90, level: 1, relax: 0 })
      const frames = run(groove, 0, 3000)
      expect(size(frames[1]!), move).toBeLessThan(Math.max(...frames.map(size)) / 3)
      expect(Math.max(...frames.map(size)), move).toBeGreaterThan(0.05)
      groove.set({ move: 'none', bpm: 90, level: 0, relax: 0 })
      run(groove, 3033, 4000)
      expect(groove.awake, move).toBe(false)
    }
  })

  it('is small during a play, and fades while she cannot move', () => {
    const most = (level: number, held = false) => {
      const groove = createGroove()
      groove.set({ move: 'nod', bpm: 90, level, relax: 0 })
      return Math.max(...run(groove, 0, 3000, held).map(size))
    }
    expect(most(0.3)).toBeCloseTo(most(1) * 0.3, 5)
    expect(most(1, true)).toBe(0)
  })
})
