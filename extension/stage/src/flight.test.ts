import type { FlightFrame, FlightInput, FlightPhase } from './flight'
import type { MotionState } from './pose-motion'

import { describe, expect, it } from 'vitest'

import { APEX_HOLD_MS, CATCH_MS, createFlight, LAND_HEAVY_MS, LAND_LIGHT_MS } from './flight'

/** Sends one motion message and steps a flight at 60 frames a second for a while, as the scene does. */
function driver(options: { reducedMotion?: boolean } = {}) {
  const flight = createFlight(options)
  let now = 1000
  flight.step(now)
  return {
    get now() {
      return now
    },
    run(state: MotionState, input: FlightInput, ms: number): FlightFrame[] {
      flight.set(state, now, input)
      const frames: FlightFrame[] = []
      for (const end = now + ms; now < end;) {
        now += 16
        frames.push(flight.step(now))
      }
      return frames
    },
  }
}

/** A throw to the right and up, to the top, down, and to the ground. */
function throwUp(t: ReturnType<typeof driver>, vx = 600) {
  t.run('held', {}, 200)
  const launch = t.run('air', { vx, vy: -1100 }, 96)
  const rise = t.run('air', { vx, vy: -700 }, 300)
  const apex = t.run('air', { vx, vy: -100 }, 240)
  const fall = t.run('air', { vx, vy: 900 }, 600)
  return { launch, rise, apex, fall }
}

const phases = (frames: FlightFrame[]) => [...new Set(frames.map(frame => frame.phase))]
const of = (frames: FlightFrame[], read: (frame: FlightFrame) => number | undefined) => frames.map(frame => read(frame) ?? 0)
const still = (frame: FlightFrame) => [...Object.values(frame.values), ...Object.values(frame.body), frame.lift].every(value => value === 0)

describe('the phases of a throw (PRO-1235)', () => {
  it('goes through the launch, the way up, the top, the way down, and the landing', () => {
    const t = driver()
    const { launch, rise, apex, fall } = throwUp(t)
    expect(phases(launch)).toEqual(['launch'])
    expect(phases(rise).at(-1)).toBe('rise')
    expect(phases(apex)).toEqual(['apex'])
    expect(phases(fall).at(-1)).toBe('fall')
    const land = t.run('landing', { impact: { kind: 'land', vx: 0, vy: 900 } }, LAND_LIGHT_MS + 800)
    expect(phases(land)).toEqual<Array<FlightPhase | undefined>>(['land', undefined])
    expect(still(land.at(-1)!)).toBe(true)
    expect(land.at(-1)!.active).toBe(false)
  })

  it('names the pose that the art is to draw, and keeps it through a hit', () => {
    const t = driver()
    const { launch, fall } = throwUp(t)
    expect(launch[0]!.art).toBe('rise')
    expect(fall.at(-1)!.art).toBe('fall')
    const bump = t.run('air', { vx: -200, vy: 900, impact: { kind: 'wall', vx: 600, vy: 900 } }, 100)
    expect(phases(bump)).toEqual(['bump'])
    expect(bump.at(-1)!.art).toBe('fall')
  })

  it('hangs at the top for a moment even when the speed passes it quickly', () => {
    const t = driver()
    t.run('held', {}, 100)
    t.run('air', { vx: 0, vy: -900 }, 300)
    t.run('air', { vx: 0, vy: 0 }, 16)
    const after = t.run('air', { vx: 0, vy: 300 }, APEX_HOLD_MS + 100)
    expect(after[0]!.phase).toBe('apex')
    expect(after.at(-1)!.phase).toBe('fall')
  })

  it('falls at once when the window under her is gone', () => {
    const t = driver()
    expect(phases(t.run('air', { vx: 0, vy: 40 }, 200))).toEqual(['fall'])
  })

  it('lets a landing go on while she stands', () => {
    const t = driver()
    throwUp(t)
    t.run('landing', {}, 32)
    expect(t.run('standing', {}, 32).at(-1)!.phase).toBe('land')
  })
})

describe('what the body shows in each phase (PRO-1235)', () => {
  it('leans into the flight and is drawn out, with the loose ends dragged down and the arms back', () => {
    for (const side of [1, -1]) {
      const { rise } = throwUp(driver(), 600 * side)
      const last = rise.at(-1)!
      expect(Math.sign(last.body.bend!)).toBe(side)
      expect(last.body.sy).toBeGreaterThan(0.02)
      expect(last.lift).toBeLessThan(-0.5)
      expect(last.values.armL).toBeLessThan(-0.3)
    }
  })

  it('curls up with wide eyes at the top', () => {
    const { apex } = throwUp(driver())
    const last = apex.at(-1)!
    expect(last.body.sy).toBeLessThan(-0.05)
    expect(last.values.eyeOpenL).toBeGreaterThan(0.3)
  })

  it('waves her arms in turns on the way down, faster when she falls faster, with the loose ends up', () => {
    const turns = (vy: number) => {
      const t = driver()
      const frames = t.run('air', { vx: 0, vy }, 2000).slice(20)
      const difference = of(frames, frame => (frame.values.armL ?? 0) - (frame.values.armR ?? 0))
      expect(frames.at(-1)!.lift).toBeGreaterThan(0.4)
      return difference.filter((value, index) => index > 0 && value * difference[index - 1]! < 0).length
    }
    expect(turns(300)).toBeGreaterThan(5)
    expect(turns(2400)).toBeGreaterThan(turns(300) + 4)
  })

  it('is pressed flat toward what she hits, and springs back', () => {
    for (const [kind, key] of [['wall', 'sx'], ['ceiling', 'sy']] as const) {
      const t = driver()
      t.run('air', { vx: 1200, vy: -1200 }, 300)
      const bump = t.run('air', { vx: -300, vy: 100, impact: { kind, vx: 1200, vy: -1200 } }, 250)
      expect(Math.min(...of(bump, frame => frame.body[key])), kind).toBeLessThan(-0.07)
      expect(Math.min(...of(bump, frame => frame.values.eyeOpenL)), kind).toBeLessThan(-0.6)
    }
  })

  it('tumbles when she is thrown hard: she swings far and shows her sides and her back in turn', () => {
    const t = driver()
    t.run('held', {}, 100)
    const fast = t.run('air', { vx: 1800, vy: -900 }, 900)
    expect(new Set(fast.map(frame => frame.yaw).filter(yaw => yaw !== undefined)).size).toBeGreaterThanOrEqual(4)
    expect(Math.max(...of(fast, frame => Math.abs(frame.body.tilt ?? 0)))).toBeGreaterThan(10)
    const slow = t.run('air', { vx: 300, vy: 500 }, 500)
    expect(slow.at(-1)!.yaw).toBeUndefined()
  })

  it('does not tumble at a gentle throw', () => {
    const { launch, rise, fall } = throwUp(driver())
    expect([...launch, ...rise, ...fall].every(frame => frame.yaw === undefined)).toBe(true)
  })
})

describe('the landing (PRO-1235)', () => {
  function landing(speed: number) {
    const t = driver()
    t.run('air', { vx: 0, vy: speed }, 300)
    return t.run('landing', { impact: { kind: 'land', vx: 0, vy: speed } }, LAND_HEAVY_MS + 800)
  }
  const lasts = (frames: FlightFrame[]) => frames.filter(frame => frame.phase === 'land').length * 16

  it('is a short bend of the knees after a soft one', () => {
    const frames = landing(700)
    expect(lasts(frames)).toBeLessThanOrEqual(LAND_LIGHT_MS)
    const lowest = Math.min(...of(frames, frame => frame.body.sy))
    expect(lowest).toBeLessThan(-0.03)
    expect(lowest).toBeGreaterThanOrEqual(-0.12)
  })

  it('is low for a moment after a hard one, sways twice, and stands up', () => {
    const frames = landing(2200)
    expect(lasts(frames)).toBeGreaterThan(LAND_LIGHT_MS * 2)
    const heights = of(frames, frame => frame.body.sy)
    expect(Math.min(...heights)).toBeLessThan(-0.12)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(-0.22)
    expect(heights.filter(value => value < -0.17).length * 16).toBeLessThan(250)
    const bends = of(frames, frame => frame.body.bend)
    expect(Math.max(...bends)).toBeGreaterThan(2)
    expect(Math.min(...bends)).toBeLessThan(-2)
    expect(still(frames.at(-1)!)).toBe(true)
  })
})

describe('caught, calm, and reduced motion (PRO-1235)', () => {
  it('is back to the carried pose 100 ms after she is caught, from any phase', () => {
    for (const vy of [-1100, -50, 1500]) {
      const t = driver()
      t.run('held', {}, 100)
      t.run('air', { vx: 1800, vy: -1100 }, 300)
      const before = t.run('air', { vx: 1800, vy }, 300).at(-1)!
      expect(still(before)).toBe(false)
      const caught = t.run('held', {}, 200)
      expect(caught[0]!.yaw).toBeUndefined()
      for (const frame of caught.slice(Math.ceil(CATCH_MS / 16))) {
        expect(still(frame), `${vy}`).toBe(true)
        expect(frame.active).toBe(false)
      }
    }
  })

  it('does nothing while she is calm', () => {
    const t = driver()
    t.run('held', { calm: true }, 100)
    const air = t.run('air', { vx: 1800, vy: -1100, calm: true }, 300)
    const land = t.run('landing', { calm: true, impact: { kind: 'land', vx: 0, vy: 2200 } }, 300)
    for (const frame of [...air, ...land]) {
      expect(still(frame)).toBe(true)
      expect(frame.active).toBe(false)
      expect(frame.yaw).toBeUndefined()
    }
  })

  it('moves about a third as far, and does not tumble, with reduced motion', () => {
    const most = (reducedMotion: boolean) => {
      const t = driver({ reducedMotion })
      t.run('held', {}, 100)
      const frames = t.run('air', { vx: 1800, vy: -1100 }, 600)
      return { bend: Math.max(...of(frames, frame => Math.abs(frame.body.bend ?? 0))), frames }
    }
    const reduced = most(true)
    expect(reduced.bend).toBeLessThan(most(false).bend * 0.5)
    expect(reduced.frames.every(frame => frame.yaw === undefined && frame.lift === 0)).toBe(true)
  })

  it('changes a side by a tenth in the air, a little more at the top and at a hit, and the most on a hard landing', () => {
    const t = driver()
    const { launch, rise, apex, fall } = throwUp(t, 2000)
    const hit = t.run('air', { vx: -500, vy: 2400, impact: { kind: 'wall', vx: 2000, vy: 2400 } }, 300)
    const land = t.run('landing', { impact: { kind: 'land', vx: 0, vy: 2600 } }, 1400)
    const most = (frames: FlightFrame[]) => Math.max(...frames.flatMap(frame => [Math.abs(frame.body.sx ?? 0), Math.abs(frame.body.sy ?? 0)]))
    expect(most([...launch, ...rise, ...fall])).toBeLessThanOrEqual(0.12)
    expect(most(launch)).toBeLessThanOrEqual(0.1 + 1e-9)
    expect(most([...apex, ...hit])).toBeLessThanOrEqual(0.12 + 1e-9)
    expect(most(land)).toBeLessThanOrEqual(0.22 + 1e-9)
  })
})

describe('the throw follows the flight (PRO-1246)', () => {
  /** A flight of this many seconds, with the time to the landing in each message. */
  function flightOf(t: ReturnType<typeof driver>, seconds: number, vx: number): FlightFrame[] {
    const frames: FlightFrame[] = []
    for (let ms = 0; ms < seconds * 1000; ms += 16)
      frames.push(...t.run('air', { vx, vy: -200, eta: seconds - ms / 1000 }, 16))
    return frames
  }

  it('brings the tumble to a whole turn just as she lands, with no jump', () => {
    for (const [seconds, vx] of [[0.8, 1700], [1.3, 2400], [1.7, -1900]] as const) {
      const t = driver()
      t.run('held', {}, 100)
      const frames = flightOf(t, seconds, vx)
      const tilts = of(frames, frame => frame.body.tilt)
      expect(Math.max(...tilts.map(Math.abs)), `${seconds}`).toBeGreaterThan(6)
      expect(Math.abs(tilts.at(-1)!), `${seconds}`).toBeLessThan(3)
      expect([0, undefined], `${seconds}`).toContain(frames.at(-1)!.yaw)
      const steps = tilts.slice(1).map((tilt, i) => Math.abs(tilt - tilts[i]!))
      expect(Math.max(...steps), `${seconds}`).toBeLessThan(4)
    }
  })

  it('turns faster when she flies faster to the side', () => {
    const turned = (vx: number) => {
      const t = driver()
      t.run('held', {}, 100)
      const yaws = t.run('air', { vx, vy: -1500 }, 600).map(frame => frame.yaw).filter(yaw => yaw !== undefined)
      return yaws.filter((yaw, i) => i > 0 && yaw !== yaws[i - 1]).length
    }
    expect(turned(1800)).toBeGreaterThan(turned(700))
  })

  const pressOf = (speed: number) => {
    const t = driver()
    t.run('air', { vx: speed, vy: 0 }, 300)
    const bump = t.run('air', { vx: -speed / 2, vy: 0, impact: { kind: 'wall', vx: speed, vy: 0 } }, 250)
    return -Math.min(...of(bump, frame => frame.body.sx))
  }

  it('is pressed flatter by a faster hit', () => {
    expect(pressOf(1200)).toBeGreaterThan(pressOf(350) * 1.8)
  })

  it('is not pressed again by the weaker hit that follows at once in a corner', () => {
    const trace = (second: boolean) => {
      const t = driver()
      t.run('air', { vx: 1200, vy: 0 }, 300)
      t.run('air', { vx: -600, vy: 0, impact: { kind: 'wall', vx: 1200, vy: 0 } }, 48)
      return t.run('air', { vx: -600, vy: 0, ...(second ? { impact: { kind: 'ceiling' as const, vx: -600, vy: -300 } } : {}) }, 300)
    }
    expect(trace(true)).toEqual(trace(false))
  })
})
