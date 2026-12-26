import type { FlightFrame, FlightInput, FlightPhase } from './flight'
import type { MotionState } from './pose-motion'

import { describe, expect, it } from 'vitest'

import { MAX_BEND, MAX_DIP } from './figure-motion'
import { APEX_HOLD_MS, CATCH_MS, createFlight, LAND_HEAVY_MS, LAND_LIGHT_MS, REBOUND_DRAW_UP, REBOUND_RISE_MS, REBOUND_SETTLE_MS, reboundAt } from './flight'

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
  it('leans into the flight and draws up, with the loose ends dragged down and the arms back', () => {
    for (const side of [1, -1]) {
      const { rise } = throwUp(driver(), 600 * side)
      const last = rise.at(-1)!
      expect(Math.sign(last.body.bend!)).toBe(side)
      expect(last.body.dip).toBeLessThan(-0.005)
      expect(last.lift).toBeLessThan(-0.5)
      expect(last.values.armL).toBeLessThan(-0.3)
    }
  })

  it('curls up with wide eyes at the top', () => {
    const { apex } = throwUp(driver())
    const last = apex.at(-1)!
    expect(last.body.dip).toBeGreaterThan(0.035)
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

  it('turns away from a wall that she hits, and ducks under a ceiling', () => {
    for (const kind of ['wall', 'ceiling'] as const) {
      const t = driver()
      t.run('air', { vx: 1200, vy: -1200 }, 300)
      const bump = t.run('air', { vx: -300, vy: 100, impact: { kind, vx: 1200, vy: -1200 } }, 250)
      if (kind === 'wall')
        expect(Math.min(...of(bump, frame => frame.body.bend))).toBeLessThan(-3)
      else
        expect(Math.max(...of(bump, frame => frame.body.dip))).toBeGreaterThan(0.035)
      expect(Math.min(...of(bump, frame => frame.values.eyeOpenL)), kind).toBeLessThan(-0.6)
    }
  })

  it('tumbles when she is thrown hard: she swings far, and keeps her front to you (PRO-1293)', () => {
    const t = driver()
    t.run('held', {}, 100)
    const fast = t.run('air', { vx: 1800, vy: -900 }, 900)
    expect(fast.every(frame => frame.yaw === undefined)).toBe(true)
    expect(Math.max(...of(fast, frame => Math.abs(frame.body.tilt ?? 0)))).toBeGreaterThan(10)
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
    const lowest = Math.max(...of(frames, frame => frame.body.dip))
    expect(lowest).toBeGreaterThan(0.02)
    expect(lowest).toBeLessThanOrEqual(MAX_DIP)
  })

  it('is low for a moment after a hard one, sways twice, and stands up', () => {
    const frames = landing(2200)
    expect(lasts(frames)).toBeGreaterThan(LAND_LIGHT_MS * 2)
    const dips = of(frames, frame => frame.body.dip)
    expect(Math.max(...dips)).toBeGreaterThan(0.06)
    expect(Math.max(...dips)).toBeLessThanOrEqual(MAX_DIP)
    expect(dips.filter(value => value > 0.08).length * 16).toBeLessThan(250)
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

  it('dips and turns a little in the air, a little more at a hit, and the most on a hard landing', () => {
    const t = driver()
    const { launch, rise, apex, fall } = throwUp(t, 2000)
    const hit = t.run('air', { vx: -500, vy: 2400, impact: { kind: 'wall', vx: 2000, vy: 2400 } }, 300)
    const land = t.run('landing', { impact: { kind: 'land', vx: 0, vy: 2600 } }, 1400)
    const dip = (frames: FlightFrame[]) => Math.max(...of(frames, frame => Math.abs(frame.body.dip ?? 0)))
    expect(dip([...launch, ...rise])).toBeLessThanOrEqual(0.02 + 1e-9)
    expect(dip([...apex, ...fall, ...hit])).toBeLessThanOrEqual(0.07)
    expect(dip(land)).toBeGreaterThan(0.07)
    expect(dip(land)).toBeLessThanOrEqual(MAX_DIP)
    for (const { body } of [...launch, ...rise, ...apex, ...fall, ...hit, ...land])
      expect(Math.abs(body.bend ?? 0)).toBeLessThanOrEqual(MAX_BEND)
  })
})

describe('the body around the art of the air (PRO-1293)', () => {
  /** A hard throw to the right, a hit, and a hard landing. */
  function thrown(drawn: boolean) {
    const t = driver()
    t.run('held', {}, 100)
    const air = [
      ...t.run('air', { vx: 1800, vy: -1100, drawn }, 300),
      ...t.run('air', { vx: 1800, vy: 1500, drawn }, 500),
      ...t.run('air', { vx: -600, vy: 1500, drawn, impact: { kind: 'wall', vx: 1800, vy: 1500 } }, 200),
    ]
    const land = t.run('landing', { impact: { kind: 'land', vx: 0, vy: 2400 } }, LAND_HEAVY_MS + 600)
    return { t, air, land }
  }
  const most = (frames: FlightFrame[], read: (frame: FlightFrame) => number | undefined) => Math.max(...of(frames, frame => Math.abs(read(frame) ?? 0)))

  it.each([true, false])('turns as one piece and recovers over planted feet (drawn=%s)', (drawn) => {
    const { air, land } = thrown(drawn)
    // The support transform turns the whole figure. A second roll on the
    // model would tip the face away from the now rigid bodice.
    for (const frame of [...air, ...land]) {
      expect(frame.values.headZ ?? 0).toBe(0)
      expect(frame.values.bodyZ ?? 0).toBe(0)
    }
    const recovery = land.filter(frame => frame.phase === 'land').slice(-30)
    expect(most(recovery, frame => frame.body.x)).toBe(0)
    expect(most(recovery, frame => frame.body.shift)).toBeGreaterThan(0.05)
  })

  it('writes no arm or waist, and adds no float of its own, but keeps her head and eyes', () => {
    const { air, land } = thrown(true)
    for (const frame of [...air, ...land]) {
      expect(Object.keys(frame.values).filter(channel => ['armL', 'armR', 'bodyX', 'bodyY', 'lean'].includes(channel))).toEqual([])
      expect(frame.lift).toBe(0)
    }
    expect(most(air, frame => frame.values.eyeOpenL)).toBeGreaterThan(0.2)
    // The art of the landing dips her head, so the body does not dip it too.
    expect(Math.min(...of(land, frame => frame.values.headY))).toBeGreaterThan(-0.2)
    expect(Math.min(...of(thrown(false).land, frame => frame.values.headY))).toBeLessThan(-0.35)
  })

  it('dips and turns her much less, and keeps the two sways after a hard landing', () => {
    const [art, plain] = [thrown(true), thrown(false)]
    expect(most([...art.air, ...art.land], frame => frame.body.dip)).toBeLessThan(most([...plain.air, ...plain.land], frame => frame.body.dip) * 0.3)
    expect(most(art.air, frame => frame.body.bend)).toBeLessThan(most(plain.air, frame => frame.body.bend) * 0.45)
    const bends = of(art.land, frame => frame.body.bend)
    expect(Math.max(...bends)).toBeGreaterThan(2)
    expect(Math.min(...bends)).toBeLessThan(-2)
    // The shake of herself is the same.
    expect(of(art.land, frame => frame.body.shift)).toEqual(of(plain.land, frame => frame.body.shift))
    expect(most(art.land, frame => frame.body.shift)).toBeGreaterThan(0.05)
  })

  it('says so from the launch to the end of the landing, with what the art is played by, and leaves nothing after', () => {
    const { air, land, t } = thrown(true)
    expect(air.every(frame => frame.drawn && frame.air !== undefined)).toBe(true)
    expect(land[0]!.air!.land).toMatchObject({ ms: LAND_HEAVY_MS, speed: 2400 })
    const last = t.run('standing', {}, 800).at(-1)!
    expect(last.art).toBeUndefined()
    expect(last.active).toBe(false)
    expect(still(last)).toBe(true)
  })

  it('springs up a little as she stands, rising fastest where the picture changes', () => {
    const step = (at: number) => reboundAt(at + 8) - reboundAt(at - 8)
    expect(step(0)).toBeGreaterThan(step(-48))
    expect(step(0)).toBeGreaterThan(step(48))
    expect(reboundAt(-REBOUND_RISE_MS / 2)).toBe(0)
    expect(reboundAt(REBOUND_RISE_MS / 2)).toBeCloseTo(REBOUND_DRAW_UP)
    expect(reboundAt(REBOUND_RISE_MS / 2 + REBOUND_SETTLE_MS)).toBe(0)

    const { land } = thrown(true)
    const change = land.findIndex(frame => frame.art === undefined)
    // How far up: the other way from the dip.
    const heights = of(land, frame => -(frame.body.dip ?? 0))
    expect(heights[change]).toBeGreaterThan(heights[change - 1]!)
    expect(heights[change + 1]).toBeGreaterThan(heights[change]!)
    expect(Math.max(...heights.slice(change))).toBeGreaterThan(REBOUND_DRAW_UP * 0.8)
    expect(heights.at(-1)).toBeCloseTo(0)
    expect(land[change]!.airborne).toBe(false)
  })

  it('drops the spring when she is picked up again in it', () => {
    const t = driver()
    t.run('held', {}, 100)
    t.run('air', { vx: 0, vy: -900, drawn: true }, 300)
    t.run('landing', { impact: { kind: 'land', vx: 0, vy: 900 } }, LAND_LIGHT_MS + 32)
    const caught = t.run('held', {}, CATCH_MS + 100)
    expect(still(caught.at(-1)!)).toBe(true)
    expect(caught.at(-1)!.active).toBe(false)
  })

  it('decides it as she leaves the hand, and drops it when she is caught, seated, or calm', () => {
    const t = driver()
    t.run('held', {}, 100)
    t.run('air', { vx: 0, vy: -900 }, 100)
    // Models that come in the middle of a flight wait for the next one.
    expect(t.run('air', { vx: 0, vy: -500, drawn: true }, 100).every(frame => !frame.drawn)).toBe(true)
    t.run('held', {}, 100)
    expect(t.run('air', { vx: 0, vy: -900, drawn: true }, 100).at(-1)!.drawn).toBe(true)
    expect(t.run('held', {}, 50)[0]!.drawn).toBe(false)
    t.run('air', { vx: 0, vy: -900, drawn: true }, 100)
    expect(t.run('sitting', {}, 50)[0]!.drawn).toBe(false)
    t.run('held', {}, 100)
    t.run('air', { vx: 0, vy: -900, drawn: true }, 100)
    expect(t.run('air', { vx: 0, vy: -900, calm: true }, 50)[0]!.drawn).toBe(false)
  })

  it('draws the way down for a throw that goes down at once', () => {
    const t = driver()
    t.run('held', {}, 100)
    const launch = t.run('air', { vx: 0, vy: 900, drawn: true }, 96)
    expect(phases(launch)).toEqual(['launch'])
    expect(launch.every(frame => frame.art === 'fall')).toBe(true)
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

  it('swings faster when she flies faster to the side', () => {
    const swings = (vx: number) => {
      const t = driver()
      t.run('held', {}, 100)
      const tilts = of(t.run('air', { vx, vy: -1500 }, 2000), frame => frame.body.tilt)
      return tilts.filter((tilt, i) => i > 0 && Math.sign(tilt) * Math.sign(tilts[i - 1]!) < 0).length
    }
    expect(swings(1800)).toBeGreaterThan(swings(700))
  })

  const pressOf = (speed: number) => {
    const t = driver()
    t.run('air', { vx: speed, vy: 0 }, 300)
    const bump = t.run('air', { vx: -speed / 2, vy: 0, impact: { kind: 'wall', vx: speed, vy: 0 } }, 250)
    return -Math.min(...of(bump, frame => frame.body.bend))
  }

  it('turns further away from a faster hit', () => {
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
