/**
 * How often the stage draws. While something moves it draws at 60 frames a second or a little more, and
 * while she only breathes at 30. A rate is always the rate of the display divided by a whole number, so that
 * the frames are evenly apart: 72 on a display of 144 hertz, not 60. It does not touch Pixi, so a test can
 * run it. It is asked in a refresh of the display, and says whether a frame is due. While she only breathes,
 * it also says for how long the refreshes may go by unseen (see `frame-loop.ts`).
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

/**
 * The rates that the stage aims at, which `governor.ts` may lower. With `uneven`, the rest rate is kept on a
 * display that it does not divide: 24 of 60 hertz draws after 2 and after 3 refreshes in turn, not every 3.
 */
export type PaceRates = Readonly<Record<Pace, number>> & { readonly uneven?: boolean }

const FULL_RATES: PaceRates = Object.freeze({ rest: REST_FPS, moving: MOVING_FPS, fast: FAST_FPS })

/** Every how many refreshes of a display a frame is drawn. */
export function strideOf(pace: Pace, hertz: number, rates: PaceRates = FULL_RATES): number {
  if (pace === 'moving')
    // A little room, for a display that says 59.94 or 119.88.
    return Math.max(1, Math.floor(hertz / rates.moving + 0.1))
  const stride = hertz / rates[pace]
  // A little room here too: 59.94 hertz at 20 a second is every 3 refreshes.
  if (pace === 'rest' && rates.uneven && Math.abs(stride - Math.round(stride)) > 0.05)
    return Math.max(1, stride)
  return Math.max(1, Math.round(stride))
}

/** How many intervals the rate of the display is read from. */
const SAMPLES = 31
/** An interval outside of this is a pause or a double call, not a refresh. */
const SHORTEST_MS = 2
const LONGEST_MS = 40
const USUAL_MS = 1000 / 60
/** The most time that one frame stands for, as after a pause. */
const MAX_DELTA_MS = 100
/** After this long the rate of the display is read again, for she may be on another one by now. */
const READ_AGAIN_MS = 5000
/** How many refreshes in a row are read then: more than half of the samples, so that a new rate wins. */
const READ_AGAIN_SAMPLES = 17
/** A sleep ends this long after the last refresh that is left out, so that the next one seen is the due one. */
const WAKE_AFTER_MS = 1
/**
 * No sleep reaches further than this from the last drawn frame, or lasts longer: on the Mac a timer is later the
 * longer it sleeps. At 30, 24 and 20 frames a second it came 8, 16.5 and 22.7 ms late.
 */
const LONGEST_SLEEP_MS = 30

export function createFramePacer() {
  const intervals: number[] = []
  let refreshMs = USUAL_MS
  let seenAt: number | undefined
  let drawnAt: number | undefined
  /** The time that the next frame is counted from. An uneven rate keeps it apart from that of the last frame. */
  let countFrom = 0
  /** The samples since the last full reading, and when that was. */
  let fresh = 0
  let readAt = Number.NEGATIVE_INFINITY

  return {
    /** The rate of the display that she is on, in hertz. */
    get hertz(): number {
      return 1000 / refreshMs
    },
    /** The time that the last frame was drawn for. */
    get drawnAt(): number | undefined {
      return drawnAt
    },
    /**
     * Call it in a refresh. It returns the time since the last drawn frame when a frame is due, and
     * `undefined` when this refresh is left out. `follows` says that the refresh before this one was seen too.
     * Only then is the time between the two one refresh, which the rate of the display is read from.
     *
     * `askedAtMs` is given for the refresh that was asked for at the end of a sleep. It may come at once, with
     * the time of a refresh that began before it was asked for. When the frame is due at the refresh after that
     * one, it is drawn at once, for the time of that refresh, so that the frames stay evenly apart.
     */
    tick(nowMs: number, pace: Pace, rates?: PaceRates, follows = true, askedAtMs?: number): number | undefined {
      const interval = seenAt === undefined || !follows ? 0 : nowMs - seenAt
      seenAt = nowMs
      if (interval >= SHORTEST_MS && interval <= LONGEST_MS) {
        intervals.push(interval)
        if (intervals.length > SAMPLES)
          intervals.shift()
        // The middle one: a few late frames do not change it.
        refreshMs = [...intervals].sort((a, b) => a - b)[intervals.length >> 1]!
        fresh += 1
        if (fresh >= READ_AGAIN_SAMPLES) {
          fresh = 0
          readAt = nowMs
        }
      }
      if (drawnAt === undefined) {
        drawnAt = countFrom = nowMs
        return USUAL_MS
      }
      const stride = strideOf(pace, 1000 / refreshMs, rates)
      const even = Number.isInteger(stride)
      // Some room, as the times of the refreshes are not exact: half of one, and more when a frame may be due
      // half way between two.
      const from = even ? drawnAt : countFrom
      const least = (stride - (even ? 0.5 : 0.6)) * refreshMs
      let at = nowMs
      if (at - from < least) {
        if (askedAtMs === undefined || nowMs >= askedAtMs || nowMs + refreshMs - from < least)
          return undefined
        at = nowMs + refreshMs
      }
      countFrom = even ? at : Math.max(countFrom + stride * refreshMs, at - refreshMs)
      const delta = at - drawnAt
      drawnAt = at
      return Math.min(MAX_DELTA_MS, delta)
    },
    /**
     * For how long no refresh needs to be seen, counted from now. It is 0 when the next one does: something
     * moves, or the rate of the display has to be read.
     */
    sleepMs(nowMs: number, pace: Pace, rates?: PaceRates): number {
      if (pace !== 'rest' || drawnAt === undefined || intervals.length < SAMPLES || nowMs - readAt >= READ_AGAIN_MS)
        return 0
      // The end of the sleep is counted from the last drawn frame, so that a late timer does not add up.
      const stride = strideOf(pace, 1000 / refreshMs, rates)
      // How many refreshes after the last drawn frame the next one is due.
      const due = Math.ceil(((Number.isInteger(stride) ? drawnAt : countFrom) - drawnAt) / refreshMs + stride - 0.6)
      const end = drawnAt + (due - 1) * refreshMs + WAKE_AFTER_MS
      const wait = Math.min(end, Math.min(drawnAt, nowMs) + LONGEST_SLEEP_MS) - nowMs
      if (wait <= SHORTEST_MS)
        return 0
      // A reading is made of refreshes in a row.
      fresh = 0
      return wait
    },
  }
}

export type FramePacer = ReturnType<typeof createFramePacer>
