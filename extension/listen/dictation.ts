/**
 * Dictation (`natsume-listen/keys.lua`, `core/paste.lua`): the words go into the input field that had the
 * focus at the press. They are pasted through the clipboard, which gets its content back 0.8 s later. When
 * the focus is elsewhere, nothing is pasted and you choose on the panel "听写待插入".
 *
 * The content of the clipboard and the name of the application stay in the helper. The log has the number of
 * characters only.
 */
import type { Scheduler } from '../watch/say'

export const RESTORE_SECONDS = 0.8

/** A copy of the clipboard that the helper keeps. */
export interface Snapshot {
  id: number
  /** The change counter of the clipboard when the copy was made. */
  count: number
}

/** What the helper `natsume-tip` does with the focused field and the clipboard, in the order asked. */
export interface TypingDesk {
  /** Remembers the input field that has the focus. `undefined`: there is none. */
  target: () => Promise<number | undefined>
  /** Whether the focus is still on it. */
  same: (target: number) => Promise<boolean>
  count: () => Promise<number>
  /** `undefined`: the clipboard cannot be read, or changed while it was read. */
  save: () => Promise<Snapshot | undefined>
  /**
   * Writes text and returns the new change counter. With `expected` it writes only while the counter is that,
   * and marks the text as temporary for the clipboard history.
   */
  write: (text: string, expected?: number) => Promise<number | undefined>
  /** Puts a copy back, only while the counter is `expected`. */
  restore: (snapshot: number, expected: number) => Promise<boolean>
  drop: (snapshot: number) => Promise<void>
  /** ⌘V to the application of the field, only while the focus is still on it. */
  paste: (target: number) => Promise<boolean>
}

export interface DictationDeps {
  desk: TypingDesk
  time: Scheduler
  tip: {
    show: (kind: 'done' | 'note', text: string, seconds: number) => void
    hide: () => void
  }
  pending: {
    show: (text: string, options: { target?: number, reason: string }) => Promise<void>
  }
  log: (event: string, fields: Record<string, unknown>) => void
}

interface Borrowed {
  saved: Snapshot
  /** The counter after our text was written. */
  count: number
}

export class Dictation {
  private readonly deps: DictationDeps
  private borrowed: Borrowed | undefined
  /** The pastes and the restores run one after another. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(deps: DictationDeps) {
    this.deps = deps
  }

  remember(): Promise<number | undefined> {
    return this.deps.desk.target().catch(() => undefined)
  }

  insert(text: string, target: Promise<number | undefined> | undefined): Promise<void> {
    return this.enqueue(() => this.type(text.trim(), target))
  }

  private enqueue(run: () => Promise<void>): Promise<void> {
    const done = this.queue.then(run).catch((error: unknown) => {
      this.deps.log('dictation.failed', { error: error instanceof Error ? error.name : 'unknown' })
      this.deps.tip.show('note', '听写没打进去', 2)
    })
    this.queue = done
    return done
  }

  private async offer(text: string, target: number | undefined): Promise<void> {
    this.deps.tip.hide()
    await this.deps.pending.show(text, { target, reason: target === undefined ? '没认出输入框，没有自动贴' : '输入框变了，没有自动贴' })
  }

  private async type(text: string, remembered: Promise<number | undefined> | undefined): Promise<void> {
    const { desk, time, tip, log } = this.deps
    if (text === '') {
      tip.hide()
      return
    }
    const target = await remembered
    if (target === undefined || !await desk.same(target))
      return this.offer(text, target)
    const restore = await this.borrow(text)
    if (!restore) {
      tip.show('note', '暂时写不了剪贴板', 2)
      return
    }
    // Keeping a copy can take a while: the helper looks at the focus once more before the keys.
    if (!await desk.paste(target)) {
      await restore()
      return this.offer(text, target)
    }
    // A slow application has not pasted after 0.5 s.
    time.after(RESTORE_SECONDS, () => void this.enqueue(restore))
    log('dictated', { chars: [...text].length })
    tip.show('done', '打进去了', 1.2)
  }

  /**
   * Puts the text on the clipboard for a moment and returns what puts the old content back. A second paste
   * before that takes over the first copy. When you copy something yourself, nothing is put back.
   */
  private async borrow(text: string): Promise<(() => Promise<void>) | undefined> {
    const { desk } = this.deps
    const previous = this.borrowed
    const before = await desk.count()
    let saved: Snapshot | undefined
    if (previous && previous.count === before) {
      saved = previous.saved
    }
    else {
      if (previous) {
        this.borrowed = undefined
        await desk.drop(previous.saved.id)
      }
      saved = await desk.save()
    }
    if (!saved)
      return undefined
    const count = await desk.write(text, before)
    if (count === undefined) {
      if (previous?.saved !== saved)
        await desk.drop(saved.id)
      return undefined
    }
    const mine: Borrowed = { saved, count }
    this.borrowed = mine
    return async () => {
      if (this.borrowed !== mine)
        return
      this.borrowed = undefined
      await desk.restore(mine.saved.id, mine.count)
      await desk.drop(mine.saved.id)
    }
  }
}
