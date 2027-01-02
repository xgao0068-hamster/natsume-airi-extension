/**
 * Whether the beat of the sound has held long enough to move to it. A browser that you picked may play a song,
 * and also a talk or a video, and the system does not say which. So she moves only after a beat that was there
 * all the time for a while, and stops soon after it is gone.
 */
import type { Scheduler } from './say'

/** The beat has to hold this long. */
export const STEADY_SECONDS = 8
/** A break that is shorter than this is none: the tracker says "none" for a moment when it moves over. */
export const GRACE_SECONDS = 2.5

export interface Steady {
  /** What the tracker just said: a beat, or that there is none. */
  heard: (beat: boolean) => void
  /** Nothing is heard any more. */
  reset: () => void
}

export function createSteady(time: Scheduler, changed: (steady: boolean) => void): Steady {
  /** Since when a beat has been there. */
  let since: number | undefined
  let steady = false
  let cancel: (() => void) | undefined

  const reset = (): void => {
    cancel?.()
    cancel = undefined
    since = undefined
    if (!steady)
      return
    steady = false
    changed(false)
  }

  return {
    heard(beat) {
      if (!beat) {
        if (since !== undefined)
          cancel ??= time.after(GRACE_SECONDS, reset)
        return
      }
      cancel?.()
      cancel = undefined
      since ??= time.now()
      if (!steady && time.now() - since >= STEADY_SECONDS) {
        steady = true
        changed(true)
      }
    },
    reset,
  }
}
