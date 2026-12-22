import type { FrameOut, WorldInfo } from './character'
import type { WindowSnapshot } from './window-scanner'

import { describe, expect, it } from 'vitest'

import { capSpeed, createCharacter, SCAN_ACTIVE_HZ, SCAN_IDLE_HZ, SCAN_ON_WINDOW_HZ } from './character'

// The numbers of the test world. The stage window is 200 by 300 points. The drawn body is 120 wide, and it
// starts 60 points below the top of the window and stops 2 points above its bottom, so the box is 240 high and
// the foot gap is 2. The work area starts below a menu bar of 25 points and ends at the top of the Dock, at 900.
//
//   left edge of the box: -40 ... 1280   (the figure may reach the sides of the screen, not more)
//   top of the figure: 25                (the menu bar)
//   box bottom on the Dock: 902          (the sole is on the Dock edge, at 900)
const WORLD: WorldInfo = {
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  windowWidth: 200,
  windowHeight: 300,
  windowX: 1000,
  windowY: 380,
  figure: { x: 40, y: 60, width: 120, height: 238 },
}
const FLOOR = 902
const WINDOW_HEIGHT = 300

class Env {
  now = 0
  private next = 1
  private timers: Array<{ id: number, at: number, fn: () => void, period?: number }> = []

  after = (seconds: number, fn: () => void): void => {
    this.timers.push({ id: this.next++, at: this.now + seconds, fn })
  }

  every = (seconds: number, fn: () => void) => {
    const id = this.next++
    this.timers.push({ id, at: this.now + seconds, fn, period: seconds })
    return { stop: () => { this.timers = this.timers.filter(timer => timer.id !== id) } }
  }

  get pending(): number {
    return this.timers.length
  }

  advance(seconds: number): void {
    const end = this.now + seconds
    for (;;) {
      const due = this.timers
        .filter(timer => timer.at <= end + 1e-9)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due)
        break
      this.now = Math.max(this.now, due.at)
      if (due.period === undefined)
        this.timers = this.timers.filter(timer => timer !== due)
      else
        due.at += due.period
      due.fn()
    }
    this.now = end
  }
}

interface Row {
  id: number
  pid?: number
  x: number
  y: number
  w: number
  h: number
  layer?: number
}

function snapshot(rows: Row[]): WindowSnapshot {
  return rows.map(row => ({ id: row.id, pid: row.pid ?? row.id, layer: row.layer ?? 0, x: row.x, y: row.y, w: row.w, h: row.h }))
}

function setup(world: Partial<WorldInfo> = {}) {
  const env = new Env()
  const frames: FrameOut[] = []
  const rates: number[] = []
  const character = createCharacter({
    now: () => env.now,
    after: env.after,
    every: env.every,
    log: () => {},
    emit: frame => frames.push(frame),
    scanRate: hz => rates.push(hz),
  })
  const start = (extra: Partial<WorldInfo> = {}) => character.setWorld({ ...WORLD, ...world, ...extra })
  return { env, frames, rates, character, start, last: () => frames[frames.length - 1] as FrameOut }
}

type Fixture = ReturnType<typeof setup>

/** Lets the body fall or fly until it stands, for at most `limit` seconds. */
function settle(t: Fixture, limit = 6): void {
  for (let elapsed = 0; elapsed < limit && t.character.status().mode !== 'stand'; elapsed += 1 / 60)
    t.env.advance(1 / 60)
}

/** Picks her up and lets go at a window origin with a speed. */
function throwFrom(t: Fixture, windowX: number, windowY: number, vx = 0, vy = 0): void {
  t.character.grab()
  t.character.release(vx, vy, windowX, windowY)
}

/** The windows that she may stand on in the tests. The window 4 has room above its top edge at y = 500. */
const WINDOW_4: Row = { id: 4, pid: 40, x: 400, y: 500, w: 600, h: 300 }

/** Puts her on the window 4 by a release close to its top edge. The box bottom is 502 when she stands there. */
function standOnWindow4(t: Fixture, rows: Row[] = [WINDOW_4]): void {
  t.start()
  t.character.onSnapshot(snapshot(rows))
  throwFrom(t, 600, 502 - WINDOW_HEIGHT)
  expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
}

describe('the first world', () => {
  it('sends no frame before the world is known, and ignores a grab and a release', () => {
    const t = setup()
    t.character.grab()
    t.character.release(100, 100, 500, 500)
    t.character.onSnapshot(snapshot([WINDOW_4]))
    expect(t.frames).toEqual([])
    expect(t.character.status().mode).toBe('stand')
  })

  it('puts her on the Dock edge at the left side of the window, with the sole on the edge', () => {
    const t = setup()
    t.start()
    expect(t.frames).toEqual([{ x: 1000, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' }, events: [] }])
    // The box bottom is 2 points below the Dock edge at 900, which is the foot gap: the sole is on the edge.
    expect(t.character.status().y).toBe(902)
  })

  it('keeps the window inside the screen at the sides', () => {
    const t = setup()
    t.start({ windowX: 5000 })
    expect((t.last().x)).toBe(1280)
    const u = setup()
    u.start({ windowX: -900 })
    expect(u.last().x).toBe(-40)
  })

  it('asks for the idle scan rate', () => {
    const t = setup()
    t.start()
    expect(t.rates.at(-1)).toBe(SCAN_IDLE_HZ)
  })
})

describe('the throw (B04, B05)', () => {
  it('a body let go from rest falls straight, does not bounce, and says it landed once', () => {
    const t = setup()
    t.start()
    throwFrom(t, 1000, 100)
    settle(t)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    expect(air.length).toBeGreaterThan(10)
    // Never up: she does not bounce on the landing. And the sideways place does not change.
    for (let index = 1; index < air.length; index += 1) {
      expect(air[index]!.y).toBeGreaterThanOrEqual(air[index - 1]!.y)
      expect(air[index]!.x).toBe(1000)
    }
    const landed = t.frames.filter(frame => frame.events.includes('landed'))
    expect(landed).toHaveLength(1)
    expect(landed[0]).toMatchObject({ x: 1000, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    expect(t.character.status()).toMatchObject({ mode: 'stand', vx: 0, vy: 0 })
    // Nothing after the landing moves: no more frames.
    const count = t.frames.length
    t.env.advance(1)
    expect(t.frames).toHaveLength(count)
  })

  it('a throw to the right and up draws an arc, and lands to the right of where it began', () => {
    const t = setup()
    t.start()
    throwFrom(t, 400, 300, 700, -1000)
    settle(t)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    const start = 300
    expect(Math.min(...air.map(frame => frame.y))).toBeLessThan(start)
    expect(air[0]!.vx).toBeGreaterThan(0)
    expect(air[0]!.vy).toBeLessThan(0)
    const final = t.last()
    expect(final.standingOn).toEqual({ kind: 'dock' })
    expect(final.x).toBeGreaterThan(800)
    expect(final.x).toBeLessThan(1280)
  })

  it('caps the speed at 3500 points per second in length, and takes a speed that is not a number as zero', () => {
    const t = setup()
    t.start()
    throwFrom(t, 400, 300, 9000, 0)
    t.env.advance(0.05)
    for (const frame of t.frames.filter(item => item.vx !== undefined))
      expect(Math.hypot(frame.vx!, frame.vy!)).toBeLessThanOrEqual(3500 + 1e-6)
    expect(capSpeed(3000, 4000)).toEqual([2100, 2800])
    expect(capSpeed(Number.NaN, Number.POSITIVE_INFINITY)).toEqual([0, 0])
    expect(capSpeed(100, -200)).toEqual([100, -200])
  })

  it('bounces back from the side of the screen at 0.3 of the speed, and never goes past it', () => {
    const t = setup()
    t.start()
    throwFrom(t, 1200, 100, 3000, 0)
    t.env.advance(0.2)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    expect(Math.max(...air.map(frame => frame.x))).toBe(1280)
    const turned = air.find(frame => frame.vx !== undefined && frame.vx < 0)
    expect(turned).toBeDefined()
    expect(turned!.vx).toBeGreaterThan(-3000 * 0.3 - 1)
    expect(air.at(-1)!.x).toBeLessThan(1280)
  })

  it('stops the rise at the top of the screen', () => {
    const t = setup()
    t.start()
    throwFrom(t, 600, 100, 0, -3500)
    settle(t)
    // The top of the figure is at 25 at the highest, so the window top is 25 - 60 = -35.
    expect(Math.min(...t.frames.map(frame => frame.y))).toBeGreaterThanOrEqual(25 - 60 - 1e-6)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('answers a grab and a release with a frame, so the main layer gets its answer', () => {
    const t = setup()
    t.start()
    const before = t.frames.length
    t.character.grab()
    expect(t.frames.length).toBe(before + 1)
    t.character.release(0, 0, 1000, FLOOR - WINDOW_HEIGHT)
    expect(t.frames.length).toBeGreaterThan(before + 1)
  })

  it('asks for the fast scan while she is held and in the air, and the slow one on the Dock', () => {
    const t = setup()
    t.start()
    t.character.grab()
    expect(t.rates.at(-1)).toBe(SCAN_ACTIVE_HZ)
    t.character.release(0, 0, 1000, 100)
    expect(t.rates.at(-1)).toBe(SCAN_ACTIVE_HZ)
    settle(t)
    expect(t.rates.at(-1)).toBe(SCAN_IDLE_HZ)
  })
})

describe('the places to stand (B06, B07)', () => {
  it('lands on the top edge of a window that she falls on, with the sole on the edge', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    throwFrom(t, 600, 100)
    settle(t)
    expect(t.last()).toMatchObject({ standingOn: { kind: 'window', windowId: 4 }, y: 502 - WINDOW_HEIGHT, x: 600 })
    expect(t.last().events).toContain('landed')
    expect(t.rates.at(-1)).toBe(SCAN_ON_WINDOW_HZ)
  })

  it('passes up through a top edge and lands on it when she comes down', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    // Let go below the edge, moving up fast.
    throwFrom(t, 600, 800 - WINDOW_HEIGHT, 0, -2500)
    t.env.advance(0.05)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'window', windowId: 4 })
  })

  it('does not stand on a window that is narrower than 300 points, or too near the top of the screen', () => {
    const narrow: Row = { id: 5, x: 500, y: 500, w: 299, h: 300 }
    const high: Row = { id: 6, x: 700, y: 200, w: 600, h: 300 }
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([narrow, high]))
    throwFrom(t, 560, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    // The top edge at 200 leaves 198 points above it, and the figure is 238 high.
    throwFrom(t, 800, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('does not stand on the left 90 points or the right 20 points of a top edge', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    // The left edge of the box goes from 400 + 90 - 40 = 450 to 400 + 600 - 20 - 160 = 820.
    throwFrom(t, 449, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    throwFrom(t, 821, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    throwFrom(t, 450, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'window', windowId: 4 })
  })

  it('lands only on the part of an edge that no window in front hides', () => {
    const front: Row = { id: 1, x: 300, y: 400, w: 500, h: 300 }
    const back: Row = { id: 2, x: 100, y: 500, w: 1000, h: 300 }
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([front, back]))
    // The back window shows 110 points on the left (too narrow for the 120 points of the figure) and 280 on the right.
    throwFrom(t, 850, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'window', windowId: 2 })
    throwFrom(t, 200, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    throwFrom(t, 500, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'window', windowId: 1 })
  })

  it('uses only the windows of the normal layer, and skips the tiny ones', () => {
    const bar: Row = { id: 8, x: 0, y: 0, w: 1440, h: 25, layer: 25 }
    const floating: Row = { id: 9, x: 400, y: 500, w: 600, h: 300, layer: 3 }
    const tiny: Row = { id: 10, x: 400, y: 500, w: 600, h: 10 }
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([bar, floating, tiny]))
    expect(t.character.status().windows).toBe(0)
    throwFrom(t, 600, 100)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('stands at once when the release is from 24 points above to 60 points below the edge, and falls when it is farther', () => {
    const cases: Array<[feetOverEdge: number, stands: boolean]> = [
      [-24, true],
      [60, true],
      [-25, false],
      [61, false],
    ]
    for (const [offset, stands] of cases) {
      const t = setup()
      t.start()
      t.character.onSnapshot(snapshot([WINDOW_4]))
      // The box bottom is 502 on the edge, so the release puts it at 502 + offset.
      throwFrom(t, 600, 502 + offset - WINDOW_HEIGHT)
      if (stands) {
        // No "bounce": she stands at once, and no frame in the air comes before.
        expect(t.frames.filter(frame => frame.vx !== undefined), `${offset}`).toEqual([])
        expect(t.last(), `${offset}`).toMatchObject({ standingOn: { kind: 'window', windowId: 4 }, y: 502 - WINDOW_HEIGHT, events: ['landed'] })
      }
      else {
        expect(t.character.status().mode, `${offset}`).toBe('air')
        settle(t)
      }
    }
  })
})

describe('standing on a window (B08)', () => {
  it('follows the window when it is dragged, and keeps the distance from its left edge', () => {
    const t = setup()
    standOnWindow4(t)
    expect(t.last()).toMatchObject({ x: 600, y: 202 })
    const rows = (x: number) => [{ ...WINDOW_4, x }]
    // 20 points in 16 ms is 1250 points per second: a drag, not a shake.
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(420)))
    // One change: she waits to see if it is a drag.
    expect(t.last().x).toBe(600)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(440)))
    expect(t.last()).toMatchObject({ x: 640, y: 202, standingOn: { kind: 'window', windowId: 4 } })
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(460)))
    expect(t.last()).toMatchObject({ x: 660, y: 202 })
    // The window comes to rest: the drag is over, and she is still on it.
    t.env.advance(1.5)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
    expect(t.character.status().mode).toBe('stand')
    expect(t.rates.at(-1)).toBe(SCAN_ON_WINDOW_HZ)
  })

  it('goes up and down with the window, and stays on its edge', () => {
    const t = setup()
    standOnWindow4(t)
    const rows = (y: number) => [{ ...WINDOW_4, y }]
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(540)))
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(580)))
    expect(t.last()).toMatchObject({ y: 582 - WINDOW_HEIGHT, standingOn: { kind: 'window', windowId: 4 } })
  })

  it('keeps her inside the range when the window is made narrower, and lets her fall when it is too narrow', () => {
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, w: 560 }]))
    t.env.advance(0.016)
    // The right end of the range is 400 + 500 - 20 - 160 = 720. She was at 600, so she stays.
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, w: 500 }]))
    expect(t.last()).toMatchObject({ x: 600, standingOn: { kind: 'window', windowId: 4 } })
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, w: 299 }]))
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('does not follow a window that moved once, and lets her fall without a word (the keyboard, a window manager)', () => {
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, x: 700 }]))
    expect(t.last().x).toBe(600)
    t.env.advance(0.5)
    expect(t.character.status().mode).not.toBe('stand')
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    const events = t.frames.flatMap(frame => frame.events)
    expect(events).toContain('left-window')
    expect(events).not.toContain('say-close')
    expect(events).not.toContain('say-shake')
  })
})

describe('a window shakes her off (B09)', () => {
  /** A window that moves 60 points in each frame of the scan is faster than 3000 points per second. */
  function shake(t: Fixture, from: number) {
    let x = from
    t.env.advance(0.016)
    for (let index = 0; index < 4; index += 1) {
      x += 60
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x }]))
      t.env.advance(0.016)
    }
  }

  it('drops her with the speed of the window, and says it', () => {
    const t = setup()
    standOnWindow4(t)
    shake(t, 400)
    expect(t.character.status().mode).toBe('air')
    t.env.advance(0.1)
    const air = t.frames.filter(frame => frame.standingOn.kind === 'air' && frame.vx !== undefined)
    expect(air[0]!.vx).toBeGreaterThan(3000)
    expect(air[0]!.vx).toBeLessThanOrEqual(3500 + 1e-6)
    expect(t.frames.flatMap(frame => frame.events)).toContain('say-shake')
    settle(t)
  })

  it('goes back and forth: two turns in half a second throw her off', () => {
    const t = setup()
    standOnWindow4(t)
    const path = [440, 480, 520, 460, 400, 340, 400, 460]
    t.env.advance(0.05)
    for (const x of path) {
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x }]))
      t.env.advance(0.033)
      if (t.character.status().mode !== 'stand')
        break
    }
    expect(t.character.status().mode).not.toBe('stand')
    settle(t)
  })

  it('says it one time in three', () => {
    const t = setup()
    let said = 0
    for (let round = 0; round < 3; round += 1) {
      if (round === 0) {
        standOnWindow4(t)
      }
      else {
        // She is on the Dock again. Put her back on the window and wait for the follower to start over.
        t.character.onSnapshot(snapshot([WINDOW_4]))
        throwFrom(t, 600, 502 - WINDOW_HEIGHT)
        expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
      }
      const before = t.frames.length
      shake(t, 400)
      settle(t)
      said += t.frames.slice(before).flatMap(frame => frame.events).filter(event => event === 'say-shake').length
      t.env.advance(1)
    }
    expect(said).toBe(1)
  })
})

describe('the window under her goes away (B10, B11)', () => {
  it('closed: she falls and says it', () => {
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([]))
    expect(t.character.status().mode).toBe('air')
    settle(t)
    const events = t.frames.flatMap(frame => frame.events)
    expect(events).toContain('left-window')
    expect(events).toContain('say-close')
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('all the windows of the application go at once (hidden): she falls without a word', () => {
    const rows: Row[] = [WINDOW_4, { id: 5, pid: 40, x: 100, y: 300, w: 400, h: 300 }]
    const t = setup()
    standOnWindow4(t, rows)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([]))
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('another window of the application stays: it was closed, not hidden', () => {
    const rows: Row[] = [WINDOW_4, { id: 5, pid: 40, x: 100, y: 300, w: 400, h: 300 }]
    const t = setup()
    standOnWindow4(t, rows)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([rows[1] as Row]))
    settle(t)
    expect(t.frames.flatMap(frame => frame.events)).toContain('say-close')
  })

  it('a window in front hides her body: she falls after a second, and says nothing', () => {
    const cover: Row = { id: 9, x: 650, y: 100, w: 400, h: 300 }
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([cover, WINDOW_4]))
    expect(t.character.status().mode).toBe('stand')
    t.env.advance(1.2)
    expect(t.character.status().mode).not.toBe('stand')
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('a window in front that does not reach her body does not make her fall', () => {
    const aside: Row = { id: 9, x: 1100, y: 100, w: 300, h: 300 }
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([aside, WINDOW_4]))
    t.env.advance(3)
    expect(t.character.status().mode).toBe('stand')
  })

  it('a window that is not in the list for a moment does not make her fall while her desktop is not in front', () => {
    const t = setup({ ownWindowId: 77 })
    t.start()
    const own: Row = { id: 77, x: 0, y: 0, w: 200, h: 300, layer: 3 }
    t.character.onSnapshot(snapshot([own, WINDOW_4]))
    throwFrom(t, 600, 502 - WINDOW_HEIGHT)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
    // The user switches to another desktop: her own window and her window are not in the list.
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([{ id: 50, x: 0, y: 0, w: 1440, h: 900 }]))
    t.env.advance(3)
    expect(t.character.status()).toMatchObject({ away: true, mode: 'stand', ground: { kind: 'window', id: 4 } })
    // The user comes back: her window is there again, and she is still on it.
    t.character.onSnapshot(snapshot([own, WINDOW_4]))
    t.env.advance(3)
    expect(t.character.status()).toMatchObject({ away: false, mode: 'stand', ground: { kind: 'window', id: 4 } })
  })

  it('after she comes back, a window that is really gone makes her fall', () => {
    const t = setup({ ownWindowId: 77 })
    t.start()
    const own: Row = { id: 77, x: 0, y: 0, w: 200, h: 300, layer: 3 }
    t.character.onSnapshot(snapshot([own, WINDOW_4]))
    throwFrom(t, 600, 502 - WINDOW_HEIGHT)
    t.character.onSnapshot(snapshot([{ id: 50, x: 0, y: 0, w: 1440, h: 900 }]))
    t.env.advance(1)
    t.character.onSnapshot(snapshot([own]))
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })
})

describe('pushed by another window (B12)', () => {
  function drag(t: Fixture, xs: number[]) {
    for (const x of xs) {
      t.env.advance(0.016)
      t.character.onSnapshot(snapshot([{ id: 8, x, y: 600, w: 500, h: 300 }]))
    }
  }

  it('moves her sideways when the right edge of a dragged window sweeps into her body', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([{ id: 8, x: 300, y: 600, w: 500, h: 300 }]))
    // Her body is from 1040 to 1160. The window arrives with its right edge at 1040 and goes on to 1160.
    drag(t, [420, 540])
    expect(t.last().x).toBe(1000)
    drag(t, [660])
    expect(t.last()).toMatchObject({ x: 1120, standingOn: { kind: 'dock' } })
    expect(t.last().events).toContain('pushed')
  })

  it('does not push her while a game is in front', () => {
    const t = setup()
    t.start()
    t.character.setGame(true)
    t.character.onSnapshot(snapshot([{ id: 8, x: 300, y: 600, w: 500, h: 300 }]))
    drag(t, [420, 540, 660, 780])
    expect(t.last().x).toBe(1000)
  })
})

describe('a game in front (B20)', () => {
  it('a release goes straight to the Dock edge, with no frame in the air', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    t.character.setGame(true)
    throwFrom(t, 600, 502 - WINDOW_HEIGHT, 500, -800)
    expect(t.last()).toMatchObject({ x: 600, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' }, events: ['landed'] })
    expect(t.frames.some(frame => frame.vx !== undefined)).toBe(false)
    expect(t.character.status().mode).toBe('stand')
  })

  it('when a game starts while she is on a window, she goes down to the Dock at once', () => {
    const t = setup()
    standOnWindow4(t)
    t.character.setGame(true)
    expect(t.last()).toMatchObject({ standingOn: { kind: 'dock' }, y: FLOOR - WINDOW_HEIGHT })
    expect(t.frames.some(frame => frame.vx !== undefined)).toBe(false)
  })

  it('a window that goes away does not drop her in a game, and a game that ends lets her be thrown again', () => {
    const t = setup()
    t.start()
    t.character.setGame(true)
    throwFrom(t, 600, 100)
    expect(t.character.status().mode).toBe('stand')
    t.character.setGame(false)
    throwFrom(t, 600, 100)
    expect(t.character.status().mode).toBe('air')
    settle(t)
  })
})

describe('the Dock edge again (B01)', () => {
  it('goes to the Dock edge from the air, from a window, and keeps her place when no place is given', () => {
    const t = setup()
    standOnWindow4(t)
    t.character.home()
    expect(t.last()).toMatchObject({ x: 600, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    throwFrom(t, 300, 100)
    t.env.advance(0.1)
    t.character.home(900)
    expect(t.last()).toMatchObject({ x: 900, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    expect(t.character.status().mode).toBe('stand')
  })

  it('a new world with another window size keeps the middle of the window and puts the feet on the new Dock edge', () => {
    const t = setup()
    t.start()
    t.character.setWorld({
      ...WORLD,
      windowWidth: 400,
      windowHeight: 600,
      figure: { x: 80, y: 120, width: 240, height: 478 },
    })
    // The middle of the window was at 1000 + 100 = 1100. The new window is 400 wide, so it begins at 900.
    expect(t.last()).toMatchObject({ x: 900, y: FLOOR - 600, standingOn: { kind: 'dock' } })
  })

  it('a new work area moves the Dock edge, and the body stands on the new one', () => {
    const t = setup()
    t.start()
    t.character.setWorld({ ...WORLD, workArea: { x: 0, y: 25, width: 1440, height: 800 } })
    expect(t.last()).toMatchObject({ y: 25 + 800 + 2 - WINDOW_HEIGHT })
  })
})
