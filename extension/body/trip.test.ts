import type { FrameOut, TripCommand, TripReport } from './character'
import type { WindowSnapshot } from './window-scanner'

import { describe, expect, it } from 'vitest'

import { IN_THE_WAY_SECONDS } from './character'
import type { WorldInfo } from './window-places'
import { createCharacter } from './window-places'

// The test world of `character.test.ts`: the figure is 120 wide in a window of 200 by 300, so the middle of her
// body is 100 from the left of the window. The floor of the box is 902, and a jump goes at most 350 points up.
const WORLD: WorldInfo = {
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  windowWidth: 200,
  windowHeight: 300,
  windowX: 1000,
  windowY: 380,
  figure: { x: 40, y: 60, width: 120, height: 238 },
  sit: { seatY: 220, bottom: 290 },
}
const AREA = WORLD.workArea
const FLOOR = 902

/** The window in front of all the others, out of the way. It is the one in use, so she does not go on it. */
const FRONT = { id: 9, x: 1100, y: 700, w: 320, h: 150 }
/** Its top edge is 300 points over the floor. */
const LOW = { id: 6, x: 600, y: 600, w: 600, h: 250 }
/** Its top edge is 400 points over the floor: too high for one jump. */
const HIGH = { id: 4, x: 400, y: 500, w: 600, h: 300 }
const STEP = { id: 7, x: 500, y: 700, w: 600, h: 150 }
/** At the top of the screen: its seat is on the board below the edge. */
const AT_TOP = { id: 3, x: 400, y: 25, w: 600, h: 500 }
const REST_FOR_TOP = { id: 8, x: 500, y: 640, w: 600, h: 200 }

interface Row { id: number, x: number, y: number, w: number, h: number }

function snapshot(rows: Row[]): WindowSnapshot {
  return rows.map(row => ({ ...row, pid: row.id, layer: 0 }))
}

function setup(rows: Row[] = [], world: Partial<WorldInfo> = {}) {
  let now = 0
  let next = 1
  let timers: Array<{ id: number, at: number, fn: () => void, period?: number }> = []
  const frames: FrameOut[] = []
  const reports: TripReport[] = []
  let inTheWay = 0
  const character = createCharacter({
    now: () => now,
    after: (seconds, fn) => { timers.push({ id: next++, at: now + seconds, fn }) },
    every: (seconds, fn) => {
      const id = next++
      timers.push({ id, at: now + seconds, fn, period: seconds })
      return { stop: () => { timers = timers.filter(timer => timer.id !== id) } }
    },
    log: () => {},
    emit: frame => frames.push(frame),
    scanRate: () => {},
    trip: report => reports.push(report),
    inTheWay: () => { inTheWay += 1 },
  })
  function advance(seconds: number): void {
    const end = now + seconds
    for (;;) {
      const due = timers.filter(timer => timer.at <= end + 1e-9).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due)
        break
      now = Math.max(now, due.at)
      if (due.period === undefined)
        timers = timers.filter(timer => timer !== due)
      else
        due.at += due.period
      due.fn()
    }
    now = end
  }
  character.setWorld({ ...WORLD, ...world })
  character.onSnapshot(snapshot(rows))
  const ends = () => reports.filter(report => report.phase !== 'crouch')
  const crouches = () => reports.filter(report => report.phase === 'crouch').length
  /** Waits until the trip has ended, and until she is still. */
  function finish(): void {
    for (let i = 0; i < 600 && ends().length === 0; i++)
      advance(1 / 60)
    advance(2)
  }
  const go = (command: Partial<TripCommand> & { x: number }) =>
    character.go({ id: 1, area: AREA, on: 'floor', pose: 'stand', ...command })
  return { character, frames, reports, advance, finish, go, ends, crouches, inTheWay: () => inTheWay, rows: (list: Row[]) => character.onSnapshot(snapshot(list)) }
}

/** The middle of her body, from the left of the screen. */
const middle = (t: ReturnType<typeof setup>): number => t.character.status().x + 100

describe('a trip of her own', () => {
  it('crouches, jumps along the Dock edge, and arrives: her own frames, with no fall and no reason kept', () => {
    const t = setup()
    t.go({ x: 600 })
    expect(t.reports).toHaveLength(1)
    expect(t.reports[0]).toMatchObject({ phase: 'crouch', look: { x: expect.closeTo(600, 0) } })
    // She stays on the ground while she crouches.
    t.advance(0.4)
    expect(t.character.status().mode).toBe('stand')
    t.finish()
    expect(t.ends()).toEqual([{ id: 1, phase: 'arrived' }])
    expect(Math.abs(middle(t) - 600)).toBeLessThanOrEqual(4)
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'dock' } })
    const flown = t.frames.filter(frame => frame.standingOn.kind === 'air')
    expect(flown.length).toBeGreaterThan(5)
    expect(flown.every(frame => frame.own === true)).toBe(true)
    expect(t.frames.find(frame => frame.events.includes('landed'))).toMatchObject({ own: true, impact: { kind: 'land' } })
    expect(t.frames.some(frame => frame.fell !== undefined || frame.events.includes('left-window'))).toBe(false)
  })

  it('takes a short way on the same edge as small hops, with a landing between two', () => {
    const t = setup()
    t.go({ x: 700 })
    t.finish()
    expect(t.crouches()).toBe(2)
    expect(t.frames.filter(frame => frame.events.includes('landed'))).toHaveLength(2)
    expect(Math.abs(middle(t) - 700)).toBeLessThanOrEqual(4)
    // Both are low hops: she never goes far off the edge.
    expect(Math.min(...t.frames.map(frame => frame.y))).toBeGreaterThan(FLOOR - 300 - 40)
  })

  it('jumps on a window and stands there', () => {
    const t = setup([FRONT, LOW])
    t.go({ x: 900, on: 'window' })
    t.finish()
    expect(t.ends()).toEqual([{ id: 1, phase: 'arrived' }])
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: LOW.id })
    expect(t.character.status().y).toBe(LOW.y + 2)
    expect(Math.abs(middle(t) - 900)).toBeLessThanOrEqual(4)
  })

  it('rests on the way when one jump is not enough', () => {
    const t = setup([FRONT, STEP, HIGH])
    t.go({ x: 620, on: 'window' })
    t.finish()
    expect(t.ends()).toEqual([{ id: 1, phase: 'arrived' }])
    expect(t.crouches()).toBe(2)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: HIGH.id })
  })

  it('jumps into a seat on a top edge, and into the one below the edge of a window at the top of the screen', () => {
    const edge = setup([FRONT, HIGH])
    edge.go({ x: 700, on: 'window', pose: 'sit' })
    edge.finish()
    expect(edge.ends()).toEqual([{ id: 1, phase: 'arrived' }])
    expect(edge.character.status()).toMatchObject({ sitting: { below: false }, ground: { kind: 'window', id: HIGH.id } })
    // The seat line is on the top edge.
    expect(edge.character.status().y).toBe(HIGH.y + 80)
    // She comes down in the seat: the landing does not move her to it.
    const landed = edge.frames.findIndex(frame => frame.events.includes('landed'))
    expect(Math.abs(edge.frames[landed]!.x - edge.frames[landed - 1]!.x)).toBeLessThan(20)

    // Left of the reach of the window in front of it, so the seat that is asked for is the one below the top edge.
    const board = setup([FRONT, REST_FOR_TOP, AT_TOP])
    board.go({ x: 430, on: 'window', pose: 'sit' })
    board.finish()
    expect(board.ends()).toEqual([{ id: 1, phase: 'arrived' }])
    expect(board.character.status()).toMatchObject({ sitting: { below: true }, ground: { id: AT_TOP.id } })
  })

  it('jumps off a seat and leaves no reason behind', () => {
    const t = setup([FRONT, HIGH])
    t.go({ x: 700, on: 'window', pose: 'sit' })
    t.finish()
    t.go({ id: 2, x: 700 })
    for (let i = 0; i < 600 && t.ends().length < 2; i++)
      t.advance(1 / 60)
    expect(t.ends().at(-1)).toEqual({ id: 2, phase: 'arrived' })
    expect(t.character.status()).toMatchObject({ ground: { kind: 'dock' }, sitting: undefined })
    expect(t.frames.some(frame => frame.fell !== undefined)).toBe(false)
  })

  it('draws the same trip on a display that is faster than the steps', () => {
    const t = setup([FRONT, LOW], { displayBounds: [{ x: 0, y: 0, width: 1440, height: 900 }], displayRates: [120] })
    t.go({ x: 900, on: 'window' })
    t.finish()
    expect(t.ends()).toEqual([{ id: 1, phase: 'arrived' }])
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: LOW.id })
  })
})

describe('when she does not go', () => {
  const refused = (t: ReturnType<typeof setup>, reason: string) => {
    expect(t.reports).toEqual([{ id: 1, phase: 'failed', reason }])
    t.advance(2)
    expect(t.character.status().mode).toBe('stand')
  }

  it('is too far for two jumps', () => {
    const t = setup()
    t.go({ x: 50 })
    refused(t, 'no-path')
  })

  it('does not go on the window in front', () => {
    const t = setup([LOW])
    t.go({ x: 900, on: 'window' })
    refused(t, 'front-window')
    const seat = setup([HIGH])
    seat.go({ x: 700, on: 'window', pose: 'sit' })
    refused(seat, 'front-window')
  })

  it('does not go to a display with a full-screen window', () => {
    const full = { x: 0, y: 0, width: 1440, height: 900 }
    const t = setup([{ id: 5, x: 0, y: 0, w: 1440, h: 900 }], { displayBounds: [full] })
    t.go({ x: 600 })
    refused(t, 'fullscreen')
  })

  it('does not come down within 200 points of the pointer', () => {
    const near = setup()
    near.go({ x: 900, pointer: { x: 700, y: 850 } })
    refused(near, 'near-pointer')
    const far = setup()
    far.go({ x: 900, pointer: { x: 500, y: 850 } })
    expect(far.reports[0]).toMatchObject({ phase: 'crouch' })
  })

  it('finds no window there, or she is there already, or she is held', () => {
    const none = setup([FRONT])
    none.go({ x: 300, on: 'window' })
    refused(none, 'no-place')
    const there = setup()
    there.go({ x: 1100 })
    refused(there, 'already-there')
    const held = setup()
    held.character.grab()
    held.go({ x: 600 })
    expect(held.reports).toEqual([{ id: 1, phase: 'failed', reason: 'busy' }])
  })
})

describe('what stops a trip', () => {
  const crouching = () => {
    const t = setup([FRONT, LOW])
    t.go({ x: 900, on: 'window' })
    return t
  }
  const flying = () => {
    const t = crouching()
    t.advance(0.6)
    expect(t.character.status().mode).toBe('air')
    return t
  }
  const interrupted = (t: ReturnType<typeof setup>, reason: string) => {
    t.advance(4)
    expect(t.ends()).toEqual([{ id: 1, phase: 'interrupted', reason }])
  }

  it('a hand, before she leaves and in the air', () => {
    const before = crouching()
    before.character.grab()
    interrupted(before, 'held')
    expect(before.character.status().mode).toBe('held')
    const air = flying()
    air.character.grab()
    interrupted(air, 'held')
  })

  it('a call home, a game, and a lost window list', () => {
    const home = flying()
    home.character.home()
    interrupted(home, 'home')
    const game = flying()
    game.character.setGame(true)
    interrupted(game, 'game')
    const lost = flying()
    lost.character.windowsLost()
    interrupted(lost, 'windows-lost')
  })

  it('the window that she aims at is closed, and she falls to the floor', () => {
    const t = flying()
    t.rows([FRONT])
    interrupted(t, 'window-gone')
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'dock' } })
  })

  it('a word to stop: before the jump she stays, and in the air she ends the jump where she aimed', () => {
    const before = crouching()
    before.character.stopTrip(1)
    interrupted(before, 'stopped')
    expect(before.character.status().ground.kind).toBe('dock')
    const air = flying()
    air.character.stopTrip(1)
    interrupted(air, 'stopped')
    expect(air.character.status().ground).toMatchObject({ kind: 'window', id: LOW.id })
  })
})

describe('her window comes to the front', () => {
  function onLow() {
    const t = setup([FRONT, LOW])
    t.go({ x: 900, on: 'window' })
    t.finish()
    return t
  }

  it('she says so after three seconds', () => {
    const t = onLow()
    t.rows([LOW, FRONT])
    t.advance(IN_THE_WAY_SECONDS - 0.1)
    expect(t.inTheWay()).toBe(0)
    t.advance(0.2)
    expect(t.inTheWay()).toBe(1)
    t.advance(10)
    expect(t.inTheWay()).toBe(1)
  })

  it('but not when another window is in front again by then', () => {
    const t = onLow()
    t.rows([LOW, FRONT])
    t.advance(1)
    t.rows([FRONT, LOW])
    t.advance(10)
    expect(t.inTheWay()).toBe(0)
  })
})
