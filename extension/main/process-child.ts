/**
 * Starts a utility process, watches it, and starts it again when it fails. After three failures in a row it
 * stays off. The voice and the watchers each have their own, apart from the supervisor of the body.
 */
import type { Channel } from '../shared/codec'
import type { Clock, Logger, TimerHandle } from './ports'

import { errorName, logLine } from './ports'

export interface ProcessHandle<Inbound> {
  send: (message: Inbound) => void
  kill: () => void
  /** Normal shutdown only. A failed child is still killed immediately. */
  stop?: () => void
}

export type SpawnProcess<Inbound> = (events: { onMessage: (raw: unknown) => void, onExit: (reason: string) => void }) => ProcessHandle<Inbound>

export interface ProcessSupervisorOptions<Inbound, Outbound> {
  spawn: SpawnProcess<Inbound>
  clock: Clock
  logger: Logger
  onMessage: (message: Outbound) => void
  /** A new process is there. It knows nothing of the settings. */
  onSpawn: () => void
  /** The process is gone: what it had is lost. */
  onLost: () => void
  /** The first message of the first process: from now on it is `available`. */
  onAvailable?: () => void
  /** Too many failures in a row: it is not started again. Once at most, and never for `stop`. */
  onGaveUp?: () => void
}

const HEARTBEAT_TIMEOUT_MS = 5000
const STARTUP_TIMEOUT_MS = 10_000
const RESTART_DELAY_MS = 500
const STABLE_MS = 30_000
const MAX_FAILURES = 3

export class ProcessSupervisor<Inbound extends { type: string }, Raw extends { type: string }, Outbound = Raw> {
  private child: ProcessHandle<Inbound> | undefined
  private generation = 0
  private failures = 0
  private heard = false
  private off = false
  private watchdog: TimerHandle | undefined
  private stable: TimerHandle | undefined
  private restart: TimerHandle | undefined

  /** `name` starts the log lines. `heartbeat` is the type of the message that only says that it lives. */
  constructor(
    private readonly name: string,
    private readonly channel: Channel<Raw>,
    private readonly heartbeat: Raw['type'],
    private readonly options: ProcessSupervisorOptions<Inbound, Outbound>,
  ) {}

  /** A process has answered, and it was not given up. A short restart does not change this. */
  get available(): boolean {
    return this.heard && !this.off
  }

  start(): void {
    this.spawn()
  }

  stop(): void {
    this.off = true
    this.end(true)
  }

  send(message: Inbound): boolean {
    if (!this.child)
      return false
    try {
      this.child.send(message)
      return true
    }
    catch (error) {
      this.options.logger.warn(logLine(`${this.name}-send-failed`, { type: message.type, error: errorName(error) }))
      return false
    }
  }

  private spawn(): void {
    const generation = ++this.generation
    try {
      this.child = this.options.spawn({
        onMessage: raw => this.handle(generation, raw),
        onExit: reason => this.fail(generation, `exit:${reason}`),
      })
    }
    catch (error) {
      this.options.logger.warn(logLine(`${this.name}-spawn-failed`, { error: errorName(error) }))
      this.fail(generation, 'spawn-failed')
      return
    }
    this.watch(generation, STARTUP_TIMEOUT_MS)
    this.stable = this.options.clock.setTimeout(() => {
      this.failures = 0
    }, STABLE_MS)
    this.options.onSpawn()
  }

  private handle(generation: number, raw: unknown): void {
    if (generation !== this.generation)
      return
    const parsed = this.channel.parse(raw)
    if (!parsed.ok) {
      this.options.logger.warn(logLine(`${this.name}-message-rejected`, { reason: parsed.reason, detail: parsed.detail }))
      return
    }
    const first = !this.heard
    this.heard = true
    this.watch(generation, HEARTBEAT_TIMEOUT_MS)
    if (first)
      this.options.onAvailable?.()
    if (parsed.value.type !== this.heartbeat)
      this.options.onMessage(parsed.value as unknown as Outbound)
  }

  private watch(generation: number, timeoutMs: number): void {
    this.clear(this.watchdog)
    this.watchdog = this.options.clock.setTimeout(() => this.fail(generation, 'heartbeat'), timeoutMs)
  }

  private fail(generation: number, cause: string): void {
    if (generation !== this.generation || this.off)
      return
    this.failures += 1
    this.off = this.failures >= MAX_FAILURES
    this.options.logger.warn(logLine(this.off ? `${this.name}-disabled` : `${this.name}-restarting`, { failures: this.failures, cause }))
    this.end()
    this.options.onLost()
    if (this.off)
      this.options.onGaveUp?.()
    else
      this.restart = this.options.clock.setTimeout(() => this.spawn(), RESTART_DELAY_MS)
  }

  private end(stopping = false): void {
    this.generation += 1
    for (const timer of [this.watchdog, this.stable, this.restart])
      this.clear(timer)
    const child = this.child
    this.child = undefined
    try {
      if (stopping && child?.stop)
        child.stop()
      else
        child?.kill()
    }
    catch {
      // It is gone already.
    }
  }

  private clear(timer: TimerHandle | undefined): void {
    if (timer !== undefined)
      this.options.clock.clearTimeout(timer)
  }
}
