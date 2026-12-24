/**
 * How much the stage lets itself cost. On the battery she breathes at a lower rate, and the light on her hair
 * and cloth goes. When a frame takes too long to make, that light goes first too. When it still does, or on a
 * low battery, she also moves at a lower rate and the extra motion stops. It reads the charge and the time of
 * the frames only. It does not touch the page, so a test can run it.
 */

export type Tier = 'full' | 'plain' | 'saving' | 'low'

export interface Rates {
  rest: number
  moving: number
  fast: number
  /** The skirt, the hair of the side directions, and the speed lines. */
  extras: boolean
  /** The pieces of the soft hair and hem (see `soft.ts`). */
  segments: boolean
  /** The air that moves her while she stands. It costs a little in every frame. */
  breeze: boolean
  /** The light on her hair and cloth (see `material-light.ts`). It draws those meshes a second time. */
  sheen: boolean
}

export const RATES: Readonly<Record<Tier, Readonly<Rates>>> = Object.freeze({
  full: Object.freeze({ rest: 30, moving: 60, fast: 144, extras: true, segments: true, breeze: true, sheen: true }),
  plain: Object.freeze({ rest: 30, moving: 60, fast: 144, extras: true, segments: true, breeze: true, sheen: false }),
  saving: Object.freeze({ rest: 20, moving: 60, fast: 60, extras: true, segments: true, breeze: false, sheen: false }),
  low: Object.freeze({ rest: 20, moving: 30, fast: 60, extras: false, segments: false, breeze: false, sheen: false }),
})

/** A battery at or under this share, and not on the charger, is low. */
export const LOW_BATTERY = 0.2
/** Frames that take longer than this on the average, for `HEAVY_AFTER_MS`, are too much for the machine. */
export const HEAVY_FRAME_MS = 12
export const HEAVY_AFTER_MS = 3000
/** It goes back up when they take less than this for `LIGHT_AFTER_MS`. */
export const LIGHT_FRAME_MS = 7
export const LIGHT_AFTER_MS = 20_000
/** The time constant of the average of the frame times. */
const AVERAGE_MS = 1000

export interface Battery {
  charging: boolean
  /** From 0 to 1. */
  level: number
}

export function createGovernor() {
  let battery: Battery | undefined
  let average = 0
  let lastAt: number | undefined
  let since: number | undefined
  /** How many steps the slow frames have taken it down: none, the light, or all that is extra. */
  let heavy = 0
  let toward = 0

  return {
    /** The charge of the machine, or `undefined` when it has no battery or does not say. */
    setBattery(next: Battery | undefined): void {
      battery = next
    },
    /** Takes the time that the last drawn frame took to make. */
    frame(costMs: number, nowMs: number): void {
      const gap = lastAt === undefined ? 0 : nowMs - lastAt
      lastAt = nowMs
      // After a pause, the old average says nothing.
      if (!(gap >= 0) || gap > 1000) {
        since = undefined
        return
      }
      average += (costMs - average) * (1 - Math.exp(-gap / AVERAGE_MS))
      const step = average > HEAVY_FRAME_MS && heavy < 2 ? 1 : average < LIGHT_FRAME_MS && heavy > 0 ? -1 : 0
      // A change of direction starts the wait anew.
      if (step !== toward)
        since = undefined
      toward = step
      since = step ? since ?? nowMs : undefined
      if (since !== undefined && nowMs - since >= (step > 0 ? HEAVY_AFTER_MS : LIGHT_AFTER_MS)) {
        heavy += step
        since = undefined
      }
    },
    get tier(): Tier {
      const draining = battery !== undefined && !battery.charging
      if (heavy === 2 || (draining && battery!.level <= LOW_BATTERY))
        return 'low'
      if (draining)
        return 'saving'
      return heavy ? 'plain' : 'full'
    },
  }
}

export type Governor = ReturnType<typeof createGovernor>
