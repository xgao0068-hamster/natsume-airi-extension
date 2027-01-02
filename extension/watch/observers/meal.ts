/**
 * She minds your meals. The port of `watch/meal.lua`: back from a long break in the meal time, "what did you
 * eat"; no break of 20 minutes in the whole meal time, "what about lunch" after it. Once a day each.
 */
import type { WatchContext, Watcher } from '../context'

import { dayKey, mealRange, minuteOfDay } from '../lines'

const MEALS = [{ key: 'lunch', state: 'meal.lunch', line: 'meal.lunch' }, { key: 'dinner', state: 'meal.dinner', line: 'meal.dinner' }] as const

/** The line for a return from a meal. `asked` marks the meal of today as asked about. */
export interface MealLine { text: string, asked: () => void }

export interface MealWatcher extends Watcher {
  /** The line for your return from `away` seconds, when it is a return from a meal. */
  mealBack: (away: number) => MealLine | undefined
  mealAway: (away: number) => void
}

export function createMeal(ctx: WatchContext): MealWatcher {
  /** You were gone for 20 minutes or more in the time of this meal today. */
  const left = new Map<string, string>()
  let nextTry = 0
  let askedAt: number | undefined

  const today = (): string => dayKey(ctx.time.now(), 4)
  const said = (meal: typeof MEALS[number]): boolean => ctx.state.get(meal.state) === today()
  const range = (meal: typeof MEALS[number]): [number, number] | undefined => mealRange(ctx.config()[meal.key])

  const mealAway = (away: number): void => {
    if (away >= 5 * 60)
      askedAt = undefined
    if (away < 20 * 60)
      return
    const to = ctx.time.now()
    const from = to - away
    const midnight = new Date(to * 1000)
    midnight.setHours(0, 0, 0, 0)
    const base = midnight.getTime() / 1000
    for (const meal of MEALS) {
      const at = range(meal)
      if (at && from < base + at[1] * 60 && to > base + at[0] * 60)
        left.set(meal.key, today())
    }
  }

  const tryAsk = (): void => {
    const now = ctx.time.now()
    if (!ctx.config().meal || now < nextTry)
      return
    const minute = minuteOfDay(now)
    for (const meal of MEALS) {
      const at = range(meal)
      if (at && minute >= at[1] && minute <= at[1] + 90 && left.get(meal.key) !== today() && !said(meal)) {
        nextTry = now + 5 * 60
        ctx.say('meal', 'tray', ctx.lines.t(meal.line), {
          done: (outcome) => {
            if (outcome !== 'said')
              return
            ctx.state.set(meal.state, today())
            askedAt = ctx.time.now()
          },
        })
        return
      }
    }
  }

  return {
    mealBack(away) {
      if (!ctx.config().meal)
        return undefined
      const minute = minuteOfDay(ctx.time.now())
      for (const meal of MEALS) {
        const at = range(meal)
        if (at && away >= 30 * 60 && minute >= at[0] + 30 && minute <= at[1] + 60 && !said(meal)) {
          const day = today()
          const text = ctx.lines.t('meal.back')
          if (text !== undefined)
            return { text, asked: () => ctx.state.set(meal.state, day) }
          ctx.state.set(meal.state, day)
        }
      }
      return undefined
    },
    mealAway,
    tick(idle) {
      if (ctx.locked())
        return
      if (idle >= 5 * 60)
        mealAway(idle)
      if (idle >= 30 && idle < 5 * 60)
        tryAsk()
    },
    activated: () => tryAsk(),
    nagged: () => askedAt !== undefined && ctx.time.now() - askedAt < 30 * 60,
  }
}
