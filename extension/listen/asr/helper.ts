/**
 * The client of the native helpers (`docs/speech-helpers.md`): a ready line, then one JSON request per line
 * and one answer per request, in order. An answer has no request number, so one request runs at a time, and
 * a process that did not answer in time is ended.
 */
import type { Scheduler } from '../../watch/say'
import type { Child, Spawn, SpawnOptions } from './process'

import { parseLine } from './process'

export interface HelperOptions {
  spawn: Spawn
  time: Scheduler
  command: string
  args: () => readonly string[]
  spawnOptions?: SpawnOptions
  /** How long the program may take to load its model. */
  readySeconds: number
}

/** `reason` is the error of the helper, `exit`, or `timeout`. */
export class HelperError extends Error {
  readonly reason: string

  constructor(reason: string) {
    super(reason)
    this.name = 'HelperError'
    this.reason = reason
  }
}

interface Waiting {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: HelperError) => void
}

interface Running {
  child: Child
  args: string
  ready: Promise<void>
  isReady: boolean
  waiting?: Waiting
  /** Ends the process, and fails who waits for it. */
  end: (reason: string) => void
}

export class LineHelper {
  private readonly options: HelperOptions
  private current: Running | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: HelperOptions) {
    this.options = options
  }

  get running(): boolean {
    return this.current !== undefined
  }

  get ready(): boolean {
    return this.current?.isReady === true
  }

  /** Starts the program if it does not run, or runs with other arguments. It resolves when the model is loaded. */
  start(): Promise<void> {
    const args = this.options.args()
    const key = JSON.stringify(args)
    if (this.current && this.current.args === key)
      return this.current.ready
    this.close()
    const { spawn, time, command, spawnOptions, readySeconds } = this.options
    const child = spawn(command, args, spawnOptions)
    let settle!: (error?: HelperError) => void
    const ready = new Promise<void>((resolve, reject) => {
      settle = error => error ? reject(error) : resolve()
    })
    // Nobody may be waiting when it fails.
    ready.catch(() => {})
    let stop = (): void => {}
    const fail = (reason: string): void => {
      stop()
      if (this.current === running)
        this.current = undefined
      child.kill()
      settle(new HelperError(reason))
      const waiting = running.waiting
      running.waiting = undefined
      waiting?.reject(new HelperError(reason))
    }
    const running: Running = { child, args: key, ready, isReady: false, end: fail }
    this.current = running
    stop = time.after(readySeconds, () => fail('timeout'))
    child.onLine((line) => {
      // A line of an older program counts for nothing.
      if (this.current !== running)
        return
      const value = parseLine(line)
      if (!value)
        return
      if (!running.isReady) {
        if (value.ready === true) {
          running.isReady = true
          stop()
          settle()
        }
        else if (typeof value.error === 'string') {
          fail(value.error)
        }
        return
      }
      const waiting = running.waiting
      running.waiting = undefined
      waiting?.resolve(value)
    })
    child.onExit(() => {
      if (this.current === running)
        fail('exit')
    })
    return ready
  }

  /** One request. It waits for the one before it. */
  request(body: Record<string, unknown>, seconds: number): Promise<Record<string, unknown>> {
    const next = this.queue.then(() => this.send(body, seconds))
    this.queue = next.catch(() => {})
    return next
  }

  private async send(body: Record<string, unknown>, seconds: number): Promise<Record<string, unknown>> {
    await this.start()
    const running = this.current
    if (!running)
      throw new HelperError('exit')
    return new Promise((resolve, reject) => {
      const stop = this.options.time.after(seconds, () => {
        running.waiting = undefined
        // A late answer would be taken for the answer to the next request.
        this.close()
        reject(new HelperError('timeout'))
      })
      running.waiting = {
        resolve: (value) => {
          stop()
          resolve(value)
        },
        reject: (error) => {
          stop()
          reject(error)
        },
      }
      if (!running.child.write(`${JSON.stringify(body)}\n`)) {
        running.waiting = undefined
        stop()
        this.close()
        reject(new HelperError('exit'))
      }
    })
  }

  /** Ends the program, also while it loads. A waiting request fails. */
  close(): void {
    this.current?.end('closed')
  }
}
