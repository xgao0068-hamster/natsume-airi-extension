/**
 * The tip beside the pointer and the preview card (`tip.lua`). The times are kept here; `natsume-tip` draws,
 * blinks, and counts the bar down, and it takes no time while nothing shows.
 */
import type { Scheduler } from '../watch/say'
import type { Source } from './hear'
import type { TalkConfig } from './talk-config'

export type TalkTipKind = 'listen' | 'think' | 'heard' | 'done' | 'note'

export type TipCommand
  = | { do: 'tip', kind: TalkTipKind, text: string }
    | { do: 'live', final: string, pending: string }
    /** While it shows, the helper takes Escape and Return. */
    | { do: 'preview', heard: string, label: string, seconds: number, still: boolean, source: string }
    | { do: 'hide' }

export interface TipDeps {
  send: (command: TipCommand) => void
  time: Scheduler
  config: () => TalkConfig
}

export class TalkingTip {
  private readonly deps: TipDeps
  private kind: TalkTipKind | 'preview' | undefined
  private stop: (() => void) | undefined

  constructor(deps: TipDeps) {
    this.deps = deps
  }

  /** `seconds`: it goes by itself. Without it, it stays until something takes its place. */
  show(kind: TalkTipKind, text: string, seconds?: number): void {
    this.clear()
    this.kind = kind
    this.deps.send({ do: 'tip', kind, text })
    if (seconds !== undefined) {
      this.stop = this.deps.time.after(seconds, () => {
        this.stop = undefined
        this.hide()
      })
    }
  }

  /** The words so far take the place of "在听…" or "在想…", and of nothing else. */
  live(final: string, pending: string): void {
    if ((this.kind !== 'listen' && this.kind !== 'think') || final + pending === '' || !this.deps.config().liveTip)
      return
    this.deps.send({ do: 'live', final, pending })
  }

  preview(heard: string, label: string, seconds: number, still: boolean, source?: Source): void {
    this.clear()
    this.kind = 'preview'
    this.deps.send({ do: 'preview', heard, label, seconds, still, source: source === 'wake' ? '叫夏目' : '右 ⌥ 口令' })
  }

  hide(): void {
    this.clear()
    if (this.kind === undefined)
      return
    this.kind = undefined
    this.deps.send({ do: 'hide' })
  }

  /** The helper is gone. */
  lost(): void {
    this.clear()
    this.kind = undefined
  }

  private clear(): void {
    this.stop?.()
    this.stop = undefined
  }
}
