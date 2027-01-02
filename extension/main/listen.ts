/**
 * Listening, as the main layer sees it (the part `listen`): it starts the listen process, feeds it what only
 * the main process knows, says when she listens, and carries out what the process says.
 *
 * She listens from the moment the process can do all of it and her voice and the settings are there. From
 * the moment one of these is gone, the process lets go of the key and the microphone.
 *
 * No judgement about words is made here. No text of a line is logged.
 */
import type { ListenFiles, ListenInbound, ListenOutbound } from '../listen/messages'
import type { Clock, Logger, TimerHandle } from './ports'
import type { SpawnProcess } from './process-child'

import { isAbsolute } from 'node:path'

import { listenOutboundChannel } from '../listen/messages'
import { logLine } from './ports'
import { ProcessSupervisor } from './process-child'

export type SpawnListen = SpawnProcess<ListenInbound>
export type ListenChildMessage = Exclude<ListenOutbound, { type: 'listen.heartbeat' }>
/** Whether you are recorded now, whether the microphone is held, and the phase of the turn. */
export type ListenState = Pick<Extract<ListenOutbound, { type: 'listen.busy' }>, 'busy' | 'mic' | 'phase'>

/** The facts go to the process this often, and tell it that somebody is there. */
export const LISTEN_TICK_MS = 1000

export interface ListenOptions {
  clock: Clock
  logger: Logger
  spawn: SpawnListen
  /** Where the places of the vocabulary files are kept, so that listening works without the sender too. */
  files: { read: () => Promise<string>, write: (text: string) => Promise<void> }
  /** Only when the sender has never named the files. */
  discoverFiles?: () => Promise<ListenFiles | undefined>
  /** Her voice and the settings are taken over. */
  others: () => boolean
  locked: () => boolean
  meeting: () => boolean
  reduceMotion: () => boolean
  watchPower?: (callback: (event: 'lock' | 'unlock' | 'suspend' | 'resume' | 'power') => void) => () => void
  /** What the listen process wrote to the log, for the count of use. */
  used?: (event: string, fields: Readonly<Record<string, unknown>> | undefined) => void
  /** You are recorded now, and the microphone is held. */
  recording: (busy: boolean, mic: boolean) => void
  /** Stop what she says, or keep her quiet for this long. */
  quiet: (holdMs?: number) => void
  /** A step of a turn of speech, what she answers with, and a command of hers by voice. */
  onTurn: (name: string) => void
  onReact: (kind: string, text: string | undefined, feedback: string | undefined) => void
  onVoiceCommand: (command: string) => void
  /** The voice page has new rows. */
  pageChanged: () => void
  /** A command of yours added to the calendar, or was refused. */
  calendarChanged: () => void
  /** Its process failed for good. */
  gaveUp?: () => void
}

function parseFiles(text: string): ListenFiles | undefined {
  try {
    const value = JSON.parse(text) as { vocabulary?: unknown, private?: unknown }
    if (!validFile(value.vocabulary))
      return undefined
    return { vocabulary: value.vocabulary, ...(validFile(value.private) ? { private: value.private } : {}) }
  }
  catch {
    return undefined
  }
}

function validFile(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 1024 && isAbsolute(path) && !path.includes('\0') && path.endsWith('.json')
}

export class Listen {
  private supervisor: ProcessSupervisor<ListenInbound, ListenOutbound, ListenChildMessage> | undefined
  private values: Record<string, boolean | number | string> | undefined
  private files: ListenFiles | undefined
  private inferred: ListenFiles | undefined
  private ready = false
  private active = false
  private page: Record<string, unknown> = {}
  private busy: ListenState = { busy: false, mic: false, phase: 'idle' }
  private lastFacts = ''
  private suspended = false
  private tickTimer: TimerHandle | undefined
  private stopPower: (() => void) | undefined

  constructor(private readonly options: ListenOptions) {}

  async start(): Promise<void> {
    try {
      const saved = parseFiles(await this.options.files.read())
      this.files ??= saved
    }
    catch {
      // The sender has not said them yet.
    }
    this.supervisor = new ProcessSupervisor<ListenInbound, ListenOutbound, ListenChildMessage>('listen', listenOutboundChannel, 'listen.heartbeat', {
      spawn: this.options.spawn,
      clock: this.options.clock,
      logger: this.options.logger,
      onMessage: message => this.handle(message),
      onSpawn: () => {
        this.lastFacts = ''
        this.configure()
      },
      onLost: () => this.lost(),
      onGaveUp: this.options.gaveUp,
    })
    this.supervisor.start()
    this.stopPower = this.options.watchPower?.((event) => {
      if (event === 'suspend')
        this.suspended = true
      else if (event === 'resume')
        this.suspended = false
      if (event === 'resume' || event === 'unlock')
        this.send({ v: 1, type: 'listen.woke' })
      this.facts()
    })
    this.tick()
  }

  stop(): void {
    this.stopPower?.()
    this.stopPower = undefined
    this.clear(this.tickTimer)
    this.send({ v: 1, type: 'listen.active', on: false })
    this.supervisor?.stop()
    this.lost()
  }

  /** What the extension really does now. */
  taken(): ['listen'] | [] {
    return this.supervisor?.available && this.ready && this.options.others() ? ['listen'] : []
  }

  /** The `listen.*` and `reminders.*` settings. */
  async settings(values: Record<string, boolean | number | string>): Promise<void> {
    this.values = values
    if (!this.files && this.options.discoverFiles) {
      this.inferred = undefined
      const found = await this.options.discoverFiles()
      // A later settings read or an explicit handoff wins while the lookup is in flight.
      if (this.values !== values || this.files)
        return
      this.inferred = found
    }
    this.configure()
  }

  /** The sender says where the vocabulary is. */
  setFiles(vocabulary: string, own?: string): boolean {
    if (!validFile(vocabulary) || (own !== undefined && !validFile(own)))
      return false
    if (this.files?.vocabulary === vocabulary && this.files.private === own)
      return true
    this.files = { vocabulary, ...(own === undefined ? {} : { private: own }) }
    void this.options.files.write(JSON.stringify(this.files)).catch(() => {
      this.options.logger.warn(logLine('listen-files-not-written'))
    })
    this.configure()
    return true
  }

  /** How long the line that she starts to say sounds. 0: she stopped. */
  speaking(ms: number): void {
    this.send({ v: 1, type: 'listen.speaking', ms: Math.max(0, Math.min(600_000, Math.round(ms))) })
  }

  /** A message of the voice page. */
  onPage(message: Record<string, unknown>): void {
    this.send({ v: 1, type: 'listen.page', message })
  }

  /** The rows of the voice page. */
  rows(): Record<string, unknown> {
    return this.page
  }

  /** As the process said last. */
  state(): Readonly<ListenState> {
    return this.busy
  }

  private configure(): void {
    const files = this.files ?? this.inferred
    if (this.values)
      this.send({ v: 1, type: 'listen.configure', values: this.values, ...(files ? { files } : {}) })
  }

  private activate(on: boolean): void {
    if (on === this.active)
      return
    this.active = on
    this.send({ v: 1, type: 'listen.active', on })
    this.options.logger.info(logLine(on ? 'listen-taken' : 'listen-handed-back'))
    if (!on)
      this.quietNow()
  }

  /** Her voice or the settings came or went, or the process said how it is. */
  update(): void {
    this.activate(this.taken().length > 0)
  }

  private quietNow(): void {
    if (this.busy.busy || this.busy.mic) {
      this.busy = { busy: false, mic: false, phase: 'idle' }
      this.options.recording(false, false)
    }
  }

  private lost(): void {
    this.ready = false
    this.active = false
    this.quietNow()
    this.page = {}
    this.options.pageChanged()
  }

  private handle(message: ListenChildMessage): void {
    switch (message.type) {
      case 'listen.state':
        if (message.ready !== this.ready)
          this.options.logger.info(logLine('listen-state', { ready: message.ready, ...(message.why === undefined ? {} : { why: message.why }) }))
        this.ready = message.ready
        this.page = message.page
        this.update()
        this.options.pageChanged()
        return
      case 'listen.busy':
        this.busy = { busy: message.busy, mic: message.mic, phase: message.phase }
        this.options.recording(message.busy, message.mic)
        return
      case 'listen.turn':
        this.options.onTurn(message.name)
        return
      case 'listen.react':
        this.options.onReact(message.kind, message.text, message.feedback)
        return
      case 'listen.command':
        this.options.onVoiceCommand(message.command)
        return
      case 'listen.reload':
        this.options.onVoiceCommand('reload')
        return
      case 'listen.quiet':
        this.options.quiet(message.holdMs)
        return
      case 'listen.calendar':
        this.options.calendarChanged()
        return
      case 'listen.log':
        this.options.used?.(message.event, message.fields)
        this.options.logger.info(logLine(`listen-${message.event}`, message.fields ?? {}), `listen-${message.event}`)
    }
  }

  private facts(): void {
    const facts = { meeting: this.options.meeting(), locked: this.suspended || this.options.locked(), reduceMotion: this.options.reduceMotion() }
    const key = JSON.stringify(facts)
    if (key === this.lastFacts)
      return
    this.lastFacts = key
    this.send({ v: 1, type: 'listen.facts', ...facts })
  }

  private tick(): void {
    this.tickTimer = this.options.clock.setTimeout(() => this.tick(), LISTEN_TICK_MS)
    this.facts()
    // Her voice or the settings may have come or gone.
    this.update()
    // A process that lost touch hears how things stand.
    this.send({ v: 1, type: 'listen.active', on: this.active })
  }

  private send(message: ListenInbound): void {
    this.supervisor?.send(message)
  }

  private clear(timer: TimerHandle | undefined): void {
    if (timer !== undefined)
      this.options.clock.clearTimeout(timer)
  }
}
