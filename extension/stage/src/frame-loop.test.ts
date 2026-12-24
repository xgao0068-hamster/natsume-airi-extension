import type { Pace } from './frame-rate'

import { describe, expect, it } from 'vitest'

import { createFrameLoop } from './frame-loop'
import { RATES } from './governor'

/**
 * A display and its timers on a made-up clock. A frame that is asked for comes at the next refresh, and gets
 * the time of it, as `requestAnimationFrame` does.
 *
 * With `atOnce`, a frame that is asked for after a refresh that nothing was asked for comes at once, with the
 * time of that refresh. `lateMs` makes the timers late, by each of these in turn.
 */
function setup(hertz = 144, options: { rest?: number, atOnce?: boolean, lateMs?: number[] } = {}) {
  const rates = { ...RATES.full, rest: options.rest ?? RATES.full.rest, uneven: false }
  let now = 0
  let refresh = 1000 / hertz
  /** A refresh of the display. */
  let next = refresh
  let asked: ((time: number) => void) | undefined
  let timer: { at: number, run: () => void } | undefined
  /** The pace that each drawn frame finds that she has. */
  let found: Pace = 'rest'
  /** When each frame was drawn, the time since the last one, and the time that it was drawn for. */
  const draws: Array<{ at: number, delta: number, for: number }> = []
  const seen = { refresh: 0, sleep: 0, woken: 0, late: 0, timerLate: 0, refreshWait: 0 }
  /** The last refresh, and whether a frame was given for it. */
  const last = { at: 0, given: true }
  /** A frame that comes at once. */
  let due = false
  let timers = 0

  const loop = createFrameLoop({
    host: {
      requestFrame: (callback) => {
        expect(asked).toBeUndefined()
        asked = callback
        due = options.atOnce === true && !last.given
        return 1
      },
      cancelFrame: () => { asked = undefined },
      setTimer: (run, delayMs) => {
        expect(timer).toBeUndefined()
        const late = options.lateMs?.[timers++ % options.lateMs.length] ?? 0
        timer = { at: now + delayMs + late, run }
        return timer
      },
      clearTimer: () => { timer = undefined },
      now: () => now,
    },
    rates: () => rates,
    draw: (delta, atMs) => {
      draws.push({ at: now, delta, for: atMs })
      loop.pace = found
    },
    count: (what) => { seen[what] += 1 },
  })

  /** Runs the display and the timers up to a time. */
  function until(end: number): void {
    for (;;) {
      if (due && asked) {
        const callback = asked
        asked = undefined
        due = false
        last.given = true
        callback(last.at)
      }
      else if (timer && timer.at <= Math.min(next, end)) {
        const { at, run } = timer
        now = at
        timer = undefined
        run()
      }
      else if (next <= end) {
        now = next
        next += refresh
        const callback = asked
        asked = undefined
        last.at = now
        last.given = callback !== undefined
        callback?.(now)
      }
      else {
        break
      }
    }
    now = end
  }

  /** What happens in a time after this one, for each second of it. */
  function perSecond(seconds: number) {
    const before = { draws: draws.length, ...seen }
    until(now + seconds * 1000)
    return {
      draws: (draws.length - before.draws) / seconds,
      refreshes: (seen.refresh - before.refresh) / seconds,
      wakeups: (seen.refresh - before.refresh + seen.sleep - before.sleep) / seconds,
      sleeps: (seen.sleep - before.sleep) / seconds,
    }
  }

  return {
    loop,
    seen,
    draws,
    until,
    perSecond,
    get now() { return now },
    get pending() { return { frame: asked !== undefined, timer: timer !== undefined } },
    find(pace: Pace) { found = pace },
    uneven() { rates.uneven = true },
    display(value: number) {
      refresh = 1000 / value
      next = now + refresh
    },
    /** Runs on until the frame after this one is drawn. */
    nextDraw() {
      const count = draws.length
      while (draws.length === count)
        until(now + 0.5)
      return draws[count]!
    },
  }
}

describe('what standing still costs (PRO-1275)', () => {
  it('on 144 hertz sees 30-odd refreshes a second, not 144, and draws 28.8 frames, evenly apart', () => {
    const f = setup(144)
    f.loop.start()
    f.until(1000)
    const first = f.draws.length
    const rate = f.perSecond(20)

    // Each drawn frame updates the models once, so this is also how often the meshes are worked out again.
    expect(rate.draws).toBeGreaterThan(28.5)
    expect(rate.draws).toBeLessThan(29.1)
    // One refresh for each frame, and now and then a reading of the rate of the display.
    expect(rate.refreshes).toBeLessThan(33)
    expect(rate.wakeups).toBeLessThan(62)
    for (const frame of f.draws.slice(first + 1))
      expect(frame.delta).toBeCloseTo(5000 / 144, 6)
  })

  it('on 60 hertz sees about half of the refreshes, and draws 30 frames a second', () => {
    const f = setup(60)
    f.loop.start()
    f.until(2000)
    const rate = f.perSecond(20)

    expect(rate.draws).toBeCloseTo(30, 0)
    expect(rate.refreshes).toBeLessThan(33)
  })

  it('sees every refresh while something moves, and sleeps again after it', () => {
    const f = setup(144)
    f.find('moving')
    f.loop.start()
    f.until(1000)
    const moving = f.perSecond(10)
    expect(moving.refreshes).toBeCloseTo(144, 0)
    expect(moving.draws).toBeCloseTo(72, 0)
    expect(moving.sleeps).toBe(0)

    f.find('rest')
    f.until(f.now + 100)
    expect(f.perSecond(2).refreshes).toBeLessThan(33)
  })

  it.each([[60, 144, 28.8], [144, 60, 30]])('reads the rate anew after a move from %d to %d hertz', (from, to, rate) => {
    const f = setup(from)
    f.loop.start()
    f.until(2000)
    f.display(to)
    f.until(9000)
    expect(f.perSecond(20).draws).toBeCloseTo(rate, 0)
  })
})

describe('the first frame of what begins (PRO-1275)', () => {
  it('comes at the next refresh, out of a sleep, and the full rate follows it', () => {
    const f = setup(144)
    f.loop.start()
    f.until(1000)
    const last = f.nextDraw()
    f.until(last.at + 15)
    expect(f.pending).toEqual({ frame: false, timer: true })

    f.find('moving')
    f.loop.wake()
    expect(f.pending).toEqual({ frame: true, timer: false })
    const first = f.nextDraw()
    // The third refresh after the last frame, which is the first one after the wake, not the fifth.
    expect(first.delta).toBeCloseTo(3000 / 144, 6)
    expect(f.nextDraw().delta).toBeCloseTo(2000 / 144, 6)
  })

  it('ends a sleep when the pace itself gets faster', () => {
    const f = setup(144)
    f.loop.start()
    f.until(1000)
    const last = f.nextDraw()
    f.until(last.at + 15)

    f.loop.pace = 'moving'
    f.find('moving')
    expect(f.nextDraw().delta).toBeCloseTo(3000 / 144, 6)
  })

  it('counts the frames that come early for something that began at rest (PRO-1275)', () => {
    const f = setup(60)
    f.loop.start()
    f.until(1000)
    f.nextDraw()
    expect(f.seen.woken).toBe(0)
    f.loop.wake()
    f.nextDraw()
    expect(f.seen.woken).toBe(1)
    f.nextDraw()
    expect(f.seen.woken).toBe(1)
    expect(f.loop.hertz).toBeCloseTo(60, 0)
  })

  it('leaves nothing behind when it stops, and draws again after a start', () => {
    const f = setup(144)
    f.loop.start()
    f.until(1000)
    f.nextDraw()
    f.loop.stop()
    expect(f.pending).toEqual({ frame: false, timer: false })
    // A wake of a stopped loop asks for nothing.
    f.loop.wake()
    expect(f.pending).toEqual({ frame: false, timer: false })
    const count = f.draws.length
    f.until(f.now + 1000)
    expect(f.draws).toHaveLength(count)

    f.loop.start()
    expect(f.perSecond(1).draws).toBeGreaterThan(27)
  })
})

describe('a frame that is asked for after a sleep and comes at once (PRO-1275)', () => {
  // The timers come late by about what was measured on the Mac at each rate, and not by the same each time.
  it.each([
    [30, [4, 8, 12, 6], 2],
    [24, [12, 17, 21, 15], 2.5],
    [20, [18, 23, 27, 20], 3],
  ])('at %i a second on 60 hertz, with timers late by %j ms, takes about one refresh a frame', (rest, lateMs, stride) => {
    const f = setup(60, { rest, atOnce: true, lateMs })
    if (rest === 24)
      f.uneven()
    f.loop.start()
    f.until(2000)
    const before = { draws: f.draws.length, late: f.seen.late }
    const rate = f.perSecond(20)

    expect(rate.draws).toBeCloseTo(rest, 0)
    // The reading of the rate of the display every five seconds adds 17 refreshes each time.
    expect(rate.refreshes).toBeLessThan(rest + 5)
    expect(f.seen.late - before.late).toBe(0)
    for (const frame of f.draws.slice(before.draws)) {
      // An uneven rate draws after 2 and after 3 refreshes in turn.
      expect(frame.delta).toBeGreaterThan(Math.floor(stride) * 1000 / 60 - 0.1)
      expect(frame.delta).toBeLessThan(Math.ceil(stride) * 1000 / 60 + 0.1)
    }
  })

  it('takes the time of the refresh that the frame stands for, not that of the late timer', () => {
    const f = setup(60, { atOnce: true, lateMs: [8] })
    f.loop.start()
    f.until(2000)
    const from = f.draws.length
    f.until(3000)
    const refresh = 1000 / 60
    for (const frame of f.draws.slice(from))
      expect(frame.for / refresh).toBeCloseTo(Math.round(frame.for / refresh), 6)
  })
})
