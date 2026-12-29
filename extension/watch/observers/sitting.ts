/**
 * "Stand up" after a long time at the desk, and "go to bed" late at night. The port of `watch/sitting.lua`.
 *
 * The line waits for a change of application or for 30 seconds without a key, so it does not break into
 * typing. A pat on the head within 10 minutes doubles the time for the rest of the day.
 */
import type { WatchContext, Watcher } from '../context'

import { dayKey, firstEvent, inBedWindow, minuteOfDay, parseHM, teaTime } from '../lines'
import { REFRESH_SECONDS } from './agenda-feed'

/** How long the card of the cup of tea stays, as `W.TEA_TTL` of `sitting.lua`. */
export const TEA_TTL = 30

export function createSitting(ctx: WatchContext): Watcher {
  let useStart: number | undefined
  let saidAt: number | undefined
  let nextTry = 0
  let bedTry = 0
  let bedRevision = 0
  let idleNow = 0

  const interval = (): number | undefined => {
    let minutes = ctx.config().sitMinutes
    if (minutes <= 0)
      return undefined
    if (ctx.state.get('sitDouble') === dayKey(ctx.time.now(), 4))
      minutes *= 2
    return minutes * 60
  }

  const trySit = (): void => {
    const every = interval()
    const now = ctx.time.now()
    if (every === undefined || useStart === undefined || now - useStart < every || now < nextTry)
      return
    const minutes = Math.floor((now - useStart) / 60)
    nextTry = now + 5 * 60
    const tea = ctx.config().tea && teaTime(minuteOfDay(now)) && ctx.state.get('teaDay') !== dayKey(now, 4)
    ctx.say('sit', tea ? 'pourTea' : 'stretch', tea ? ctx.lines.t('tea.sit') : ctx.lines.sit(minutes), {
      done: (said) => {
        if (!said)
          return
        useStart = saidAt = ctx.time.now()
        if (tea)
          ctx.state.set('teaDay', dayKey(ctx.time.now(), 4))
      },
    })
  }

  const bedtimeEnabled = (at: number): boolean => ctx.lines.overrides.bedtime !== '-'
    && inBedWindow(minuteOfDay(at), parseHM(ctx.config().bedtime))

  const tryBed = (idle: number): void => {
    const now = ctx.time.now()
    if (!bedtimeEnabled(now))
      return
    if (idle >= 60 || ctx.locked() || now < bedTry)
      return
    const day = dayKey(now, 12)
    if (ctx.state.get('bedDay') === day)
      return
    bedTry = now + 60
    const revision = bedRevision
    const today = dayKey(now)
    ctx.ask('bed', 5, (facts) => {
      // Keep the original candidate. If it starts during the wait, do not promote the next one.
      const event = firstEvent(facts?.events, now, now + 20 * 3600)
      const text = (): string | undefined => {
        const at = ctx.time.now()
        if (revision !== bedRevision || !bedtimeEnabled(at) || dayKey(at, 12) !== day || ctx.state.get('bedDay') === day)
          return undefined
        const current = event && event.start > at && (event.end === undefined || event.end >= event.start)
          && at >= now && at - now < REFRESH_SECONDS && dayKey(at) === today && facts?.eventsCurrent?.()
        return ctx.lines.bedtime(at, current ? event : undefined, ctx.tally(facts?.tally))
      }
      // As in `sitting.lua`: `retext` makes the words again before they are said, so `bedtime.chat` is not heard.
      const first = (facts?.wechatChat ? ctx.lines.bedtimeChat(ctx.time.now()) : undefined) ?? text()
      ctx.say('bedtime', 'watch', first, {
        wait: 30,
        done: (said) => {
          if (said)
            ctx.state.set('bedDay', day)
        },
        retext: text,
      })
    })
  }

  /**
   * The tea of the menu: her word, with a card to clink cups. No pose: the menu tea never poured one, since a
   * pour beside a served cup shows two cups (PRO-635).
   */
  const serveTea = (): void => {
    ctx.say('tea', undefined, ctx.lines.t('tea.menu'), {
      force: true,
      voiced: true,
      card: () => ({
        items: [{ id: 'clink', label: '碰杯' }],
        ttlMs: TEA_TTL * 1000,
        pick: () => void ctx.act('tea', 'giggle'),
      }),
    })
  }

  return {
    tick(idle) {
      idleNow = idle
      if (ctx.locked() || idle >= 5 * 60)
        useStart = undefined
      else
        useStart ??= ctx.time.now()
      if (useStart !== undefined && idle >= 30)
        trySit()
      tryBed(idleNow)
    },
    configured() {
      // Turning it back on must not revive a line that was already waiting.
      if (!bedtimeEnabled(ctx.time.now()))
        bedRevision++
    },
    activated: () => trySit(),
    event(name) {
      if (name === 'head-tap' && saidAt !== undefined && ctx.time.now() - saidAt < 10 * 60) {
        saidAt = undefined
        ctx.state.set('sitDouble', dayKey(ctx.time.now(), 4))
      }
      // A cup of tea is a rest, and after "move your wrist" of osu! the time starts anew.
      if (name === 'tea' || name === 'tea-menu' || name === 'sit-reset') {
        useStart = ctx.time.now()
        nextTry = 0
        if (name !== 'sit-reset')
          saidAt = undefined
      }
      // Hammerspoon says its own line for `tea`. For the tea of this menu nobody else does.
      if (name === 'tea-menu')
        serveTea()
    },
    nagged: () => saidAt !== undefined && ctx.time.now() - saidAt < 10 * 60 && useStart !== undefined && useStart >= saidAt,
  }
}
