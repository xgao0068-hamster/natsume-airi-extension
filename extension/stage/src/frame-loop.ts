/**
 * Asks for the refreshes of the display that are needed, and draws the frames that are due.
 *
 * While something moves it sees every refresh. While she only breathes it sleeps on a timer from one frame to
 * the next: a page that asks for every refresh makes the browser work at the rate of the display, 144 times a
 * second on a fast one, for 30 pictures. What begins ends the sleep at once (`wake`, or a faster pace), so the
 * first frame of it comes at the next refresh. It does not touch the page, so a test can run it.
 */

import type { Pace, PaceRates } from './frame-rate'

import { createFramePacer } from './frame-rate'

/** A frame of a rest that comes later than this many of its intervals is counted as late. */
const LATE = 1.25

/** What the loop needs of the page. */
export interface LoopHost {
  /** As `requestAnimationFrame`: the callback gets the time of the refresh. */
  requestFrame: (callback: (refreshMs: number) => void) => number
  cancelFrame: (frame: number) => void
  setTimer: (callback: () => void, delayMs: number) => unknown
  clearTimer: (timer: unknown) => void
  /** The clock of the times that `requestFrame` gives. */
  now: () => number
}

export interface FrameLoopOptions {
  host: LoopHost
  rates: () => PaceRates
  /**
   * Draws a frame, with the time since the last one and the time that it is drawn for, which may be a little
   * after now. It sets the pace of the next one.
   */
  draw: (deltaMs: number, atMs: number) => void
  /**
   * Told of each refresh that is seen, of each sleep, of each frame that came early because something
   * began while she was at rest, and of each frame of a rest that came late, for the numbers of the preview
   * and of `stage-stats`. After a sleep it is also told how long after its end the timer ran (`timerLate`),
   * and how long the refresh that was then asked for took to come (`refreshWait`), each in milliseconds.
   */
  count?: (what: 'refresh' | 'sleep' | 'woken' | 'late' | 'timerLate' | 'refreshWait', ms?: number) => void
}

export function createFrameLoop(options: FrameLoopOptions) {
  const { host } = options
  const pacer = createFramePacer()
  let pace: Pace = 'moving'
  /** Something began: the next frame is due as of something that moves. */
  let woken = false
  let running = false
  let frame: number | undefined
  let timer: unknown
  /** The refresh before the next one is seen too. */
  let follows = false
  /** When the sleep that runs is to end. */
  let wakeAt = 0
  /** When the refresh at the end of a sleep was asked for. */
  let askedAt: number | undefined

  const ask = (): void => {
    frame = host.requestFrame(onRefresh)
  }

  /** Ends a sleep. A refresh that is asked for already, or that is being handled now, needs nothing. */
  const rouse = (): void => {
    if (timer === undefined)
      return
    host.clearTimer(timer)
    timer = undefined
    ask()
  }

  const onTimer = (): void => {
    timer = undefined
    askedAt = host.now()
    options.count?.('timerLate', Math.max(0, askedAt - wakeAt))
    ask()
  }

  function onRefresh(refreshMs: number): void {
    frame = undefined
    if (!running)
      return
    options.count?.('refresh')
    const slept = askedAt
    askedAt = undefined
    if (slept !== undefined)
      options.count?.('refreshWait', host.now() - slept)
    let sleep = 0
    try {
      const deltaMs = pacer.tick(refreshMs, woken && pace === 'rest' ? 'moving' : pace, options.rates(), follows, woken ? undefined : slept)
      if (deltaMs !== undefined) {
        if (woken && pace === 'rest')
          options.count?.('woken')
        else if (pace === 'rest' && deltaMs > 1000 / options.rates().rest * LATE)
          options.count?.('late')
        woken = false
        options.draw(deltaMs, pacer.drawnAt!)
      }
      sleep = woken ? 0 : pacer.sleepMs(host.now(), pace, options.rates())
    }
    finally {
      // A frame that failed does not end the loop. The frame may have stopped the loop, or started it anew.
      if (running && frame === undefined) {
        follows = sleep === 0
        if (follows) {
          ask()
        }
        else {
          options.count?.('sleep')
          wakeAt = host.now() + sleep
          timer = host.setTimer(onTimer, sleep)
        }
      }
    }
  }

  return {
    /** The rate of the display, as it was last read. */
    get hertz(): number {
      return pacer.hertz
    },
    get pace(): Pace {
      return pace
    },
    set pace(next: Pace) {
      pace = next
      if (next !== 'rest')
        rouse()
    },
    /** Something begins, and the pace of it is not known until it is drawn. */
    wake(): void {
      woken = true
      rouse()
    },
    start(): void {
      if (running)
        return
      running = true
      follows = false
      ask()
    },
    stop(): void {
      running = false
      if (frame !== undefined)
        host.cancelFrame(frame)
      if (timer !== undefined)
        host.clearTimer(timer)
      frame = timer = askedAt = undefined
    },
  }
}

export type FrameLoop = ReturnType<typeof createFrameLoop>
