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
  /** Draws a frame, with the time since the last one. It sets the pace of the next one. */
  draw: (deltaMs: number) => void
  /**
   * Told of each refresh that is seen, of each sleep, and of each frame that came early because something
   * began while she was at rest, for the numbers of the preview and of `stage-stats`.
   */
  count?: (what: 'refresh' | 'sleep' | 'woken') => void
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
    ask()
  }

  function onRefresh(refreshMs: number): void {
    frame = undefined
    if (!running)
      return
    options.count?.('refresh')
    let sleep = 0
    try {
      const deltaMs = pacer.tick(refreshMs, woken && pace === 'rest' ? 'moving' : pace, options.rates(), follows)
      if (deltaMs !== undefined) {
        if (woken && pace === 'rest')
          options.count?.('woken')
        woken = false
        options.draw(deltaMs)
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
      frame = timer = undefined
    },
  }
}

export type FrameLoop = ReturnType<typeof createFrameLoop>
