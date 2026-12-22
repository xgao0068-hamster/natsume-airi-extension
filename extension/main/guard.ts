import type { Clock, Logger, LogValue } from './ports'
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

  function reportSlow(name: string, elapsedMs: number, detail: Record<string, LogValue>): void {
    const now = clock.now()
    const key = [name, ...Object.values(detail)].join(' ')
    const last = lastLogged.get(key)
    if (last && now - last.at < logIntervalMs) {
      last.skipped += 1
      return
    }
    const skipped = last?.skipped ?? 0
    lastLogged.set(key, { at: now, skipped: 0 })
    logger.warn(logLine('slow-callback', { name, ...detail, ms: elapsedMs, budgetMs, ...(skipped > 0 ? { skipped } : {}) }))
  }

  function reportError(name: string, error: unknown): void {
    logger.warn(logLine('callback-error', { name, error: errorName(error) }))
  }

  /**
   * `describe` adds fields to the line of a slow call, such as the type of a message. It is read after the
   * call, and only for a slow one. The values are names from fixed lists, never a text from outside.
   */
  return function guard<TArgs extends unknown[]>(
    name: string,
    callback: (...args: TArgs) => unknown,
    describe?: () => Record<string, LogValue>,
  ): (...args: TArgs) => void {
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
        reportSlow(name, elapsedMs, describe?.() ?? {})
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
