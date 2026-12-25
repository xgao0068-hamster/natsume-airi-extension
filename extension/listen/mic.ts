/**
 * The keeper of the microphone, the port of `natsume-listen/mic.lua`. One recorder process
 * (`natsume-speech`) is the only thing that opens the microphone. Everything else asks here for a segment.
 *
 * The process runs while the name call needs it, while somebody records, and for `LINGER_SECONDS` after a
 * recording when the name call is off. One segment is written at a time, by priority.
 *
 * After three exits in a row, or when the microphone is not permitted, the process stays off and `gaveUp`
 * tells the owner to hand `listen` back to Hammerspoon. Nothing here runs a timer while it is idle.
 *
 * The log never has a wake word, a device name, or the arguments of the process.
 */
import type { Scheduler } from '../watch/say'

import { isRecord } from './text'

/** With the name call off, the microphone closes this long after a recording. */
export const LINGER_SECONDS = 60
/** How long she is asked to be quiet around a start and a stop: the speakers are set up again. */
export const SETTLE = { start: 8, ready: 0.3, stop: 2 }
/** A segment that did not end this long after its limit counts as failed. */
export const REC_GRACE_SECONDS = 30
/** A process that cannot start is tried again after these, then after the last one again and again. */
export const START_RETRY_SECONDS = [5, 15, 60] as const
/** After an exit of its own, the process is started again after this long. */
export const EXIT_RETRY_SECONDS = 10
export const MAX_EXITS = 3
export const DEFAULT_MAX_SECONDS = 60

export type MicOwner = 'keys' | 'dictation' | 'ask' | 'voiceprint' | 'callNatsume' | 'confirmation' | 'chat'

const PRIORITY: Readonly<Record<MicOwner, number>> = {
  keys: 3,
  dictation: 3,
  ask: 3,
  voiceprint: 3,
  callNatsume: 2,
  confirmation: 1,
  chat: 1,
}

/** What the status line calls each of them. */
export const OWNER_LABELS: Readonly<Record<MicOwner, string>> = {
  keys: '按键',
  dictation: '听写',
  ask: '问',
  voiceprint: '声纹',
  callNatsume: '叫夏目',
  confirmation: '确认',
  chat: '聊天',
}

export interface RecorderExit {
  /** It never ran. */
  startFailed: boolean
  code?: number | null
}

export interface RecorderEvents {
  /** One line of its output. */
  line: (text: string) => void
  exit: (info: RecorderExit) => void
}

export interface RecorderProcess {
  send: (line: string) => void
  stop: () => void
}

/** `undefined`: it could not be started. A later failure arrives as `exit` with `startFailed`. */
export type SpawnRecorder = (args: readonly string[], events: RecorderEvents) => RecorderProcess | undefined

export interface SegmentEnd {
  why: string
  cancelled: boolean
  secs?: number
  peak?: number
}

export interface Segment {
  readonly id: string
  readonly owner: MicOwner
  readonly path: string
  readonly max: number
  /** Seconds of audio from before the segment that it really carries. */
  pre: number
  started: boolean
  closing: boolean
  ended: boolean
}

export interface OpenOptions {
  /** Seconds of audio from before. */
  pre?: number
  /** The longest segment, in seconds. */
  max?: number
  /** The start of the file name. */
  name?: string
  /** The whole path. It overrides `name`. */
  path?: string
  onStart?: (segment: Segment) => void
  onEnd?: (segment: Segment, end: SegmentEnd) => void
}

export type OpenResult = { ok: true, segment: Segment } | { ok: false, error: string }

export type ProcessState = 'off' | 'starting' | 'up' | 'failed'
export type WakeState = 'off' | 'loading' | 'up' | 'failed'

export interface MicStatus {
  state: ProcessState
  wake: WakeState
  wakeWhy?: string
  /** Who records now. */
  who?: string
  silent: boolean
  permissionDenied: boolean
  linger: boolean
  hard: boolean
  /** The default microphone, as the recorder reports it. */
  device?: string
}

export interface MicDeps {
  time: Scheduler
  spawn: SpawnRecorder
  log: (event: string, fields?: Record<string, unknown>) => void
  /** `listen.aec`: record with the echo cancellation of the system. */
  aec: () => boolean
  /** Where segments go, and the clips of the name call below it. */
  dir: string
  clipDir: string
  /** Creates a folder that does not exist yet. */
  mkdir: (dir: string) => void
  /** Asks her voice to wait this many seconds. */
  holdVoice: (seconds: number) => void
  /** How long she still speaks, in seconds. */
  speakingLeft: () => number
  /** The arguments of the keyword model and the voiceprint, without the common ones. */
  wakeArgs: () => string[]
}

interface Held extends Segment {
  priority: number
  onStart?: (segment: Segment) => void
  onEnd?: (segment: Segment, end: SegmentEnd) => void
  stopGuard?: () => void
}

export class Microphone {
  /** A recording of a high priority is about to start while the name call is in work. */
  beforeOpen: ((owner: MicOwner) => void) | undefined
  /** Hit, reject, and streamEnd lines of the recorder. */
  onWakeLine: ((line: Record<string, unknown>) => void) | undefined
  onChange: (() => void) | undefined
  /** The process was stopped or ended. */
  onStopped: ((why: string) => void) | undefined
  /** The process stays off now: `listen` should go back to Hammerspoon. */
  onGaveUp: (() => void) | undefined

  private readonly deps: MicDeps
  private process: RecorderProcess | undefined
  private generation = 0
  private state: ProcessState = 'off'
  private wakeWant = false
  private wakeDetect = false
  private wakeSent = false
  private wakeState: WakeState = 'off'
  private wakeWhy: string | undefined
  /** The keyword model is in this process: a new `wake on` needs no load. */
  private wakeLoaded = false
  private hard = false
  private current: Held | undefined
  private readonly segments = new Map<string, Held>()
  private sequence = 0
  private stopLinger: (() => void) | undefined
  private stopSpeakWait: (() => void) | undefined
  private stopRetry: (() => void) | undefined
  private stopStartRetry: (() => void) | undefined
  private startFailures = 0
  private exits = 0
  private dead = false
  private device: string | undefined
  private micOn = false
  private silent = false
  private permissionDenied = false
  private pendingRestart: string | undefined

  constructor(deps: MicDeps) {
    this.deps = deps
  }

  send(line: string): void {
    this.process?.send(line)
  }

  /** The process is running. */
  running(): boolean {
    return this.process !== undefined
  }

  /** Somebody records. The name call does not count. */
  busy(): boolean {
    return this.current !== undefined
  }

  waitingSpeech(): boolean {
    return this.stopSpeakWait !== undefined
  }

  /** It stays off until the listen process starts again. */
  gaveUp(): boolean {
    return this.dead
  }

  status(): MicStatus {
    return {
      state: this.state,
      wake: this.wakeState,
      wakeWhy: this.wakeWhy,
      who: this.current && OWNER_LABELS[this.current.owner],
      silent: this.silent,
      permissionDenied: this.permissionDenied,
      linger: this.stopLinger !== undefined,
      hard: this.hard,
      device: this.device,
    }
  }

  private changed(): void {
    this.onChange?.()
  }

  private sendWake(): void {
    const want = this.wakeWant && this.wakeDetect && !this.hard && this.wakeState !== 'failed'
    if (!this.process || want === this.wakeSent)
      return
    this.wakeSent = want
    this.send(want ? 'wake on' : 'wake off')
    this.wakeState = !want ? 'off' : this.wakeLoaded ? 'up' : 'loading'
  }

  private dropSegments(why: string): void {
    const dropped = [...this.segments.values()]
    this.segments.clear()
    this.current = undefined
    for (const segment of dropped) {
      segment.ended = true
      segment.stopGuard?.()
      segment.onEnd?.(segment, { why, cancelled: false })
    }
  }

  private resetProcessState(): void {
    this.wakeSent = false
    this.wakeLoaded = false
    this.silent = false
    if (this.wakeState !== 'failed')
      this.wakeState = 'off'
  }

  private stopProcess(why: string, endWhy?: string): void {
    this.stopSpeakWait?.()
    this.stopSpeakWait = undefined
    this.stopLinger?.()
    this.stopLinger = undefined
    const process = this.process
    if (process) {
      this.process = undefined
      this.generation += 1
      process.stop()
      this.deps.log('mic.stop', { why })
      if (this.micOn)
        this.deps.holdVoice(SETTLE.stop)
    }
    this.micOn = false
    this.state = this.dead ? 'failed' : 'off'
    this.resetProcessState()
    this.dropSegments(endWhy ?? '进程停了')
    this.onStopped?.(why)
  }

  private handleExit(info: RecorderExit): void {
    this.process = undefined
    this.generation += 1
    if (this.micOn)
      this.deps.holdVoice(SETTLE.stop)
    this.micOn = false
    this.state = 'off'
    this.resetProcessState()
    this.deps.log('mic.exit', { code: info.code ?? undefined, started: !info.startFailed })
    // Counted before the segments are told, so that an owner that asks again at once sees the result.
    const wasDead = this.dead
    if (info.startFailed && !this.permissionDenied)
      this.startFailed()
    else
      this.exited()
    this.dropSegments(info.startFailed ? '录音进程起不来' : '录音进程意外退出')
    this.onStopped?.('录音进程退了')
    if (this.dead && !wasDead)
      this.onGaveUp?.()
    this.changed()
  }

  private exited(): void {
    this.exits += 1
    if (this.permissionDenied || this.exits >= MAX_EXITS) {
      this.state = 'failed'
      this.dead = true
      this.deps.log('mic.fail', { why: this.permissionDenied ? '没有麦克风权限' : '连着退出三次' })
      return
    }
    this.stopRetry?.()
    this.stopRetry = this.deps.time.after(EXIT_RETRY_SECONDS, () => {
      this.stopRetry = undefined
      this.sync()
    })
  }

  /** It never ran, so the microphone was not opened: trying again is cheap. */
  private startFailed(): void {
    this.state = 'failed'
    this.startFailures += 1
    this.deps.log('mic.fail', { why: '录音进程起不来', n: this.startFailures })
    // It is tried again all the same, but the owner hears that it does not come.
    if (this.startFailures === MAX_EXITS)
      this.onGaveUp?.()
    this.stopStartRetry?.()
    this.stopStartRetry = undefined
    if (this.wakeWant && !this.hard) {
      const seconds = START_RETRY_SECONDS[Math.min(this.startFailures, START_RETRY_SECONDS.length) - 1]!
      this.stopStartRetry = this.deps.time.after(seconds, () => {
        this.stopStartRetry = undefined
        if (this.state === 'failed' && !this.process)
          this.state = 'off'
        this.sync()
      })
    }
  }

  private handleLine(text: string): void {
    let line: unknown
    try {
      line = JSON.parse(text)
    }
    catch {
      return
    }
    if (!isRecord(line))
      return

    if (typeof line.ready === 'number') {
      this.state = 'up'
      this.exits = 0
      this.startFailures = 0
      if (this.micOn)
        this.deps.holdVoice(SETTLE.ready)
      this.deps.log('mic.ready', { ms: line.ready, aec: this.micOn })
    }
    else if (typeof line.device === 'string') {
      const before = this.device
      this.device = line.device
      // The recorder opens the default microphone and does not follow a change by itself.
      if (before !== undefined && before !== line.device) {
        this.deps.log('mic.device')
        this.restart('换了麦克风')
      }
    }
    else if (typeof line.wakeReady === 'number') {
      this.wakeState = 'up'
      this.wakeLoaded = true
      this.deps.log('wake.ready', {
        ms: line.wakeReady,
        words: Array.isArray(line.words) ? line.words.length : 0,
        skipped: Array.isArray(line.skipped) ? line.skipped.length : 0,
      })
    }
    else if (line.wakeError !== undefined) {
      this.wakeState = 'failed'
      this.wakeWhy = '模型读不了'
      this.deps.log('wake.error', { detail: typeof line.detail === 'string' ? line.detail : undefined })
    }
    else if (typeof line.silent === 'boolean') {
      this.silent = line.silent
      if (line.silent)
        this.deps.log('mic.fail', { why: '没有麦克风权限（开麦 3 秒全是静音）' })
    }
    else if (typeof line.rec === 'string') {
      const segment = this.segments.get(line.rec)
      if (segment && !segment.ended && !segment.started && !segment.closing) {
        segment.started = true
        segment.pre = typeof line.pre === 'number' ? line.pre : 0
        segment.onStart?.(segment)
      }
    }
    else if (typeof line.recEnd === 'string') {
      this.segmentEnded(line.recEnd, line)
    }
    else if (typeof line.error === 'string') {
      this.deps.log('mic.error', { error: line.error })
      if (line.error === 'permission')
        this.permissionDenied = true
    }
    else if (typeof line.warn === 'string') {
      this.deps.log('mic.warn', { warn: line.warn })
    }
    if (line.hit !== undefined || line.reject !== undefined || line.streamEnd !== undefined)
      this.onWakeLine?.(line)
    this.changed()
  }

  private segmentEnded(id: string, line: Record<string, unknown>): void {
    const segment = this.segments.get(id)
    if (!segment)
      return
    this.segments.delete(id)
    if (this.current === segment)
      this.current = undefined
    segment.ended = true
    segment.stopGuard?.()
    const end: SegmentEnd = {
      why: typeof line.why === 'string' ? line.why : '',
      cancelled: line.cancelled === true,
      secs: typeof line.secs === 'number' ? line.secs : undefined,
      peak: typeof line.peak === 'number' ? line.peak : undefined,
    }
    this.deps.log('mic.end', { who: segment.owner, secs: end.secs, why: end.why, pre: segment.pre })
    segment.onEnd?.(segment, end)
    this.afterSegment()
  }

  /** A segment that never ends means that the recorder hangs, or that a preempted segment was not closed. */
  private guard(segment: Held): void {
    if (segment.ended)
      return
    if (segment === this.current) {
      this.deps.log('mic.fail', { why: '录音进程超时没收好', who: segment.owner, max: segment.max })
      this.pendingRestart = undefined
      this.stopProcess('录音超时没收好', '录音进程超时没收好')
      this.sync()
      return
    }
    this.segments.delete(segment.id)
    segment.ended = true
    this.deps.log('mic.fail', { why: '被抢走的那段没等到收好', who: segment.owner, max: segment.max })
    segment.onEnd?.(segment, { why: '录音进程超时没收好', cancelled: false })
    this.afterSegment()
  }

  private start(): boolean {
    if (this.process)
      return true
    if (this.state === 'failed' || this.dead)
      return false
    const aec = this.deps.aec()
    const args = ['--clip-dir', this.deps.clipDir, '--wake', 'off', '--aec', aec ? 'on' : 'off', ...this.deps.wakeArgs()]
    this.deps.mkdir(this.deps.clipDir)
    const generation = ++this.generation
    const process = this.deps.spawn(args, {
      line: (text) => {
        if (generation === this.generation)
          this.handleLine(text)
      },
      exit: (info) => {
        if (generation === this.generation)
          this.handleExit(info)
      },
    })
    if (!process) {
      this.startFailed()
      this.changed()
      return false
    }
    this.process = process
    this.state = 'starting'
    this.silent = false
    this.wakeSent = false
    this.device = undefined
    this.micOn = aec
    this.stopStartRetry?.()
    this.stopStartRetry = undefined
    if (this.micOn)
      this.deps.holdVoice(SETTLE.start)
    this.deps.log('mic.start', { aec })
    this.sendWake()
    return true
  }

  /** Opens, closes, or switches the name call of the process, as things stand. */
  sync(): void {
    const need = this.current !== undefined || this.segments.size > 0 || this.stopLinger !== undefined || (this.wakeWant && !this.hard)
    if (!need || this.dead) {
      this.stopSpeakWait?.()
      this.stopSpeakWait = undefined
      if (this.process)
        this.stopProcess(this.hard ? '开会这类，录完不留' : '没人用了')
      this.changed()
      return
    }
    if (!this.process) {
      // Only for the name call, and with echo cancellation: the start would cut what she says now.
      const onlyWake = this.current === undefined && this.segments.size === 0 && this.stopLinger === undefined
      const left = onlyWake && this.deps.aec() ? this.deps.speakingLeft() : 0
      if (left > 0) {
        if (!this.stopSpeakWait) {
          this.deps.log('wake.wait', { secs: Math.round(left * 10) / 10 })
          this.stopSpeakWait = this.deps.time.after(left + 0.2, () => {
            this.stopSpeakWait = undefined
            this.sync()
          })
        }
        this.changed()
        return
      }
      this.stopSpeakWait?.()
      this.stopSpeakWait = undefined
      // A start that failed while nobody waited for the name call has no retry: try once now.
      if (this.state === 'failed' && this.startFailures > 0 && !this.stopStartRetry && this.wakeWant && !this.hard)
        this.state = 'off'
      this.start()
    }
    this.sendWake()
    this.changed()
  }

  private afterSegment(): void {
    if (this.pendingRestart !== undefined && !this.current && this.segments.size === 0) {
      const why = this.pendingRestart
      this.pendingRestart = undefined
      this.stopProcess(why)
    }
    if (!this.current && this.segments.size === 0 && !(this.wakeWant && !this.hard) && this.process && !this.hard) {
      this.stopLinger?.()
      this.stopLinger = this.deps.time.after(LINGER_SECONDS, () => {
        this.stopLinger = undefined
        this.sync()
      })
    }
    this.sync()
  }

  /** `keep`: the name call is on. `detect`: it listens for the words now. */
  setWake(keep: boolean, detect = keep): void {
    this.wakeWant = keep
    this.wakeDetect = detect
    this.sync()
  }

  /** A meeting or a locked screen. */
  setHard(on: boolean): void {
    this.hard = on
    if (on) {
      this.stopLinger?.()
      this.stopLinger = undefined
    }
    this.sync()
  }

  /** The words, the sensitivity, the voiceprint, or the microphone changed. */
  restart(why = '重开'): void {
    if (this.dead)
      return
    if (this.wakeState === 'failed') {
      this.wakeState = 'off'
      this.wakeWhy = undefined
    }
    if (this.state === 'failed') {
      this.state = 'off'
      this.exits = 0
    }
    if (this.current || this.segments.size > 0) {
      this.pendingRestart = why
      return
    }
    this.stopProcess(why)
    this.sync()
  }

  open(owner: MicOwner, options: OpenOptions = {}): OpenResult {
    if (this.dead)
      return { ok: false, error: '麦克风进程停用了' }
    const priority = PRIORITY[owner]
    if (this.current && this.current.priority > priority)
      return { ok: false, error: `麦克风正给「${OWNER_LABELS[this.current.owner]}」用` }
    // The recorder hands the stream of the name call over: the call must stop first, so that half a
    // sentence does not count as a command.
    if (priority >= PRIORITY.callNatsume)
      this.beforeOpen?.(owner)
    const id = `h${++this.sequence}`
    this.deps.mkdir(this.deps.dir)
    const max = options.max ?? DEFAULT_MAX_SECONDS
    const segment: Held = {
      id,
      owner,
      priority,
      max,
      pre: 0,
      started: false,
      closing: false,
      ended: false,
      path: options.path ?? `${this.deps.dir}/${options.name ?? 'rec'}-${Math.floor(this.deps.time.now())}-${this.sequence}.wav`,
      onStart: options.onStart,
      onEnd: options.onEnd,
    }
    this.stopLinger?.()
    this.stopLinger = undefined
    if (this.state === 'failed') {
      this.state = 'off'
      this.exits = 0
    }
    if (!this.start())
      return { ok: false, error: '麦克风进程起不来' }
    this.segments.set(id, segment)
    this.current = segment
    segment.stopGuard = this.deps.time.after(max + REC_GRACE_SECONDS, () => this.guard(segment))
    this.send(`rec ${id} ${options.pre ?? 0} ${max} ${segment.path}`)
    this.deps.log('mic.open', { who: owner, pre: options.pre ?? 0, max })
    this.changed()
    return { ok: true, segment }
  }

  /** Ends the segment and keeps the file. */
  close(segment: Segment | undefined): void {
    this.end(segment, 'recend')
  }

  /** Ends the segment and deletes the file. */
  cancel(segment: Segment | undefined): void {
    this.end(segment, 'reccancel')
  }

  private end(segment: Segment | undefined, command: 'recend' | 'reccancel'): void {
    if (!segment || segment.ended || !this.segments.has(segment.id))
      return
    segment.closing = true
    this.send(`${command} ${segment.id}`)
  }

  /** The listen process ends. */
  dispose(): void {
    this.stopRetry?.()
    this.stopRetry = undefined
    this.stopStartRetry?.()
    this.stopStartRetry = undefined
    this.wakeWant = false
    this.wakeDetect = false
    this.hard = false
    this.pendingRestart = undefined
    this.stopProcess('停插件')
    this.startFailures = 0
    this.exits = 0
    this.state = 'off'
    this.wakeState = 'off'
    this.wakeWhy = undefined
    this.permissionDenied = false
    this.dead = false
  }
}
