import type { FrameOut, HintOut } from './character'
import type { WindowSnapshot } from './window-scanner'
import type { WorldInfo } from './window-places'

import { describe, expect, it } from 'vitest'

import { capSpeed, createCharacter as createByFeet, SCAN_ACTIVE_HZ, SCAN_IDLE_HZ, SCAN_ON_WINDOW_HZ } from './character'
import { DRAG_SETTLE_SECONDS, LOOK_DOWN_SECONDS } from './character-constants'
import { K } from './physics'
import { createCharacter } from './window-places'
import { SETTLE_SECONDS } from './window-tracker'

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
  const hints: HintOut[] = []
  const character = createCharacter({
    now: () => env.now,
    after: env.after,
    every: env.every,
    log: () => {},
    emit: frame => frames.push(frame),
    scanRate: hz => rates.push(hz),
    hint: hint => hints.push(hint),
  })
  const start = (extra: Partial<WorldInfo> = {}) => character.setWorld({ ...WORLD, ...world, ...extra })
  return { env, frames, rates, hints, character, start, last: () => frames[frames.length - 1] as FrameOut }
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

  it('bounces back from the side of the screen at a part of the speed, and never goes past it', () => {
    const t = setup()
    t.start()
    throwFrom(t, 1200, 100, 3000, 0)
    t.env.advance(0.2)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    expect(Math.max(...air.map(frame => frame.x))).toBe(1280)
    const turned = air.find(frame => frame.vx !== undefined && frame.vx < 0)
    expect(turned).toBeDefined()
    expect(turned!.vx).toBeGreaterThan(-3000 * K.wallKeep - 1)
    expect(turned!.vx).toBeLessThan(-3000 * K.wallKeep * 0.7)
    expect(air.at(-1)!.x).toBeLessThan(1280)
  })

  it('stops the rise at the top of the screen', () => {
    const t = setup()
    t.start()
    throwFrom(t, 600, 100, 0, -3500)
    settle(t)
    // The system keeps the window at 25 or lower, the top of the work area.
    expect(Math.min(...t.frames.map(frame => frame.y))).toBeGreaterThanOrEqual(25 - 1e-6)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it.each([['up and left', -1500], ['up and right', 1500], ['straight up', 0]])('thrown hard %s: the window does not slide along the top of the screen', (_, vx) => {
    const t = setup()
    t.start()
    throwFrom(t, 600, 400, vx, -3000)
    settle(t)
    const air = t.frames.filter(frame => frame.vx !== undefined)
    // A window that was asked above 25 would be drawn at 25, so both count as at the top.
    expect(air.filter(frame => frame.y <= 25 + 5).length).toBeLessThanOrEqual(2)
    expect(t.frames.filter(frame => frame.impact?.kind === 'ceiling')).toHaveLength(1)
    expect(t.frames.find(frame => frame.impact?.kind === 'ceiling')!.impact!.vy).toBeLessThan(-1000)
  })

  it('says how hard it lands, and a gentle release onto an edge says no hit', () => {
    const high = setup()
    high.start()
    throwFrom(high, 600, 100)
    settle(high)
    const hard = high.frames.filter(frame => frame.impact?.kind === 'land')
    expect(hard).toHaveLength(1)
    expect(hard[0]!.events).toContain('landed')
    expect(hard[0]!.impact!.vy).toBeGreaterThan(1000)

    const gentle = setup()
    standOnWindow4(gentle)
    expect(gentle.frames.filter(frame => frame.impact)).toEqual([])
  })

  it('a release with speed near a top edge flies on, and does not stop there', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    throwFrom(t, 600, 502 - WINDOW_HEIGHT, 900, -600)
    expect(t.character.status().mode).toBe('air')
    t.env.advance(0.1)
    expect(t.character.status().x).toBeGreaterThan(660)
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
  it('follows the window from the first change with the button down, and keeps the distance from its left edge', () => {
    const t = setup()
    standOnWindow4(t)
    expect(t.last()).toMatchObject({ x: 600, y: 202 })
    const rows = (x: number) => [{ ...WINDOW_4, x }]
    // 20 points in 16 ms is 1250 points per second: a drag, not a shake.
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(420)), true)
    expect(t.last()).toMatchObject({ x: 620, y: 202, standingOn: { kind: 'window', windowId: 4 } })
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(440)), true)
    expect(t.last()).toMatchObject({ x: 640, y: 202 })
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(460)), true)
    expect(t.last()).toMatchObject({ x: 660, y: 202 })
    // The button is up: the drag is over, and she is still on the window.
    t.character.onSnapshot(snapshot(rows(460)))
    t.env.advance(1.5)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
    expect(t.character.status().mode).toBe('stand')
    expect(t.rates.at(-1)).toBe(SCAN_ON_WINDOW_HZ)
  })

  it('keeps following a quick drag below the shake threshold', () => {
    const t = setup()
    standOnWindow4(t)
    // 40 points in 16 ms is 2500 points per second, below the 3000 that shake her off.
    for (const x of [440, 480, 520, 560]) {
      t.env.advance(0.016)
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x }]), true)
    }
    expect(t.last()).toMatchObject({ x: 760, y: 202, standingOn: { kind: 'window', windowId: 4 } })
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-shake')
  })

  it('goes up and down with the window, and stays on its edge', () => {
    const t = setup()
    standOnWindow4(t)
    const rows = (y: number) => [{ ...WINDOW_4, y }]
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(540)), true)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(580)), true)
    expect(t.last()).toMatchObject({ y: 582 - WINDOW_HEIGHT, standingOn: { kind: 'window', windowId: 4 } })
  })

  it('keeps her inside the range when the window is made narrower, and lets her fall when it is too narrow', () => {
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, w: 560 }]), true)
    t.env.advance(0.016)
    // The right end of the range is 400 + 500 - 20 - 160 = 720. She was at 600, so she stays.
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, w: 500 }]), true)
    expect(t.last()).toMatchObject({ x: 600, standingOn: { kind: 'window', windowId: 4 } })
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, w: 299 }]), true)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('does not follow a window that moves with the button up, and lets her fall at once without a word (the keyboard, a window manager)', () => {
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WINDOW_4, x: 700 }]))
    expect(t.last().x).toBe(600)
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
    for (let index = 0; index < 6; index += 1) {
      x += 60
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x }]), true)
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
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x }]), true)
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
    t.character.onSnapshot(snapshot([]), false, [4])
    t.env.advance(0.6)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    const events = t.frames.flatMap(frame => frame.events)
    expect(events).toContain('left-window')
    expect(events).toContain('say-close')
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('the application is hidden, with all its windows: she falls without a word', () => {
    const rows: Row[] = [WINDOW_4, { id: 5, pid: 40, x: 100, y: 300, w: 400, h: 300 }]
    const t = setup()
    standOnWindow4(t, rows)
    t.env.advance(0.1)
    t.character.onAppHidden(40, true)
    t.character.onSnapshot(snapshot([]))
    t.env.advance(0.6)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('another window of the application stays: it was closed, not hidden', () => {
    const rows: Row[] = [WINDOW_4, { id: 5, pid: 40, x: 100, y: 300, w: 400, h: 300 }]
    const t = setup()
    standOnWindow4(t, rows)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([rows[1] as Row]), false, [4])
    t.env.advance(0.6)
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


})

describe('what counts as a drag', () => {
  const OTHER: Row = { id: 9, pid: 90, x: 20, y: 600, w: 300, h: 250 }

  /** A new list after a short time. */
  function show(t: Fixture, rows: Row[], down: boolean, seconds = 0.05) {
    t.env.advance(seconds)
    t.character.onSnapshot(snapshot(rows), down)
  }

  const onIt = { mode: 'stand', ground: { kind: 'window', id: 4 } }

  it('a slow drag with a stop in it keeps her on the window, and the drag goes on while the button is down', () => {
    const t = setup()
    standOnWindow4(t)
    show(t, [{ ...WINDOW_4, x: 405 }], true)
    // It rests for a second with the button down, and moves again.
    t.env.advance(1)
    show(t, [{ ...WINDOW_4, x: 410 }], true)
    expect(t.character.status()).toMatchObject({ ...onIt, dragging: true })
    expect(t.last().x).toBe(610)
  })

  it('the system may put the window at an edge after the release: that is part of the drag', () => {
    const t = setup()
    standOnWindow4(t)
    show(t, [{ ...WINDOW_4, x: 420 }], true)
    show(t, [{ ...WINDOW_4, x: 420 }], false)
    for (const x of [300, 150, 0])
      show(t, [{ ...WINDOW_4, x }], false, 0.1)
    expect(t.character.status()).toMatchObject({ ...onIt, dragging: true })
    expect(t.last().x).toBe(200)
    t.env.advance(DRAG_SETTLE_SECONDS + 0.01)
    expect(t.character.status()).toMatchObject({ ...onIt, dragging: false })
    // Later the keyboard moves it: that is no drag.
    show(t, [{ ...WINDOW_4, x: 500 }], false)
    expect(t.character.status().mode).not.toBe('stand')
  })

  it('a window that moves behind the front one while the button is down is an animation, not a drag', () => {
    const t = setup()
    standOnWindow4(t)
    show(t, [OTHER, WINDOW_4], false)
    const behind: Row = { id: 12, pid: 120, x: 1000, y: 100, w: 300, h: 200 }
    show(t, [OTHER, behind, WINDOW_4], false)
    show(t, [OTHER, { ...behind, x: 1010 }, WINDOW_4], true)
    expect(t.character.status()).toMatchObject({ ...onIt, dragging: false })
  })

  it('several windows that move together: a drag with the button down, something else with it up', () => {
    const mate: Row = { id: 5, pid: 40, x: 100, y: 300, w: 400, h: 300 }
    const moved = [{ ...WINDOW_4, x: 430 }, { ...mate, x: 130 }]
    const dragged = setup()
    standOnWindow4(dragged, [WINDOW_4, mate])
    show(dragged, moved, true)
    expect(dragged.character.status()).toMatchObject(onIt)
    expect(dragged.last().x).toBe(630)

    const tiled = setup()
    standOnWindow4(tiled, [WINDOW_4, mate])
    show(tiled, moved, false)
    expect(tiled.character.status().mode).not.toBe('stand')
    expect(tiled.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('a new press ends the drag that waits for its window to rest', () => {
    const t = setup()
    standOnWindow4(t)
    show(t, [{ ...WINDOW_4, x: 420 }], true)
    show(t, [{ ...WINDOW_4, x: 420 }], false)
    show(t, [{ ...WINDOW_4, x: 420 }], true)
    expect(t.character.status().dragging).toBe(false)
  })
})

describe('what became of the window under her', () => {
  const words = (t: Fixture) => t.frames.flatMap(frame => frame.events).filter(event => event === 'say-close')
  const reasons = (t: Fixture) => t.frames.flatMap(frame => frame.fell ? [frame.fell] : [])

  /** She stands on window 4, and the next list lacks it. */
  function gone(closed: number[] = [], hidden = false): Fixture {
    const t = setup()
    standOnWindow4(t)
    t.env.advance(0.1)
    if (hidden)
      t.character.onAppHidden(40, true)
    t.character.onSnapshot(snapshot([]), false, closed)
    return t
  }

  it('closed (⌘W, ⌘Q): she looks down at once, falls a beat later, and says the line', () => {
    const t = gone([4])
    expect(t.last().events).toContain('ledge-gone')
    t.env.advance(LOOK_DOWN_SECONDS - 0.05)
    expect(t.character.status().mode).toBe('stand')
    t.env.advance(0.1)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(reasons(t)).toEqual(['closed'])
    expect(words(t)).toHaveLength(1)
  })

  it('hidden (⌘H on an application with one window): the same beat, and no line', () => {
    const t = gone([], true)
    t.env.advance(LOOK_DOWN_SECONDS + 0.05)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(reasons(t)).toEqual(['app-hidden'])
    expect(words(t)).toEqual([])
  })

  it('the notice that it is hidden comes after the list: she does not wait the rest of the time', () => {
    const t = gone()
    t.env.advance(0.05)
    t.character.onAppHidden(40, true)
    t.env.advance(LOOK_DOWN_SECONDS + 0.05)
    expect(t.character.status().mode).toBe('air')
    expect(reasons(t)).toEqual(['app-hidden'])
  })

  it('elsewhere (⌘M, or a window that is only put away): one wait, then she falls without the line', () => {
    const t = gone()
    t.env.advance(SETTLE_SECONDS - 0.05)
    expect(t.character.status().mode).toBe('stand')
    t.env.advance(LOOK_DOWN_SECONDS + 0.1)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(reasons(t)).toEqual(['window-gone'])
    expect(words(t)).toEqual([])
  })

  it('an application that is shown again is not hidden any more', () => {
    const t = setup()
    standOnWindow4(t)
    t.character.onAppHidden(40, true)
    t.character.onAppHidden(40, false)
    t.character.onSnapshot(snapshot([]))
    t.env.advance(LOOK_DOWN_SECONDS + 0.1)
    expect(t.character.status().mode).toBe('stand')
  })

  it.each(['before', 'after'] as const)('a change of desktop that is told %s the window goes: to the floor, with no look down and no line', (when) => {
    const t = setup()
    standOnWindow4(t)
    if (when === 'before')
      t.character.onSpaceChange()
    t.character.onSnapshot(snapshot([]))
    if (when === 'after') {
      t.env.advance(0.1)
      t.character.onSpaceChange()
    }
    t.env.advance(SETTLE_SECONDS + 0.05)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(reasons(t)).toEqual(['space-change'])
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('ledge-gone')
    expect(words(t)).toEqual([])
  })

  it('it is back before the wait ends, as after the way into or out of full screen: she stays', () => {
    const t = gone()
    t.character.onSpaceChange()
    t.env.advance(0.7)
    t.character.onSnapshot(snapshot([WINDOW_4]))
    t.env.advance(2)
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'window', id: 4 } })
    expect(reasons(t)).toEqual([])
  })
})

describe('pushed by another window (B12)', () => {
  function drag(t: Fixture, xs: number[]) {
    for (const x of xs) {
      t.env.advance(0.016)
      t.character.onSnapshot(snapshot([{ id: 8, x, y: 600, w: 500, h: 300 }]), true)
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

// ---------------------------------------------------------------------------
// Sitting (B03, B16)
// ---------------------------------------------------------------------------

// The sit pose of the test world: the seat line is 200 points below the top of the window, and the soles are at 280. So
// the head (60) is 140 points above the seat, the legs hang 80 points below it, the bottom of the box is 100 points
// below the seat line, and the sizes of the seat rules are multiplied by 140 / 105.
const SIT = { seatY: 200, bottom: 280 }
const K_SIT = 140 / 105
const SEAT_DROP = WINDOW_HEIGHT - SIT.seatY

/** A wide window with room above it, at y = 500. She sits on its top edge. */
const WIDE: Row = { id: 4, pid: 40, x: 100, y: 500, w: 800, h: 400 }
/** A window at the top of the screen. She sits on the board below its top edge. */
const TOP: Row = { id: 5, pid: 50, x: 100, y: 25, w: 900, h: 700 }

function sitWorld(t: Fixture, rows: Row[] = [WIDE]): void {
  t.start({ sit: SIT })
  t.character.onSnapshot(snapshot(rows))
}

/** Picks her up with the pointer at (px, py) and the window at (wx, wy). The middle of the figure is 100 points right of the window. */
function hold(t: Fixture, wx: number, wy: number, px = wx + 100, py = wy + 200): void {
  t.character.grab(px, py, wx, wy)
}

/** The state of the last line that the body told. */
function lastHint(t: Fixture): HintOut | undefined {
  return t.hints[t.hints.length - 1]
}

describe('the line of the seat while she is held (B16)', () => {
  it('shows a dashed line at the top edge when her feet are near it, as wide as the board and centered under her', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    const half = 121 * K_SIT / 2
    expect(lastHint(t)).toEqual({ state: 'hint', x1: Math.round(500 - half), x2: Math.round(500 + half), y: 500 })
  })

  it('becomes solid when the pointer stays for 0.15 seconds, with no more message from the pointer', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.14)
    expect(lastHint(t)?.state).toBe('hint')
    t.env.advance(0.03)
    expect(lastHint(t)?.state).toBe('sure')
    expect(lastHint(t)).toMatchObject({ y: 500 })
  })

  it('starts the wait again when the pointer moves more than 8 points', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.1)
    t.character.drag(520, 402, 410, 202)
    t.env.advance(0.1)
    expect(lastHint(t)?.state).toBe('hint')
    t.env.advance(0.1)
    expect(lastHint(t)?.state).toBe('sure')
  })

  it('stays when the pointer moves a little, and follows the window of the pointer', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.1)
    t.character.drag(505, 402, 405, 202)
    t.env.advance(0.1)
    expect(lastHint(t)?.state).toBe('sure')
  })

  it('goes away when her feet are far from every edge, and when she is let go', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    expect(lastHint(t)?.state).toBe('hint')
    // The feet are 200 points above the edge: farther than 60 times the size.
    t.character.drag(500, 202, 400, 0)
    expect(lastHint(t)).toEqual({ state: 'off' })
    t.character.drag(500, 402, 400, 202)
    expect(lastHint(t)?.state).toBe('hint')
    t.character.release(0, 0, 400, 202)
    expect(lastHint(t)).toEqual({ state: 'off' })
  })

  it('shows nothing when the stage has not told the sit pose, or in a game, or without a window under her', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WIDE]))
    hold(t, 400, 202)
    expect(t.hints).toEqual([])

    const game = setup()
    sitWorld(game)
    game.character.setGame(true)
    hold(game, 400, 202)
    expect(game.hints).toEqual([])

    const bare = setup()
    sitWorld(bare, [])
    hold(bare, 400, 202)
    expect(bare.hints).toEqual([])
  })

  it('does not tell the same line twice', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    const count = t.hints.length
    t.character.drag(500, 402, 400, 202)
    t.character.drag(500, 402, 400, 202)
    expect(t.hints.length).toBe(count)
  })

  it('does not offer a window that is narrower than the board, nor one that a window in front hides', () => {
    const narrow = setup()
    sitWorld(narrow, [{ ...WIDE, w: 250 }])
    hold(narrow, 400, 202)
    expect(narrow.hints).toEqual([])

    const covered = setup()
    sitWorld(covered, [{ id: 9, x: 350, y: 300, w: 300, h: 150 }, WIDE])
    hold(covered, 400, 202)
    expect(covered.hints).toEqual([])
  })
})

describe('sitting on the top edge of a window (B16)', () => {
  function sit(t: Fixture, rows: Row[] = [WIDE]) {
    sitWorld(t, rows)
    hold(t, 400, 202)
    t.env.advance(0.2)
    t.character.release(0, 0, 400, 202)
  }

  const own: Row = { id: 77, x: 0, y: 0, w: 200, h: 300, layer: 3 }

  // The owner changed the rule on 2026-12-23: the stage follows the active Space.
  it('keeps the seat when the window disappears only during a Space transition', () => {
    const t = setup({ ownWindowId: own.id })
    sit(t, [own, WIDE])
    t.character.onSnapshot(snapshot([own]))
    t.env.advance(0.1)
    t.character.onSpaceChange()
    t.env.advance(0.2)
    t.character.onSnapshot(snapshot([own, WIDE]))
    t.env.advance(1.5)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: WIDE.id })
    expect(t.last().sitting).toBeDefined()
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('leaves the seat once at the same x when its window stays on the previous desktop', () => {
    const t = setup({ ownWindowId: own.id })
    sit(t, [own, WIDE])
    const x = t.last().x
    t.character.onSnapshot(snapshot([own]))
    t.env.advance(0.1)
    t.character.onSpaceChange()
    t.env.advance(0.6)
    expect(t.last().sitting).toBeDefined()
    t.env.advance(0.3)
    expect(t.character.status().mode).toBe('air')
    settle(t)
    expect(t.last()).toMatchObject({ x, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    expect(t.last().sitting).toBeUndefined()
    t.env.advance(2)
    const events = t.frames.flatMap(frame => frame.events)
    expect(events.filter(event => event === 'left-window')).toHaveLength(1)
    expect(events).not.toContain('say-close')
  })

  it('drops below the original seat when the outgoing Space slides the window sideways', () => {
    const t = setup({ ownWindowId: own.id })
    const other = { ...WIDE, id: 6, x: 1000, w: 350 }
    sit(t, [own, WIDE, other])
    const x = t.last().x
    for (const offset of [-120, -320, -620, -900]) {
      t.env.advance(0.08)
      t.character.onSnapshot(snapshot([own, { ...WIDE, x: WIDE.x + offset }, { ...other, x: other.x + offset }]))
    }
    expect(t.last().x).toBeLessThan(x)
    t.character.onSnapshot(snapshot([own]))
    t.character.onSpaceChange()
    t.env.advance(1.5)
    settle(t)
    expect(t.last()).toMatchObject({ x, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('sits when she is let go on a solid line: the seat line is on the top edge, and the frame says she sits', () => {
    const t = setup()
    sit(t)
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'window', id: 4, seatedByDrag: true }, sitting: { below: false } })
    // The bottom of the box is 100 points below the edge, so the top of the window is 500 + 100 - 300.
    expect(t.last()).toMatchObject({ x: 400, y: 500 + SEAT_DROP - WINDOW_HEIGHT, standingOn: { kind: 'window', windowId: 4 }, sitting: { below: false }, events: ['landed'] })
    expect(t.character.status().y).toBe(500 + SEAT_DROP)
  })

  it('the seat line is on the edge: the same height whatever the height of the window at the release', () => {
    const near = setup()
    sitWorld(near)
    hold(near, 400, 140)
    near.env.advance(0.2)
    near.character.release(0, 0, 400, 140)
    const far = setup()
    sitWorld(far)
    hold(far, 400, 270)
    far.env.advance(0.2)
    far.character.release(0, 0, 400, 270)
    expect(near.last().y).toBe(far.last().y)
  })

  it('a line that is not solid yet at the release means a drop as before: she stands on the edge that is near', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.05)
    t.character.release(0, 0, 400, 202)
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'window', id: 4 }, sitting: undefined })
    // She stands: the sole is on the edge, and the frame does not say she sits.
    expect(t.last().sitting).toBeUndefined()
    expect(t.character.status().y).toBe(502)
  })

  it('a throw that lands on the edge makes her stand, not sit', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 0)
    t.character.release(0, 0, 400, 0)
    settle(t)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 4 }, sitting: undefined })
    expect(t.last().sitting).toBeUndefined()
  })

  it('stands as before when the stage did not tell the sit pose', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WIDE]))
    hold(t, 400, 202)
    t.env.advance(0.2)
    t.character.release(0, 0, 400, 202)
    expect(t.character.status().sitting).toBeUndefined()
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
  })

  it('does not sit in a game: she goes to the Dock', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.2)
    t.character.setGame(true)
    t.character.release(0, 0, 400, 202)
    expect(t.character.status().ground).toEqual({ kind: 'dock' })
  })

  it('follows the window when it is dragged, keeping the distance from its left edge, and the seat line stays on the edge', () => {
    const t = setup()
    sit(t)
    const rows = (x: number, y = 500) => [{ ...WIDE, x, y }]
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(120)), true)
    expect(t.last().x).toBe(420)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(140, 520)), true)
    expect(t.last()).toMatchObject({ x: 440, y: 520 + SEAT_DROP - WINDOW_HEIGHT, sitting: { below: false }, standingOn: { kind: 'window', windowId: 4 } })
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(160, 540)), true)
    expect(t.last()).toMatchObject({ x: 460, y: 540 + SEAT_DROP - WINDOW_HEIGHT })
    t.env.advance(1.5)
    expect(t.character.status()).toMatchObject({ mode: 'stand', sitting: { below: false } })
  })

  it('keeps the whole board on the edge when the window is made narrower, and falls when the board does not fit', () => {
    const t = setup()
    sit(t)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WIDE, w: 500 }]), true)
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WIDE, w: 480 }]), true)
    // The box may go from 100 + 91.33 - 100 = 91.3 to 100 + 480 - 91.33 - 100 = 388.7.
    expect(t.last().x).toBeCloseTo(100 + 480 - (121 * K_SIT / 2 + 8 * K_SIT) - 100)
    expect(t.character.status().sitting).toBeDefined()
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot([{ ...WIDE, w: 150 }]), true)
    expect(t.character.status().mode).toBe('air')
    expect(t.character.status().sitting).toBeUndefined()
  })

  it('the window is closed: she falls and says it, with the standing pose from then on', () => {
    const t = setup()
    sit(t)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([]), false, [WIDE.id])
    t.env.advance(0.6)
    expect(t.character.status().mode).toBe('air')
    expect(t.character.status().sitting).toBeUndefined()
    settle(t)
    const events = t.frames.flatMap(frame => frame.events)
    expect(events).toContain('left-window')
    expect(events).toContain('say-close')
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
    expect(t.last().sitting).toBeUndefined()
  })

  it('a window in front that hides her legs or her body makes her fall after a second, and says nothing', () => {
    // The legs of the sit pose reach 80 points below the seat line, to y = 580. The window in front covers them.
    const cover: Row = { id: 9, x: 350, y: 540, w: 300, h: 200 }
    const t = setup()
    sit(t)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([cover, WIDE]))
    expect(t.character.status().mode).toBe('stand')
    t.env.advance(1.2)
    expect(t.character.status().mode).not.toBe('stand')
    settle(t)
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
    // She starts below the top edge of her window, so she does not land on it again: she goes down to the Dock.
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('a window in front that is below her legs does not make her fall', () => {
    const below: Row = { id: 9, x: 350, y: 600, w: 300, h: 200 }
    const t = setup()
    sit(t)
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot([below, WIDE]))
    t.env.advance(3)
    expect(t.character.status().mode).toBe('stand')
  })

  it('a window that shakes her off makes her fall with its speed', () => {
    const t = setup()
    sit(t)
    // 60 points in each frame of the scan is faster than 3000 points per second.
    t.env.advance(0.016)
    for (let i = 1; i <= 6; i++) {
      t.character.onSnapshot(snapshot([{ ...WIDE, x: 100 + 60 * i }]), true)
      t.env.advance(0.016)
    }
    t.env.advance(1 / 60)
    expect(t.character.status().mode).toBe('air')
    expect(t.frames.flatMap(frame => frame.events)).toContain('say-shake')
  })

  it('can be lifted again from the seat, and sits again on another window', () => {
    const other: Row = { id: 6, pid: 60, x: 1000, y: 300, w: 600, h: 400 }
    const t = setup()
    sit(t, [WIDE, other])
    hold(t, 400, 202)
    expect(t.character.status()).toMatchObject({ mode: 'held', sitting: undefined })
    expect(t.last().standingOn).toEqual({ kind: 'air' })
    expect(t.last().sitting).toBeUndefined()
    t.character.drag(1300, 202, 1200, 2)
    t.env.advance(0.2)
    t.character.release(0, 0, 1200, 2)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 6 }, sitting: { below: false } })
    expect(t.last().y).toBe(300 + SEAT_DROP - WINDOW_HEIGHT)
  })

  it('goes to the Dock edge with the standing pose when she is called home', () => {
    const t = setup()
    sit(t)
    t.character.home()
    expect(t.character.status()).toMatchObject({ ground: { kind: 'dock' }, sitting: undefined })
    expect(t.last().sitting).toBeUndefined()
  })

  it('a game that starts while she sits puts her on the Dock edge', () => {
    const t = setup()
    sit(t)
    t.character.setGame(true)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'dock' }, sitting: undefined })
  })
})

describe('sitting on the board below a window at the top of the screen (B16)', () => {
  function sitBelow(t: Fixture) {
    sitWorld(t, [TOP])
    hold(t, 400, -30, 500, 150)
    t.env.advance(0.2)
    t.character.release(0, 0, 400, -30)
  }

  it('shows the line at the board, 113 times the size below the top edge', () => {
    const t = setup()
    sitWorld(t, [TOP])
    hold(t, 400, -30, 500, 150)
    // 113 times the size below the edge is 176, but a window at the top of the work area has its seat line at 225.
    expect(lastHint(t)).toMatchObject({ state: 'hint', y: 25 + SIT.seatY })
  })

  it('sits on the board: the seat line is on it, and the head is in the work area', () => {
    const t = setup()
    sitBelow(t)
    expect(t.character.status().sitting).toEqual({ below: true })
    expect(t.last()).toMatchObject({ sitting: { below: true }, standingOn: { kind: 'window', windowId: 5 } })
    // The window is at the top of the work area and no higher, so the board is where the window has its seat line.
    expect(t.last().y).toBeCloseTo(25)
  })

  it('follows the window down and up, and stays on the board when the window goes above the screen', () => {
    const t = setup()
    sitBelow(t)
    const rows = (y: number) => [{ ...TOP, y }]
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(60)))
    t.env.advance(0.016)
    t.character.onSnapshot(snapshot(rows(100)))
    expect(t.last().y).toBeCloseTo(100 + 113 * K_SIT + SEAT_DROP - WINDOW_HEIGHT)
    expect(t.character.status().sitting).toEqual({ below: true })
    t.env.advance(0.1)
    t.character.onSnapshot(snapshot(rows(-10)))
    t.env.advance(2)
    expect(t.character.status()).toMatchObject({ mode: 'stand', sitting: { below: true } })
    expect(t.last().y).toBeCloseTo(25)
  })
})


// The numbers of a 1440 by 900 screen with the menu bar at the top: a work area from 37 to 900, a stage window of 270 by
// 390 points, and the top of the figure 61.2 points below the top of the window. In these cases the system holds the window
// below the menu bar, so while the pointer goes up the window stays at 37 and the head stays at 98.2, 61.2 below the top edge
// of a window that fills the screen under the menu bar.
describe('a window that touches the menu bar, with the numbers of a real screen (B16)', () => {
  const world: WorldInfo = {
    workArea: { x: 0, y: 37, width: 1440, height: 863 },
    windowWidth: 270,
    windowHeight: 390,
    windowX: 1000,
    windowY: 512,
    figure: { x: 54, y: 61.2, width: 162, height: 326.8 },
    sit: { seatY: 270, bottom: 340 },
  }
  const full: Row = { id: 7, pid: 70, x: 300, y: 37, w: 800, h: 792 }
  // Where she is held by: the pointer is this far from the corner of the window.
  const grip = { x: 137.8, y: 204 }

  it('shows the board at each stop of the pointer, and she sits on it with the window where the system allows it', () => {
    const t = setup(world)
    t.start()
    t.character.onSnapshot(snapshot([full]))
    t.character.grab(1137.8, 716, 1000, 512)
    const wx = 565
    const px = wx + grip.x
    for (const py of [206, 190, 175, 160, 145, 130, 115]) {
      // The window that the main layer reports is the real one: never above the work area.
      t.character.drag(px, py, wx, Math.max(37, py - grip.y))
      t.env.advance(0.2)
      // The board is as low as a window at the top of the work area has its seat line: 37 + 270.
      expect(lastHint(t)).toMatchObject({ state: 'sure', y: 307 })
    }
    t.character.release(0, 0, wx, 37, px, 115)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 7 }, sitting: { below: true } })
    expect(t.last().y).toBeCloseTo(37)
  })

  it('takes the board away when the pointer pulls her down from it', () => {
    const t = setup(world)
    t.start()
    t.character.onSnapshot(snapshot([full]))
    t.character.grab(1137.8, 716, 1000, 512)
    const wx = 565
    t.character.drag(wx + grip.x, 206, wx, 37)
    t.env.advance(0.2)
    expect(lastHint(t)?.state).toBe('sure')
    // The window leaves the top of the screen by more than the reach of the board.
    t.character.drag(wx + grip.x, 264, wx, 60)
    expect(lastHint(t)).toEqual({ state: 'off' })
  })
})


// Size 0.6: a stage window of 216 by 312 points, on a 2560 by 1440 screen with a menu bar of 25. The places in the window
// are worked out from `pose-anchors.json` and the stand fit of the stage. They are not measured on a machine. She is held by the collar, 166 points below the top of the window, and the top of her figure is 54 below it.
describe('she is carried to the very top of the screen (B16)', () => {
  const display = { x: 0, y: 0, width: 2560, height: 1440 }
  const world: WorldInfo = {
    workArea: { x: 0, y: 25, width: 2560, height: 1415 },
    displayBounds: [display],
    windowWidth: 216,
    windowHeight: 312,
    windowX: 2000,
    windowY: 1130,
    figure: { x: 43, y: 54, width: 130, height: 256 },
    sit: { seatY: 245, bottom: 306 },
  }
  const grip = { x: 110, y: 166 }
  const pointerX = 1200
  /** `line` is where the board is, and `windowY` is the stage window when she sits on it. */
  const cases = [
    { name: 'a full-screen window', row: { id: 31, pid: 310, ...display, w: 2560, h: 1440 }, line: 245, windowY: 0 },
    { name: 'a maximized window', row: { id: 32, pid: 320, x: 0, y: 25, w: 2560, h: 1415 }, line: 270, windowY: 25 },
    { name: 'a window at the top of the work area', row: { id: 33, pid: 330, x: 800, y: 25, w: 900, h: 700 }, line: 270, windowY: 25 },
  ]
  /** How high the stage window goes while the pointer goes up. */
  const holds = [
    { name: 'the window goes above the screen', at: (pointerY: number) => pointerY - grip.y },
    { name: 'the system holds the window at the top of the work area', at: (pointerY: number) => Math.max(25, pointerY - grip.y) },
    { name: 'the main layer holds the window at the top of the display', at: (pointerY: number) => Math.max(0, pointerY - grip.y) },
  ]

  function carry(t: Fixture, rows: Row[], pointerY: number, windowY: number): void {
    t.start()
    t.character.onSnapshot(snapshot(rows))
    t.character.grab(pointerX, 900, pointerX - grip.x, 900 - grip.y)
    t.character.drag(pointerX, pointerY, pointerX - grip.x, windowY)
    t.env.advance(0.2)
  }

  describe.each(cases)('$name', ({ row, line, windowY }) => {
    describe.each(holds)('$name', ({ at }) => {
      it.each([0, 2, 20, 60, 100, 140])('shows the line with the pointer at %i, and she sits', (pointerY) => {
        const t = setup(world)
        carry(t, [row], pointerY, at(pointerY))
        expect(lastHint(t)).toMatchObject({ state: 'sure', y: line })
        t.character.release(0, 0, pointerX - grip.x, at(pointerY), pointerX, pointerY)
        expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: row.id }, sitting: { below: true } })
        expect(t.last().y).toBeCloseTo(windowY)
      })

      it('shows no line with the pointer 200 points below the top', () => {
        const t = setup(world)
        carry(t, [row], 200, at(200))
        expect(t.hints.filter(hint => hint.state !== 'off')).toEqual([])
      })
    })
  })

  it('keeps the 22 points for a window that is not at the top of the screen', () => {
    const t = setup(world)
    carry(t, [{ id: 34, pid: 340, x: 800, y: 100, w: 900, h: 700 }], 0, 0)
    expect(t.hints.filter(hint => hint.state !== 'off')).toEqual([])
  })

  it('keeps the 22 points above a window that is not at the top while the stage window is at the top', () => {
    const t = setup(world)
    // The head is at 74, and the edge at 90 is 16 points below it.
    carry(t, [{ id: 36, pid: 360, x: 800, y: 90, w: 900, h: 700 }], 186, 20)
    expect(lastHint(t)).toMatchObject({ state: 'sure' })
  })

  it('looks only at the windows of the display of the pointer', () => {
    const second = { x: 2560, y: 0, width: 1920, height: 1080 }
    const rows: Row[] = [cases[0]!.row, { id: 35, pid: 350, x: 2560, y: 25, w: 1920, h: 1055 }]
    const t = setup({
      ...world,
      workAreas: [world.workArea, { x: 2560, y: 25, width: 1920, height: 1055 }],
      displayBounds: [display, second],
    })
    t.start()
    t.character.onSnapshot(snapshot(rows))
    t.character.grab(3400, 900, 3290, 734)
    t.character.drag(3400, 0, 3290, 0)
    t.env.advance(0.2)
    expect(lastHint(t)).toMatchObject({ state: 'sure', y: 270 })
    expect((lastHint(t) as { x1: number }).x1).toBeGreaterThanOrEqual(second.x)
    t.character.drag(1200, 0, 1090, 0)
    t.env.advance(0.2)
    expect(lastHint(t)).toMatchObject({ state: 'sure', y: 245 })
    expect((lastHint(t) as { x2: number }).x2).toBeLessThanOrEqual(display.width)
  })
})

// ---------------------------------------------------------------------------
// More than one display
// ---------------------------------------------------------------------------

// A second display to the right. It is higher than the main one, has no menu bar in its work area, and no
// Dock: the edge she stands on there is at 1080, and on the main display at 900.
const SECOND = { x: 1440, y: 0, width: 1920, height: 1080 }
const TWO = [WORLD.workArea, SECOND]
const SECOND_FLOOR = 1080 + 2

describe('the display that she is on', () => {
  it('keeps her x and changes the floor on entering and leaving native full screen', () => {
    const display = { x: 0, y: 0, width: 1440, height: 960 }
    const t = setup({ displayBounds: [display] })
    const full: Row = { id: 23, x: 0, y: 0, w: 1440, h: 960 }
    t.start()
    const x = t.last().x
    t.character.onSpaceChange()
    t.character.onSnapshot(snapshot([full]))
    expect(t.last()).toMatchObject({ x, y: 960 + 2 - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    t.character.onSpaceChange()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    expect(t.last()).toMatchObject({ x, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
  })

  it('uses independent floors on a normal display and a full-screen display', () => {
    const work = { ...SECOND, height: 1010 }
    const t = setup({ workAreas: [WORLD.workArea, work], displayBounds: [WORLD.workArea, SECOND] })
    t.start()
    t.character.onSnapshot(snapshot([{ id: 23, x: SECOND.x, y: SECOND.y, w: SECOND.width, h: SECOND.height }]))
    expect(t.last().y).toBe(FLOOR - WINDOW_HEIGHT)
    t.character.grab()
    t.character.release(0, 0, 1640, 300, 1740, 450)
    settle(t)
    expect(t.last()).toMatchObject({ x: 1640, y: SECOND_FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    t.character.onSnapshot(snapshot([WINDOW_4]))
    expect(t.last()).toMatchObject({ x: 1640, y: work.height + 2 - WINDOW_HEIGHT })
  })

  it('lands on the display of the pointer at the release, and not back on the main one', () => {
    const t = setup({ workAreas: TWO })
    t.start()
    t.character.grab()
    t.character.release(0, 0, 1640, 300, 1740, 450)
    settle(t)
    expect(t.last()).toMatchObject({ x: 1640, y: SECOND_FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
  })

  it('follows her window to another display, and falls to the Dock edge of that one', () => {
    const t = setup({ workAreas: TWO })
    standOnWindow4(t)
    for (let step = 1; step <= 35; step += 1) {
      t.env.advance(0.016)
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x: 400 + 40 * step, y: 500 + 6 * step }]), true)
    }
    expect(t.last()).toMatchObject({ x: 2000, standingOn: { kind: 'window', windowId: 4 } })
    t.env.advance(1.5)
    t.character.onSnapshot(snapshot([]), false, [4])
    t.env.advance(1)
    settle(t)
    expect(t.last()).toMatchObject({ x: 2000, y: SECOND_FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
  })

  it('takes the Dock edge of her own display, and goes to the main one when her display is gone', () => {
    const t = setup({ workAreas: TWO })
    t.start()
    t.character.grab()
    t.character.release(0, 0, 1640, 300, 1740, 450)
    settle(t)
    // A Dock shows on the second display: its edge moves, and she moves with it.
    t.start({ workAreas: [WORLD.workArea, { ...SECOND, height: 1000 }] })
    expect(t.last()).toMatchObject({ x: 1640, y: 1000 + 2 - WINDOW_HEIGHT })
    t.start({ workAreas: [WORLD.workArea] })
    expect(t.last()).toMatchObject({ x: 1280, y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
  })

  it('sits on a window of the second display', () => {
    const t = setup({ workAreas: TWO })
    sitWorld(t, [{ id: 6, pid: 60, x: 1600, y: 500, w: 800, h: 400 }])
    hold(t, 1900, 202)
    t.env.advance(0.2)
    t.character.release(0, 0, 1900, 202, 2000, 402)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 6 }, sitting: { below: false } })
    expect(t.last()).toMatchObject({ x: 1900, y: 500 + SEAT_DROP - WINDOW_HEIGHT })
  })
})

describe('the pointer at the release', () => {
  it('does not sit when the pointer moved away after the last drag call', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.2)
    expect(lastHint(t)?.state).toBe('sure')
    // 25 points to the side, and let go before the next `drag` call.
    t.character.release(0, 0, 425, 202, 525, 402)
    expect(t.character.status().sitting).toBeUndefined()
  })
})

describe('the window list is lost', () => {
  it('goes from a window to the Dock edge, and stands on no window until a new list comes', () => {
    const t = setup()
    standOnWindow4(t)
    t.character.windowsLost()
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'dock' }, windows: 0 })
    expect(t.last()).toMatchObject({ y: FLOOR - WINDOW_HEIGHT, standingOn: { kind: 'dock' } })
    throwFrom(t, 600, 502 - WINDOW_HEIGHT)
    settle(t)
    expect(t.character.status().ground).toEqual({ kind: 'dock' })
    t.character.onSnapshot(snapshot([WINDOW_4]))
    throwFrom(t, 600, 502 - WINDOW_HEIGHT)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
  })

  it('takes the line of the seat away while she is held, and she does not sit', () => {
    const t = setup()
    sitWorld(t)
    hold(t, 400, 202)
    t.env.advance(0.2)
    t.character.windowsLost()
    expect(lastHint(t)).toEqual({ state: 'off' })
    t.character.release(0, 0, 400, 202)
    expect(t.character.status().sitting).toBeUndefined()
    expect(t.character.status().ground.kind).not.toBe('window')
  })
})

describe('the slide after a landing', () => {
  /** Falls onto the Dock or a window with a sideways speed, and returns the frame of the landing and the last one. */
  function land(t: Fixture, windowX: number, windowY: number, vx: number) {
    throwFrom(t, windowX, windowY, vx, 0)
    settle(t)
    const landed = t.frames.find(frame => frame.events.includes('landed') && frame.impact?.kind === 'land')!
    t.env.advance(1)
    return { landed, last: t.last() }
  }

  it('goes on in the direction of the flight, brakes to a stop, and sends nothing more', () => {
    const t = setup()
    t.start()
    const { landed, last } = land(t, 300, 400, 600)
    expect(last.x - landed.x).toBeGreaterThan(20)
    expect(last.x - landed.x).toBeLessThan(60)
    expect(last.y).toBe(landed.y)
    expect(last.standingOn).toEqual({ kind: 'dock' })
    const after = t.frames.slice(t.frames.indexOf(landed))
    const moves = after.slice(1).map((frame, index) => frame.x - after[index]!.x)
    expect(moves.length).toBeGreaterThan(5)
    for (let index = 1; index < moves.length; index += 1)
      expect(moves[index]!).toBeLessThanOrEqual(moves[index - 1]! + 1e-6)
    const count = t.frames.length
    t.env.advance(1)
    expect(t.frames).toHaveLength(count)
  })

  it('a slow one stops at the end of the window', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    // How far the same throw flies before it lands. It depends on the feel in use.
    const drift = land(t, 500, 100, 300).landed.x - 500
    t.frames.length = 0
    // The range of the left edge of the box is 450 to 820. She lands at 813, and the slide would take her past 820.
    const { landed, last } = land(t, 813 - drift, 100, 300)
    expect(landed.x).toBeGreaterThan(805)
    expect(last.standingOn).toEqual({ kind: 'window', windowId: 4 })
    expect(last.x).toBeCloseTo(820)
  })

  it('a fast one goes off the end of the window, and she falls', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    throwFrom(t, 490, 100, 900, 0)
    settle(t)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
    t.env.advance(2)
    expect(t.frames.map(frame => frame.fell).filter(Boolean)).toContain('slid-off')
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'dock' } })
  })

  it('stops at the outer edge of the screen', () => {
    const t = setup()
    t.start()
    throwFrom(t, 950, 500, 900, 0)
    settle(t)
    t.env.advance(1)
    expect(Math.max(...t.frames.map(frame => frame.x))).toBeLessThanOrEqual(1280)
    expect(t.last()).toMatchObject({ x: 1280, standingOn: { kind: 'dock' } })
  })

  it('a very fast one hops first, under 40 points, and hops no more than twice', () => {
    const t = setup()
    t.start()
    throwFrom(t, -40, 560, 2000, 0)
    settle(t)
    const landedAt = t.frames.length - 1
    t.env.advance(2)
    const heights = t.frames.slice(landedAt).map(frame => FLOOR - WINDOW_HEIGHT - frame.y)
    expect(Math.max(...heights)).toBeGreaterThan(8)
    expect(Math.max(...heights)).toBeLessThanOrEqual(40)
    const hops = heights.filter((height, index) => height > 0 && !(heights[index - 1]! > 0)).length
    expect(hops).toBeLessThanOrEqual(2)
    expect(t.last().y).toBe(FLOOR - WINDOW_HEIGHT)
  })

  it('keeps her place on the window, so a drag of the window takes her from there', () => {
    const t = setup()
    t.start()
    t.character.onSnapshot(snapshot([WINDOW_4]))
    const { landed, last } = land(t, 500, 100, 300)
    expect(last.x).toBeGreaterThan(landed.x + 5)
    for (const x of [420, 440]) {
      t.env.advance(0.016)
      t.character.onSnapshot(snapshot([{ ...WINDOW_4, x }]), true)
    }
    expect(t.last().x).toBeCloseTo(last.x + 40)
  })

  it('ends when she is picked up', () => {
    const t = setup()
    t.start()
    throwFrom(t, 300, 400, 600, 0)
    settle(t)
    t.character.grab()
    const x = t.character.status().x
    t.env.advance(0.5)
    expect(t.character.status().x).toBe(x)
  })
})

// A 1440 by 960 display. The window in full screen covers it, and the work area starts at 25.
describe('sitting on a full-screen window', () => {
  const display = { x: 0, y: 0, width: 1440, height: 960 }
  const full: Row = { id: 23, pid: 230, x: 0, y: 0, w: 1440, h: 960 }
  const world: Partial<WorldInfo> = { displayBounds: [display], sit: SIT }

  function sitOnFull(t: Fixture, rows: Row[] = [full]) {
    t.start()
    t.character.onSnapshot(snapshot(rows))
    hold(t, 400, 0, 500, 100)
    t.env.advance(0.2)
    t.character.release(0, 0, 400, 0, 500, 100)
  }

  it('shows the line of the seat below the top edge, and she sits with her head on the screen', () => {
    const t = setup(world)
    t.start()
    t.character.onSnapshot(snapshot([full]))
    hold(t, 400, 0, 500, 100)
    t.env.advance(0.2)
    expect(lastHint(t)).toMatchObject({ state: 'sure', y: SIT.seatY })
    t.character.release(0, 0, 400, 0, 500, 100)
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'window', id: 23, fullscreen: true }, sitting: { below: true } })
    expect(t.last().y).toBeCloseTo(0)
  })

  it('does not catch a throw on its top edge', () => {
    const t = setup(world)
    t.start()
    t.character.onSnapshot(snapshot([full]))
    throwFrom(t, 400, 0, 0, -2000)
    settle(t)
    expect(t.last().standingOn).toEqual({ kind: 'dock' })
  })

  it('shows the line and keeps the seat while the toolbar of the window is out', () => {
    const toolbar: Row = { id: 24, pid: 230, x: 0, y: 0, w: 1440, h: 80 }
    const t = setup(world)
    sitOnFull(t, [toolbar, full])
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 23 }, sitting: { below: true } })
    t.env.advance(3)
    expect(t.character.status().mode).toBe('stand')
  })

  it('falls when the window leaves full screen', () => {
    const t = setup(world)
    sitOnFull(t)
    t.character.onSpaceChange()
    t.character.onSnapshot(snapshot([{ ...full, x: 100, y: 100, w: 900, h: 600 }]))
    t.env.advance(1.5)
    expect(t.character.status().sitting).toBeUndefined()
    settle(t)
    expect(t.frames.flatMap(frame => frame.events)).toContain('left-window')
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('falls when she is left on a desktop without the window', () => {
    const own: Row = { id: 77, x: 0, y: 0, w: 200, h: 300, layer: 3 }
    const t = setup({ ...world, ownWindowId: own.id })
    sitOnFull(t, [own, full])
    t.character.onSnapshot(snapshot([own]))
    t.character.onSpaceChange()
    t.env.advance(1.5)
    settle(t)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'dock' }, sitting: undefined })
  })
})

// ---------------------------------------------------------------------------
// What may and may not take her off the board
// ---------------------------------------------------------------------------

describe('staying on the board of a full-screen window or of one at the top of the screen', () => {
  const display = { x: 0, y: 0, width: 1440, height: 960 }
  const full: Row = { id: 23, pid: 230, x: 0, y: 0, w: 1440, h: 960 }
  const world: Partial<WorldInfo> = { displayBounds: [display], sit: SIT }
  /** A window over the right part of the screen, where she sits at x = 500. It is far less than half of the screen. */
  const popup: Row = { id: 60, pid: 600, x: 300, y: 100, w: 500, h: 400 }
  /** A window of another application over two thirds of the screen. */
  const cover: Row = { id: 61, pid: 610, x: 0, y: 0, w: 1440, h: 640 }

  function onFull(extra: Partial<WorldInfo> = {}) {
    const t = setup({ ...world, ...extra })
    t.start()
    t.character.onSnapshot(snapshot([full]))
    hold(t, 400, 0, 500, 100)
    t.env.advance(0.2)
    t.character.release(0, 0, 400, 0, 500, 100)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 23, board: true }, sitting: { below: true } })
    return t
  }

  /** Gives a new list after a short time. */
  function show(t: Fixture, rows: Row[], seconds = 0.1, down = false, closed: number[] = []) {
    t.env.advance(seconds)
    t.character.onSnapshot(snapshot(rows), down, closed)
  }

  const seated = { mode: 'stand', ground: { kind: 'window', id: 23 }, sitting: { below: true } }
  const reasons = (t: Fixture) => t.frames.flatMap(frame => frame.fell ? [frame.fell] : [])

  // Old code: `windowMoved` started the fall itself when the new seat did not fit, before anything was checked again.
  it('keeps the seat through a moment of wrong geometry', () => {
    const t = onFull()
    show(t, [{ ...full, w: 1200, h: 800 }])
    t.character.setWorld({ ...WORLD, ...world })
    show(t, [full])
    t.env.advance(2)
    expect(t.character.status()).toMatchObject(seated)
    expect(reasons(t)).toEqual([])
  })

  // Old code: the screen did not look full screen for a moment, so the edge was above the work area: `no-room-above`.
  it('does not move or fall when the screen does not look full screen for a moment', () => {
    const t = onFull()
    const y = t.last().y
    show(t, [{ ...full, x: 40 }])
    t.character.setWorld({ ...WORLD, ...world })
    expect(t.character.status()).toMatchObject(seated)
    expect(t.last().y).toBe(y)
    show(t, [full])
    t.env.advance(2)
    expect(t.character.status()).toMatchObject(seated)
    expect(t.last().y).toBe(y)
  })

  // Old code: any window that touched her body covered her, at the check of every second.
  it('keeps the seat under a popup, a notice, and a small window over her', () => {
    const t = onFull()
    show(t, [popup, full])
    t.env.advance(3)
    show(t, [{ id: 62, pid: 620, x: 400, y: 150, w: 300, h: 80 }, popup, full])
    t.env.advance(3)
    expect(t.character.status()).toMatchObject(seated)
    expect(reasons(t)).toEqual([])
  })

  // Old code: two changes in a row were a drag, and a fast one shook her off.
  it('is not shaken by a window that changes several times in a row', () => {
    const t = onFull()
    for (const x of [300, -300, 300, -300])
      show(t, [{ ...full, x }], 0.016, true)
    show(t, [full], 0.016)
    t.env.advance(2)
    expect(t.character.status()).toMatchObject(seated)
    expect(reasons(t)).toEqual([])
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-shake')
  })

  it('keeps the seat when the window is missing for less than the wait', () => {
    const t = onFull()
    show(t, [])
    show(t, [full], 0.7)
    t.env.advance(2)
    expect(t.character.status()).toMatchObject(seated)
    expect(reasons(t)).toEqual([])
  })

  it('keeps the seat when the window list is lost and soon comes back', () => {
    const t = onFull()
    t.character.windowsLost()
    show(t, [full], 0.5)
    t.env.advance(2)
    expect(t.character.status()).toMatchObject(seated)
  })

  it('falls a beat after the window is closed', () => {
    const t = onFull()
    show(t, [], 0.1, false, [full.id])
    t.env.advance(LOOK_DOWN_SECONDS - 0.05)
    expect(t.character.status()).toMatchObject(seated)
    t.env.advance(0.1)
    expect(t.character.status().sitting).toBeUndefined()
    expect(reasons(t)).toEqual(['closed'])
  })

  it('falls without the line when its application is hidden', () => {
    const t = onFull()
    t.character.onAppHidden(full.pid!, true)
    show(t, [])
    t.env.advance(1)
    expect(t.character.status().sitting).toBeUndefined()
    expect(reasons(t)).toEqual(['app-hidden'])
    expect(t.frames.flatMap(frame => frame.events)).not.toContain('say-close')
  })

  it('falls when the window leaves full screen and stays so', () => {
    const t = onFull()
    show(t, [{ ...full, x: 100, y: 100, w: 900, h: 600 }])
    t.env.advance(1)
    expect(t.character.status().sitting).toBeUndefined()
    expect(reasons(t)).toEqual(['left-full-screen'])
  })

  it('falls when she is left on another desktop', () => {
    const t = onFull()
    t.character.onSpaceChange()
    show(t, [])
    t.env.advance(1)
    expect(t.character.status().sitting).toBeUndefined()
    expect(reasons(t)).toEqual(['space-change'])
  })

  it('falls when another window covers at least half of hers', () => {
    const t = onFull()
    show(t, [cover, full])
    t.env.advance(1)
    expect(t.character.status().sitting).toBeUndefined()
    expect(reasons(t)).toEqual(['covered'])
  })

  it('falls when a game starts, and tells why', () => {
    const t = onFull()
    t.character.setGame(true)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'dock' } })
    expect(reasons(t)).toEqual(['game'])
  })
})

describe('the reason why she left a window', () => {
  it('goes with the frame of the fall on an ordinary window too, and only once', () => {
    const t = setup()
    standOnWindow4(t)
    t.character.windowsLost()
    expect(t.frames.filter(frame => frame.fell).map(frame => frame.fell)).toEqual(['windows-lost'])
  })
})

describe('the notice that the window under her is gone', () => {
  const OTHER: Row = { id: 9, pid: 90, x: 0, y: 700, w: 300, h: 190 }
  const noticed = (t: Fixture) => t.frames.filter(frame => frame.events.includes('ledge-gone'))

  it('comes at once for a closed window, while she still stands', () => {
    const t = setup()
    standOnWindow4(t, [WINDOW_4, OTHER])
    t.character.onSnapshot(snapshot([OTHER]), false, [4])
    expect(noticed(t)).toHaveLength(1)
    expect(noticed(t)[0]?.standingOn).toEqual({ kind: 'window', windowId: 4 })
    t.env.advance(1)
    expect(t.frames.some(frame => frame.events.includes('left-window'))).toBe(true)
    expect(noticed(t)).toHaveLength(1)
  })

  it('comes after the wait for a window that is neither closed nor hidden', () => {
    const t = setup()
    standOnWindow4(t, [WINDOW_4, OTHER])
    t.character.onSnapshot(snapshot([OTHER]))
    t.env.advance(SETTLE_SECONDS - 0.05)
    expect(noticed(t)).toEqual([])
    t.env.advance(0.1)
    expect(noticed(t)).toHaveLength(1)
  })

  it('does not come when the window is back at once', () => {
    const t = setup()
    standOnWindow4(t, [WINDOW_4, OTHER])
    t.character.onSnapshot(snapshot([OTHER]))
    t.env.advance(0.05)
    t.character.onSnapshot(snapshot([WINDOW_4, OTHER]))
    t.env.advance(1)
    expect(noticed(t)).toEqual([])
  })

  it('does not come for a change of desktop', () => {
    const t = setup()
    standOnWindow4(t, [WINDOW_4, OTHER])
    t.character.onSnapshot(snapshot([OTHER]))
    t.env.advance(0.05)
    t.character.onSpaceChange()
    t.env.advance(1)
    expect(noticed(t)).toEqual([])
  })
})

describe('the full-screen mark of a frame', () => {
  const DISPLAY = { x: 0, y: 0, width: 1440, height: 900 }

  it('is on while a window covers her display, and off again', () => {
    const t = setup({ displayBounds: [DISPLAY] })
    t.start()
    expect(t.last().fullscreen).toBeUndefined()
    t.character.onSnapshot(snapshot([{ id: 7, x: 0, y: 0, w: 1440, h: 900 }]))
    expect(t.last().fullscreen).toBe(true)
    t.character.onSnapshot(snapshot([WINDOW_4]))
    expect(t.last().fullscreen).toBeUndefined()
  })

  // A new body process after a restart: the main layer has forgotten the mark until a frame brings it.
  it('is told by a new process, whether the windows or the world come first', () => {
    const worldFirst = setup({ displayBounds: [DISPLAY] })
    worldFirst.start()
    worldFirst.character.onSnapshot(snapshot([{ id: 7, x: 0, y: 0, w: 1440, h: 900 }]))
    expect(worldFirst.last().fullscreen).toBe(true)

    const windowsFirst = setup({ displayBounds: [DISPLAY] })
    windowsFirst.character.onSnapshot(snapshot([{ id: 7, x: 0, y: 0, w: 1440, h: 900 }]))
    windowsFirst.start()
    expect(windowsFirst.frames[0]?.fullscreen).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Her feet stay where they are at every size (PRO-1689)
// ---------------------------------------------------------------------------

/** The world of the size 1.5: a window of 300 by 450 points, with the figure and the seat line 1.5 times as far. */
const LARGER = { windowWidth: 300, windowHeight: 450, figure: { x: 60, y: 90, width: 180, height: 358 }, sit: { seatY: 300, bottom: 420 } }

describe('a new size (PRO-1689)', () => {
  // Old code: her place on a window was the left edge of the box, so her feet went half the change of the width.
  it('leaves her feet where they are on a window', () => {
    const t = setup()
    standOnWindow4(t)
    const feet = t.character.status().x + 100
    t.character.setWorld({ ...WORLD, ...LARGER })
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: 4 })
    expect(t.character.status().x + 150).toBe(feet)
    // The sole is 2 points above the bottom of the box, on the top edge at 500.
    expect(t.character.status().y).toBe(502)
  })

  // Old code: `no-room-above` dropped her as she grew. Now only a window that comes up does.
  it('keeps her on a high window that she sits on, and a window that comes up still drops her', () => {
    const t = setup()
    const high = { ...WIDE, y: 230 }
    sitWorld(t, [high])
    hold(t, 400, -68)
    t.env.advance(0.2)
    t.character.release(0, 0, 400, -68)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 4 }, sitting: { below: false } })
    // The head is now 210 points above the seat line: 20 points below the top of the screen, behind the menu bar.
    t.character.setWorld({ ...WORLD, ...LARGER })
    t.env.advance(1)
    expect(t.character.status()).toMatchObject({ ground: { kind: 'window', id: 4 }, sitting: { below: false } })
    expect(t.character.status().x + 150).toBe(500)
    expect(t.character.status().y - 150).toBe(230)
    t.character.onSnapshot(snapshot([{ ...high, y: 200 }]))
    t.env.advance(0.5)
    expect(t.frames.flatMap(frame => frame.fell ? [frame.fell] : [])).toEqual(['no-room-above'])
  })

  it('tells her feet, and the middle of the seat line while she sits', () => {
    const env = new Env()
    const frames: FrameOut[] = []
    const character = createByFeet({ now: () => env.now, after: env.after, every: env.every, log: () => {}, scanRate: () => {}, emit: frame => frames.push(frame) })
    const { windowX: _x, windowY: _y, ...world } = WORLD
    character.setWorld({ ...world, sit: SIT, feetX: 500, feetY: 900 })
    expect(frames.at(-1)).toMatchObject({ x: 500, y: 900, standingOn: { kind: 'dock' } })
    character.onSnapshot(snapshot([WIDE]))
    character.grab(500, 402, 500, 500)
    env.advance(0.2)
    character.release(0, 0, 500, 500)
    expect(frames.at(-1)).toMatchObject({ x: 500, y: WIDE.y, sitting: { below: false } })
  })
})
