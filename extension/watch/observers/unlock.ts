/**
 * The greeting of the morning and the word when you come back. The port of `watch/unlock.lua`.
 *
 * The second bubble of the morning (a late reminder, the days together) is the watcher `morning`, which hears
 * here that the greeting was said.
 */
import type { Japanese } from '../../voice/ja'
import type { WatchContext, Watcher } from '../context'
import type { MealWatcher } from './meal'

import { greetJapanese } from '../greet-ja'
import { dayKey, firstEvent, outEvent, season } from '../lines'

export interface UnlockWatcher extends Watcher {
  /** The screen is open again. `away` is how long it was locked, in seconds. */
  unlocked: (away: number | undefined) => void
}

export function createUnlock(ctx: WatchContext, japanese: Japanese, meal: () => MealWatcher | undefined): UnlockWatcher {
  let idleSince: number | undefined

  const greet = (): void => {
    ctx.state.set('greetDay', dayKey(ctx.time.now(), 4))
    ctx.time.after(1.5, () => {
      ctx.ask('greet', 5, (facts) => {
        const now = ctx.time.now()
        const midnight = new Date(now * 1000)
        midnight.setHours(24, 0, 0, 0)
        const event = firstEvent(facts?.events, now, midnight.getTime() / 1000)
        const tail = ctx.config().season ? season(dayKey(now)) : undefined
        const text = ctx.lines.greet(undefined, event, tail)
        let voiced = ctx.config().speakGreet
        const spoken = voiced ? greetJapanese(japanese, event, now) : undefined
        if (spoken === undefined)
          voiced = false
        ctx.say('greet', 'wave', text, {
          voiced,
          ...(spoken === undefined ? {} : { japanese: spoken }),
          done: (said) => {
            if (said)
              ctx.emit('greeted')
          },
        })
      })
    })
  }

  const plainBack = (away: number): void => {
    const asked = meal()?.mealBack(away)
    if (asked !== undefined)
      return ctx.say('meal', 'wave', asked)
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

  const due = (): boolean => ctx.config().greet && ctx.state.get('greetDay') !== dayKey(ctx.time.now(), 4)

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
