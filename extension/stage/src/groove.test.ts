import type { GrooveMove } from '../../shared/performances'
import type { GrooveFrame } from './groove'

import { describe, expect, it } from 'vitest'

import { GROOVE_MOVES } from '../../shared/performances'
import { BEAT_LOST_MS, createGroove, DISPLAY_LEAD_MS } from './groove'

/** A strong beat is heard at this time, and every second one after it is strong. */
const STRONG_AT = 130

interface Said { period: number, accent?: number, size?: number }

/**
 * Frames every `step` milliseconds from `from` for `ms`. With `beat`, it is said once a second, as the watch
 * process does.
 */
function run(groove: ReturnType<typeof createGroove>, from: number, ms: number, beat?: Said, more: { held?: boolean, step?: number } = {}) {
  const step = more.step ?? 10
  const frames: Array<GrooveFrame & { at: number }> = []
  for (let at = from; at <= from + ms; at += step) {
    if (beat && (at - from) % 1000 < step) {
      const round = beat.period * 2
      groove.sync({ in: ((STRONG_AT - at) % round + round) % round, period: beat.period, accent: beat.accent ?? 0, size: beat.size ?? 1 }, at)
    }
    frames.push({ at, ...groove.step(at, more.held) })
  }
  return frames
}

const size = (frame: GrooveFrame) =>
  Object.values({ ...frame.values, ...frame.body }).reduce<number>((sum, value) => sum + Math.abs(value ?? 0), 0)

/** The times at which a signal is at a top, as they are seen. */
function tops(frames: Array<GrooveFrame & { at: number }>, signal: (frame: GrooveFrame) => number, least: number): number[] {
  const list = frames.map(signal)
  return frames.filter((_, i) => list[i]! > least && list[i]! > (list[i - 1] ?? Infinity) && list[i]! >= (list[i + 1] ?? Infinity)).map(frame => frame.at + DISPLAY_LEAD_MS)
}

/** How far a time is from the nearest beat of `period`. */
const off = (at: number, period: number): number => Math.abs((((at - STRONG_AT) % period) + period * 1.5) % period - period / 2)

const headDown = (frame: GrooveFrame): number => -(frame.values.headY ?? 0)
const bodyAside = (frame: GrooveFrame): number => Math.abs(frame.body.shift ?? 0)

describe('a move to a song', () => {
  it('is nothing until it is asked for', () => {
    const groove = createGroove()
    expect(groove.awake).toBe(false)
    expect(run(groove, 0, 1000, { period: 600 }).every(frame => size(frame) === 0)).toBe(true)
  })

  it('is nothing with no beat: she has no pace of her own (PRO-1346)', () => {
    for (const move of GROOVE_MOVES) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0 })
      expect(run(groove, 0, 5000).every(frame => size(frame) === 0), move).toBe(true)
      expect(groove.awake, move).toBe(false)
    }
  })

  it('comes and goes softly, for every move', () => {
    for (const move of GROOVE_MOVES) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0 })
      const frames = run(groove, 0, 4000, { period: 600 }, { step: 1000 / 30 })
      expect(size(frames[1]!), move).toBeLessThan(Math.max(...frames.map(size)) / 3)
      expect(Math.max(...frames.map(size)), move).toBeGreaterThan(0.05)
      groove.set({ move: 'none', level: 0, relax: 0 })
      run(groove, 4033, 5000, { period: 600 }, { step: 1000 / 30 })
      expect(groove.awake, move).toBe(false)
    }
  })

  it('is small during a play, and fades while she cannot move', () => {
    const most = (level: number, held = false) => {
      const groove = createGroove()
      groove.set({ move: 'nod', level, relax: 0 })
      return Math.max(...run(groove, 0, 3000, { period: 600 }, { held }).map(size))
    }
    expect(most(0.3)).toBeCloseTo(most(1) * 0.3 / 1.7, 5)
    expect(most(1, true)).toBe(0)
  })
})

describe('a move to music (PRO-1272)', () => {
  /** The frames of ten seconds of a move, after it came in. */
  function frames(move: GrooveMove, level: number, relax = 0) {
    const groove = createGroove()
    groove.set({ move, level, relax })
    return run(groove, 0, 10_000, { period: 600 }).filter(frame => frame.at >= 3000)
  }
  const most = (values: number[]) => Math.max(...values.map(Math.abs))

  it('scales the weight transfer by 1.7 while preserving the arm and game amplitudes', () => {
    expect(most(frames('sway', 1).map(frame => frame.body.shift!))).toBeCloseTo(2 * 1.7, 2)
    expect(most(frames('sway', 1).map(frame => frame.body.bend ?? 0))).toBe(0)
    expect(most(frames('sway', 1).map(frame => frame.values.armL!))).toBeCloseTo(0.2, 2)
    expect(most(frames('nod', 0.3).map(frame => frame.values.headY!))).toBeCloseTo(0.35 * 0.3, 2)
    for (const move of ['tap', 'shoulder'] as const) {
      expect(most(frames(move, 1).map(frame => frame.body.lift ?? 0))).toBe(0)
      expect(most(frames(move, 1).map(frame => frame.body.x ?? 0))).toBe(0)
    }
  })

  it('gets a little softer as she relaxes, and stays well over what it was', () => {
    const fresh = most(frames('sway', 1).map(frame => frame.body.shift!))
    const relaxed = most(frames('sway', 1, 1).map(frame => frame.body.shift!))
    expect(relaxed).toBeLessThan(fresh)
    expect(relaxed).toBeGreaterThan(2 * 1.35)
  })

  it('keeps her head so close to her body from side to side that both land as one (PRO-1346)', () => {
    for (const move of ['sway', 'seat'] as const) {
      const found = frames(move, 1)
      const body = tops(found, bodyAside, 0.2)
      expect(body.length, move).toBeGreaterThan(5)
      for (const frame of found) {
        expect(frame.values.headZ ?? 0).toBe(0)
        expect(frame.values.bodyZ ?? 0).toBe(0)
      }
    }
  })
})

describe('a move on the beat of the song', () => {
  function nods(period: number, more: { accent?: number, size?: number } = {}) {
    const groove = createGroove()
    groove.set({ move: 'nod', level: 1, relax: 0 })
    return run(groove, 0, 8000, { period, ...more }).filter(frame => frame.at >= 4000)
  }

  it('is down on each beat', () => {
    const found = tops(nods(500), headDown, 0.1)
    expect(found.length).toBeGreaterThan(5)
    for (const at of found)
      expect(off(at, 500)).toBeLessThanOrEqual(15)
  })

  it('lands each move on the beats, from side to side on the strong ones (PRO-1346)', () => {
    for (const [move, signal, period] of [
      ['nod', headDown, 600],
      ['tap', (frame: GrooveFrame) => frame.values.headY ?? 0, 600],
      ['shoulder', bodyAside, 600],
      ['step', bodyAside, 600],
      ['sway', bodyAside, 1200],
      ['seat', bodyAside, 1200],
    ] as const) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0 })
      const found = tops(run(groove, 0, 10_000, { period: 600 }).filter(frame => frame.at >= 4000), signal, 0.05)
      expect(found.length, move).toBeGreaterThan(3)
      for (const at of found)
        expect(off(at, period), move).toBeLessThanOrEqual(15)
    }
  })

  it('takes eight quiet beats at 65 percent standing travel or a full seated arc', () => {
    function runNormal(move: GrooveMove) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0 })
      return run(groove, 0, 14_000, { period: 500 })
    }
    for (const move of ['sway', 'seat'] as const) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0, energy: 'quiet' })
      const frames = run(groove, 0, 14_000, { period: 500, accent: 0.35 })
      const peaks = tops(frames, bodyAside, 0.4)
      expect(peaks.length).toBeGreaterThan(5)
      for (let i = 1; i < peaks.length; i++)
        expect(peaks[i]! - peaks[i - 1]!).toBe(2000)
      expect(Math.max(...frames.map(bodyAside))).toBeCloseTo(Math.max(...runNormal(move).map(bodyAside)) * (move === 'seat' ? 1 : 0.65), 2)
    }
  })

  it.each([400, 364, 333])('crosses in two full beats at %i ms without losing travel or wrist timing', (period) => {
    for (const move of ['step', 'shoulder'] as const) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0, energy: 'lively' })
      const frames = run(groove, 0, 8000, { period, accent: 0.25 }).filter(f => f.at > 2000)
      const peaks = tops(frames, bodyAside, move === 'step' ? 4.8 : 2)
      expect(peaks.length).toBeGreaterThanOrEqual(7)
      for (const [i, at] of peaks.entries()) {
        expect(off(at, period * 2)).toBeLessThanOrEqual(10)
        if (i)
          expect(Math.abs(at - peaks[i - 1]! - period * 2)).toBeLessThanOrEqual(10)
      }
      const last = frames.at(-1)!
      expect(groove.armSide(last.at)).toBeCloseTo(last.body.shift! / (move === 'step' ? 4.9 : 1.2 * 1.7), 4)
    }
  })

  it('keeps the wrists on the beat between lively moves, and releases them on loss or exit', () => {
    const groove = createGroove()
    groove.set({ move: 'none', level: 0, relax: 0, energy: 'lively' })
    expect(groove.armSide(0)).toBeUndefined()
    groove.sync({ in: 20, period: 500, accent: 0, size: 1 }, 0)
    expect(groove.armSide(0)).toBe(1)
    expect(groove.armSide(500)).toBe(-1)
    expect(groove.armSide(BEAT_LOST_MS)).toBeUndefined()
    groove.set({ move: 'nod', level: 1, relax: 0 })
    expect(groove.armSide(1000)).toBeUndefined()
  })

  it('steps to both sides without sliding, lifting or adding a half beat on exit', () => {
    const groove = createGroove()
    groove.set({ move: 'step', level: 1, relax: 0 })
    const frames = run(groove, 0, 3990, { period: 500 })
    groove.set({ move: 'none', level: 0, relax: 0 })
    frames.push(...run(groove, 4000, 3000, { period: 500 }))
    const weight = frames.map(frame => frame.body.shift ?? 0)
    expect(Math.max(...weight)).toBeCloseTo(4.9, 1)
    expect(Math.max(...frames.map(frame => frame.body.dip ?? 0))).toBeCloseTo(0.03, 3)
    expect(Math.min(...weight)).toBeLessThan(-2)
    for (const frame of frames)
      expect([frame.body.x, frame.body.lift, frame.body.tilt].every(value => !value)).toBe(true)
    const landings = tops(frames, bodyAside, 0.04)
    expect(landings.length).toBeGreaterThan(5)
    for (const at of landings)
      expect(off(at, 500)).toBeLessThanOrEqual(15)
    expect(groove.awake).toBe(false)
  })

  it('is larger on the strong beat, and larger when the song is louder', () => {
    const frames = nods(500, { accent: 0.3 })
    const down = tops(frames, headDown, 0.1).map(at => ({ at, down: headDown(frames.find(frame => frame.at === at - DISPLAY_LEAD_MS)!) }))
    const strong = down.filter(low => Math.round((low.at - STRONG_AT) / 500) % 2 === 0)
    const weak = down.filter(low => Math.round((low.at - STRONG_AT) / 500) % 2 !== 0)
    expect(Math.min(...strong.map(low => low.down))).toBeGreaterThan(Math.max(...weak.map(low => low.down)))
    const most = (loud: number) => Math.max(...nods(500, { size: loud }).map(headDown))
    expect(most(1.3)).toBeGreaterThan(most(0.8) * 1.3)
  })

  it('begins on a strong beat, whole from the first landing, and not halfway (PRO-1346)', () => {
    const groove = createGroove()
    run(groove, 0, 1990, { period: 500 })
    groove.set({ move: 'nod', level: 1, relax: 0 })
    const frames = run(groove, 2000, 4000, { period: 500 })
    const landings = tops(frames, headDown, 0.05)
    // The next strong beat that leaves time to get ready is at 3130.
    expect(Math.abs(landings[0]! - 3130)).toBeLessThanOrEqual(15)
    expect(frames.filter(frame => frame.at < 2900).every(frame => size(frame) === 0)).toBe(true)
    const first = headDown(frames.find(frame => frame.at === landings[0]! - DISPLAY_LEAD_MS)!)
    expect(first).toBeGreaterThan(Math.max(...frames.map(headDown)) * 0.95)
  })

  it('changes from one move to another on the beat, one after the other (PRO-1346)', () => {
    const groove = createGroove()
    groove.set({ move: 'sway', level: 1, relax: 0 })
    run(groove, 0, 3990, { period: 500 })
    groove.set({ move: 'nod', level: 1, relax: 0 })
    const frames = run(groove, 4000, 6000, { period: 500 })
    expect(frames.every(frame => headDown(frame) < 0.01 || bodyAside(frame) < 0.01)).toBe(true)
    for (const at of tops(frames, headDown, 0.05))
      expect(off(at, 500)).toBeLessThanOrEqual(15)
    for (const at of tops(frames, bodyAside, 0.05))
      expect(off(at, 1000)).toBeLessThanOrEqual(15)
    expect(tops(frames, headDown, 0.3).length).toBeGreaterThan(3)
  })

  it('goes quiet when the beat is not said any more, and does not go on at a pace of its own (PRO-1346)', () => {
    const groove = createGroove()
    groove.set({ move: 'nod', level: 1, relax: 0 })
    run(groove, 0, 2000, { period: 500 })
    const frames = run(groove, 2010, BEAT_LOST_MS + 5000)
    expect(frames.filter(frame => frame.at >= 2010 + BEAT_LOST_MS + 3000).every(frame => size(frame) === 0)).toBe(true)
    expect(groove.awake).toBe(false)
  })
})
