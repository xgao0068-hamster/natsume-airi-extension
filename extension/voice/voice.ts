/**
 * Says one line at a time. A new line stops the old one.
 *
 * Each line that comes in gets exactly one answer: `voice.started` and later `voice.ended`, or
 * `voice.silent`. The main layer moves the mouth by these, and Hammerspoon waits for them.
 */
import type { Japanese } from './ja'
import type { VoiceOutbound } from './messages'
import type { Player, PlayerClock } from './player'
import type { Synth } from './synth'

import { GREETING_JAPANESE } from '../shared/greetings'
import { speakable } from './text'

/** The lines that are said often. Their sounds are made ahead of time, in Chinese here and in Japanese there. */
export const WARM_LINES: readonly string[] = [
  '……在呢，什么事？', '……嗯，你说。', '等一下。', '好了。', '这个我做不了。', '……再说一遍。', '……别说了。', '……这有什么。',
  '……别闹。', '……干什么。', '……在呢。', '嗯？', '……别摸头。', '……掉下来了。', '……喂。',
  '你看一眼，按回车。', '这句我拿不准，你看一眼。', '网络有点慢，你看一眼。', '是这个吗？按回车。',
  '要搜这个吗？按回车。', '要关掉吗？按回车。', '没听成，再试一次。', '麦克风没有声音，检查一下权限。', '太短了，没听到。',
  '那我待在前面。', '回桌面了。', '……来了。', '……这样？', '回原来大小了。', '……那我不出声了。', '……嗯，听得到吗？',
  '切过去了。', '复制好了。', '贴上了。', '放回剪贴板了。', '颜色复制好了。', '打开了。', '在访达里找到了。', '在 Warp 里打开了。', '去搜了。',
  '记下了。', '今天没有到期的事。', '到点了：…',
]

export interface VoiceOptions {
  japanese: Japanese
  synth: Synth
  player: Player
  clock: PlayerClock
  send: (message: VoiceOutbound) => void
}

interface Line {
  id: number
  state: 'waiting' | 'playing' | 'over'
}

export class Voice {
  private current: Line | undefined
  private holdUntil = 0

  constructor(private readonly options: VoiceOptions) {}

  /**
   * `japanese` is given for a sentence that was put together and is in no table, such as a weather report.
   * With `waitMs`, the line stays without a sound when the sound is not there in that time.
   */
  async say(id: number, text: string, japanese?: string, waitMs?: number): Promise<void> {
    this.stop()
    const line: Line = { id, state: 'waiting' }
    this.current = line
    try {
      const said = japanese ?? this.options.japanese.say(text)
      if (said === undefined || !speakable(said) || this.options.player.backedOff) {
        this.silent(line)
        return
      }
      const made = this.options.synth.get(said, true)
      const path = await (waitMs === undefined ? made : this.within(made, waitMs))
      // A newer line or a stop came. The answer for this one went out then.
      if (this.current !== line)
        return
      if (path === undefined) {
        this.silent(line)
        return
      }
      this.playWhenFree(line, path)
    }
    catch {
      this.silent(line)
    }
  }

  stop(): void {
    const line = this.current
    if (!line)
      return
    if (line.state === 'playing')
      this.options.player.stop()
    else
      this.silent(line)
  }

  /** Plays nothing for this long from now. A later call replaces the time, also with a shorter one. */
  hold(durationMs: number): void {
    this.holdUntil = this.options.clock.now() + durationMs
  }

  /** Makes the sounds of the lines that are said often, without playing them. */
  async warm(
    lines: readonly string[] = [...WARM_LINES, ...this.options.japanese.sentences()],
    /** Lines that are in Japanese already. They come first: a greeting is not waited for. */
    spoken: readonly string[] = GREETING_JAPANESE,
  ): Promise<void> {
    const all = new Set([...spoken, ...lines.flatMap(line => this.options.japanese.all(line))].filter(speakable))
    await Promise.all([...all].map(line => this.options.synth.get(line, false).catch(() => undefined)))
  }

  /** What `made` gives within `ms`, or `undefined`. The work behind it goes on. */
  private within(made: Promise<string | undefined>, ms: number): Promise<string | undefined> {
    const { clock } = this.options
    return new Promise((resolve, reject) => {
      const timer = clock.setTimeout(() => resolve(undefined), ms)
      void made.then(resolve, reject).finally(() => clock.clearTimeout(timer))
    })
  }

  private silent(line: Line): void {
    if (line.state === 'over')
      return
    line.state = 'over'
    if (this.current === line)
      this.current = undefined
    this.options.send({ v: 1, type: 'voice.silent', id: line.id })
  }

  private playWhenFree(line: Line, path: string): void {
    if (this.current !== line)
      return
    const wait = this.holdUntil - this.options.clock.now()
    if (wait > 50) {
      this.options.clock.setTimeout(() => this.playWhenFree(line, path), wait)
      return
    }
    line.state = 'playing'
    this.options.player.play(path, {
      started: durationMs => this.options.send({ v: 1, type: 'voice.started', id: line.id, durationMs }),
      ended: () => {
        line.state = 'over'
        if (this.current === line)
          this.current = undefined
        this.options.send({ v: 1, type: 'voice.ended', id: line.id })
      },
      failed: () => this.silent(line),
    })
  }
}
