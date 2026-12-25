import { describe, expect, it } from 'vitest'

import { createClothSwing } from './cloth-swing'

type Swing = ReturnType<typeof createClothSwing>
const STILL = { x: 0, y: 0 }

/** Steps at 60 frames a second from `from` for `ms`, and returns the values. */
function run(swing: Swing, from: number, ms: number, speed: (at: number) => { x: number, y: number } = () => STILL) {
  const seen: Array<{ at: number, puff: number, sway: number }> = []
  for (let at = from; at <= from + ms; at += 16) {
    swing.step({ nowMs: at, moved: STILL, speed: speed(at - from) })
    seen.push({ at: at - from, ...swing.value })
  }
  return seen
}

describe('the springs of the skirt (PRO-1256)', () => {
  it('rests, and asks for no frames, while she stands', () => {
    const swing = createClothSwing()
    run(swing, 0, 1000)
    expect(swing.value).toEqual({ puff: 0, sway: 0 })
    expect(swing.awake).toBe(false)
  })

  it('blows out in a fall, goes down on the landing, bounces out again, and comes to rest', () => {
    const swing = createClothSwing()
    const fall = run(swing, 0, 600, () => ({ x: 0, y: 900 }))
    expect(fall.at(-1)!.puff).toBeGreaterThan(0.4)
    const landing = run(swing, 616, 2500)
    const low = Math.min(...landing.slice(0, 20).map(frame => frame.puff))
    expect(low).toBeLessThan(-0.2)
    const lowAt = landing.find(frame => frame.puff === low)!.at
    // It comes out again once, and gently (PRO-1345).
    expect(Math.max(...landing.filter(frame => frame.at > lowAt).map(frame => frame.puff))).toBeGreaterThan(0.05)
    expect(swing.value.puff).toBe(0)
    expect(swing.awake).toBe(false)
  })

  it('leaves the hem behind when she sets off to a side', () => {
    const swing = createClothSwing()
    run(swing, 0, 200)
    const off = run(swing, 216, 200, () => ({ x: 200, y: 0 }))
    expect(Math.min(...off.map(frame => frame.sway))).toBeLessThan(-0.5)
  })

  it('swings out and back on a turn', () => {
    const swing = createClothSwing()
    run(swing, 0, 100)
    swing.turn(0.3)
    expect(swing.awake).toBe(true)
    const after = run(swing, 116, 2500)
    expect(Math.max(...after.map(frame => frame.puff))).toBeGreaterThan(0.2)
    expect(Math.min(...after.map(frame => frame.sway))).toBeLessThan(-0.5)
    expect(swing.awake).toBe(false)
  })

  it('stays within its limits under a hard jolt', () => {
    const swing = createClothSwing()
    run(swing, 0, 100)
    for (const frame of run(swing, 116, 1000, at => (at % 64 < 32 ? { x: 9000, y: 9000 } : { x: -9000, y: -9000 }))) {
      expect(Math.abs(frame.puff)).toBeLessThanOrEqual(1)
      expect(Math.abs(frame.sway)).toBeLessThanOrEqual(4)
    }
  })

  it('does not move with reduced motion, and starts over after a pause', () => {
    const calm = createClothSwing({ reducedMotion: true })
    calm.turn(0.3)
    run(calm, 0, 500, () => ({ x: 500, y: 500 }))
    expect(calm.value).toEqual({ puff: 0, sway: 0 })
    const swing = createClothSwing()
    run(swing, 0, 100)
    swing.step({ nowMs: 5000, moved: { x: 300, y: 300 }, speed: STILL })
    expect(swing.value).toEqual({ puff: 0, sway: 0 })
  })
})

describe('the end of a swing (PRO-1275)', () => {
  it('asks for no frames once the skirt is off by under half a point, and still comes to rest', () => {
    const swing = createClothSwing()
    run(swing, 0, 100)
    swing.swell(0.07)
    run(swing, 116, 100)
    expect(swing.value.puff).toBeGreaterThan(0.02)
    expect(swing.awake).toBe(false)
    run(swing, 232, 2000)
    expect(swing.value.puff).toBe(0)
  })
})

describe('the skirt in a curtsy (PRO-1262)', () => {
  it('is blown out, falls back, and comes to rest', () => {
    const swing = createClothSwing()
    run(swing, 0, 100)
    swing.swell(0.5)
    expect(swing.awake).toBe(true)
    const seen = run(swing, 116, 3000)
    expect(Math.max(...seen.map(value => value.puff))).toBeGreaterThan(0.2)
    expect(swing.value.puff).toBe(0)
    expect(swing.awake).toBe(false)
  })

  it('stays as it is with reduced motion', () => {
    const swing = createClothSwing({ reducedMotion: true })
    swing.swell(0.5)
    expect(swing.awake).toBe(false)
  })
})
