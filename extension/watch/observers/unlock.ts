/**
 * The greeting of the morning and the word when you come back. The port of `watch/unlock.lua`.
 *
 * The second bubble of the morning (a late reminder, the days together) is the watcher `morning`, which hears
 * here that the greeting was said.
 */
import type { Japanese } from '../../voice/ja'
import type { WatchContext, Watcher } from '../context'
import type { GreetingSchedule } from '../lines'
import type { MealWatcher } from './meal'

import { MAX_FACT_EVENTS } from '../../shared/desk'
import { FULLSCREEN_KEEP } from '../fullscreen'
import { greetJapanese } from '../greet-ja'
import { dayKey, firstEvent, outEvent, season } from '../lines'

export interface UnlockWatcher extends Watcher {
  /** The screen is open again. `away` is how long it was locked, in seconds. */
  unlocked: (away: number | undefined) => void
}

export function createUnlock(ctx: WatchContext, japanese: Japanese, meal: () => MealWatcher | undefined): UnlockWatcher {
  let idleSince: number | undefined
  /** A full-screen window holds the greeting until this time at the latest. No other one is made until then. */
  let heldUntil = 0

  const greet = (): void => {
    const day = dayKey(ctx.time.now())
    const greetDay = dayKey(ctx.time.now(), 4)
    ctx.state.set('greetDay', greetDay)
    /** Full screen held it, and the mark of today was taken back. */
    let unmarked = false
    ctx.time.after(1.5, () => {
      ctx.ask('greet', 5, (facts) => {
        const now = ctx.time.now()
        const midnight = new Date(now * 1000)
        midnight.setHours(24, 0, 0, 0)
        const until = midnight.getTime() / 1000
        const events = facts?.events
        const event = firstEvent(events, now, until)
        const tomorrowEnd = midnight.setDate(midnight.getDate() + 1) / 1000
        const empty = events && events.length < MAX_FACT_EVENTS && events.every(item =>
          item.start >= until && item.start < tomorrowEnd && (item.end === undefined || item.end >= item.start))
        // Both languages use the same decision at the moment the gate opens.
        let schedule: GreetingSchedule
        const text = (): string | undefined => {
          const at = ctx.time.now()
          const today = dayKey(at)
          if (!ctx.config().greet)
            return undefined
          schedule = undefined
          if (today === day && facts?.eventsCurrent?.()) {
            if (event && event.start > at && (event.end === undefined || event.end >= event.start))
              schedule = event
            else if (empty && ctx.lines.t('greet.noEvent'))
              schedule = 'empty'
          }
          const tail = ctx.config().season ? season(today) : undefined
          return ctx.lines.greet(undefined, schedule, tail) || undefined
        }
        ctx.say('greet', 'wave', text(), {
          retext: text,
          voiced: ctx.config().speakGreet,
          japanese: () => ctx.config().speakGreet
            ? greetJapanese(japanese, schedule, ctx.time.now(), !!ctx.lines.t('greet.hello')) : undefined,
          done: (said, why) => {
            if (said) {
              heldUntil = 0
              if (unmarked)
                ctx.state.set('greetDay', greetDay)
              ctx.emit('greeted')
            }
            else if (why === 'fullscreen') {
              // Held and not said: it does not count as the greeting of today.
              heldUntil = ctx.time.now() + FULLSCREEN_KEEP.greet!
              ctx.state.set('greetDay', '')
              unmarked = true
            }
          },
        })
      })
    })
  }

  const plainBack = (away: number): void => {
    const asked = meal()?.mealBack(away)
    if (asked !== undefined) {
      let held = false
      return ctx.say('meal', 'wave', asked.text, {
        // Held for the end of full screen, it counts only when it was said.
        done: (said, why) => {
          held ||= why === 'fullscreen'
          if (said || !held)
            asked.asked()
        },
      })
    }
    const minutes = ctx.config().backAfter
    if (minutes <= 0 || away < minutes * 60)
      return
    ctx.say('back', 'wave', ctx.lines.back(away))
  }

  const back = (away: number): void => {
    meal()?.mealAway(away)
    if (!ctx.config().backFromOut || away < 10 * 60)
      return plainBack(away)
    ctx.ask('back', 3, (facts) => {
      const now = ctx.time.now()
      const event = outEvent(facts?.events, now - away, now)
      if (!event)
        return plainBack(away)
      ctx.say('outBack', 'wave', ctx.lines.outBack(event))
    })
  }

  const due = (): boolean => ctx.config().greet && ctx.time.now() >= heldUntil
    && ctx.state.get('greetDay') !== dayKey(ctx.time.now(), 4)

  /** She says nothing at this unlock: less than 10 minutes, and too short for "you are back". */
  const silent = (away: number | undefined): boolean => {
    const minutes = ctx.config().backAfter
    return away === undefined || (away < 10 * 60 && (minutes <= 0 || away < minutes * 60))
  }

  return {
    unlocked(away) {
      if (due())
        return greet()
      if (away !== undefined)
        back(away)
      if (silent(away))
        ctx.unlockedQuiet()
    },
    /** Without a lock: you left, and now you move again. */
    tick(idle) {
      if (ctx.locked()) {
        idleSince = undefined
        return
      }
      if (idle >= 60) {
        idleSince ??= ctx.time.now() - idle
        return
      }
      if (idleSince !== undefined && idle < 10) {
        const away = ctx.time.now() - idleSince
        idleSince = undefined
        if (due())
          return greet()
        back(away)
      }
    },
  }
}
