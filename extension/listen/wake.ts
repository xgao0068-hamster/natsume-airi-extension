/**
 * The rules of the name call, the port of `natsume-listen/wake.lua`: when the keyword model listens, when a
 * hit counts, and what the status line says. The process itself belongs to `mic.ts`, and what happens after
 * a hit to `wake-call.ts`.
 *
 * It stops while the screen is locked or asleep, in a meeting (and 3 s after), and while a meeting
 * application runs. Do-not-disturb does not stop it, as before: she is hidden and silent then, and the main
 * layer keeps her lines back.
 *
 * The log never has a wake word.
 */
import type { Scheduler } from '../watch/say'
import type { Microphone } from './mic'
import type { WakeConfig } from './wake-config'

import { SENSE } from './wake-config'

export const MEETING_RESUME_SECONDS = 3
/** Her own voice counts this long after she stopped. */
export const SPEAKING_GRACE_SECONDS = 0.6

export type HardReason = 'locked' | 'meeting' | 'meetingApp'
export type SoftReason = 'command' | 'keys' | 'voiceprint'

const HARD_LABELS: Readonly<Record<HardReason, string>> = { locked: '锁屏', meeting: '开会', meetingApp: '会议软件开着' }
const SOFT_LABELS: Readonly<Record<SoftReason, string>> = { command: '命令模式在录', keys: '按着右 ⌥ 在录', voiceprint: '录声纹' }

export interface WakeDeps {
  time: Scheduler
  mic: Microphone
  log: (event: string, fields?: Record<string, unknown>) => void
  config: () => WakeConfig
  words: () => readonly string[]
  /** The folder of the keyword model, when it is complete. */
  modelDir: () => string | undefined
  /** The speaker model and the profile, each when it is there. */
  voiceprintFiles: () => { model?: string, profile?: string }
  /** Whether she speaks, or did within this many seconds. */
  speaking: (graceSeconds: number) => boolean
  /** Somebody records now. */
  busy: () => boolean
  remove: (path: string) => void
}

export interface StreamEnd {
  path: string
  why: string
  peak?: number
}

export class WakeRules {
  /** A hit that counts. Without an owner the stream is ended at once. */
  onHit: ((word: string, score: number | undefined, stream: string | undefined) => void) | undefined
  onStreamEnd: ((end: StreamEnd) => void) | undefined

  private readonly deps: WakeDeps
  private readonly hard = new Set<HardReason>()
  private readonly soft = new Set<SoftReason>()
  private armed = false
  private stopMeeting: (() => void) | undefined
  /** Why it cannot listen, apart from what the recorder says. */
  private failure: string | undefined
  private warnedModel = false
  private warnedVoiceprint = false
  private lastStatus: string | undefined
  /** The file that the recorder writes after a hit that counts. */
  private stream: string | undefined
  /** The file of a hit that did not count: it is deleted when it is done. */
  private ignored: string | undefined
  private settingsSeen: string
  private wordsSeen: string

  constructor(deps: WakeDeps) {
    this.deps = deps
    this.settingsSeen = this.settingsKey()
    this.wordsSeen = deps.words().join(',')
    deps.mic.onWakeLine = line => this.line(line)
    deps.mic.onChange = () => this.note()
    deps.mic.onStopped = () => this.stopped()
  }

  /** The arguments of the recorder for the keyword model and the voiceprint. */
  args(): string[] {
    const config = this.deps.config()
    const sense = SENSE[config.wakeSense] ?? SENSE.low
    const words = this.deps.words()
    this.wordsSeen = words.join(',')
    const args = [
      '--model',
      this.deps.modelDir() ?? '-',
      '--words',
      words.join(','),
      '--threshold',
      String(sense.threshold),
      '--score',
      String(sense.score),
      '--frames',
      String(Math.max(1, Math.floor(config.wakeFrames || 1))),
    ]
    if (!config.voiceprint)
      return args
    const { model, profile } = this.deps.voiceprintFiles()
    if (model && profile) {
      args.push('--voiceprint', model, '--profile', profile, '--vp-threshold', String(config.voiceprintMin))
    }
    else if (!this.warnedVoiceprint) {
      this.warnedVoiceprint = true
      this.deps.log('wake.voiceprint', { on: false, why: model ? '这台还没录声纹' : '没有声纹模型' })
    }
    return args
  }

  /** The vocabulary, her window, and the rest are ready: from now on it may listen. */
  arm(): void {
    this.armed = true
    this.sync()
  }

  /** Stops listening until `arm()` again. A meeting or a locked screen stays noted. */
  disarm(): void {
    this.armed = false
    this.deps.mic.dispose()
    this.stopped()
    this.ignored = undefined
    this.soft.clear()
    this.failure = undefined
    this.note()
  }

  statusText(): string {
    const config = this.deps.config()
    if (!config.wake)
      return '关着'
    if (this.failure)
      return `出错了：${this.failure}`
    const status = this.deps.mic.status()
    const denied = '没有麦克风权限（录到的全是静音），去 系统设置 → 隐私与安全性 → 麦克风 给 AIRI 打开'
    if (status.permissionDenied)
      return denied
    if (status.wake === 'failed')
      return `出错了：${status.wakeWhy ?? '起不来'}`
    if (status.state === 'failed')
      return '录音小程序正在重试'
    if (this.hard.size > 0)
      return `停了：${[...this.hard].map(reason => HARD_LABELS[reason]).sort().join('、')}`
    if (status.state === 'waiting')
      return '没有麦克风，接上就好'
    if (!this.armed || status.state === 'starting' || status.wake === 'loading')
      return '正在起来'
    if (!this.deps.mic.running())
      return this.deps.mic.waitingSpeech() ? '正在起来：等她说完' : '没在跑'
    if (status.silent)
      return denied
    if (this.soft.size > 0)
      return `暂停：${[...this.soft].map(reason => SOFT_LABELS[reason]).sort().join('、')}`
    if (this.stream)
      return '在录：叫了夏目'
    if (status.who)
      return `暂停：${status.who} 在录`
    return status.wake === 'up' ? '在听' : '正在起来'
  }

  private note(): void {
    const state = this.statusText()
    if (state === this.lastStatus)
      return
    this.lastStatus = state
    this.deps.log('wake.state', { state })
  }

  /** Opens or closes the microphone for the name call, as things stand. */
  sync(): void {
    this.apply()
    this.note()
  }

  private apply(): void {
    const { mic, config, modelDir, words, log } = this.deps
    mic.setHard(this.hard.size > 0)
    if (!this.armed)
      return
    let on = config().wake && this.hard.size === 0
    if (on && !modelDir()) {
      this.failure = '找不到模型'
      if (!this.warnedModel) {
        this.warnedModel = true
        log('wake.fail', { why: '找不到模型' })
      }
      on = false
    }
    else if (on) {
      this.failure = undefined
    }
    if (on && words().length === 0)
      on = false
    mic.setWake(on, on && this.soft.size === 0)
  }

  block(reason: HardReason, on: boolean): void {
    if (on)
      this.hard.add(reason)
    else
      this.hard.delete(reason)
    this.sync()
  }

  /** The keyword model does not listen for a while, but the process stays. */
  hold(reason: SoftReason, on: boolean): void {
    if (on)
      this.soft.add(reason)
    else
      this.soft.delete(reason)
    this.sync()
  }

  /** What the watch process says about a meeting. */
  setMeeting(on: boolean): void {
    this.stopMeeting?.()
    this.stopMeeting = undefined
    if (on) {
      this.block('meeting', true)
      return
    }
    this.stopMeeting = this.deps.time.after(MEETING_RESUME_SECONDS, () => {
      this.stopMeeting = undefined
      this.block('meeting', false)
    })
  }

  /** A meeting application runs. It must not depend on whether the microphone is in use. */
  setMeetingApp(open: boolean): void {
    this.block('meetingApp', open)
  }

  setLocked(locked: boolean): void {
    this.block('locked', locked)
  }

  woke(): void {
    this.restart('醒来')
    this.block('locked', false)
  }

  restart(why = '重开'): void {
    this.failure = undefined
    this.warnedModel = false
    this.warnedVoiceprint = false
    this.deps.mic.restart(why)
    this.sync()
  }

  private settingsKey(): string {
    const config = this.deps.config()
    return [config.wakeSense, config.wakeFrames, config.voiceprint, config.voiceprintMin, config.aec].join('|')
  }

  /** The settings changed: the recorder starts again when one of its arguments did. */
  settingsChanged(): void {
    const key = this.settingsKey()
    if (key !== this.settingsSeen) {
      this.settingsSeen = key
      this.restart('唤醒设置改了')
      return
    }
    this.sync()
  }

  /** The vocabulary was read again. */
  vocabularyChanged(): void {
    const words = this.deps.words().join(',')
    if (words !== this.wordsSeen) {
      this.wordsSeen = words
      this.restart('唤醒词改了')
    }
  }

  private line(line: Record<string, unknown>): void {
    const score = typeof line.score === 'number' ? line.score : undefined
    const voice = typeof line.voice === 'number' ? line.voice : undefined
    if (typeof line.hit === 'string') {
      this.hit(line.hit, score, typeof line.stream === 'string' ? line.stream : undefined, voice)
    }
    else if (typeof line.reject === 'string') {
      this.deps.log('wake.reject', { score, voice, min: this.deps.config().voiceprintMin })
    }
    else if (typeof line.streamEnd === 'string') {
      this.streamEnded({
        path: line.streamEnd,
        why: typeof line.why === 'string' ? line.why : '',
        peak: typeof line.peak === 'number' ? line.peak : undefined,
      })
    }
  }

  /** While she speaks, while you record, and while it is held, a hit does not count. */
  private hit(word: string, score: number | undefined, stream: string | undefined, voice: number | undefined): void {
    const { speaking, busy, mic, log } = this.deps
    const held = [...this.soft][0]
    const reason = held ? SOFT_LABELS[held] : speaking(SPEAKING_GRACE_SECONDS) ? '她在说话' : busy() ? '在录音' : undefined
    if (reason) {
      log('wake.ignore', { score, why: reason })
      if (stream) {
        this.ignored = stream
        mic.send('endstream')
      }
      return
    }
    this.stream = stream
    if (voice !== undefined)
      log('wake.voice', { voice })
    if (this.onHit)
      this.onHit(word, score, stream)
    else if (stream)
      mic.send('endstream')
  }

  private streamEnded(end: StreamEnd): void {
    if (end.path === this.ignored) {
      this.ignored = undefined
      this.deps.remove(end.path)
      return
    }
    if (end.path === this.stream)
      this.stream = undefined
    if (this.onStreamEnd)
      this.onStreamEnd(end)
    else
      this.deps.remove(end.path)
  }

  private stopped(): void {
    const path = this.stream
    this.stream = undefined
    if (path)
      this.onStreamEnd?.({ path, why: '进程停了' })
  }

  /** The sentence after the name is done or not wanted: the recorder closes the file. */
  endStream(): void {
    if (this.stream)
      this.deps.mic.send('endstream')
  }

  streaming(): string | undefined {
    return this.stream
  }

  /** The microphone is open for us: the meeting watcher must not count it. */
  micHeld(): boolean {
    return this.deps.mic.running()
  }

  dispose(): void {
    this.stopMeeting?.()
    this.stopMeeting = undefined
    this.deps.mic.dispose()
    this.stopped()
    this.ignored = undefined
    this.hard.clear()
    this.soft.clear()
    this.failure = undefined
    this.armed = false
  }
}

/** `natsume.command` of the menu (`wake:on`, `wake:off`, `wake`): the new value, or nothing for another one. */
export function wakeCommand(command: string | undefined, current: boolean): boolean | undefined {
  if (command === 'wake:on')
    return true
  if (command === 'wake:off')
    return false
  if (command === 'wake')
    return !current
  return undefined
}
