/**
 * Counts and times what a frame is made of, for the offline preview and for `npm run measure:stage`. It is
 * off unless one of them turns it on, and then each part is also a `performance.measure` for the profiler of
 * the browser. It does not touch the page, so a test can run it.
 */

/** A window event whose detail is `true` or `false` turns the numbers on or off. */
export const STATS_EVENT = 'natsume:stats'
/** Only the offline 'frames' mode asks for a sample at the end of every draw. */
export const FRAME_EVENT = 'natsume:frame'
/** While they are on, the stage sends this event about once a second, with a `StatsReport`. */
export const STATS_REPORT_EVENT = 'natsume:stats-report'

export interface StatsReport {
  /** The time that the numbers are of. */
  seconds: number
  /** By part: how often it ran, and the time that it took in all. */
  parts: Record<string, { calls: number, ms: number }>
}

/** The numbers go out this often. */
export const REPORT_EVERY_MS = 1000

export function createMeter(options: {
  now: () => number
  mark?: (name: string, start: number, end: number) => void
}) {
  let on = false
  let since = 0
  let parts: StatsReport['parts'] = {}

  function add(name: string, ms: number): void {
    const part = parts[name] ??= { calls: 0, ms: 0 }
    part.calls += 1
    part.ms += ms
  }

  /** Starts to time a part. The function that it returns ends it. */
  function start(name: string): () => void {
    if (!on)
      return () => {}
    const from = options.now()
    return () => {
      const to = options.now()
      add(name, to - from)
      options.mark?.(name, from, to)
    }
  }

  return {
    get on(): boolean {
      return on
    },
    set on(value: boolean) {
      on = value
      since = options.now()
      parts = {}
    },
    start,
    /** Counts something that takes no time of its own, or a wait of this long. */
    count(name: string, ms = 0): void {
      if (on)
        add(name, ms)
    },
    /** Times every call of a method. A target that has no such method is left as it is. */
    timeCalls(target: object | undefined, key: string, name: string): void {
      const object = target as Record<string, unknown> | undefined
      const run = object?.[key]
      if (!object || typeof run !== 'function')
        return
      object[key] = function (this: unknown, ...args: unknown[]): unknown {
        const done = start(name)
        try {
          return run.apply(this, args)
        }
        finally {
          done()
        }
      }
    },
    /** The numbers since the last report, when one is due, or at once with `due`. */
    report(due = false): StatsReport | undefined {
      const now = options.now()
      if (!on || (!due && now - since < REPORT_EVERY_MS))
        return undefined
      const report = { seconds: (now - since) / 1000, parts }
      since = now
      parts = {}
      return report
    },
  }
}

export type Meter = ReturnType<typeof createMeter>
