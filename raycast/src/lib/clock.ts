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

/** Wake on cancellation without leaving a timer or an abort listener behind. */
export function sleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    function wake() {
      clock.clearTimeout(timer)
      signal?.removeEventListener('abort', wake)
      resolve()
    }
    const timer = clock.setTimeout(wake, ms)
    signal?.addEventListener('abort', wake, { once: true })
    if (signal?.aborted)
      wake()
  })
}
