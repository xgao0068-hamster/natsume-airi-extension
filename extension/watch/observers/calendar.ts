/**
 * The line before an event of the calendar, and its card: join, later, skip. The port of `watch/calendar.lua`.
 * The list of the helper is the newest one, so it is looked at when a line is said and when a button is picked.
 * The log has no title, link, or host.
 */
import type { CardOffer } from '../../shared/choices'
import type { AgendaEvent } from '../agenda'
import type { AskWhat, Facts, WatchContext, Watcher } from '../context'

import { AUTH_TIMEOUT_MS, joinLink } from '../agenda'
import { MAX_FACT_EVENTS } from '../../shared/desk'
import { fingerprint } from '../ledger'
import { dayKey } from '../lines'

export const SNOOZE_SECONDS = 5 * 60
/** This long after the start there is no button any more. */
export const LATE_SECONDS = 10 * 60
export const CARD_SECONDS = 60
const POLL_SECONDS = 1
const HELD: ReadonlySet<string> = new Set(['game', 'wechat', 'studying', 'apps', 'typing', 'fullscreen'])

const mark = (event: AgendaEvent): string => fingerprint('e', event.id, event.start)
const expiration = (event: AgendaEvent): number => event.end ?? event.start - 60

const cardDeadline = (event: AgendaEvent): number => Math.min(expiration(event), event.start + LATE_SECONDS)

export function createCalendar(ctx: WatchContext): Watcher {
  const { ledger } = ctx.agenda
  const armed = new Set<string>()
  /** Being said or held, with the time at which it is over. */
  const busy = new Map<string, number>()
  let generation = 0
  let allowed = false

  const cancel = (): void => {
    generation += 1
    armed.clear()
    busy.clear()
  }
  const revoked = (): void => {
    cancel()
    // The shared ledger stores no entity. Only calendar snoozes last five minutes
    // (reminders use ten). This also covers a restart with no readable event list.
    const now = ctx.time.now()
    for (const entry of ledger.all()) {
      if (entry.snoozed && entry.again === entry.t + SNOOZE_SECONDS)
        ledger.done(entry.h, now)
    }
  }
  const events = (): AgendaEvent[] | undefined => ctx.agenda.snapshot()?.events
  const find = (h: string): AgendaEvent | undefined => events()?.find(event => mark(event) === h)

  /** "Later" holds only while the event has not started. */
  const canSnooze = (event: AgendaEvent, now: number): boolean => now < event.start && now + SNOOZE_SECONDS + POLL_SECONDS < cardDeadline(event)

  const cardFor = (h: string, second: boolean, mine: number): (CardOffer & { pick: (id: string) => void }) | undefined => {
    const event = find(h)
    const now = ctx.time.now()
    if (!event || event.allDay)
      return undefined
    const until = Math.min(now + CARD_SECONDS, cardDeadline(event))
    if (until - now < 0.5)
      return undefined
    const items: CardOffer['items'] = []
    if (joinLink(event.link))
      items.push({ id: 'join', label: '入会' })
    if (!second && !ledger.get(h)?.snoozed && canSnooze(event, now))
      items.push({ id: 'later', label: '5 分钟后提醒' })
    // With "skip" alone there is nothing to choose.
    if (items.length === 0)
      return undefined
    items.push({ id: 'skip', label: '略过' })
    return {
      items,
      ttlMs: Math.round((until - now) * 1000),
      pick: (id) => {
        const clicked = ctx.time.now()
        if (mine !== generation || clicked >= until || !items.some(item => item.id === id))
          return
        if (id === 'skip')
          return ledger.done(h, clicked)
        // As the calendar has it now: the event may have been moved or deleted since the card came up.
        const current = find(h)
        if (!current || current.allDay || clicked >= cardDeadline(current))
          return
        if (id === 'join') {
          const link = joinLink(current.link)
          if (link)
            ctx.agenda.openLink(link)
          ctx.agenda.log('event-choice', { why: link ? 'join' : 'join-gone' })
        }
        else if (ledger.get(h)?.again === undefined && !ledger.get(h)?.snoozed) {
          if (!canSnooze(current, clicked))
            return ctx.agenda.log('event-choice', { why: 'too-late' })
          ledger.later(h, clicked, clicked + SNOOZE_SECONDS)
          armed.add(h)
        }
      },
    }
  }

  const speak = (h: string, second: boolean): void => {
    const mine = generation
    const event = find(h)
    if (!event)
      return
    const text = (): string | undefined => {
      const current = find(h)
      if (mine !== generation || !current || current.allDay || ctx.time.now() >= expiration(current) || ledger.isDone(h))
        return undefined
      const left = Math.ceil((current.start - ctx.time.now()) / 60)
      const link = joinLink(current.link) !== undefined
      if (left >= 1)
        return ctx.lines.event(left, { title: current.title, link })
      return ctx.lines.eventOn({ title: current.title, link })
    }
    const line = text()
    // The line is switched off: it was not said, and can be once it is on again.
    if (line === undefined)
      return
    busy.set(h, expiration(event))
    ledger.wait(h, ctx.time.now())
    ctx.say('event', 'agenda', line, {
      key: h,
      expire: expiration(event),
      // Held during a game and over before you left it: the summary of osu! names it.
      title: () => {
        const current = find(h)
        return current && !current.allDay && mine === generation && ctx.config().eventLead > 0 && ctx.lines.overrides.event !== '-'
          ? current.title ?? '日程'
          : undefined
      },
      retext: text,
      card: () => cardFor(h, second, mine),
      fallback: () => {
        const body = text()
        return body === undefined ? undefined : { title: '日程提醒', body }
      },
      done: (said, why) => {
        if (mine !== generation || (!said && HELD.has(why ?? '')))
          return
        busy.delete(h)
        // Without a helper nothing is known: the line waits for the next list.
        if (said || events())
          ledger.done(h, ctx.time.now())
      },
    })
  }

  const scan = (now: number): void => {
    const lead = ctx.config().eventLead * 60
    if (lead <= 0)
      return
    for (const event of events() ?? []) {
      if (event.allDay)
        continue
      const h = mark(event)
      const entry = ledger.get(h)
      const at = entry?.again ?? event.start - lead
      if (at > now) {
        armed.add(h)
        continue
      }
      if (busy.has(h) || (entry && entry.again === undefined))
        continue
      if (entry) {
        // It waits, or you said "later": it is said as long as the event is not over.
        if (now < expiration(event))
          speak(h, entry.snoozed === true)
        else
          ledger.done(h, now)
      }
      // Already inside the time before it: at a wake or a start, only when a minute or more is left.
      else if (armed.has(h) ? now < expiration(event) : event.start - now >= 60) {
        speak(h, false)
      }
    }
  }

  return {
    pulse() {
      const now = ctx.time.now()
      scan(now)
      for (const [h, until] of busy) {
        if (now >= until) {
          busy.delete(h)
          ledger.done(h, now)
        }
      }
    },
    listed() {
      const access = ctx.agenda.snapshot()?.access.events
      if (access === 'full') {
        allowed = true
      }
      // A refusal at the start counts too: a "later" may be left from before.
      else if (access && (['denied', 'restricted', 'write'].includes(access) || (allowed && access === 'undetermined'))) {
        allowed = false
        revoked()
      }
      const list = events()
      if (!list)
        return
      // What was deleted, moved, or made a whole day event: a wait or a "later" for it is over.
      const marks = new Set(list.filter(event => !event.allDay).map(mark))
      for (const h of new Set([...armed, ...busy.keys()])) {
        if (marks.has(h))
          continue
        armed.delete(h)
        busy.delete(h)
        if (ledger.get(h)?.again !== undefined)
          ledger.done(h, ctx.time.now())
      }
    },
    events(what: AskWhat): Pick<Facts, 'events' | 'eventsCurrent'> {
      const snapshot = ctx.agenda.snapshot()
      const all = snapshot?.events
      // The line for your way back is about an event that ended. The others are about what is to come, and
      // only a whole list can say that nothing is.
      if (!all || (what !== 'back' && !snapshot.whole))
        return {}
      const now = ctx.time.now()
      const items = what === 'back' ? all : all.filter(event => event.end === undefined || event.end > now)
      const list = items.slice(0, MAX_FACT_EVENTS).map(({ id: _id, link, ...event }) => ({ ...event, ...(link ? { link: true } : {}) }))
      if (what === 'back')
        return { events: list }
      const mine = generation
      const day = dayKey(now)
      const seen = JSON.stringify(all)
      return {
        events: list,
        // While the line waits: the same events, on the same day.
        eventsCurrent: () => mine === generation && dayKey(ctx.time.now()) === day && JSON.stringify(events()) === seen,
      }
    },
    auth(entity) {
      if (entity === 'events')
        ctx.agenda.run(['auth', '--request', '--entity', entity], AUTH_TIMEOUT_MS, () => {})
    },
    stop: cancel,
  }
}
