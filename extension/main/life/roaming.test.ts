import type { BodyInbound, TripReason } from '../../shared'
import type { Point } from '../ports'
import type { Posture } from './roaming'
import type { SpotFile } from './spot-store'
import type { Place } from './spots'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, THROW_SPEED } from '../../shared/performances'
import { FakeClock, flush } from '../test-support'
import { AWAY_AFTER_MS } from './away'
import { BORED_MIN_MS, PLACED_HOLD_MS } from './roam'
import { Roaming, SETTLE_MS } from './roaming'

const MINUTE = 60_000
const AREA = { x: 0, y: 25, width: 1440, height: 875 }

function spot(x: number, extra: Partial<Place> = {}): Place {
  return { screen: 0, on: 'floor', x, sit: false, puts: 3, takes: 0, back: 0, times: [3, 0, 0], at: 1, ...extra }
}

/** She stands on the Dock edge with the middle of her body at 1100. The random numbers are all 0. */
async function setup(places: Place[] = [spot(300)], stored: Partial<SpotFile> = {}, random = () => 0) {
  const clock = new FakeClock()
  const start = new Date(2030, 0, 1, 10).getTime()
  const state = {
    hour: 10,
    idle: { seconds: 0, locked: false },
    pointer: { x: 0, y: 0 } as Point,
    posture: 'standing' as Posture,
    calm: false,
    fullscreen: false,
    engaged: false,
    meeting: false,
    noWalk: false,
    attendedAt: Number.NEGATIVE_INFINITY,
    energy: 100,
    figure: { x: 1040, y: 662, width: 120, height: 238 },
  }
  const sent: BodyInbound[] = []
  const performed: string[] = []
  const writes: SpotFile[] = []
  const looks: Point[] = []
  const count = { depart: 0, landed: 0 }
  const roaming = new Roaming({
    clock,
    guard: (_name, callback) => callback,
    random,
    hour: () => state.hour,
    wall: () => start + clock.now(),
    idle: () => ({ ...state.idle }),
    pointer: () => state.pointer,
    screens: () => [AREA],
    figure: () => state.figure,
    posture: () => state.posture,
    calm: () => state.calm,
    fullscreen: () => state.fullscreen,
    engaged: () => state.engaged,
    meeting: () => state.meeting,
    noWalk: () => state.noWalk,
    attendedAt: () => state.attendedAt,
    energy: () => state.energy,
    send: (message) => {
      sent.push(message)
      return true
    },
    depart: () => (count.depart += 1),
    perform: performance => performed.push(performance.action),
    look: at => looks.push(at),
    landed: () => (count.landed += 1),
    read: async () => ({ places, ...stored }),
    write: async (file) => {
      writes.push(file)
    },
    log: () => {},
  })
  await roaming.start()

  const goes = () => sent.filter(message => message.type === 'body.go')
  const id = () => goes().at(-1)!.id
  const landing = { x: 240, y: 662, width: 120, height: 238 }
  const crouch = () => roaming.report({ v: 1, type: 'body.trip', id: id(), phase: 'crouch', look: { x: 300, y: 781 }, landing })
  const arrive = () => roaming.report({ v: 1, type: 'body.trip', id: id(), phase: 'arrived' })
  const fail = (reason: TripReason) => roaming.report({ v: 1, type: 'body.trip', id: id(), phase: 'failed', reason })
  /** Waits for the next trip and lets it succeed. Returns whether one began within the time. */
  function trip(limit: number): boolean {
    const before = goes().length
    for (let waited = 0; waited < limit && goes().length === before; waited += 1000)
      clock.advance(1000)
    if (goes().length === before)
      return false
    crouch()
    arrive()
    return true
  }
  /** How many trips begin in this time. */
  function tripsIn(ms: number): number {
    const end = clock.now() + ms
    let trips = 0
    while (clock.now() < end) {
      if (trip(end - clock.now()))
        trips += 1
    }
    return trips
  }
  let seq = 0
  const frame = (kind: 'dock' | 'window' | 'air', extra: { events?: Array<'landed'>, own?: boolean, sitting?: { below: boolean } } = {}) => {
    seq += 1
    const standingOn = kind === 'window' ? { kind, windowId: 8 } : { kind }
    roaming.frame({ v: 1, type: 'body.frame', seq, x: 0, y: 0, standingOn, events: [], ...extra })
  }
  /** You pick her up and put her down with the middle of her body at `x`. */
  function carry(x: number, speed = 0) {
    roaming.dragStarted()
    state.posture = 'held'
    frame('air')
    state.figure = { ...state.figure, x: x - 60 }
    roaming.released(speed)
    state.posture = 'standing'
    frame('dock', { events: ['landed'] })
    clock.advance(SETTLE_MS)
  }
  return { roaming, clock, state, sent, performed, writes, looks, count, goes, crouch, arrive, fail, trip, tripsIn, frame, carry }
}

describe('a trip', () => {
  it('looks round first, goes to your place, crouches with a look there, and ends with a small thing', async () => {
    const t = await setup()
    t.clock.advance(BORED_MIN_MS - 1000)
    expect(t.performed).toEqual([])
    t.clock.advance(1000)
    expect(t.performed).toEqual(['lookAround'])
    expect(t.count.depart).toBe(1)
    expect(t.roaming.travelling).toBe(true)
    expect(t.goes()).toEqual([])
    t.clock.advance(ACTION_MS.lookAround)
    expect(t.goes()).toEqual([{ v: 1, type: 'body.go', id: 1, area: AREA, x: 300, on: 'floor', pose: 'stand', pointer: { x: 0, y: 0 } }])
    t.crouch()
    expect(t.looks).toEqual([{ x: 300, y: 781 }])
    expect(t.performed.at(-1)).toBe('crouch')
    t.arrive()
    expect(t.roaming.travelling).toBe(false)
    expect(t.roaming.status().last).toEqual({ why: 'bored', result: 'arrived' })
    t.clock.advance(600)
    expect(t.performed.at(-1)).toBe('deepBreath')
  })

  it('lets clicks through her after each landing of her own, and not after one that you caused', async () => {
    const t = await setup()
    t.frame('air', { own: true })
    t.frame('dock', { own: true, events: ['landed'] })
    expect(t.count.landed).toBe(1)
    t.frame('dock', { events: ['landed'] })
    expect(t.count.landed).toBe(1)
  })

  it('does not jump down next to the pointer', async () => {
    const t = await setup()
    t.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    t.state.pointer = { x: 500, y: 800 }
    t.crouch()
    expect(t.sent.at(-1)).toEqual({ v: 1, type: 'body.go-stop', id: 1 })
    expect(t.roaming.status().last).toEqual({ why: 'bored', result: 'near-pointer' })
  })

  it('tries the next place when the first does not do, but not when she cannot go at all', async () => {
    const t = await setup([spot(300), spot(700)])
    t.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    t.fail('no-path')
    expect(t.goes().map(message => message.x)).toEqual([300, 700])
    t.fail('no-path')
    expect(t.roaming.status().last).toEqual({ why: 'bored', result: 'no-path' })
    const busy = await setup([spot(300), spot(700)])
    busy.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    busy.fail('busy')
    expect(busy.goes()).toHaveLength(1)
  })

  it('ends when you take her before she left, when the body does not answer, and when the body is new', async () => {
    const taken = await setup()
    taken.clock.advance(BORED_MIN_MS)
    taken.roaming.dragStarted()
    taken.clock.advance(ACTION_MS.lookAround)
    expect(taken.goes()).toEqual([])
    expect(taken.roaming.status().last).toEqual({ why: 'bored', result: 'held' })

    const silent = await setup()
    silent.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround + 21_000)
    expect(silent.sent.at(-1)).toEqual({ v: 1, type: 'body.go-stop', id: 1 })
    expect(silent.roaming.travelling).toBe(false)

    const fresh = await setup()
    fresh.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    fresh.roaming.bodyRestarted()
    expect(fresh.roaming.status().last).toEqual({ why: 'bored', result: 'restarted' })
  })

  it('stops when quiet or a full screen begins', async () => {
    for (const key of ['calm', 'fullscreen'] as const) {
      const t = await setup()
      t.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
      t.state[key] = true
      t.clock.advance(1000)
      expect(t.sent.at(-1)).toEqual({ v: 1, type: 'body.go-stop', id: 1 })
    }
  })
})

describe('when she does not go', () => {
  it('stays in quiet, in a full screen, in a talk or a reaction, and while you hold her', async () => {
    const cases = [{ calm: true }, { fullscreen: true }, { engaged: true }, { posture: 'held' as const }, { posture: 'air' as const }]
    for (const change of cases) {
      const t = await setup()
      Object.assign(t.state, change)
      t.clock.advance(2 * BORED_MIN_MS)
      expect(t.goes(), JSON.stringify(change)).toEqual([])
      expect(t.roaming.moveNow()).toBe(false)
    }
  })

  it('stays ten minutes after you put her somewhere, even when she is tired', async () => {
    const t = await setup([spot(600, { on: 'window', sit: true })])
    t.carry(900)
    t.state.energy = 20
    t.clock.advance(PLACED_HOLD_MS - SETTLE_MS - 500)
    expect(t.goes()).toEqual([])
    expect(t.trip(MINUTE)).toBe(true)
  })

  /** An hour in which there is always a reason to go: she is tired when she stands, and rested when she sits. */
  async function tripsInAnHour(idleSeconds: number): Promise<number> {
    const t = await setup([spot(300), spot(600, { on: 'window', sit: true })])
    t.state.idle = { seconds: idleSeconds, locked: false }
    let trips = 0
    while (t.clock.now() < 59 * MINUTE) {
      t.state.energy = trips % 2 === 0 ? 20 : 85
      if (!t.trip(MINUTE))
        continue
      trips += 1
      if (trips % 2 === 1)
        t.frame('window', { sitting: { below: false } })
      else
        t.frame('dock')
    }
    return trips
  }

  it('goes twice an hour while you work, and six times while you do not', async () => {
    expect(await tripsInAnHour(0)).toBe(2)
    expect(await tripsInAnHour(100)).toBe(6)
  })

  it('stays for the rest of the day when you say so, and goes again the next day', async () => {
    const t = await setup()
    t.roaming.toggleStay()
    expect(t.roaming.staying).toBe(true)
    await flush()
    expect(new Date(t.writes.at(-1)?.stayUntil ?? 0).getHours()).toBe(0)
    expect(t.tripsIn(13 * 60 * MINUTE)).toBe(0)
    expect(t.trip(2 * 60 * MINUTE)).toBe(true)
    expect(t.roaming.staying).toBe(false)
  })

  it('takes the word back when you say it again', async () => {
    const t = await setup()
    t.roaming.toggleStay()
    t.roaming.toggleStay()
    expect(t.roaming.staying).toBe(false)
    expect(t.trip(BORED_MIN_MS + MINUTE)).toBe(true)
  })
})

describe('why she goes', () => {
  it('sits down when she is tired, and gets up when she is rested', async () => {
    const t = await setup([spot(300), spot(600, { on: 'window', sit: true })])
    t.state.energy = 20
    expect(t.trip(MINUTE)).toBe(true)
    expect(t.goes().at(-1)).toMatchObject({ on: 'window', pose: 'sit', x: 600 })
    t.frame('window', { sitting: { below: false } })
    expect(t.tripsIn(2 * 60 * MINUTE)).toBe(0)
    t.state.energy = 85
    expect(t.trip(MINUTE)).toBe(true)
    expect(t.goes().at(-1)).toMatchObject({ on: 'floor', pose: 'stand', x: 300 })
    expect(t.roaming.status().last?.why).toBe('rested')
  })

  it('goes to the place of the new time of day', async () => {
    const t = await setup([spot(300), spot(600, { times: [0, 3, 0] })])
    t.clock.advance(MINUTE)
    t.state.hour = 13
    expect(t.trip(MINUTE)).toBe(true)
    expect(t.goes().at(-1)).toMatchObject({ x: 600 })
    expect(t.roaming.status().last?.why).toBe('time')
  })

  it('goes to a place to nap when you leave', async () => {
    const t = await setup()
    t.clock.advance(MINUTE)
    t.state.idle = { seconds: AWAY_AFTER_MS / 1000, locked: false }
    expect(t.trip(MINUTE)).toBe(true)
    expect(t.roaming.status().last?.why).toBe('away')
  })

  it('gets out of the way, also when you just put her there, but not when you just touched her', async () => {
    const t = await setup()
    t.carry(900)
    t.clock.advance(MINUTE)
    t.state.attendedAt = t.clock.now()
    t.roaming.inTheWay()
    expect(t.trip(5000)).toBe(false)
    t.clock.advance(MINUTE)
    t.roaming.inTheWay()
    expect(t.trip(5000)).toBe(true)
    expect(t.roaming.status().last?.why).toBe('yield')
  })

  it('goes now when asked, when nothing keeps her', async () => {
    const t = await setup()
    expect(t.roaming.moveNow()).toBe(true)
    t.clock.advance(ACTION_MS.lookAround)
    expect(t.goes()).toHaveLength(1)
  })
})

describe('what she remembers', () => {
  it('counts a place each time you put her there, and writes it', async () => {
    const t = await setup([])
    for (let i = 0; i < 3; i++)
      t.carry(900)
    await flush()
    expect(t.writes.at(-1)?.places).toMatchObject([{ screen: 0, on: 'floor', x: 900, puts: 3, sit: false }])
  })

  it('does not count a throw', async () => {
    const t = await setup([])
    t.carry(900, THROW_SPEED)
    await flush()
    expect(t.writes).toEqual([])
  })

  it('counts it against a place when you take her away from where she went, and leaves it alone after two times', async () => {
    const t = await setup()
    for (let times = 1; times <= 2; times++) {
      t.roaming.moveNow()
      t.clock.advance(ACTION_MS.lookAround)
      t.crouch()
      t.state.figure = { ...t.state.figure, x: 240 }
      t.arrive()
      t.carry(1100)
      await flush()
      expect(t.writes.at(-1)?.places.find(place => place.x === 300)).toMatchObject({ takes: times })
    }
    expect(t.roaming.moveNow()).toBe(false)
  })

  it('does not count it when you put her back near where she was', async () => {
    const t = await setup()
    t.roaming.moveNow()
    t.clock.advance(ACTION_MS.lookAround)
    t.crouch()
    t.state.figure = { ...t.state.figure, x: 240 }
    t.arrive()
    t.carry(340)
    await flush()
    expect(t.writes.at(-1)?.places).toMatchObject([{ puts: 4, takes: 0 }])
  })

  it('forgets on your word', async () => {
    const t = await setup()
    t.roaming.forget()
    await flush()
    expect(t.roaming.status().places).toEqual([])
    expect(t.writes.at(-1)).toEqual({ places: [] })
  })
})

describe('a walk', () => {
  type Setup = Awaited<ReturnType<typeof setup>>
  const walking = (t: Setup, ms = 8000) => t.roaming.report({ v: 1, type: 'body.trip', id: t.goes().at(-1)!.id, phase: 'walk', look: { x: 300, y: 781 }, landing: { x: 240, y: 662, width: 120, height: 238 }, ms })
  /** A trip that she has set out on, on foot. */
  async function onTheWay(places?: Place[]): Promise<Setup> {
    const t = await setup(places)
    t.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    walking(t)
    return t
  }

  it('finishes the walk already sent and still yields in quiet mode', async () => {
    const t = await onTheWay([spot(300), spot(1100)])
    t.roaming.setActivity('quiet')
    expect(t.sent.some(message => message.type === 'body.go-stop')).toBe(false)
    t.state.figure.x = 240
    t.arrive()
    expect(t.roaming.status().last).toEqual({ why: 'bored', result: 'arrived' })
    t.roaming.inTheWay()
    expect(t.trip(5000)).toBe(true)
    expect(t.roaming.status().last?.why).toBe('yield')
  })

  it('counts as a trip, has the time that it takes, and ends like any other', async () => {
    const t = await onTheWay()
    expect(t.looks).toEqual([{ x: 300, y: 781 }])
    // Longer than the wait for an answer: a walk is not a body that is silent.
    t.clock.advance(25_000)
    expect(t.roaming.travelling).toBe(true)
    t.arrive()
    expect(t.roaming.status().last).toEqual({ why: 'bored', result: 'arrived' })
  })

  it('is not taken while a song plays or osu! is in front: her trips go by jumps then', async () => {
    const t = await setup()
    t.state.noWalk = true
    expect(t.roaming.walk({ by: 200 })).toBe(false)
    expect(t.goes()).toEqual([])
    t.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    expect(t.goes()).toMatchObject([{ noWalk: true }])
  })

  it('is held to the count of the hour like a jump', async () => {
    const t = await setup([spot(300), spot(600, { on: 'window', sit: true })])
    let trips = 0
    while (t.clock.now() < 59 * MINUTE) {
      t.state.energy = trips % 2 === 0 ? 20 : 85
      const before = t.goes().length
      t.clock.advance(1000)
      if (t.goes().length === before)
        continue
      walking(t)
      t.arrive()
      trips += 1
      if (trips % 2 === 1)
        t.frame('window', { sitting: { below: false } })
      else
        t.frame('dock')
    }
    expect(trips).toBe(2)
  })

  it('sits down where she is when her energy runs out on the way, and rests there', async () => {
    const t = await onTheWay()
    t.clock.advance(1000)
    expect(t.sent.filter(message => message.type === 'body.go-stop')).toEqual([])
    t.state.energy = 20
    t.clock.advance(3000)
    expect(t.sent.filter(message => message.type === 'body.go-stop')).toEqual([{ v: 1, type: 'body.go-stop', id: 1, sit: true }])
    t.roaming.report({ v: 1, type: 'body.trip', id: 1, phase: 'interrupted', reason: 'tired', sat: true })
    t.frame('window', { sitting: { below: false } })
    expect(t.tripsIn(60 * MINUTE)).toBe(0)
  })

  it('looks round at a stop on the way, and down at the end of a window', async () => {
    const t = await onTheWay()
    t.roaming.report({ v: 1, type: 'body.trip', id: 1, phase: 'pause' })
    expect(t.performed.at(-1)).toBe('lookAround')
    t.roaming.report({ v: 1, type: 'body.trip', id: 1, phase: 'edge' })
    expect(t.performed.at(-1)).toBe('lookDown')
    expect(t.looks.at(-1)!.y).toBeGreaterThan(900)
  })

  it('ends at a click, and a jump does not', async () => {
    const t = await onTheWay()
    t.roaming.halt()
    expect(t.sent.at(-1)).toEqual({ v: 1, type: 'body.go-stop', id: 1 })
    expect(t.roaming.travelling).toBe(false)
    const jumping = await setup()
    jumping.clock.advance(BORED_MIN_MS + ACTION_MS.lookAround)
    jumping.crouch()
    jumping.roaming.halt()
    expect(jumping.roaming.travelling).toBe(true)
  })

  it('is taken on request along the edge that she stands on', async () => {
    const t = await setup()
    expect(t.roaming.walk({ by: -300 })).toBe(true)
    expect(t.goes().at(-1)).toMatchObject({ on: 'here', x: 800, pose: 'stand' })
    expect(t.roaming.walk({ x: 200 })).toBe(false)
    t.arrive()
    expect(t.roaming.walk({ x: 200 })).toBe(true)
    expect(t.goes().at(-1)).toMatchObject({ on: 'here', x: 200 })
  })
})

it('withdraws a pending departure but keeps invited trips in quiet mode', async () => {
  const t = await setup()
  t.clock.advance(BORED_MIN_MS)
  expect(t.count.depart).toBe(1)
  t.roaming.setActivity('quiet')
  t.state.energy = 0
  t.clock.advance(60 * MINUTE)
  expect(t.goes()).toHaveLength(0)
  expect(t.roaming.moveNow()).toBe(true)
  t.clock.advance(5000)
  expect(t.goes()).toHaveLength(1)
})

it('counts successful departures between two simulated floor destinations over four hours', async () => {
  for (const seconds of [3, 100]) {
    const counts = []
    for (const activity of ['quiet', 'normal', 'lively'] as const) {
      let seed = 11
      const t = await setup([spot(300), spot(1100)], {}, () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647)
      t.state.idle.seconds = seconds
      const times: number[] = []
      const end = 240 * MINUTE
      while (t.clock.now() < end) {
        t.roaming.setActivity(activity)
        if (!t.trip(Math.min(MINUTE, end - t.clock.now())))
          continue
        const x = t.goes().at(-1)!.x
        expect(x).toBe(t.state.figure.x === 1040 ? 300 : 1100)
        t.state.figure.x = x - 60
        const now = t.clock.now()
        expect(now - (times.at(-1) ?? 0)).toBeGreaterThanOrEqual((activity === 'lively' ? 15 : 20) * MINUTE)
        expect(times.filter(at => now - at < 60 * MINUTE).length).toBeLessThan(seconds === 3 ? 2 : 6)
        times.push(now)
      }
      counts.push(times.length)
      t.state.calm = true
      expect(t.tripsIn(30 * MINUTE)).toBe(0)
    }
    expect(counts[0]).toBe(0)
    expect(counts[1]).toBeGreaterThan(0)
    expect(counts[2]).toBeGreaterThanOrEqual(counts[1]!)
    if (seconds === 100)
      expect(counts[2]).toBeGreaterThan(counts[1]!)
  }
})

it('defers extra trips until typing, meetings and full screen end', async () => {
  const t = await setup()
  t.roaming.setActivity('lively')
  expect(t.tripsIn(30 * MINUTE)).toBe(0)
  t.state.idle.seconds = 3
  for (const key of ['meeting', 'fullscreen', 'engaged'] as const) {
    t.state[key] = true
    expect(t.tripsIn(30 * MINUTE)).toBe(0)
    t.state[key] = false
  }
  expect(t.trip(5000)).toBe(true)
})
