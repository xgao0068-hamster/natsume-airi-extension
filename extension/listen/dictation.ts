/**
 * Dictation (`natsume-listen/keys.lua`, `core/paste.lua`): the words go into the input field that had the
 * focus at the press. They are pasted through the clipboard, which gets its content back 0.8 s later. When
 * the focus is elsewhere, nothing is pasted and you choose on the panel "听写待插入".
 *
 * The content of the clipboard and the name of the application stay in the helper. The log has the number of
 * characters only.
 *
 * When the helper does not answer, or was started again, the words go to the panel. The clipboard is put back
 * while it is the same helper: the copy of one that ended is gone with it.
 */
import type { Scheduler } from '../watch/say'

export const RESTORE_SECONDS = 0.8
export const HELPER_FAILED = '听写小程序没回话，没有自动贴'
/** What `tip-helper.ts` says when a request had no answer in time, so the same helper may still be there. */
const TIMED_OUT = 'helper-timeout'

const timedOut = (error: unknown): boolean => error instanceof Error && error.message === TIMED_OUT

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
  write: (text: string, expected?: number, snapshot?: number) => Promise<number | undefined>
  /** Restores only if the helper still owns the change made with this snapshot. */
  restore: (snapshot: number) => Promise<boolean>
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

  /** The helper was started again: the copy of the clipboard that it kept is gone. */
  lost(): void {
    this.borrowed = undefined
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

  private async offer(text: string, target: number | undefined, reason?: string): Promise<void> {
    this.deps.tip.hide()
    await this.deps.pending.show(text, { target, reason: reason ?? (target === undefined ? '没认出输入框，没有自动贴' : '输入框变了，没有自动贴') })
  }

  private async type(text: string, remembered: Promise<number | undefined> | undefined): Promise<void> {
    if (text === '') {
      this.deps.tip.hide()
      return
    }
    try {
      await this.paste(text, await remembered)
    }
    catch (error) {
      this.deps.log('dictation.failed', { error: error instanceof Error ? error.name : 'unknown' })
      // A paste that was asked for may still happen: the old content comes back a moment later, as usual.
      this.restoreLater(this.borrowed)
      await this.offer(text, undefined, HELPER_FAILED)
    }
  }

  private async paste(text: string, target: number | undefined): Promise<void> {
    const { desk, tip, log } = this.deps
    if (target === undefined || !await desk.same(target))
      return this.offer(text, target)
    const mine = await this.borrow(text)
    if (!mine)
      return this.offer(text, target, '剪贴板暂时不可用，没有自动贴')
    // Keeping a copy can take a while: the helper looks at the focus once more before the keys.
    if (!await desk.paste(target)) {
      await this.giveBack(mine)
      return this.offer(text, target)
    }
    // A slow application has not pasted after 0.5 s.
    this.restoreLater(mine)
    log('dictated', { chars: [...text].length })
    tip.show('done', '打进去了', 1.2)
  }

  private restoreLater(mine: Borrowed | undefined): void {
    if (!mine)
      return
    this.deps.time.after(RESTORE_SECONDS, () => void this.enqueue(() => this.giveBack(mine)))
  }

  /** Puts the old content back, only while our text is still the newest one. */
  private async giveBack(mine: Borrowed): Promise<void> {
    if (this.borrowed !== mine)
      return
    this.borrowed = undefined
    await this.release(mine.saved)
  }

  private async release(saved: Snapshot): Promise<void> {
    try {
      await this.deps.desk.restore(saved.id)
    }
    finally {
      await this.deps.desk.drop(saved.id)
    }
  }

  /**
   * Puts the text on the clipboard for a moment and returns what was borrowed. A second paste before the old
   * content is back takes over the first copy. When you copy something yourself, nothing is put back.
   */
  private async borrow(text: string): Promise<Borrowed | undefined> {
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
    if (previous?.saved === saved)
      this.borrowed = undefined
    let count: number | undefined
    try {
      count = await desk.write(text, before, saved.id)
    }
    catch (error) {
      // The helper processes requests in order. Only it knows whether the write took ownership.
      if (timedOut(error))
        await this.release(saved)
      throw error
    }
    if (count === undefined) {
      await this.release(saved)
      return undefined
    }
    const mine: Borrowed = { saved, count }
    this.borrowed = mine
    return mine
  }
}
