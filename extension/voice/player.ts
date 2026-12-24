/**
 * Plays one sound with `natsume-play` (`play.swift`), one process for each line. The program writes
 * `started <seconds> <device class>` when the sound is really heard. There is no other player: a line that
 * cannot be played stays a bubble.
 */

export interface PlayerProcess {
  /** Each line of the standard output. */
  onLine: (callback: (line: string) => void) => void
  onExit: (callback: (code: number | null) => void) => void
  kill: () => void
}

export interface PlayerClock {
  now: () => number
  setTimeout: (callback: () => void, delayMs: number) => unknown
  clearTimeout: (handle: unknown) => void
}

export interface PlayEvents {
  /** The sound is heard now. */
  started: (durationMs: number) => void
  /** The sound that was heard is over, or was stopped. */
  ended: () => void
  /** No sound was heard. */
  failed: () => void
}

/** How long a player may take until it is heard. */
export const START_WAIT_MS = 3500
/** After an output that did not start, the next lines are bubbles only for this long. */
export const OUTPUT_BACKOFF_MS = 30_000

export class Player {
  private stopCurrent: (() => void) | undefined
  private backoffUntil = 0

  constructor(private readonly spawn: (path: string) => PlayerProcess, private readonly clock: PlayerClock) {}

  get backedOff(): boolean {
    return this.clock.now() < this.backoffUntil
  }

  /** Each call ends in exactly one of `ended` after `started`, or `failed`. */
  play(path: string, events: PlayEvents): void {
    this.stop()
    if (this.backedOff) {
      events.failed()
      return
    }
    let started = false
    let over = false
    let process: PlayerProcess
    try {
      process = this.spawn(path)
    }
    catch {
      events.failed()
      return
    }
    const finish = (): void => {
      if (over)
        return
      over = true
      this.clock.clearTimeout(timer)
      if (this.stopCurrent === stop)
        this.stopCurrent = undefined
      if (started)
        events.ended()
      else
        events.failed()
    }
    const stop = (): void => {
      process.kill()
      finish()
    }
    const timer = this.clock.setTimeout(() => {
      if (over || started)
        return
      this.backoffUntil = this.clock.now() + OUTPUT_BACKOFF_MS
      stop()
    }, START_WAIT_MS)
    this.stopCurrent = stop
    process.onLine((line) => {
      const match = /^started (\d+(?:\.\d+)?)/.exec(line)
      if (!match || started || over)
        return
      started = true
      this.clock.clearTimeout(timer)
      events.started(Math.round(Number(match[1]) * 1000))
    })
    process.onExit((code) => {
      // Code 3: the file opened and the output did not start.
      if (!started && !over && code === 3)
        this.backoffUntil = this.clock.now() + OUTPUT_BACKOFF_MS
      finish()
    })
  }

  stop(): void {
    this.stopCurrent?.()
  }
}
