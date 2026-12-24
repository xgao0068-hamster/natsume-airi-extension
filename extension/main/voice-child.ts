/**
 * Starts the voice process, watches it, and starts it again when it fails. It is apart from the supervisor
 * of the body on purpose: after three failures in a row only the sound is off, and she stays.
 */
import type { VoiceInbound, VoiceOutbound } from '../voice/messages'
import type { Clock, Logger, TimerHandle } from './ports'

import { voiceOutboundChannel } from '../voice/messages'
import { errorName, logLine } from './ports'

export interface VoiceHandle {
  send: (message: VoiceInbound) => void
  kill: () => void
}

export type SpawnVoice = (events: { onMessage: (raw: unknown) => void, onExit: (reason: string) => void }) => VoiceHandle

export interface VoiceSupervisorOptions {
  spawn: SpawnVoice
  clock: Clock
  logger: Logger
  onMessage: (message: VoiceEventMessage) => void
  /** A new process is there. It knows nothing of the settings. */
  onSpawn: () => void
  /** The process is gone: the lines that it had are lost. */
  onLost: () => void
}

/** A message about a line, not the heartbeat. */
export type VoiceEventMessage = Exclude<VoiceOutbound, { type: 'voice.heartbeat' }>

const HEARTBEAT_TIMEOUT_MS = 5000
const STARTUP_TIMEOUT_MS = 10_000
const RESTART_DELAY_MS = 500
const STABLE_MS = 30_000
const MAX_FAILURES = 3

export class VoiceSupervisor {
  private child: VoiceHandle | undefined
  private generation = 0
  private failures = 0
  private heard = false
  private off = false
  private watchdog: TimerHandle | undefined
  private stable: TimerHandle | undefined
  private restart: TimerHandle | undefined

  constructor(private readonly options: VoiceSupervisorOptions) {}

  /** A process has answered, and it was not given up. A short restart does not change this. */
  get available(): boolean {
    return this.heard && !this.off
  }

  start(): void {
    this.spawn()
  }

  stop(): void {
    this.off = true
    this.end()
  }

  send(message: VoiceInbound): boolean {
    if (!this.child)
      return false
    try {
      this.child.send(message)
      return true
    }
    catch (error) {
      this.options.logger.warn(logLine('voice-send-failed', { type: message.type, error: errorName(error) }))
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
      this.options.logger.warn(logLine('voice-spawn-failed', { error: errorName(error) }))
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
    const parsed = voiceOutboundChannel.parse(raw)
    if (!parsed.ok) {
      this.options.logger.warn(logLine('voice-message-rejected', { reason: parsed.reason, detail: parsed.detail }))
      return
    }
    this.heard = true
    this.watch(generation, HEARTBEAT_TIMEOUT_MS)
    if (parsed.value.type !== 'voice.heartbeat')
      this.options.onMessage(parsed.value)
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
    this.options.logger.warn(logLine(this.off ? 'voice-disabled' : 'voice-restarting', { failures: this.failures, cause }))
    this.end()
    this.options.onLost()
    if (!this.off)
      this.restart = this.options.clock.setTimeout(() => this.spawn(), RESTART_DELAY_MS)
  }

  private end(): void {
    this.generation += 1
    for (const timer of [this.watchdog, this.stable, this.restart])
      this.clear(timer)
    const child = this.child
    this.child = undefined
    try {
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
