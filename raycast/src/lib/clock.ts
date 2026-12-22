/** The part of the timer API that the library uses. Tests give a manual clock. */
export type TimerId = unknown

export interface Clock {
  now: () => number
  setTimeout: (callback: () => void, ms: number) => TimerId
  clearTimeout: (id: TimerId) => void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: id => globalThis.clearTimeout(id as ReturnType<typeof globalThis.setTimeout>),
}

/** Waits for a time on the given clock. */
export function sleep(clock: Clock, ms: number): Promise<void> {
  return new Promise((resolve) => {
    clock.setTimeout(resolve, ms)
  })
}
