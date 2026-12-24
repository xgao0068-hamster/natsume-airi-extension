/**
 * How often the stage draws. While something moves it draws at 60 frames a second or a little more, and
 * while she only breathes at 30. A rate is always the rate of the display divided by a whole number, so that
 * the frames are evenly apart: 72 on a display of 144 hertz, not 60. It does not touch Pixi, so a test can
 * run it. The scene is asked in every refresh of the display, and draws when a frame is due.
 */

export type Pace = 'rest' | 'moving' | 'fast'

export const REST_FPS = 30
export const MOVING_FPS = 60
/** A throw moves her window at the rate of the display. Above this it is not worth it. */
export const FAST_FPS = 144

export interface PaceInput {
  /** She is thrown. */
  thrown: boolean
  /** Anything of these that is true is something that moves. */
  moving: readonly boolean[]
}

export function paceOf(input: PaceInput): Pace {
  if (input.thrown)
    return 'fast'
  return input.moving.includes(true) ? 'moving' : 'rest'
}

/** The rates that the stage aims at, which `governor.ts` may lower. */
export type PaceRates = Readonly<Record<Pace, number>>

const FULL_RATES: PaceRates = Object.freeze({ rest: REST_FPS, moving: MOVING_FPS, fast: FAST_FPS })

/** Every how many refreshes of a display a frame is drawn. */
export function strideOf(pace: Pace, hertz: number, rates: PaceRates = FULL_RATES): number {
  if (pace === 'moving')
    // A little room, for a display that says 59.94 or 119.88.
    return Math.max(1, Math.floor(hertz / rates.moving + 0.1))
  return Math.max(1, Math.round(hertz / rates[pace]))
}

/** How many intervals the rate of the display is read from. */
const SAMPLES = 31
/** An interval outside of this is a pause or a double call, not a refresh. */
const SHORTEST_MS = 2
const LONGEST_MS = 40
const USUAL_MS = 1000 / 60
/** The most time that one frame stands for, as after a pause. */
const MAX_DELTA_MS = 100

export function createFramePacer() {
  const intervals: number[] = []
  let refreshMs = USUAL_MS
  let seenAt: number | undefined
  let drawnAt: number | undefined

  return {
    /** The rate of the display that she is on, in hertz. */
    get hertz(): number {
      return 1000 / refreshMs
    },
    /**
     * Call it in every refresh. It returns the time since the last drawn frame when a frame is due, and
     * `undefined` when this refresh is left out.
     */
    tick(nowMs: number, pace: Pace, rates?: PaceRates): number | undefined {
      const interval = seenAt === undefined ? 0 : nowMs - seenAt
      seenAt = nowMs
      if (interval >= SHORTEST_MS && interval <= LONGEST_MS) {
        intervals.push(interval)
        if (intervals.length > SAMPLES)
          intervals.shift()
        // The middle one: a few late frames do not change it.
        refreshMs = [...intervals].sort((a, b) => a - b)[intervals.length >> 1]!
      }
      if (drawnAt === undefined) {
        drawnAt = nowMs
        return USUAL_MS
      }
      const delta = nowMs - drawnAt
      // Half a refresh of room: the times of the refreshes are not exact.
      if (delta < (strideOf(pace, 1000 / refreshMs, rates) - 0.5) * refreshMs)
        return undefined
      drawnAt = nowMs
      return Math.min(MAX_DELTA_MS, delta)
    },
  }
}

export type FramePacer = ReturnType<typeof createFramePacer>
