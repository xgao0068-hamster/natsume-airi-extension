import type { Pace } from './frame-rate'

import { describe, expect, it } from 'vitest'

import { createFrameLoop } from './frame-loop'
import { RATES } from './governor'

/**
 * A display and its timers on a made-up clock. A frame that is asked for comes at the next refresh, and gets
 * the time of it, as `requestAnimationFrame` does.
 */
function setup(hertz = 144, options: { lateMs?: number } = {}) {
  let now = 0
  let refresh = 1000 / hertz
  /** A refresh of the display. */
  let next = refresh
  let asked: ((time: number) => void) | undefined
  let timer: { at: number, run: () => void } | undefined
  /** The pace that each drawn frame finds that she has. */
  let found: Pace = 'rest'
  const draws: Array<{ at: number, delta: number }> = []
  const seen = { refresh: 0, sleep: 0, woken: 0, late: 0, timerLate: 0, refreshWait: 0 }
  /** The milliseconds that came with the counts. */
  const waited = { timerLate: 0, refreshWait: 0 }

  const loop = createFrameLoop({
    host: {
      requestFrame: (callback) => {
        expect(asked).toBeUndefined()
        asked = callback
        return 1
      },
      cancelFrame: () => { asked = undefined },
      setTimer: (run, delayMs) => {
        expect(timer).toBeUndefined()
        timer = { at: now + delayMs + (options.lateMs ?? 0), run }
        return timer
      },
      clearTimer: () => { timer = undefined },
      now: () => now,
    },
    rates: () => RATES.full,
    draw: (delta) => {
      draws.push({ at: now, delta })
      loop.pace = found
    },
    count: (what, ms = 0) => {
      seen[what] += 1
      if (what === 'timerLate' || what === 'refreshWait')
        waited[what] += ms
    },
  })

  /** Runs the display and the timers up to a time. */
  function until(end: number): void {
    for (;;) {
      if (timer && timer.at <= Math.min(next, end)) {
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
    waited,
    draws,
    until,
    perSecond,
    get now() { return now },
    get pending() { return { frame: asked !== undefined, timer: timer !== undefined } },
    find(pace: Pace) { found = pace },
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

describe('what a late timer costs, for the account of the stage (PRO-1275)', () => {
  it('counts how late the timer comes, how long the refresh after it takes, and the frames that are late', () => {
    const f = setup(60, { lateMs: 25 })
    f.loop.start()
    f.until(2000)
    const before = { ...f.seen }
    const waited = { ...f.waited }
    f.until(3000)
    const timers = f.seen.timerLate - before.timerLate

    // The timer runs past the refresh that was due, and the frame comes a refresh after it.
    expect(timers).toBeGreaterThan(15)
    expect(f.seen.late - before.late).toBeGreaterThan(15)
    expect((f.waited.timerLate - waited.timerLate) / timers).toBeCloseTo(25, 6)
    expect((f.waited.refreshWait - waited.refreshWait) / (f.seen.refreshWait - before.refreshWait)).toBeCloseTo(50 - 1000 / 60 - 1 - 25, 6)
  })

  it('counts no late frame while the timers are on time', () => {
    const f = setup(60)
    f.loop.start()
    f.until(3000)
    expect(f.seen.timerLate).toBeGreaterThan(30)
    expect(f.seen.late).toBe(0)
  })
})
