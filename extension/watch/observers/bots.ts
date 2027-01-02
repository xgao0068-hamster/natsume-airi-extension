/**
 * The work in the background: the to-do items of your Orca bots, read every few minutes while the screen is
 * open. She says one line when an item needs your decision or was done; several make one line. A click on her
 * after it opens Orca. Without a bot in the settings, nothing is started.
 *
 * The speaker keeps a line that cannot be said now, and it is counted again when it is said. What is not said
 * yet stays in the kept file, so a restart does not lose it. When full screen or a quiet application is left,
 * the next read comes at once.
 *
 * A title can be in the bubble. It is never logged, never kept in a file, and never spoken: the voice has two
 * fixed sentences. The names of the bots and servers are not logged either.
 */
import type { BotItem, BotTarget, ItemPage, ItemStatus, OrcaFailure } from '../../shared/orca'
import type { Pending } from '../bots-state'
import type { WatchContext, Watcher } from '../context'

import { listArgs, parseTargets, readPage, targetKey } from '../../shared/orca'
import { applyChanges, baseline } from '../bots-state'

export const BOTS_SECONDS = 180
/** After a failure the wait doubles, up to this. */
export const BOTS_MAX_SECONDS = 1800
/** After a wake the network needs a moment. */
export const BOTS_WAKE_SECONDS = 20
/** The most pages of one list in one read. */
export const BOTS_PAGES = 5
/** The first page of a usual read is short: an item is some kilobytes, and few change in a few minutes. */
export const BOTS_FIRST_PAGE = 10
export const TITLE_CHARS = 30

/** What is spoken, whatever the bubble says. */
export const ASK_JAPANESE = '決めてほしいことがあるよ。'
export const DONE_JAPANESE = '終わったよ。'

type Found = Pending & { bot: string }

const titleKey = (bot: string, uid: string): string => `${bot}\n${uid}`

function clip(title: string): string {
  const chars = Array.from(title.replace(/\s+/g, ' ').trim())
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS).join('')}…` : chars.join('')
}

/** One short line for all that is new. `title` of the only item, when it is known. */
export function botsLine(asks: number, dones: number, title: string | undefined): string {
  if (asks > 0 && dones > 0)
    return `有 ${asks} 件事等你定，另外做完了 ${dones} 件。`
  const name = title === undefined || title === '' ? '' : `：「${clip(title)}」`
  if (asks > 0)
    return asks === 1 ? `有事等你定${name}。` : `有 ${asks} 件事等你定。`
  return dones === 1 ? `做完了一件${name}。` : `做完了 ${dones} 件。`
}

export function createBots(ctx: WatchContext): Watcher {
  let setting = ''
  let targets: BotTarget[] = []
  /** When each bot is read next, and how often in a row it could not be. */
  const due = new Map<string, { at: number, fails: number, why?: OrcaFailure }>()
  const titles = new Map<string, string>()
  let reading = false
  let online = true
  /** The line that the speaker has now, by its kind. */
  let queued: 'botAsk' | 'botDone' | undefined
  /** A line with an older number says nothing any more. */
  let newest = 0

  const retire = (): void => {
    newest += 1
    queued = undefined
  }

  const current = (): BotTarget[] => {
    const text = ctx.config().orcaBots
    if (text === setting)
      return targets
    setting = text
    targets = parseTargets(text)
    // A bot that was taken out is read as new when it comes back.
    const keys = new Set(targets.map(targetKey))
    const kept = ctx.bots.get()
    if (Object.keys(kept).some(key => !keys.has(key)))
      ctx.bots.set(Object.fromEntries(Object.entries(kept).filter(([key]) => keys.has(key))))
    return targets
  }

  const failed = (bot: string, why: OrcaFailure): void => {
    const before = due.get(bot)
    const fails = (before?.fails ?? 0) + 1
    due.set(bot, { at: ctx.time.now() + Math.min(BOTS_MAX_SECONDS, BOTS_SECONDS * 2 ** fails), fails, why })
    // Once for each kind of failure, not at every try.
    if (before?.why !== why)
      ctx.log('bots-failed', why)
  }

  /** Reads pages until `enough`, the last one, or the limit. */
  const pages = (
    target: BotTarget,
    statuses: readonly ItemStatus[] | undefined,
    enough: (page: ItemPage) => boolean,
    /** The size of the first page. The others have the usual size. */
    first: number | undefined,
    done: (items: BotItem[] | undefined) => void,
  ): void => {
    const items: BotItem[] = []
    const step = (cursor: string | undefined, count: number): void => {
      const args = listArgs(target, { ...(statuses ? { statuses } : {}), ...(cursor === undefined ? {} : { cursor }), ...(count > 1 || first === undefined ? {} : { limit: first }) })
      ctx.orca(args, (reply) => {
        const page = reply.ok ? readPage(reply.result) : undefined
        if (!page) {
          failed(targetKey(target), reply.ok ? 'bad-reply' : reply.why)
          return done(undefined)
        }
        items.push(...page.items)
        if (page.next !== undefined && count < BOTS_PAGES && !enough(page))
          return step(page.next, count + 1)
        done(items)
      })
    }
    step(undefined, 1)
  }

  /** The setting can change while a read runs. */
  const keep = (bot: string, snapshot: ReturnType<typeof baseline>): void => {
    if (current().some(target => targetKey(target) === bot))
      ctx.bots.set({ ...ctx.bots.get(), [bot]: snapshot })
  }

  const read = (target: BotTarget, done: () => void): void => {
    const bot = targetKey(target)
    const succeeded = (): void => {
      due.set(bot, { at: ctx.time.now() + BOTS_SECONDS, fails: 0 })
      done()
    }
    const snapshot = ctx.bots.get()[bot]
    if (!snapshot) {
      // The newest change for the mark, then all that needs you now. Nothing of it is said.
      pages(target, undefined, () => true, 1, (latest) => {
        if (!latest)
          return done()
        pages(target, ['needs_you'], () => false, undefined, (needs) => {
          if (!needs)
            return done()
          keep(bot, baseline(latest, needs))
          succeeded()
        })
      })
      return
    }
    // The newest change comes first, so the pages end where the last read was.
    pages(target, undefined, page => (page.items.at(-1)?.changedAt ?? 0) < snapshot.mark, BOTS_FIRST_PAGE, (items) => {
      if (!items)
        return done()
      const next = applyChanges(snapshot, items)
      for (const entry of next.pending) {
        const item = items.find(found => found.uid === entry.uid)
        if (item)
          titles.set(titleKey(bot, item.uid), item.title)
      }
      keep(bot, next)
      succeeded()
    })
  }

  /** Forgets what was said. An entry that changed its kind since then stays. */
  const settle = (said: readonly Found[]): void => {
    const kept = { ...ctx.bots.get() }
    for (const { bot, uid, kind } of said) {
      const snapshot = kept[bot]
      if (!snapshot)
        continue
      kept[bot] = { ...snapshot, pending: snapshot.pending.filter(entry => entry.uid !== uid || entry.kind !== kind) }
      titles.delete(titleKey(bot, uid))
    }
    ctx.bots.set(kept)
  }

  /** What is read and not said yet. */
  const waiting = (): Found[] => {
    const kept = ctx.bots.get()
    return current().flatMap((target) => {
      const bot = targetKey(target)
      return (kept[bot]?.pending ?? []).map(entry => ({ ...entry, bot }))
    })
  }

  const kindOf = (found: readonly Found[]): 'botAsk' | 'botDone' => found.some(entry => entry.kind === 'ask') ? 'botAsk' : 'botDone'

  /** One line for all that waits. */
  const speak = (): void => {
    let told = waiting()
    if (told.length === 0)
      return
    const kind = kindOf(told)
    if (queued === kind)
      return
    retire()
    const mine = newest
    queued = kind
    /** Counted again when it is said. `undefined` while a read runs: it is said anew after it. */
    const line = (): string | undefined => {
      told = waiting()
      const only = told[0]
      if (mine !== newest || reading || !only || kindOf(told) !== kind)
        return undefined
      const asks = told.filter(entry => entry.kind === 'ask').length
      const title = told.length === 1 ? titles.get(titleKey(only.bot, only.uid)) : undefined
      return botsLine(asks, told.length - asks, title)
    }
    ctx.say(kind, kind === 'botAsk' ? 'akimbo' : 'giggle', line(), {
      japanese: kind === 'botAsk' ? ASK_JAPANESE : DONE_JAPANESE,
      click: () => ctx.open(['-a', 'Orca']),
      retext: line,
      done: (outcome) => {
        if (mine !== newest)
          return
        queued = undefined
        if (outcome === 'said')
          settle(told)
      },
    })
  }

  const round = (list: readonly BotTarget[]): void => {
    reading = true
    const step = (index: number): void => {
      const target = list[index]
      // One read at a time, and none once the screen is locked.
      if (target && !ctx.locked())
        return read(target, () => step(index + 1))
      reading = false
      if (!ctx.locked())
        speak()
    }
    step(0)
  }

  /** Reads the bots that are due. */
  const poll = (): void => {
    const all = current()
    if (all.length === 0 || reading || ctx.locked())
      return
    const up = ctx.online()
    // The network came back: nobody waits out a long pause.
    if (up && !online)
      due.clear()
    online = up
    const now = ctx.time.now()
    const list = all.filter(target => (due.get(targetKey(target))?.at ?? 0) <= now && (up || target.server === undefined))
    if (list.length > 0)
      round(list)
  }

  return {
    tick: poll,
    woke() {
      // What was counted before the sleep is old: the line is made anew after the read.
      retire()
      const at = ctx.time.now() + BOTS_WAKE_SECONDS
      for (const target of targets)
        due.set(targetKey(target), { at, fails: 0 })
    },
    // Something waits to be said: read now, so that what was answered meanwhile is not said. A bot that cannot
    // be read keeps its pause.
    freed() {
      if (queued === undefined)
        return
      for (const [bot, next] of due) {
        if (next.fails === 0)
          due.set(bot, { ...next, at: ctx.time.now() })
      }
      poll()
    },
  }
}
