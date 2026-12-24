import { describe, expect, it } from 'vitest'

import { GROOVE_MOVES } from '../../shared/performances'
import { BEAT_LOST_MS, createGroove } from './groove'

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

describe('a move on the beat of the song', () => {
  /** How far down her head is at each frame of a nod, while a beat is said once a second. */
  function nods(period: number, more: { accent?: number, size?: number } = {}) {
    const groove = createGroove()
    groove.set({ move: 'nod', bpm: 90, level: 1, relax: 0 })
    const frames: Array<{ at: number, down: number }> = []
    for (let at = 0; at <= 8000; at += 10) {
      // Strong beats at 130, 130 + two periods, and so on.
      if (at % 1000 === 0)
        groove.sync({ in: ((130 - at) % (2 * period) + 2 * period) % (2 * period), period, accent: more.accent ?? 0, size: more.size ?? 1 }, at)
      frames.push({ at, down: -(groove.step(at).values.headY ?? 0) })
    }
    return frames.filter(frame => frame.at >= 4000)
  }
  /** The lowest points of the head. */
  const lows = (frames: Array<{ at: number, down: number }>) =>
    frames.filter((frame, i) => frame.down > 0.1 && frame.down > (frames[i - 1]?.down ?? 1) && frame.down >= (frames[i + 1]?.down ?? 1))

  it('is down on each beat', () => {
    const found = lows(nods(500))
    expect(found.length).toBeGreaterThan(5)
    for (const low of found)
      expect(Math.abs(((low.at - 130) % 500 + 750) % 500 - 250)).toBeLessThan(40)
  })

  it('is larger on the strong beat, and larger when the song is louder', () => {
    const found = lows(nods(500, { accent: 0.3 }))
    const strong = found.filter(low => Math.round((low.at - 130) / 500) % 2 === 0)
    const weak = found.filter(low => Math.round((low.at - 130) / 500) % 2 !== 0)
    expect(Math.min(...strong.map(low => low.down))).toBeGreaterThan(Math.max(...weak.map(low => low.down)))
    const most = (size: number) => Math.max(...nods(500, { size }).map(frame => frame.down))
    expect(most(1.3)).toBeGreaterThan(most(0.8) * 1.3)
  })

  it('goes back to her own speed when the beat is not said any more', () => {
    const groove = createGroove()
    groove.set({ move: 'nod', bpm: 60, level: 1, relax: 0 })
    groove.sync({ in: 0, period: 300, accent: 0, size: 1 }, 0)
    const frames: number[] = []
    for (let at = 0; at <= BEAT_LOST_MS + 6000; at += 10)
      frames.push(-(groove.step(at).values.headY ?? 0))
    const late = frames.slice((BEAT_LOST_MS + 2000) / 10)
    // One nod a second again, over four seconds.
    expect(late.filter((value, i) => value > 0.1 && value > (late[i - 1] ?? 1) && value >= (late[i + 1] ?? 1)).length).toBeLessThanOrEqual(5)
  })
})
