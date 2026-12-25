/**
 * The right ⌥ key (`natsume-listen/keys.lua`): hold it to say a command; tap it and hold it again to
 * dictate. The recording starts at the press. After 0.3 s she stops talking, takes the listening pose, and
 * shows the tip, also when the microphone is not ready yet. A tap, another key, or another modifier throws
 * the recording away.
 *
 * The log has the engine, the time, and the number of characters. It never has the words.
 */
import type { Scheduler } from '../watch/say'
import type { Hearer } from './hear'
import type { PermissionState } from './permissions'
import type { TalkConfig } from './talk-config'
import type { LiveSession, Recognizer, Transcript, VoiceBank } from './recognition'
import type { Microphone, Recording } from './talk-ports'
import type { Turn } from './turn'

export const TIPS = Object.freeze({
  listen: '在听…松开就好',
  dictate: '听写…松开就打进去',
  starting: '稍等，麦克风在起来…',
  think: '在想…',
  lost: '录音断了，再按一次',
  notReady: '麦克风未就绪，再按一次',
  silent: '麦克风没有声音：隐私与安全性 → 麦克风 → AIRI',
  undecided: '麦克风还没授权：在夏目设置里点授权',
})

export interface TalkTip {
  show: (kind: 'listen' | 'think' | 'note', text: string, seconds?: number) => void
  live: (final: string, pending: string) => void
  hide: () => void
}

export interface TalkKeyDeps {
  time: Scheduler
  config: () => TalkConfig
  microphone: Microphone
  recognizer: Recognizer
  bank: VoiceBank
  tip: TalkTip
  turn: Turn
  hearer: Pick<Hearer, 'begin' | 'handle'>
  dictation: {
    remember: () => Promise<number | undefined>
    insert: (text: string, target: Promise<number | undefined> | undefined) => Promise<void>
  }
  /** The permission of the microphone, as last seen. */
  permission: () => PermissionState
  /** Stops what she says and what waits to be said, so that it is not recorded. */
  hush: () => void
  /** A new press also ends the name call (part 6). */
  stopOthers: () => void
  log: (event: string, fields: Record<string, unknown>) => void
}

interface Hold {
  dictation: boolean
  segment: number
  /** The input field that had the focus at the press of a dictation. */
  target?: Promise<number | undefined>
  recording?: Recording
  live?: LiveSession
  /** Words of the live transcription are on the screen. */
  words: boolean
  /** Held for `hold` seconds. A shorter press is a tap. */
  held: boolean
  listening: boolean
  stopTimers: Array<() => void>
}

export class TalkKey {
  private readonly deps: TalkKeyDeps
  private hold: Hold | undefined
  private lastTap: number | undefined
  /** The recordings that were released and are not closed yet. */
  private closing = 0
  /** A press and a discard each start a new one. A result of an older one does nothing. */
  private sequence = 0

  constructor(deps: TalkKeyDeps) {
    this.deps = deps
  }

  /** While the key is down, she does not start to speak. */
  holding(): boolean {
    return this.hold !== undefined
  }

  /** The key is down, or the microphone still writes a recording of it or of a dictation. */
  busy(): boolean {
    return this.hold !== undefined || this.closing > 0
  }

  down(): void {
    if (this.hold)
      return
    const { time, config, hearer, recognizer, dictation, stopOthers } = this.deps
    const settings = config()
    stopOthers()
    const segment = hearer.begin()
    const tapped = this.lastTap !== undefined && time.now() - this.lastTap <= settings.dictateGap
    this.lastTap = undefined
    this.sequence += 1
    const hold: Hold = { dictation: settings.dictate && tapped, segment, words: false, held: false, listening: false, stopTimers: [] }
    this.hold = hold
    if (hold.dictation)
      hold.target = dictation.remember()
    recognizer.ensure()
    this.record(hold)
    hold.stopTimers.push(time.after(settings.hold, () => this.held(hold)))
    hold.stopTimers.push(time.after(settings.max, () => this.tooLong(hold)))
  }

  up(): void {
    const hold = this.hold
    if (!hold)
      return
    if (hold.listening && hold.recording?.started) {
      this.finish(hold)
      return
    }
    // A release while the microphone starts, after the hold time, is not a tap.
    const tap = !hold.held
    this.discard()
    if (tap)
      this.lastTap = this.deps.time.now()
  }

  /** Another key or modifier: it was a shortcut, not a press to talk. */
  other(): void {
    if (this.hold)
      this.discard()
    this.lastTap = undefined
  }

  /** The key helper is gone, or the listening ends. */
  stop(): void {
    this.other()
  }

  private record(hold: Hold): void {
    const { microphone, config, permission, tip, log } = this.deps
    // No microphone is opened while the permission is not decided.
    const state = permission()
    if (state !== 'granted') {
      tip.show('note', state === 'denied' ? TIPS.silent : TIPS.undecided, 3)
      return
    }
    const settings = config()
    const opened = microphone.open(hold.dictation ? 'dictation' : 'key', { pre: settings.pre, max: settings.max + 2 }, {
      started: (recording) => {
        if (this.hold === hold && hold.recording === recording && hold.listening)
          this.hear(hold)
      },
      lost: (recording, why) => {
        if (this.hold !== hold || hold.recording !== recording)
          return
        log('record.lost', { why })
        hold.recording = undefined
        this.discard()
        tip.show('note', TIPS.lost, 2)
      },
    })
    if ('error' in opened) {
      log('record.failed', { why: opened.error })
      tip.show('note', opened.error, 2)
      return
    }
    hold.recording = opened
  }

  /** Held long enough: she listens, whether the microphone is ready or not. */
  private held(hold: Hold): void {
    if (this.hold !== hold)
      return
    hold.held = true
    this.deps.hush()
    if (!hold.recording)
      return
    hold.listening = true
    this.deps.turn.event('listen_start', { ear: true }, hold.dictation ? 'dictation' : 'key')
    if (hold.recording.started)
      this.hear(hold)
    else
      this.deps.tip.show('listen', TIPS.starting)
  }

  /** The microphone writes. */
  private hear(hold: Hold): void {
    const { tip, recognizer } = this.deps
    tip.show('listen', hold.dictation ? TIPS.dictate : TIPS.listen)
    const sequence = this.sequence
    hold.live ??= recognizer.live(hold.recording!.path, {
      text: (final, pending) => {
        if (sequence !== this.sequence || final + pending === '')
          return
        hold.words = true
        tip.live(final, pending)
      },
    })
  }

  private tooLong(hold: Hold): void {
    if (this.hold !== hold)
      return
    if (hold.listening && hold.recording?.started) {
      this.finish(hold)
      return
    }
    this.discard()
    this.deps.tip.show('note', TIPS.notReady, 2)
  }

  private discard(): void {
    const hold = this.hold
    if (!hold)
      return
    this.hold = undefined
    this.sequence += 1
    for (const stop of hold.stopTimers)
      stop()
    hold.live?.cancel()
    if (hold.recording)
      this.deps.microphone.cancel(hold.recording)
    if (hold.listening)
      this.deps.turn.event('cancel')
    // Without a recording the tip says why there is none, and keeps its time.
    if (hold.recording)
      this.deps.tip.hide()
  }

  private finish(hold: Hold): void {
    this.hold = undefined
    for (const stop of hold.stopTimers)
      stop()
    const sequence = this.sequence
    const recording = hold.recording!
    this.closing += 1
    this.deps.time.after(this.deps.config().tail, () => {
      if (recording.ended) {
        this.closing -= 1
        hold.live?.cancel()
        if (sequence === this.sequence) {
          this.deps.turn.event('cancel')
          this.deps.tip.hide()
        }
        return
      }
      this.deps.microphone.close(recording, (peak) => {
        this.closing -= 1
        this.transcribe(hold, sequence, recording.path, peak)
      })
    })
  }

  private transcribe(hold: Hold, sequence: number, path: string, peak: number | undefined): void {
    const { turn, tip, recognizer, config } = this.deps
    // A newer press has the turn and the tip.
    if (sequence === this.sequence) {
      turn.event('listen_end')
      if (!hold.words || !config().liveTip)
        tip.show('think', TIPS.think)
    }
    let completed = false
    const done = (result: Transcript): void => {
      if (completed)
        return
      completed = true
      this.deps.bank.take(path, { mode: hold.dictation ? '听写' : '按键', text: result.text, engine: result.engine, error: result.error })
      if (sequence !== this.sequence)
        return
      this.heard(hold, result)
    }
    const options = { dictation: hold.dictation, peak }
    if (hold.live)
      hold.live.finish(path, done, options)
    else
      recognizer.recognize(path, done, options)
  }

  private heard(hold: Hold, result: Transcript): void {
    const { turn, tip, hearer, dictation, log, permission } = this.deps
    const { error, engine } = result
    const text = result.text ?? ''
    const fail = (tipText: string, seconds: number, kind: string, line: string): void => {
      tip.show('note', tipText, seconds)
      turn.react(kind, line)
    }
    if (error !== undefined)
      log('recognize.failed', { engine, error })
    if (error === 'local_unavailable')
      return fail('本机识别不可用，查看夏目设置 → 语音与麦克风', 3, 'failure', '这次没能用本机识别。')
    if (error === 'asr_error')
      return fail('没听成，再试一次', 2, 'failure', '没听成，再试一次。')
    if (error === 'no_speech') {
      // A quiet recording is not a missing permission. All zeros is.
      if (permission() === 'denied' || result.peak === 0)
        return fail(TIPS.silent, 3, 'failure', '麦克风没有声音，检查一下权限。')
      return fail('没听到，再说一次', 2, 'unclear', '太短了，没听到。')
    }
    if (error !== undefined)
      return fail('没听清，再说一次', 2, 'unclear', '……再说一遍。')
    log('recognized', { engine, ms: result.ms, chars: [...text].length, dictation: hold.dictation })
    if (hold.dictation) {
      turn.event('cancel')
      void dictation.insert(text, hold.target)
      return
    }
    void hearer.handle(text, hold.segment)
  }
}
