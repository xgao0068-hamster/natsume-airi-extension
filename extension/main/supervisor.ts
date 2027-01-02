import type { BodyInbound, BodyOutbound } from '../shared'
import type { Clock, Logger, TimerHandle } from './ports'

import { bodyOutboundChannel } from '../shared'
import { errorName, logLine } from './ports'

/** What the supervisor needs from a child process. The adapter makes one from an Electron utility process. */
export interface ChildHandle {
  send: (message: BodyInbound) => void
  kill: () => void
}

export interface ChildEvents {
  /** A raw message from the child. The supervisor checks it. */
  onMessage: (raw: unknown) => void
  /** The child exited, or could not start. */
  onExit: (reason: string) => void
}

/** Starts one child. It may throw. It must not block. */
export type SpawnChild = (events: ChildEvents) => ChildHandle

export type SupervisorState = 'idle' | 'starting' | 'running' | 'restarting' | 'disabled' | 'stopped'

export interface SupervisorOptions {
  spawn: SpawnChild
  clock: Clock
  logger: Logger
  /** A frame that passed the checks. */
  onFrame: (frame: Extract<BodyOutbound, { type: 'body.frame' }>) => void
  /** The line of the seat while she is held. It is not a frame: it has no sequence number and the order is the order of arrival. */
  onHint?: (hint: Extract<BodyOutbound, { type: 'body.hint' }>) => void
  onPointer?: (pointer: Extract<BodyOutbound, { type: 'body.pointer' }>) => void
  onMenuResult?: (message: Extract<BodyOutbound, { type: 'body.menu-result' }>) => void
  /** A scroll on her with ⌥ held. */
  onScroll?: (message: Extract<BodyOutbound, { type: 'body.scroll' }>) => void
  /** What happens to a trip of her own. */
  onTrip?: (message: Extract<BodyOutbound, { type: 'body.trip' }>) => void
  /** The window that she is on came to the front a while ago. */
  onInTheWay?: () => void
  onSeen?: (seen: boolean) => void
  /** Whether the watch of Raycast runs now, and whether the system tells it of its windows. */
  onAppWatch?: (running: boolean, observing?: boolean) => void
  /** The panel of Raycast came, with its middle. */
  onPanel?: (panel: { x: number, y: number }) => void
  /** Raycast opened this application. */
  onAppOpened?: (name: string) => void
  /** The child was started again after a failure. The position of the body is not known any more. */
  onRestarted?: () => void
  /** Three failures in a row. The supervisor does not start the child again. */
  onDisabled: () => void
  /** The child sends nothing for this time while it runs: restart it. The default is 1000 ms. */
  heartbeatTimeoutMs?: number
  /** The same for a child that has not sent anything yet. It needs time to start. The default is 3000 ms. */
  startupTimeoutMs?: number
  /** A call that gets no answer in this time is dropped. The default is 500 ms. */
  callTimeoutMs?: number
  /** Failures in a row that disable the child. The default is 3. */
  maxConsecutiveFailures?: number
  /** A child that ran this long without a failure clears the count. The default is 10 seconds. */
  stableMs?: number
  /** The wait before a restart. The default is 200 ms. */
  restartDelayMs?: number
}

export type CallResult<T>
  = | { ok: true, value: T }
    | { ok: false, reason: 'timeout' | 'not-running' }

interface PendingCall {
  match: (message: BodyOutbound) => boolean
  resolve: (result: CallResult<BodyOutbound>) => void
  timer: TimerHandle
}

/**
 * Starts the body process, watches it, and starts it again when it fails.
 *
 * Failure means: the child exits, or it sends nothing for the heartbeat time. After a
 * failure the child is killed and started again. Three failures in a row disable it:
 * one log line, `onDisabled`, and no more starts. A child that stays up for `stableMs`
 * clears the count, so a slow leak does not add up over days.
 *
 * Every message from the child is checked with `bodyOutboundChannel`. A message that
 * fails the check is dropped and logged by its field path, never by its value. A frame
 * that is not newer than the last one is dropped.
 *
 * `call` sends a message and waits for the child's answer. The answer must come in
 * `callTimeoutMs`. If it does not, the caller gets `timeout` and drops that frame. The
 * main process never waits longer.
 */
export class BodySupervisor {
  private status: SupervisorState = 'idle'
  private child: ChildHandle | undefined
  private generation = 0
  private failures = 0
  private lastSeq = -1
  private watchdog: TimerHandle | undefined
  private stableTimer: TimerHandle | undefined
  private restartTimer: TimerHandle | undefined
  private heardFromChild = false
  private pending: PendingCall[] = []

  private readonly heartbeatTimeoutMs: number
  private readonly startupTimeoutMs: number
  private readonly callTimeoutMs: number
  private readonly maxFailures: number
  private readonly stableMs: number
  private readonly restartDelayMs: number

  constructor(private readonly options: SupervisorOptions) {
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 1000
    this.startupTimeoutMs = options.startupTimeoutMs ?? 3000
    this.callTimeoutMs = options.callTimeoutMs ?? 500
    this.maxFailures = options.maxConsecutiveFailures ?? 3
    this.stableMs = options.stableMs ?? 10_000
    this.restartDelayMs = options.restartDelayMs ?? 200
  }

  get state(): SupervisorState {
    return this.status
  }

  /** The failures in a row. It is for tests and logs. */
  get consecutiveFailures(): number {
    return this.failures
  }

  start(): void {
    if (this.status !== 'idle' && this.status !== 'stopped')
      return
    this.failures = 0
    this.spawnChild()
  }

  stop(): void {
    this.generation += 1
    this.clearTimers()
    this.killChild()
    this.settlePending('not-running')
    this.status = 'stopped'
  }

  /** Sends a message and does not wait. It returns false when no child runs. */
  send(message: BodyInbound): boolean {
    if (this.status !== 'running' && this.status !== 'starting')
      return false
    try {
      this.child?.send(message)
      return true
    }
    catch (error) {
      this.options.logger.warn(logLine('body-send-failed', { type: message.type, error: errorName(error) }))
      return false
    }
  }

  /** Sends a message and waits for the first later message that `match` accepts. */
  call(message: BodyInbound, match: (message: BodyOutbound) => boolean): Promise<CallResult<BodyOutbound>> {
    if (!this.send(message))
      return Promise.resolve({ ok: false, reason: 'not-running' })
    return new Promise((resolve) => {
      const entry: PendingCall = {
        match,
        resolve,
        timer: this.options.clock.setTimeout(() => {
          this.pending = this.pending.filter(item => item !== entry)
          this.options.logger.warn(logLine('body-call-timeout', { type: message.type, timeoutMs: this.callTimeoutMs }))
          resolve({ ok: false, reason: 'timeout' })
        }, this.callTimeoutMs),
      }
      this.pending.push(entry)
    })
  }

  private spawnChild(): void {
    const generation = ++this.generation
    this.heardFromChild = false
    this.lastSeq = -1
    this.status = 'starting'
    try {
      this.child = this.options.spawn({
        onMessage: raw => this.handleMessage(generation, raw),
        onExit: reason => this.handleExit(generation, reason),
      })
    }
    catch (error) {
      this.child = undefined
      this.options.logger.warn(logLine('body-spawn-failed', { error: errorName(error) }))
      this.fail(generation, 'spawn-failed')
      return
    }
    this.armWatchdog(generation, this.startupTimeoutMs)
    this.stableTimer = this.options.clock.setTimeout(() => {
      if (generation === this.generation && this.failures > 0) {
        this.failures = 0
        this.options.logger.info(logLine('body-stable'))
      }
    }, this.stableMs)
  }

  private handleMessage(generation: number, raw: unknown): void {
    if (generation !== this.generation || (this.status !== 'starting' && this.status !== 'running'))
      return
    const parsed = bodyOutboundChannel.parse(raw)
    if (!parsed.ok) {
      this.options.logger.warn(logLine('body-message-rejected', { reason: parsed.reason, detail: parsed.detail }))
      return
    }
    const message = parsed.value
    this.heardFromChild = true
    this.status = 'running'
    this.armWatchdog(generation, this.heartbeatTimeoutMs)

    if (message.type === 'body.fault') {
      // The text of a fault comes from the child. Log its size only.
      this.options.logger.warn(logLine('body-fault', { chars: message.message.length }))
    }
    if (message.type === 'body.frame') {
      if (message.seq <= this.lastSeq) {
        this.options.logger.warn(logLine('body-frame-dropped', { reason: 'stale', seq: message.seq }))
        return
      }
      this.lastSeq = message.seq
      this.options.onFrame(message)
    }
    if (message.type === 'body.hint')
      this.options.onHint?.(message)
    if (message.type === 'body.pointer')
      this.options.onPointer?.(message)
    if (message.type === 'body.menu-result')
      this.options.onMenuResult?.(message)
    if (message.type === 'body.scroll')
      this.options.onScroll?.(message)
    if (message.type === 'body.trip')
      this.options.onTrip?.(message)
    if (message.type === 'body.in-the-way')
      this.options.onInTheWay?.()
    if (message.type === 'body.seen')
      this.options.onSeen?.(message.seen)
    if (message.type === 'body.app-watch')
      this.options.onAppWatch?.(message.running, message.observing)
    if (message.type === 'body.panel')
      this.options.onPanel?.({ x: message.x, y: message.y })
    if (message.type === 'body.app-opened')
      this.options.onAppOpened?.(message.name)
    this.settleMatching(message)
  }

  private handleExit(generation: number, reason: string): void {
    if (generation !== this.generation || this.status === 'stopped' || this.status === 'disabled')
      return
    this.fail(generation, `exit:${reason}`)
  }

  private armWatchdog(generation: number, timeoutMs: number): void {
    if (this.watchdog !== undefined)
      this.options.clock.clearTimeout(this.watchdog)
    this.watchdog = this.options.clock.setTimeout(() => {
      if (generation !== this.generation)
        return
      this.options.logger.warn(logLine('body-heartbeat-missed', { timeoutMs, heard: this.heardFromChild }))
      this.fail(generation, 'heartbeat')
    }, timeoutMs)
  }

  private fail(generation: number, cause: string): void {
    if (generation !== this.generation)
      return
    // A new generation makes the late exit event of the killed child count for nothing.
    this.generation += 1
    this.clearTimers()
    this.killChild()
    this.settlePending('not-running')
    this.failures += 1
    if (this.failures >= this.maxFailures) {
      this.status = 'disabled'
      this.options.logger.warn(logLine('body-disabled', { failures: this.failures, cause }))
      this.options.onDisabled()
      return
    }
    this.status = 'restarting'
    this.options.logger.warn(logLine('body-restarting', { failures: this.failures, cause }))
    this.restartTimer = this.options.clock.setTimeout(() => {
      this.restartTimer = undefined
      if (this.status !== 'restarting')
        return
      this.spawnChild()
      // `spawnChild` can fail at once. Then the state is not `starting`.
      if (this.state === 'starting' || this.state === 'running')
        this.options.onRestarted?.()
    }, this.restartDelayMs)
  }

  private settleMatching(message: BodyOutbound): void {
    const matched = this.pending.filter(entry => entry.match(message))
    if (matched.length === 0)
      return
    this.pending = this.pending.filter(entry => !matched.includes(entry))
    for (const entry of matched) {
      this.options.clock.clearTimeout(entry.timer)
      entry.resolve({ ok: true, value: message })
    }
  }

  private settlePending(reason: 'not-running'): void {
    const entries = this.pending
    this.pending = []
    for (const entry of entries) {
      this.options.clock.clearTimeout(entry.timer)
      entry.resolve({ ok: false, reason })
    }
  }

  private clearTimers(): void {
    for (const timer of [this.watchdog, this.stableTimer, this.restartTimer]) {
      if (timer !== undefined)
        this.options.clock.clearTimeout(timer)
    }
    this.watchdog = undefined
    this.stableTimer = undefined
    this.restartTimer = undefined
  }

  private killChild(): void {
    const child = this.child
    this.child = undefined
    if (!child)
      return
    try {
      child.kill()
    }
    catch {
      // The child is gone already.
    }
  }
}
