import { describe, expect, it } from 'vitest'

import { createHairSwing, MAX_SWING, turnKick } from './hair-swing'
import type { HairSwingInput, HairSwingState } from './hair-swing'

const DEGREE = Math.PI / 180
const FRAME_MS = 1000 / 60

/** A head at rest, 100 points high. */
const AT_REST = { moved: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, headHeight: 100, lift: 0 }

/** Steps the hair for a time, and gives the values of each frame. */
function run(swing: HairSwingState, fromMs: number, forMs: number, input: (atMs: number) => Partial<HairSwingInput> = () => ({})) {
  const frames: Array<{ atMs: number, short: number, long: number, lift: number }> = []
  for (let atMs = fromMs; atMs < fromMs + forMs; atMs += FRAME_MS)
    frames.push({ atMs: atMs - fromMs, ...swing.step({ ...AT_REST, ...input(atMs - fromMs), nowMs: atMs }) })
  return frames
}

/** The largest value of each swing to one side, from the start of a release. */
function peaks(values: readonly number[]): number[] {
  const found: number[] = []
  let peak = values[0]!
  for (const value of values) {
    if (value !== 0 && Math.sign(value) !== Math.sign(peak)) {
      found.push(Math.abs(peak))
      peak = value
    }
    else if (Math.abs(value) > Math.abs(peak)) {
      peak = value
    }
  }
  found.push(Math.abs(peak))
  return found
}

/** A swing that starts at an angle and is let go. */
function released(angle: number, soft = true) {
  const swing = createHairSwing()
  swing.setSoft(soft)
  run(swing, 0, 100)
  swing.kick(angle)
  return run(swing, 100, 2000)
}

describe('the pendulum of the hair (PRO-1245)', () => {
  it('swings past once, softly, and hardly back again (PRO-1261)', () => {
    const start = 20 * DEGREE
    const found = peaks(released(start).map(frame => frame.short))
    const clear = found.slice(1).filter(peak => peak > start * 0.1)
    expect(clear).toHaveLength(1)
    expect(clear[0]!).toBeGreaterThan(start * 0.15)
    expect(clear[0]!).toBeLessThan(start * 0.3)
  })

  it('swings past once and a half in the quick way that the preview can still show', () => {
    const start = 20 * DEGREE
    const found = peaks(released(start, false).map(frame => frame.short))
    const clear = found.slice(1).filter(peak => peak > start * 0.1)
    expect(clear).toHaveLength(2)
    expect(clear[0]!).toBeGreaterThan(start * 0.25)
    expect(clear[0]!).toBeLessThan(start * 0.45)
  })

  it('is still within a second, and a long lock later (PRO-1261)', () => {
    const start = 20 * DEGREE
    const frames = released(start)
    const settled = (key: 'short' | 'long'): number =>
      frames.findLast(frame => Math.abs(frame[key]) > start * 0.05)!.atMs
    expect(settled('short')).toBeGreaterThan(350)
    expect(settled('short')).toBeLessThan(900)
    expect(settled('long')).toBeGreaterThan(settled('short'))
    expect(settled('long')).toBeLessThan(1200)
    expect(frames.at(-1)).toMatchObject({ short: 0, long: 0 })
  })

  it('stays behind a head that moves, and then comes to hang straight down again', () => {
    const swing = createHairSwing()
    // The head goes 20 points to the right in 100 ms, and stops.
    const moved = (atMs: number) => ({ moved: { x: Math.min(20, atMs / 5), y: 0 } })
    const frames = run(swing, 0, 2500, moved)
    // Above 0 the tips are to the left of the root: behind.
    expect(frames.find(frame => Math.abs(frame.short) > 0.5 * DEGREE)!.short).toBeGreaterThan(0)
    expect(Math.max(...frames.map(frame => frame.short))).toBeGreaterThan(5 * DEGREE)
    expect(Math.min(...frames.map(frame => frame.short))).toBeLessThan(-2 * DEGREE)
    expect(frames.at(-1)!.short).toBe(0)
    expect(swing.awake).toBe(false)
  })

  it('takes no push from the breath', () => {
    const swing = createHairSwing()
    const frames = run(swing, 0, 4000, atMs => ({ moved: { x: Math.sin(atMs / 500), y: 0 } }))
    expect(Math.max(...frames.map(frame => Math.abs(frame.short)))).toBeLessThan(0.5 * DEGREE)
  })

  it('trails in a flight to the side, floats up in a fall, and never swings past its limit', () => {
    const swing = createHairSwing()
    const frames = run(swing, 0, 1500, () => ({ speed: { x: 3000, y: 0 }, lift: 1 }))
    expect(Math.max(...frames.map(frame => Math.abs(frame.long)))).toBeLessThanOrEqual(MAX_SWING)
    expect(frames.at(-1)!.short).toBeCloseTo(MAX_SWING)
    expect(frames.at(-1)!.lift).toBeCloseTo(1)
  })

  it('does not swing with reduced motion', () => {
    const swing = createHairSwing({ reducedMotion: true })
    swing.kick(20 * DEGREE)
    const frames = run(swing, 0, 500, atMs => ({ moved: { x: atMs, y: 0 }, speed: { x: 900, y: 0 }, lift: 1 }))
    expect(frames.every(frame => frame.short === 0 && frame.long === 0 && frame.lift === 0)).toBe(true)
    expect(swing.awake).toBe(false)
  })

  it('takes no push from the move that happened while the page was paused', () => {
    const swing = createHairSwing()
    run(swing, 0, 100)
    swing.step({ ...AT_REST, moved: { x: 60, y: 0 }, nowMs: 5000 })
    expect(swing.step({ ...AT_REST, moved: { x: 60, y: 0 }, nowMs: 5016 }).short).toBe(0)
  })
})

describe('the change of direction (PRO-1245)', () => {
  it('leaves the tips on the side that she turns to, the short way around', () => {
    expect(turnKick(0, -45)).toBeCloseTo(14 * DEGREE)
    expect(turnKick(0, 45)).toBeCloseTo(-14 * DEGREE)
    // From the back on to -135 is a turn of 45 degrees to one side, not of 315 to the other.
    expect(turnKick(180, -135)).toBeCloseTo(-14 * DEGREE)
    expect(turnKick(90, 90)).toBeCloseTo(0)
  })
})
