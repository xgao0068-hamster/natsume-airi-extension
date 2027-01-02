/**
 * The line when a reminder is due, and its card: done, later, put away. The port of the alert of
 * `natsume-reminders/reminders.lua`.
 *
 * There is no timer for a reminder. The main layer sends a tick each second, and each tick compares the due
 * times with the clock, so a sleep of the Mac cannot make a line late. What is done with is in the ledger.
 */
import type { CardOffer } from '../../shared/choices'
import type { Reminder } from '../agenda'
import type { WatchContext, Watcher } from '../context'

import { AUTH_TIMEOUT_MS, READ_TIMEOUT_MS } from '../agenda'
import { fingerprint, SWEEP_SECONDS } from '../ledger'

/** You picked "later": said once more after this long. */
export const SNOOZE_SECONDS = 10 * 60
/** This long after its time a line has no card. */
export const LATE_SECONDS = 30 * 60
export const CARD_SECONDS = 60
/** A line that a game, a full-screen window, the chat card, or typing holds is kept for this long, then it is a notification. */
export const HOLD_SECONDS = 30 * 60
export const HOLD_GRACE_SECONDS = 10
export const REPLAY_DELAY_SECONDS = 2
export const WAKE_DELAY_SECONDS = 8
export const AWAY_SECONDS = 300
export const FAIL_LINE = '没标上，等会儿自己点一下吧。'
/** The reasons for which the speaker keeps the line. A study timer is not here: it lasts too long. */
const HELD: ReadonlySet<string> = new Set(['game', 'wechat', 'apps', 'typing', 'fullscreen'])

const mark = (item: Reminder): string => fingerprint('r', item.id, item.due ?? 0)

const bodyOf = (list: readonly Reminder[]): string => list.length === 1 ? list[0]!.title : `${list[0]!.title} 等 ${list.length} 件`

export function createReminders(ctx: WatchContext): Watcher {
  const { ledger } = ctx.agenda
  /** Seen before its time: it is said however late the clock is. */
  const armed = new Set<string>()
  /** Being said, held, or waiting for you. */
  const busy = new Set<string>()
  let missed: Reminder[] = []
  let holds: Array<{ until: number, over: () => void }> = []
  /** A line of an old generation says and does nothing any more. */
  let generation = 0
  let allowed = false
  let alert = ctx.config().reminderAlert
  /** The alert was switched on at this time: nothing older is looked for. */
  let floor = 0
  let replaying = false
  let gameEndAt: number | undefined

  const cancel = (): void => {
    generation += 1
    armed.clear()
    busy.clear()
    missed = []
    holds = []
    replaying = false
  }
  /** Those with a time. `undefined` while nothing is known. */
  const timed = (): Reminder[] | undefined => ctx.agenda.snapshot()?.reminders?.filter(item => item.due !== undefined && !item.allDay)
  /** Of `list`, what still has its time, each once and as it is now. All of it while nothing is known. */
  const still = (list: readonly Reminder[]): Reminder[] => {
    const now = timed()
    const kept = new Map<string, Reminder>()
    for (const item of list) {
      const current = now ? now.find(other => mark(other) === mark(item)) : item
      if (current)
        kept.set(mark(item), current)
    }
    return [...kept.values()]
  }

  const away = (): boolean => ctx.locked() || ctx.idle() > AWAY_SECONDS
  const gaming = (): boolean => ctx.flags().game === true

  /** The answer to your click. In a meeting or do-not-disturb it is a notification. */
  const reply = (text: string): void => {
    const flags = ctx.flags()
    if (flags.meeting || flags.focus)
      return ctx.agenda.notify({ title: '提醒事项', body: text, reminders: true })
    ctx.say('todo', undefined, text, { voiced: true, force: true, wait: 0, key: 'reply' })
  }

  const choose = (item: Reminder, id: string): void => {
    ctx.agenda.log('todo-choice', { why: id })
    if (id === 'done') {
      // The time of the card goes with it: a reminder that was moved or repeats is not touched.
      ctx.agenda.run(['complete', '--id', item.id, '--due', String(Math.trunc(item.due!))], READ_TIMEOUT_MS, (result) => {
        ctx.agenda.log('todo-done', { why: result.ok ? 'ok' : result.error })
        if (!result.ok)
          reply(FAIL_LINE)
      })
    }
    else if (id === 'later') {
      const h = mark(item)
      if (ledger.get(h)?.again !== undefined)
        return
      const now = ctx.time.now()
      ledger.later(h, now, now + SNOOZE_SECONDS)
      armed.add(h)
    }
  }

  const cardFor = (item: Reminder, mine: number): (CardOffer & { pick: (id: string) => void }) | undefined => {
    const now = ctx.time.now()
    const stop = (item.due ?? 0) + LATE_SECONDS
    if (item.due === undefined || now >= stop)
      return undefined
    const items = [{ id: 'done', label: '完成' }]
    if (!ledger.get(mark(item))?.snoozed)
      items.push({ id: 'later', label: '稍后' })
    items.push({ id: 'dismiss', label: '收起' })
    return {
      items,
      ttlMs: Math.round(Math.min(CARD_SECONDS, stop - now) * 1000),
      pick: (id) => {
        if (mine === generation)
          choose(item, id)
      },
    }
  }

  /** Says one reminder, with a card, or several as one line without. `pose`: what she does with it. */
  const speak = (list: Reminder[], pose: string | undefined): void => {
    const mine = generation
    const single = list.length === 1
    const expire = ctx.time.now() + HOLD_SECONDS
    let group = list
    let queued = false
    let gone = false
    let notified = false
    let spoken = false
    for (const item of group)
      busy.add(mark(item))

    const release = (): void => {
      for (const item of [...list, ...group])
        busy.delete(mark(item))
    }
    const finish = (): void => {
      for (const item of group)
        ledger.done(mark(item), ctx.time.now())
      release()
    }
    const toNotice = (): void => {
      notified = true
      ctx.agenda.notify({ title: '到点了', body: bodyOf(group), reminders: true })
      finish()
    }
    const text = (): string | undefined => {
      // It was said or put away meanwhile.
      if (group.every(item => ledger.isDone(mark(item))))
        gone = true
      return mine !== generation || notified || gone ? undefined : `到点了：${bodyOf(group)}`
    }
    /** Drops what was done, deleted, or moved since. `false`: nothing is left. */
    const narrow = (): boolean => {
      const left = still(group)
      if (left.length > 0)
        group = left
      return left.length > 0
    }
    /** The time to hold it is over, and it was not said. */
    const over = (why: string): void => {
      if (mine !== generation || spoken || gone || notified)
        return
      // The held line says nothing from here on.
      notified = true
      const justOut = why === 'game' && gameEndAt !== undefined && gameEndAt >= expire - HOLD_GRACE_SECONDS
      if (gaming() || justOut) {
        missed.push(...group)
        if (!gaming())
          comeBack()
        return
      }
      if (!narrow())
        return release()
      toNotice()
    }

    const body = bodyOf(group)
    ctx.say('todo', pose, `到点了：${body}`, {
      key: single ? mark(group[0]!) : 'group',
      voiced: true,
      expire,
      retext: () => {
        if (mine === generation && !notified && !narrow()) {
          gone = true
          release()
          return undefined
        }
        return text()
      },
      ...(single ? { card: () => cardFor(group[0]!, mine) } : {}),
      fallback: () => ({ title: '到点了', body: bodyOf(group), reminders: true }),
      done: (said, why) => {
        if (mine !== generation)
          return
        if (said) {
          spoken = true
          return finish()
        }
        if (gone)
          return release()
        const reason = why ?? ''
        if (HELD.has(reason)) {
          if (!queued)
            holds.push({ until: expire + HOLD_GRACE_SECONDS, over: () => over(reason) })
          queued = true
        }
        else if (reason === 'locked' || reason === 'away') {
          missed.push(...group)
        }
        else if (reason === 'replaced' || reason === 'off') {
          finish()
        }
        else if (!notified) {
          toNotice()
        }
      },
    })
  }

  /** What fell due while you were away. Words only: the moment for a gesture is over. */
  function comeBack(): void {
    // Without a list it waits: this is tried again each second.
    if (replaying || !alert || missed.length === 0 || away() || gaming() || !timed())
      return
    replaying = true
    const mine = generation
    ctx.time.after(REPLAY_DELAY_SECONDS, () => {
      if (mine !== generation)
        return
      replaying = false
      if (!alert || away() || gaming() || !timed())
        return
      const list = still(missed).filter(item => !ledger.isDone(mark(item)))
      for (const item of missed)
        busy.delete(mark(item))
      missed = []
      if (list.length > 0)
        speak(list, undefined)
    })
  }

  const fire = (item: Reminder): void => {
    busy.add(mark(item))
    ledger.wait(mark(item), ctx.time.now())
    if (away())
      missed.push(item)
    else
      speak([item], 'agenda')
  }

  const scan = (now: number): void => {
    if (!alert)
      return
    for (const item of timed() ?? []) {
      const h = mark(item)
      const entry = ledger.get(h)
      const at = entry?.again ?? item.due!
      if (at > now) {
        armed.add(h)
        continue
      }
      if (busy.has(h) || (entry && entry.again === undefined))
        continue
      if (!entry && !armed.has(h) && at <= Math.max(ledger.since, floor, now - SWEEP_SECONDS))
        continue
      fire(item)
    }
  }

  return {
    pulse() {
      const now = ctx.time.now()
      scan(now)
      for (const hold of holds.filter(item => now >= item.until)) {
        holds = holds.filter(item => item !== hold)
        hold.over()
      }
      if (missed.length > 0 && !ctx.locked() && ctx.idle() < 30)
        comeBack()
    },
    listed() {
      const access = ctx.agenda.snapshot()?.access.reminders
      if (access === 'full') {
        allowed = true
      }
      else if (access && access !== 'unknown') {
        if (allowed)
          cancel()
        allowed = false
        return
      }
      const now = timed()
      if (!now)
        return
      // What was done, deleted, or moved: a wait or a "later" for the old time is over with it.
      const marks = new Set(now.map(mark))
      for (const h of new Set([...armed, ...busy])) {
        if (marks.has(h))
          continue
        armed.delete(h)
        busy.delete(h)
        if (ledger.get(h)?.again !== undefined)
          ledger.done(h, ctx.time.now())
      }
    },
    woke() {
      ctx.time.after(WAKE_DELAY_SECONDS, comeBack)
    },
    gameEnded() {
      gameEndAt = ctx.time.now()
      comeBack()
    },
    auth(entity) {
      if (entity === 'reminders')
        ctx.agenda.run(['auth', '--request', '--entity', entity], AUTH_TIMEOUT_MS, () => {})
    },
    configured() {
      const on = ctx.config().reminderAlert
      if (on === alert)
        return
      alert = on
      if (on) {
        floor = ctx.time.now()
        return
      }
      // What waits, and a "later" that was picked, is over with it.
      for (const item of timed() ?? []) {
        if (ledger.get(mark(item))?.again !== undefined)
          ledger.done(mark(item), ctx.time.now())
      }
      cancel()
    },
    stop: cancel,
  }
}
