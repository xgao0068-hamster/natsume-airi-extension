import type { Clock, Logger } from './ports'
import { errorName, logLine } from './ports'

export interface GuardOptions {
  clock: Clock
  logger: Logger
  /** A callback that runs longer than this is logged. The default is 5 ms. */
  budgetMs?: number
  /** At most one slow-callback line per name in this time. The default is one second. */
  logIntervalMs?: number
}

export const CALLBACK_BUDGET_MS = 5

/**
 * Wraps a callback of the main layer so that it is timed and cannot throw into the host.
 *
 * The main process is shared with the official app. A slow callback here slows the
 * official app too. A callback that takes more than the budget gets one log line, with
 * its name and its time and nothing else. A burst of slow calls of one name is
 * summed up in one line per interval.
 *
 * The timer covers the synchronous part of the callback. An async callback is wrapped
 * for its error too.
 */
export function createGuard(options: GuardOptions) {
  const { clock, logger } = options
  const budgetMs = options.budgetMs ?? CALLBACK_BUDGET_MS
  const logIntervalMs = options.logIntervalMs ?? 1000
  const lastLogged = new Map<string, { at: number, skipped: number }>()

  function reportSlow(name: string, elapsedMs: number): void {
    const now = clock.now()
    const last = lastLogged.get(name)
    if (last && now - last.at < logIntervalMs) {
      last.skipped += 1
      return
    }
    const skipped = last?.skipped ?? 0
    lastLogged.set(name, { at: now, skipped: 0 })
    logger.warn(logLine('slow-callback', { name, ms: elapsedMs, budgetMs, ...(skipped > 0 ? { skipped } : {}) }))
  }

  function reportError(name: string, error: unknown): void {
    logger.warn(logLine('callback-error', { name, error: errorName(error) }))
  }

  return function guard<TArgs extends unknown[]>(name: string, callback: (...args: TArgs) => unknown): (...args: TArgs) => void {
    return (...args: TArgs) => {
      const started = clock.now()
      try {
        const result = callback(...args)
        if (result instanceof Promise)
          result.catch(error => reportError(name, error))
      }
      catch (error) {
        reportError(name, error)
      }
      const elapsedMs = clock.now() - started
      if (elapsedMs > budgetMs)
        reportSlow(name, elapsedMs)
    }
  }
}

export type Guard = ReturnType<typeof createGuard>

/**
 * Returns a clock whose timer callbacks run in the guard: timed, and not able to throw into the host.
 *
 * Give it to every module that sets timers, so a callback of a timer has the same 5 ms
 * rule as a callback from a socket.
 */
export function guardClock(clock: Clock, guard: Guard, name = 'timer'): Clock {
  return {
    now: () => clock.now(),
    setTimeout: (callback, delayMs) => clock.setTimeout(guard(name, callback), delayMs),
    clearTimeout: handle => clock.clearTimeout(handle),
  }
}
