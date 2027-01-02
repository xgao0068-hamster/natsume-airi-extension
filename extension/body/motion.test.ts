/**
 * How she is drawn and moves over several displays: with the refresh rates in the world, on a clock whose
 * timers are late or early.
 */
import type { FrameOut } from './character'
import type { WindowSnapshot } from './window-scanner'

import { describe, expect, it } from 'vitest'
import type { WorldInfo } from './window-places'
import { createCharacter } from './window-places'


const WINDOW_HEIGHT = 300
const FIGURE = { x: 40, y: 60, width: 120, height: 238 }

function area(x: number, y = 0, height = 1080) {
  return { x, y, width: 1920, height }
}

/** Three displays of 1920 by 1080 side by side. The middle one is the main one. */
function threeDisplays(rates: number[] | undefined, extra: Partial<WorldInfo> = {}): WorldInfo {
  const displays = [area(0), area(-1920), area(1920)]
  return {
    workArea: displays[0]!,
    workAreas: displays,
    displayBounds: displays,
    ...(rates ? { displayRates: rates } : {}),
    windowWidth: 200,
    windowHeight: WINDOW_HEIGHT,
    windowX: 500,
    windowY: 500,
    figure: FIGURE,
    ...extra,
  }
}

/** A clock whose periodic timers come up to 30% early or late, the same way in every run. */
class Env {
  now = 0
  private next = 1
  private seed = 7
  private timers: Array<{ id: number, at: number, fn: () => void, period?: number }> = []

  constructor(private readonly jitter = 0.3) {}

  private random(): number {
    this.seed = (this.seed * 48271) % 2147483647
    return this.seed / 2147483647
  }

  private late(period: number): number {
    return period * (1 + this.jitter * (2 * this.random() - 1))
  }

  after = (seconds: number, fn: () => void): void => {
    this.timers.push({ id: this.next++, at: this.now + seconds, fn })
  }

  every = (seconds: number, fn: () => void) => {
    const id = this.next++
    this.timers.push({ id, at: this.now + this.late(seconds), fn, period: seconds })
    return { stop: () => { this.timers = this.timers.filter(timer => timer.id !== id) } }
  }

  advance(seconds: number): void {
    const end = this.now + seconds
    for (;;) {
      const due = this.timers
        .filter(timer => timer.at <= end)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due)
        break
      this.now = Math.max(this.now, due.at)
      if (due.period === undefined)
        this.timers = this.timers.filter(timer => timer !== due)
      else
        due.at += this.late(due.period)
      due.fn()
    }
    this.now = end
  }
}

interface Row {
  id: number
  x: number
  y: number
  w: number
  h: number
}

function snapshot(rows: Row[]): WindowSnapshot {
  return rows.map(row => ({ ...row, pid: row.id, layer: 0 }))
}

const WINDOW_4: Row = { id: 4, x: 400, y: 500, w: 900, h: 300 }

function setup(world: WorldInfo, jitter = 0.3) {
  const env = new Env(jitter)
  const frames: Array<FrameOut & { at: number }> = []
  const character = createCharacter({
    now: () => env.now,
    after: env.after,
    every: env.every,
    log: () => {},
    emit: frame => frames.push({ ...frame, at: env.now }),
    scanRate: () => {},
  })
  character.setWorld(world)
  return { env, frames, character, last: () => frames.at(-1)! }
}

type Fixture = ReturnType<typeof setup>

function throwFrom(t: Fixture, windowX: number, windowY: number, vx: number, vy: number): void {
  t.character.grab()
  t.character.release(vx, vy, windowX, windowY, windowX + 100, windowY + 150)
}

function run(t: Fixture, seconds = 6): void {
  t.env.advance(seconds)
}

function standOnWindow4(t: Fixture): void {
  t.character.onSnapshot(snapshot([WINDOW_4]))
  throwFrom(t, 600, 502 - WINDOW_HEIGHT, 0, 0)
  t.env.advance(0.5)
  expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
}

describe('several displays', () => {
  it('flies from the left display to the right one, without a stop and without a bounce', () => {
    const t = setup(threeDisplays([144, 60, 60]))
    throwFrom(t, -500, 500, 3500, -800)
    run(t)
    expect(t.frames.filter(frame => frame.impact?.kind === 'wall')).toEqual([])
    const air = t.frames.filter(frame => frame.vx !== undefined)
    for (let i = 1; i < air.length; i++)
      expect(air[i]!.x).toBeGreaterThanOrEqual(air[i - 1]!.x)
    expect(t.last().x + 100).toBeGreaterThan(1920)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('bounces off the outer edge of the desktop', () => {
    const t = setup(threeDisplays(undefined))
    throwFrom(t, 3300, 500, 3000, -600)
    run(t)
    expect(t.frames.some(frame => frame.impact?.kind === 'wall')).toBe(true)
    expect(Math.max(...t.frames.map(frame => frame.x))).toBeLessThanOrEqual(3840 - 160)
  })

  it('lands on the floor of the display that she flew to, and goes up to a Dock in a moment', () => {
    const work = [area(0, 0, 1010), area(-1920), area(1920)]
    const t = setup(threeDisplays([60, 60, 60], { workArea: work[0]!, workAreas: work }))
    throwFrom(t, 2000, 770, -1500, 0)
    run(t)
    expect(t.frames.filter(frame => frame.impact?.kind === 'wall')).toEqual([])
    expect(t.last()).toMatchObject({ y: 1012 - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    expect(t.last().x).toBeLessThan(1820)
    // No frame takes her up by the whole height of the Dock.
    for (let i = 2; i < t.frames.length; i++)
      expect(t.frames[i - 1]!.y - t.frames[i]!.y).toBeLessThan(50)
  })

  it('hits a wall where the next display is lower, and passes where the two touch', () => {
    const displays = [area(0), area(1920, 500)]
    const world = threeDisplays(undefined, { workArea: displays[0]!, workAreas: displays, displayBounds: displays })
    const high = setup(world)
    throwFrom(high, 1500, 100, 2000, -300)
    high.env.advance(0.3)
    expect(high.frames.some(frame => frame.impact?.kind === 'wall')).toBe(true)
    expect(Math.max(...high.frames.map(frame => frame.x))).toBeLessThanOrEqual(1920 - 160)

    const low = setup(world)
    throwFrom(low, 1500, 700, 1500, 0)
    run(low)
    expect(low.last()).toMatchObject({ y: 1582 - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    expect(low.last().x).toBeGreaterThan(1920)
  })
})

describe('drawn smoothly', () => {
  it.each([60, 144])('at %i Hz with late and early timers, the speed on the screen changes by at most 20% from frame to frame', (rate) => {
    const t = setup(threeDisplays([rate, 60, 60]))
    throwFrom(t, 200, 700, 900, -1200)
    t.env.advance(0.6)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    expect(air.length).toBeGreaterThan(0.45 * rate)
    const speeds = air.slice(1).map((frame, i) => (frame.x - air[i]!.x) / (frame.at - air[i]!.at))
    expect(Math.min(...speeds)).toBeGreaterThan(0)
    for (let i = 1; i < speeds.length; i++)
      expect(Math.abs(speeds[i]! / speeds[i - 1]! - 1)).toBeLessThan(0.2)
  })

  it('says how long she has until she lands', () => {
    const t = setup(threeDisplays([60, 60, 60]))
    throwFrom(t, 500, 300, 300, -800)
    run(t)
    const air = t.frames.filter(frame => frame.eta !== undefined)
    expect(air.length).toBeGreaterThan(10)
    for (let i = 1; i < air.length; i++)
      expect(air[i]!.eta!).toBeLessThanOrEqual(air[i - 1]!.eta! + 1e-6)
    const landed = t.frames.find(frame => frame.events.includes('landed'))!
    expect(landed.at - (air[0]!.at + air[0]!.eta!)).toBeLessThan(0.08)
    expect(air.at(-1)!.eta!).toBeLessThan(0.08)
  })

  it.each([
    ['above', -20],
    ['below', 50],
  ])('goes to the edge in a moment when she is let go %s it', (_, offset) => {
    const t = setup(threeDisplays([144, 60, 60]))
    t.character.onSnapshot(snapshot([WINDOW_4]))
    const from = 502 + offset - WINDOW_HEIGHT
    const released = t.env.now
    throwFrom(t, 600, from, 0, 0)
    t.env.advance(0.5)
    const way = t.frames.filter(frame => frame.standingOn.kind === 'window')
    expect(way[0]!.y).toBeCloseTo(from)
    expect(way.length).toBeGreaterThan(5)
    expect(way.at(-1)!.y).toBe(502 - WINDOW_HEIGHT)
    expect(way.at(-1)!.at - released).toBeLessThanOrEqual(0.17)
    for (let i = 1; i < way.length; i++)
      expect(Math.abs(way[i]!.y - way[i - 1]!.y)).toBeLessThan(Math.abs(offset) * 0.6)
  })

  it('goes home from a window in a moment, not at once', () => {
    const t = setup(threeDisplays([60, 60, 60]))
    standOnWindow4(t)
    const count = t.frames.length
    t.character.home()
    t.env.advance(0.5)
    const way = t.frames.slice(count)
    expect(way.length).toBeGreaterThan(5)
    expect(way[0]!.y).toBeCloseTo(502 - WINDOW_HEIGHT)
    expect(way.at(-1)!.y).toBe(1082 - WINDOW_HEIGHT)
    for (let i = 1; i < way.length; i++)
      expect(way[i]!.y).toBeGreaterThanOrEqual(way[i - 1]!.y)
  })
})

describe('on a window that moves', () => {
  function drag(t: Fixture, step: number, times: number): void {
    for (let i = 1; i <= times; i++) {
      t.env.advance(0.016)
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x: WINDOW_4.x + step * i }]), true)
    }
  }

  it('tells the speed that the window gained, and the one that it lost when it stops', () => {
    const t = setup(threeDisplays([60, 60, 60]), 0)
    standOnWindow4(t)
    drag(t, 8, 10)
    t.env.advance(0.3)
    const jolts = t.frames.flatMap(frame => frame.jolt ? [frame.jolt.vx] : [])
    expect(jolts[0]).toBeGreaterThan(0)
    expect(jolts.at(-1)).toBeLessThan(0)
    expect(t.last().x).toBeCloseTo(600 + 80)
  })

  it('steps back half a step when the window takes off hard', () => {
    const t = setup(threeDisplays([60, 60, 60]), 0)
    standOnWindow4(t)
    drag(t, 46, 2)
    t.env.advance(0.5)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
    expect(t.last().x).toBeCloseTo(600 + 92 - 14)
  })

  it('takes the speed of the window with her when it is closed while it moves', () => {
    const t = setup(threeDisplays([60, 60, 60]), 0)
    standOnWindow4(t)
    drag(t, 10, 6)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([]), false, [4])
    t.env.advance(0.7)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    expect(air.at(0)!.vx).toBeGreaterThan(300)
  })
})
