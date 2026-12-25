/**
 * What happens after the keyword model heard a wake word, the port of `natsume-listen/wakecmd.lua`. It is
 * like holding right ⌥ without a key: the words show while you speak, a pause ends the sentence, the sentence
 * must start with a wake word, and the rest goes the way of a sentence of the key (`hear.ts`).
 *
 * The command screen of the launcher is not ported. With the name alone she says that the launcher is off.
 *
 * The log has the route and the number of characters. It never has the words.
 */
import type { Scheduler } from '../watch/say'
import type { LiveSession, Recognizer, Transcript, VoiceBank } from './recognition'
import type { Turn } from './turn'
import type { WakeConfig } from './wake-config'
import type { SplitWakeWord, WakeSplit } from './wake-word'
import type { StreamEnd } from './wake'

import { trimAll } from './text'

export const NAME_ONLY_LINE = '启动器关着，叫了名字请把话接着说完。'
/** Without any word for this long, the whole recording is recognized once, or nothing was said. */
export const NO_WORDS_SECONDS = 4
/** A local Whisper takes about a second more after the pause, so the name alone waits longer. */
export const LOCAL_EXTRA_SECONDS = 1

export interface NameCallTip {
  listening: (text: string) => void
  live: (final: string, pending: string) => void
  thinking: (text: string) => void
  note: (text: string, seconds: number) => void
  hide: () => void
}

export interface OutputVolume {
  read: () => { uid: string, volume: number, muted: boolean } | undefined
  /** `false`: it could not be set. */
  set: (volume: number) => boolean
}

export interface NameCallDeps {
  time: Scheduler
  log: (event: string, fields?: Record<string, unknown>) => void
  config: () => WakeConfig
  wake: { endStream: () => void }
  split: SplitWakeWord
  hearer: { begin: () => number, handle: (text: string, segment: number, source?: 'wake') => unknown }
  turn: Turn
  tip: NameCallTip
  recognizer: Recognizer
  bank: VoiceBank
  output: OutputVolume
  /** Stops what she says now, so that it is not recorded. */
  stopVoice: () => void
  /** Right ⌥ is held. */
  keyDown: () => boolean
  remove: (path: string) => void
}

type TimerName = 'quiet' | 'name' | 'fall' | 'hear' | 'end'

interface Call {
  n: number
  word: string
  started: number
  segment: number
  phase: 'hear' | 'think' | 'idle'
  /** The recorder still writes the sentence. */
  stream: boolean
  file?: string
  live?: LiveSession
  timers: Partial<Record<TimerName, () => void>>
  textAt?: number
  /** Where the sentence goes on after a first piece that was taken for the name. */
  nameAt?: number
  used: boolean
  streamEnded: boolean
  peak?: number
  afterEnd?: () => void
  went: boolean
  doneWhy?: string
}

export class NameCall {
  private readonly deps: NameCallDeps
  private call: Call | undefined
  private count = 0
  private ducked: { uid: string, volume: number, to: number } | undefined

  constructor(deps: NameCallDeps) {
    this.deps = deps
  }

  /** A call is in work. */
  active(): boolean {
    return this.call !== undefined && this.call.phase !== 'idle'
  }

  /** You speak the sentence now. */
  recording(): boolean {
    return this.call?.phase === 'hear'
  }

  private timer(call: Call, name: TimerName, seconds?: number, run?: () => void): void {
    call.timers[name]?.()
    delete call.timers[name]
    if (seconds === undefined || !run)
      return
    call.timers[name] = this.deps.time.after(seconds, () => {
      delete call.timers[name]
      if (this.call === call)
        run()
    })
  }

  private timersOff(call: Call): void {
    for (const name of ['quiet', 'name', 'fall', 'hear', 'end'] as const)
      this.timer(call, name)
  }

  /** Lowers the volume while you speak, and sets it back unless somebody else changed it. */
  private duck(on: boolean): void {
    const { output, config, log } = this.deps
    if (on) {
      const share = config().wakeDuck
      if (this.ducked || share >= 1)
        return
      const found = output.read()
      if (!found || found.volume < 5 || found.muted)
        return
      const to = Math.floor(found.volume * Math.max(0, share) + 0.5)
      if (output.set(to)) {
        this.ducked = { uid: found.uid, volume: found.volume, to }
        log('wake.duck', { from: found.volume, to })
      }
      return
    }
    const before = this.ducked
    if (!before)
      return
    this.ducked = undefined
    const now = output.read()
    if (now && now.uid === before.uid && Math.abs(now.volume - before.to) <= 2)
      output.set(before.volume)
  }

  /** Ends the call without doing anything: a press of the key, a recording of higher priority, or a failure. */
  stop(why: string): void {
    const call = this.call
    if (!call)
      return
    this.duck(false)
    this.timersOff(call)
    call.live?.cancel()
    call.live = undefined
    if (call.stream)
      this.deps.wake.endStream()
    const file = call.file
    call.file = undefined
    if (file)
      this.deps.time.after(0.5, () => this.deps.remove(file))
    if (call.phase !== 'idle') {
      this.deps.log('wake.end', { n: call.n, why, used: call.used, secs: Math.floor(this.deps.time.now() - call.started) })
      this.deps.tip.hide()
      this.deps.turn.event('cancel')
    }
    call.phase = 'idle'
    this.call = undefined
  }

  /** The keyword model heard `word`. `stream` is the file that the recorder writes from 2 s before it on. */
  hit(word: string, score: number | undefined, stream: string | undefined): void {
    const { hearer, log, config, keyDown, wake } = this.deps
    if (this.active() || keyDown()) {
      if (stream)
        wake.endStream()
      return
    }
    const n = ++this.count
    // The same count as a press of the key: a preview that waits is dropped.
    const segment = hearer.begin()
    log('wake.hit', { n, score, sense: config().wakeSense, stream: stream !== undefined })
    if (!stream) {
      log('wake.nostream', { n })
      return
    }
    const call: Call = {
      n,
      word,
      started: this.deps.time.now(),
      segment,
      phase: 'hear',
      stream: true,
      file: stream,
      timers: {},
      used: false,
      streamEnded: false,
      went: false,
    }
    this.call = call
    this.duck(true)
    this.deps.stopVoice()
    this.deps.turn.event('listen_start', undefined, 'wake')
    this.deps.tip.listening('在听…')
    call.live = this.deps.recognizer.live(stream, {
      text: (final, pending) => this.heardText(call, final, pending),
      endpoint: (final) => {
        if (this.call !== call || call.phase !== 'hear')
          return
        if (trimAll(final) !== '' || call.live?.localWhisper)
          this.quiet(call)
      },
      fail: (kind) => {
        if (this.call !== call)
          return
        log('wake.asr', { n: call.n, error: kind })
        if (call.phase === 'hear')
          this.done(call, '识别没成')
      },
    }, { call: true })
    // No word at all: without a live engine the whole recording is recognized; with one it was noise. A local
    // Whisper often finds no end of a sentence while a song plays, so it also gets the whole recording.
    this.timer(call, 'fall', NO_WORDS_SECONDS, () => {
      const live = call.live
      if (live && live.state !== 'off' && !live.localWhisper)
        this.stop('没听到说话')
      else
        this.done(call, live?.localWhisper ? '4 秒没字，整段认' : '没有在线识别')
    })
    this.timer(call, 'hear', config().wakeHear, () => this.done(call, '太长'))
  }

  private heardText(call: Call, final: string, pending: string): void {
    if (this.call !== call || call.phase !== 'hear')
      return
    this.deps.tip.live(final, pending)
    if (trimAll(final + pending) === '')
      return
    call.textAt = this.deps.time.now()
    this.timer(call, 'name')
    this.timer(call, 'fall')
    this.timer(call, 'quiet', this.deps.config().wakeEnd, () => this.quiet(call))
  }

  /**
   * The wake word at the start. A local Whisper often writes the name alone, said before a pause, as
   * something else: the first short piece is then taken for the name.
   */
  private nameIn(call: Call, text: string, parts?: string): WakeSplit | undefined {
    const split = this.deps.split(text, undefined, true)
    const live = call.live
    if (split && split.rest === '' && live?.localWhisper && call.nameAt === undefined && live.segments === 1) {
      call.nameAt = live.final.length
      call.textAt = this.deps.time.now()
    }
    if (split || !live?.localWhisper)
      return split
    // The whole pass did not give the name: the pieces without the first one.
    if (call.nameAt !== undefined)
      return { word: call.word, rest: trimAll((parts ?? text).slice(call.nameAt)) }
    if (live.segments === 1 && (live.lastSegmentSeconds ?? 9) <= 1.2) {
      call.nameAt = live.final.length
      call.textAt = this.deps.time.now()
      this.timer(call, 'fall')
      this.deps.log('wake.name', { n: call.n })
      return { word: call.word, rest: '' }
    }
    return undefined
  }

  /** A pause. With the name alone it waits until `wakeName` is over; with more the sentence is done. */
  private quiet(call: Call): void {
    if (this.call !== call || call.phase !== 'hear')
      return
    const live = call.live
    const split = this.nameIn(call, trimAll((live?.final ?? '') + (live?.pending ?? '')))
    if (split && split.rest === '') {
      const waited = this.deps.time.now() - (call.textAt ?? call.started)
      const extra = live?.localWhisper ? LOCAL_EXTRA_SECONDS : 0
      this.timer(call, 'name', Math.max(0.05, this.deps.config().wakeName + extra - waited), () => this.nameOnly(call))
      return
    }
    this.done(call, '停顿')
  }

  private nameOnly(call: Call): void {
    if (this.call !== call || call.phase !== 'hear')
      return
    this.deps.log('wake.check', { n: call.n, route: 'name', ms: Math.floor((this.deps.time.now() - call.started) * 1000) })
    this.stop('启动器没开')
    this.deps.turn.react('failure', NAME_ONLY_LINE)
  }

  /** The sentence is over: the recorder closes the file, then comes one pass over the whole of it. */
  private done(call: Call, why: string): void {
    if (this.call !== call || call.phase !== 'hear')
      return
    this.timersOff(call)
    this.duck(false)
    call.phase = 'think'
    call.doneWhy = why
    this.deps.turn.event('listen_end')
    const live = call.live
    if (!live || live.state !== 'live' || live.final + live.pending === '')
      this.deps.tip.thinking('在想…')
    const go = (): void => {
      if (this.call !== call || call.phase !== 'think' || call.went)
        return
      call.went = true
      this.timer(call, 'end')
      if (!call.live || !call.file) {
        this.stop('没有在线识别')
        return
      }
      call.live.finish(call.file, result => this.recognized(call, result), { peak: call.peak })
    }
    call.afterEnd = go
    if (call.streamEnded) {
      go()
      return
    }
    this.deps.wake.endStream()
    this.timer(call, 'end', 1, go)
  }

  private recognized(call: Call, result: Transcript): void {
    if (this.call !== call || call.phase !== 'think')
      return
    const { log, bank, time, tip, config, hearer } = this.deps
    const file = call.file
    call.file = undefined
    if (file)
      time.after(0.5, () => bank.take(file, { mode: 'wake', text: result.text, engine: result.engine, error: result.error }))
    if (result.error) {
      log('wake.check', { n: call.n, error: result.error, engine: result.engine })
      if (result.error === 'no_speech') {
        this.stop('没听到说话')
        return
      }
      this.stop('识别没成')
      tip.note('没听清，再说一次', 2)
      return
    }
    const text = result.text ?? ''
    let split = this.nameIn(call, text, result.parts)
    if (!split && !config().wakeCheck)
      split = { word: call.word, rest: trimAll(text) }
    log('wake.check', {
      n: call.n,
      route: !split ? 'none' : split.rest === '' ? 'name' : 'say',
      chars: [...text].length,
      ms: result.ms,
      engine: result.engine,
      done: call.doneWhy,
      segs: call.live?.segments,
      segSecs: call.live?.lastSegmentSeconds,
    })
    if (!split) {
      this.stop('开头不是唤醒词')
      return
    }
    if (split.rest === '') {
      // The recorder's file is done already.
      call.stream = false
      call.phase = 'hear'
      call.live = undefined
      this.nameOnly(call)
      return
    }
    call.used = true
    log('wake.end', { n: call.n, why: '交给口令', used: true, chars: [...split.rest].length, secs: Math.floor(time.now() - call.started) })
    call.phase = 'idle'
    this.call = undefined
    hearer.handle(split.rest, call.segment, 'wake')
  }

  /** The recorder closed the file of the sentence: done, too long, or the process stopped. */
  streamEnded(end: StreamEnd): void {
    const call = this.call
    if (!call || !call.stream || call.file !== end.path) {
      this.deps.time.after(1, () => this.deps.remove(end.path))
      return
    }
    call.streamEnded = true
    call.peak = end.peak
    if (call.phase === 'think')
      call.afterEnd?.()
    else if (call.phase === 'hear')
      this.done(call, `录音停了：${end.why}`)
  }
}
