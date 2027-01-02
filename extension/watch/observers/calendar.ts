/**
 * The line before an event of the calendar, and its card: join, later, skip. The port of `watch/calendar.lua`.
 * The log has no title, link, or host.
 */
import type { CardOffer } from '../../shared/choices'
import type { AgendaEvent } from '../agenda'
import type { WatchContext, Watcher } from '../context'
import type { MissedEvent } from '../say'

import { joinLink, parseEvents } from '../agenda'
import { MAX_FACT_EVENTS } from '../../shared/desk'
import { fingerprint } from '../ledger'
import { dayKey } from '../lines'
import { createFeed, REFRESH_SECONDS } from './agenda-feed'
import { SWEEP_DELAY_SECONDS } from './reminders'

export const SNOOZE_SECONDS = 5 * 60
/** This long after the start there is no button any more. */
export const LATE_SECONDS = 10 * 60
export const CARD_SECONDS = 60
const POLL_SECONDS = 1
const HELD: ReadonlySet<string> = new Set(['game', 'wechat', 'studying', 'apps', 'typing', 'chat', 'fullscreen'])

const mark = (event: AgendaEvent): string => fingerprint('e', event.id, event.start)
const expiration = (event: AgendaEvent): number => event.end ?? event.start - 60

const cardDeadline = (event: AgendaEvent): number => Math.min(expiration(event), event.start + LATE_SECONDS)

/** The helper queries from local midnight through the end of tomorrow. */
function windowEnd(seconds: number): number {
  const date = new Date(seconds * 1000)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 2).getTime() / 1000
}

function nextDay(seconds: number): number {
  const date = new Date(seconds * 1000)
  return date.setDate(date.getDate() + 1) / 1000
}

export function createCalendar(ctx: WatchContext): Watcher {
  const { ledger } = ctx.agenda
  const armed = new Set<string>()
  /** Being said or held, with the time at which it is over. */
  const busy = new Map<string, number>()
  let generation = 0
  let ownedAt: number | undefined

  let listedUntil = 0
  let complete = false
  // The queue or session owns each candidate. A dropped line leaves no calendar history.
  const candidates = new Set<WeakRef<{ observe: (events: AgendaEvent[], started: number) => boolean }>>()
  const cancel = (): void => {
    candidates.clear()
    generation += 1
    armed.clear()
    busy.clear()
  }
  // A denial can arrive before the first handover. Only entries restored at
  // startup can be retired later in that case, never incoming ledger updates.
  const restored = new Set(ledger.all())
  let startupRefused = false
  const retireSnoozes = (restoredOnly: boolean): void => {
    // The shared ledger stores no entity. Only calendar snoozes last five minutes
    // (reminders use ten). This also covers a restart with no readable event list.
    const now = ctx.time.now()
    for (const entry of ledger.all()) {
      if (restoredOnly && !restored.has(entry))
        continue
      if (entry.snoozed && entry.again === entry.t + SNOOZE_SECONDS)
        ledger.done(entry.h, now)
    }
  }
  const revoked = (): void => {
    cancel()
    if (ctx.agenda.owned())
      retireSnoozes(false)
    else
      startupRefused = true
  }
  const feed = createFeed<AgendaEvent>(ctx, 'events', 'events', (data, started) => {
    listedUntil = windowEnd(started)
    const events = parseEvents(data)
    // A missing or partially parsed list is not evidence of a free day.
    complete = Array.isArray(data.items) && data.items.length === events.length
      && data.items.every(item => item.allDay === undefined || typeof item.allDay === 'boolean')
      && events.every(event => event.end !== undefined && event.end >= event.start)
    for (const ref of candidates) {
      if (!ref.deref()?.observe(events, started))
        candidates.delete(ref)
    }
    return events
  }, revoked)

  const missedEvent = ({ id, start, end, title }: AgendaEvent): MissedEvent => {
    const mine = generation
    // A recurring event can already have another occurrence in the same list.
    const siblings = feed.items?.filter(item => item.id === id && item.start !== start).map(item => item.start)
    const originalLimit = listedUntil
    const matchesDay = (item: AgendaEvent, from: number, until: number) =>
      item.id === id && !item.allDay && item.title === title && item.start === from && item.end === until
    // Only extend a daily pattern already visible in the original two-day window.
    const tomorrow = nextDay(start)
    const tomorrowEnd = end === undefined ? undefined : nextDay(end)
    const daily = tomorrowEnd !== undefined && feed.items?.some(item => matchesDay(item, tomorrow, tomorrowEnd))
      ? { start: nextDay(tomorrow), end: nextDay(tomorrowEnd), tomorrowEnd }
      : undefined
    let valid = id.length > 0
    const candidate = {
      observe(events: AgendaEvent[], started: number) {
        const same = events.find(item => item.id === id && item.start === start)
        // The helper filters ended occurrences. Absence alone then proves nothing.
        if (same)
          valid = valid && !same.allDay && same.end === end && same.title === title
        else {
          valid = valid && end !== undefined && started >= end && events.every((item) => {
            if (item.id !== id || siblings?.includes(item.start))
              return true
            return daily !== undefined && item.start >= originalLimit && item.start < listedUntil
              && matchesDay(item, daily.start, daily.end)
              && events.some(other => matchesDay(other, tomorrow, daily.tomorrowEnd))
          })
        }
        return valid
      },
      title: () => valid && mine === generation && feed.ready && !feed.changedSinceRead
        && ctx.agenda.owned() && ctx.config().eventLead > 0 && ctx.lines.overrides.event !== '-'
        ? title ?? '日程' : undefined,
      check: feed.confirmAccess,
    }
    candidates.add(new WeakRef(candidate))
    return candidate
  }
  const find = (h: string): AgendaEvent | undefined => feed.items?.find(event => mark(event) === h)

  /** "Later" holds only while the event has not started. */
  const canSnooze = (event: AgendaEvent, now: number): boolean => now < event.start && now + SNOOZE_SECONDS + POLL_SECONDS < cardDeadline(event)

  const choose = (h: string, id: string, clicked: number): void => {
    const event = find(h)
    if (!event || event.allDay || ctx.time.now() >= cardDeadline(event))
      return
    if (id === 'join') {
      // Checked again at the click: the link may have changed.
      const link = joinLink(event.link)
      if (link)
        ctx.agenda.openLink(link)
      ctx.agenda.log('event-choice', { why: link ? 'join' : 'join-gone' })
    }
    else if (id === 'later') {
      if (ledger.get(h)?.again !== undefined || ledger.get(h)?.snoozed)
        return
      if (!canSnooze(event, clicked) || ctx.time.now() >= clicked + SNOOZE_SECONDS)
        return ctx.agenda.log('event-choice', { why: 'too-late' })
      ledger.later(h, clicked, clicked + SNOOZE_SECONDS)
      armed.add(h)
    }
  }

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
        // The card deadline governs the click. The refreshed event governs the action.
        const refresh = (retry: boolean): void => {
          if (mine !== generation || !feed.ready)
            return
          feed.read((fresh) => {
            // Loss of permission cancels this generation, including a pending retry.
            if (mine !== generation)
              return
            if (fresh)
              choose(h, id, clicked)
            else if (retry)
              ctx.time.after(1, () => refresh(false))
            else
              ctx.agenda.log('event-choice', { why: 'read-failed' })
          })
        }
        refresh(true)
      },
    }
  }

  const speak = (h: string, second: boolean, retryAfter?: number): void => {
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
    const finish = (): void => {
      busy.delete(h)
      ledger.done(h, ctx.time.now())
    }
    const line = text()
    // The line is switched off: it was not said, and can be once it is on again.
    if (line === undefined)
      return
    busy.set(h, expiration(event))
    ledger.wait(h, ctx.time.now())
    let unconfirmed = false
    let started = 0
    ctx.say('event', 'agenda', line, {
      key: h,
      expire: expiration(event),
      // Held during a game and over before you left it: the summary of osu! names it.
      title: missedEvent(event),
      retext: text,
      // The list of five minutes ago does not know of an event that was deleted or moved since.
      requireFresh: true,
      recheck: (done) => {
        started = ctx.time.now()
        unconfirmed = true
        feed.read((fresh) => {
          unconfirmed = fresh === undefined
          done(fresh ? text() : undefined)
        }, retryAfter)
      },
      card: () => cardFor(h, second, mine),
      fallback: () => {
        const body = text()
        return body === undefined ? undefined : { title: '日程提醒', body }
      },
      done: (said, why) => {
        if (mine !== generation || (!said && HELD.has(why ?? '')))
          return
        // A missing answer (including the speaker timeout) gets one more
        // attempt for a first alert. A confirmed deletion never retries.
        if (!second && retryAfter === undefined && why === 'expired' && unconfirmed) {
          ctx.time.after(POLL_SECONDS, () => {
            if (mine !== generation || !busy.has(h))
              return
            if (text() === undefined)
              return finish()
            speak(h, false, started)
          })
          return
        }
        finish()
      },
    })
  }

  const scan = (now: number): void => {
    const lead = ctx.config().eventLead * 60
    if (!feed.ready || lead <= 0)
      return
    const open = ctx.agenda.owned() && ownedAt !== undefined && now >= ownedAt + SWEEP_DELAY_SECONDS
    for (const event of feed.items ?? []) {
      if (event.allDay)
        continue
      const h = mark(event)
      const entry = ledger.get(h)
      const at = entry?.again ?? event.start - lead
      if (at > now) {
        armed.add(h)
        continue
      }
      if (!open || busy.has(h) || (entry && entry.again === undefined))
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
      if (ctx.agenda.owned()) {
        ownedAt ??= now
        if (startupRefused) {
          retireSnoozes(true)
          startupRefused = false
        }
        restored.clear()
      }
      else
        ownedAt = undefined
      // During a game the calendar is not read.
      feed.pulse(ctx.flags().game === true)
      scan(now)
      for (const [h, until] of busy) {
        if (now >= until) {
          busy.delete(h)
          ledger.done(h, now)
        }
      }
    },
    woke() {
      // Start a new read or join the one still in flight. Neither uses a completed snapshot.
      feed.read()
    },
    events(done, what) {
      const requireCurrent = what !== 'back'
      // As `R.events` of `remote.lua`: the link is only whether there is one.
      const answer = (items: AgendaEvent[] | undefined): void => {
        const mine = generation
        const current = (): boolean => {
          const started = feed.confirmedAt
          const now = ctx.time.now()
          return mine === generation && ctx.agenda.owned() && complete && feed.items === items
            && started !== undefined && dayKey(started) === dayKey(now)
            && now >= started && now - started < REFRESH_SECONDS
        }
        if (requireCurrent && !current())
          return done(undefined)
        done(items?.slice(0, MAX_FACT_EVENTS).map(({ id: _id, link, ...event }) => ({ ...event, ...(link ? { link: true } : {}) })),
          requireCurrent ? current : undefined)
      }
      // At midnight the last successful read can still be within the refresh interval.
      // A pending read has no confirmedAt, so latest joins it under the original deadline.
      if (what === 'bed' && complete && ctx.agenda.owned() && !ctx.flags().game) {
        const started = feed.confirmedAt
        const now = ctx.time.now()
        if (started !== undefined && now >= started && now - started < REFRESH_SECONDS && dayKey(started) !== dayKey(now))
          return feed.read(answer)
      }
      if (requireCurrent)
        return feed.latest(answer)
      // The list of the last read, as Hammerspoon answers from its own: a new one has no event that ended,
      // and the line for your way back is about one that did.
      if (feed.items)
        return answer(feed.items)
      feed.read(answer)
    },
    auth(entity) {
      if (entity === 'events')
        feed.request()
    },
    calendarChanged: () => feed.changed(),
    stop: cancel,
  }
}
