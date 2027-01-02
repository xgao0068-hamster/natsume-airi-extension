import type { FrameOut, TripCommand, TripReport } from './character'
import type { WindowSnapshot } from './window-scanner'

import { describe, expect, it } from 'vitest'

import { WALK } from './walk'
import type { WorldInfo } from './window-places'
import { createCharacter } from './window-places'

// The test world of `trip.test.ts`, with the way of one cycle of her step. The middle of her body is 100 from
// the left of the window, and she starts with it at 1100.
const STRIDE = 45
const WORLD: WorldInfo = {
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  windowWidth: 200,
  windowHeight: 300,
  windowX: 1000,
  windowY: 380,
  figure: { x: 40, y: 60, width: 120, height: 238 },
  sit: { seatY: 220, bottom: 290 },
  displayBounds: [{ x: 0, y: 0, width: 1440, height: 900 }],
  stride: STRIDE,
}
const AREA = WORLD.workArea
const FLOOR = 902

/** The window in front of all the others, out of the way. */
const FRONT = { id: 9, x: 1100, y: 700, w: 320, h: 150 }
/** Its top edge is 300 points over the floor. The box goes from 650 to 1020 on it. */
const LOW = { id: 6, x: 600, y: 600, w: 600, h: 250 }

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
    inTheWay: () => {},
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
  const phases = () => reports.map(report => report.phase)
  const ended = () => phases().some(phase => phase === 'arrived' || phase === 'failed' || phase === 'interrupted')
  /** Waits until the trip has ended, and until she is still. */
  function finish(): void {
    for (let i = 0; i < 2000 && !ended(); i++)
      advance(1 / 60)
    advance(2)
  }
  const go = (command: Partial<TripCommand> & { x: number }) =>
    character.go({ id: 1, area: AREA, on: 'floor', pose: 'stand', ...command })
  /** Forgets what happened, after she was brought to a place. */
  function forget(): void {
    frames.length = 0
    reports.length = 0
  }
  return { character, frames, reports, advance, finish, go, forget, phases, rows: (list: Row[]) => character.onSnapshot(snapshot(list)) }
}

type Setup = ReturnType<typeof setup>

/** The middle of her body, from the left of the screen. */
const middle = (t: Setup): number => t.character.status().x + 100

/** She stands on `LOW` with the middle of her body at 900. */
function onWindow(): Setup {
  const t = setup([FRONT, LOW])
  t.go({ x: 900, on: 'window' })
  t.finish()
  expect(t.character.status().ground).toMatchObject({ kind: 'window', id: LOW.id })
  t.forget()
  return t
}

/** After a stop she stays where she is, and no frame says that she walks. */
function stays(t: Setup): void {
  const { x, y } = t.character.status()
  const sent = t.frames.length
  t.advance(3)
  expect(t.character.status()).toMatchObject({ x, y })
  expect(t.frames.slice(sent).some(frame => frame.walk !== undefined)).toBe(false)
  expect(t.frames[t.frames.length - 1]?.walk).toBeUndefined()
}

describe('a walk on the Dock edge', () => {
  it('takes the way of two hops on foot, with the window and the step in one frame', () => {
    const t = setup()
    t.go({ x: 700 })
    expect(t.reports[0]).toMatchObject({ phase: 'walk', ms: expect.any(Number) })
    t.finish()
    expect(t.phases()).toEqual(['walk', 'arrived'])
    expect(Math.abs(middle(t) - 700)).toBeLessThanOrEqual(STRIDE / 2)
    const walked = t.frames.filter(frame => frame.walk !== undefined)
    expect(walked.length).toBeGreaterThan(300)
    // It starts and ends with both feet together, and goes in the loop between.
    expect(walked[0]!.walk).toMatchObject({ loop: false, pace: 'usual' })
    expect(walked[walked.length - 1]!.walk).toMatchObject({ phase: 0, loop: false })
    expect(walked.some(frame => frame.walk!.loop)).toBe(true)
    for (const frame of walked) {
      expect(frame).toMatchObject({ y: FLOOR - 300, own: true, standingOn: { kind: 'dock' }, walk: { dir: -1 } })
      // The frame of the step is the way of the window: the planted foot does not move on the screen.
      expect(frame.walk!.phase).toBeCloseTo(((1000 - frame.x) / STRIDE) % 1, 6)
    }
    expect(t.frames.some(frame => frame.standingOn.kind === 'air')).toBe(false)
  })

  it('hops as before when the size of her step is not known', () => {
    const t = setup([], { stride: undefined })
    t.go({ x: 700 })
    expect(t.phases()).toEqual(['crouch'])
  })

  it('takes no walk while it is told so: it hops there, and a way asked for by itself fails', () => {
    const t = setup()
    t.go({ x: 700, noWalk: true })
    expect(t.phases()).toEqual(['crouch'])
    t.finish()
    expect(t.frames.some(frame => frame.walk !== undefined)).toBe(false)
    t.forget()
    t.go({ x: 300, on: 'here', noWalk: true })
    expect(t.reports).toMatchObject([{ phase: 'failed', reason: 'no-place' }])
  })

  it('walks a way that was asked for by itself, and stops on the screen', () => {
    const t = setup()
    t.go({ x: 3000, on: 'here' })
    t.finish()
    expect(t.phases()).toEqual(['walk', 'arrived'])
    expect(middle(t)).toBeGreaterThan(1100)
    expect(middle(t)).toBeLessThanOrEqual(1440)
  })

  it('stops once on the way to look round', () => {
    const t = setup()
    t.go({ x: 600, pause: true })
    t.finish()
    expect(t.phases()).toEqual(['walk', 'pause', 'walk', 'arrived'])
    expect(Math.abs(middle(t) - 600)).toBeLessThanOrEqual(STRIDE)
  })

  it.each([
    ['held', (t: Setup) => t.character.grab(t.character.status().x + 100, 700, t.character.status().x, 602)],
    ['home', (t: Setup) => t.character.home()],
    ['game', (t: Setup) => t.character.setGame(true)],
    ['space-change', (t: Setup) => t.character.onSpaceChange()],
    ['windows-lost', (t: Setup) => t.character.windowsLost()],
    ['world-changed', (t: Setup) => t.character.setWorld({ ...WORLD })],
    ['stopped', (t: Setup) => t.character.stopTrip(1)],
    ['tired', (t: Setup) => t.character.stopTrip(1, true)],
    ['fullscreen', (t: Setup) => t.rows([{ id: 5, x: 0, y: 0, w: 1440, h: 900 }])],
  ] as const)('stops at once: %s', (reason, act) => {
    const t = setup()
    t.go({ x: 600 })
    t.advance(2)
    const before = t.character.status().x
    expect(before).toBeLessThan(1000)
    act(t)
    expect(t.reports[t.reports.length - 1]).toEqual({ id: 1, phase: 'interrupted', reason })
    // Not even one more step.
    expect(t.character.status().x).toBe(before)
    stays(t)
  })
})

describe('a walk on the top edge of a window', () => {
  it.each([
    ['window-moved', [FRONT, { ...LOW, x: 620 }]],
    ['window-gone', [FRONT]],
    // A window in front now hides the end of the way.
    ['window-moved', [{ id: 12, x: 1050, y: 500, w: 200, h: 200 }, FRONT, LOW]],
  ] as const)('stops at once: %s', (reason, rows) => {
    const t = onWindow()
    t.go({ x: 1050, on: 'window' })
    t.advance(1.5)
    expect(t.frames.some(frame => frame.walk !== undefined)).toBe(true)
    t.rows([...rows])
    expect(t.reports[t.reports.length - 1]).toEqual({ id: 1, phase: 'interrupted', reason })
  })

  it('stops inside the edge, looks down, and stays when nothing else was chosen', () => {
    const t = onWindow()
    t.go({ x: 1200, on: 'window' })
    t.finish()
    expect(t.phases()).toEqual(['walk', 'edge', 'arrived'])
    expect(t.character.status().x).toBeLessThanOrEqual(1020)
    expect(1020 - t.character.status().x).toBeLessThan(STRIDE)
    expect(t.character.status().ground).toMatchObject({ kind: 'window', id: LOW.id })
  })

  it('does not walk off the screen on a window that hangs over its side', () => {
    const t = setup([FRONT, { ...LOW, w: 1200 }])
    t.go({ x: 900, on: 'window' })
    t.finish()
    t.forget()
    t.go({ x: 3000, on: 'here' })
    t.finish()
    expect(t.phases()).toContain('walk')
    expect(middle(t)).toBeGreaterThan(1100)
    expect(middle(t)).toBeLessThanOrEqual(1440)
  })

  it('goes a little way back from the end', () => {
    const t = onWindow()
    t.go({ x: 1200, on: 'window', edge: 'back' })
    t.finish()
    expect(t.phases()).toEqual(['walk', 'edge', 'walk', 'arrived'])
    expect(t.character.status().x).toBeLessThan(1020 - (WALK.back - 1) * STRIDE)
  })

  it('sits down at the end', () => {
    const t = onWindow()
    t.go({ x: 1200, on: 'window', edge: 'sit' })
    t.finish()
    expect(t.reports[t.reports.length - 1]).toEqual({ id: 1, phase: 'arrived', sat: true })
    expect(t.character.status().sitting).toBeDefined()
  })

  it('jumps down from the end', () => {
    const t = onWindow()
    t.go({ x: 1200, on: 'window', edge: 'down' })
    t.finish()
    expect(t.phases()).toEqual(['walk', 'edge', 'crouch', 'arrived'])
    expect(t.character.status()).toMatchObject({ mode: 'stand', ground: { kind: 'dock' } })
  })

  it('walks to the end before she goes down to the Dock edge', () => {
    const t = onWindow()
    t.go({ x: 1350 })
    expect(t.phases()).toEqual(['walk'])
    t.finish()
    expect(t.phases()).toEqual(['walk', 'edge', 'crouch', 'arrived'])
    expect(t.character.status().ground).toMatchObject({ kind: 'dock' })
  })

  it('sits down where she is when she is tired on the way', () => {
    const t = onWindow()
    t.go({ x: 1050, on: 'window' })
    t.advance(2)
    const before = t.character.status().x
    t.character.stopTrip(1, true)
    expect(t.reports[t.reports.length - 1]).toEqual({ id: 1, phase: 'interrupted', reason: 'tired', sat: true })
    expect(t.character.status().sitting).toBeDefined()
    expect(Math.abs(t.character.status().x - before)).toBeLessThanOrEqual(40)
  })
})
