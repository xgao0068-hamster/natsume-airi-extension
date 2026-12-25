/**
 * The second bubble of the morning: a reminder that is late from before today, else the days together. The
 * port of `overdue` and `days` of `watch/unlock.lua` and of their lines in `lines.lua`.
 *
 * The question about yesterday (`followUp`) is not ported: it was made by the chat card, which is gone.
 *
 * The title of a reminder is only in the bubble. The log has how many are late.
 */
import type { WatchContext, Watcher } from '../context'

import { parseReminders } from '../agenda'
import { dayKey, MILESTONES, overduePick } from '../lines'
import { OVERDUE_KEPT } from '../state'
import { READ_TIMEOUT_MS } from './agenda-feed'
import { daysTogether } from './touch'

/** This long after the greeting. */
export const AFTER_GREETING_SECONDS = 3
const CLAIM_SECONDS = 8

export function createMorning(ctx: WatchContext): Watcher {
  let cancel: (() => void) | undefined

  const days = (): void => {
    if (!ctx.config().days)
      return
    const today = dayKey(ctx.time.now())
    let first = ctx.state.get('firstDay')
    if (first === undefined) {
      first = today
      ctx.state.set('firstDay', first)
    }
    const count = daysTogether(first, today)
    if (count === undefined || !MILESTONES.has(count) || ctx.morning.get().daysSaid === count)
      return
    ctx.say('days', undefined, ctx.lines.t('days', { days: count }), {
      done: (said) => {
        if (said)
          ctx.morning.set({ daysSaid: count })
      },
    })
  }

  const overdue = (): void => {
    cancel = undefined
    // Without access to the reminders this line is not ours: Hammerspoon says it, and never hears otherwise.
    if (!ctx.agenda.owned())
      return
    if (!ctx.config().overdue)
      return days()
    ctx.agenda.run(['today'], READ_TIMEOUT_MS, (result) => {
      if (!result.ok)
        return days()
      const { count, pick } = overduePick(ctx.lines, parseReminders(result.data), ctx.time.now(), ctx.morning.get().overdueSaid ?? {})
      if (count > 0)
        ctx.log('overdue', `n=${count}`)
      if (!pick)
        return days()
      ctx.say('overdue', undefined, pick.text, {
        claimSeconds: CLAIM_SECONDS,
        click: () => ctx.open(['-b', 'com.apple.reminders']),
        done: (said) => {
          if (!said)
            return
          const all = ctx.morning.get().overdueSaid ?? {}
          const times = [...(Object.hasOwn(all, pick.id) ? all[pick.id]! : []), ctx.time.now()].slice(-OVERDUE_KEPT)
          ctx.morning.set({ overdueSaid: { ...all, [pick.id]: times } })
        },
      })
    })
  }

  return {
    event(name) {
      if (name !== 'greeted')
        return
      cancel?.()
      cancel = ctx.time.after(AFTER_GREETING_SECONDS, overdue)
    },
    stop: () => cancel?.(),
  }
}
