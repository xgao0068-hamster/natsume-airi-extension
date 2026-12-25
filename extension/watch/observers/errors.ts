/**
 * Commands that fail again and again in one window: she asks whether she should help. The port of the part of
 * `watch/notice.lua` that reads `fail.log`. The other signals of `notice.lua` stay in Hammerspoon.
 *
 * The question to the model is made and sent by Hammerspoon, which reads the same log: from here only your
 * click goes there. So the line needs Hammerspoon. No command is logged.
 */
import type { WatchContext, Watcher } from '../context'

import { failAsked, failStep, newFails } from '../records'

/** She does not ask so soon after these, in seconds. `N.CROWD`. */
const CROWD: ReadonlyArray<readonly [kind: string, seconds: number]> = [
  ['bedtime', 90 * 60],
  ['sit', 20 * 60],
  ['late', 60 * 60],
  ['lateStuck', 60 * 60],
]
export const CLAIM_SECONDS = 10

export function createErrors(ctx: WatchContext): Watcher {
  const state = newFails()
  return {
    sense(fact) {
      if (fact.kind !== 'fail')
        return
      const config = ctx.config()
      if (!config.notice || config.noticeErrors <= 0)
        return
      const now = ctx.time.now()
      const step = failStep(state, fact.entry, now, { need: config.noticeErrors, stuck: ctx.flags().stuck === true })
      if (!step.ask) {
        if (fact.entry.ev === 'fail')
          ctx.log('errors-skip', step.why)
        return
      }
      const crowd = CROWD.find(([kind, seconds]) => now - (ctx.saidAt(kind) ?? Number.NEGATIVE_INFINITY) < seconds)
      if (crowd) {
        ctx.log('errors-skip', `after-${crowd[0]}`)
        return
      }
      if (!ctx.connected()) {
        ctx.log('errors-skip', 'no-sender')
        return
      }
      ctx.say('stuck', undefined, ctx.lines.t('notice.stuck'), {
        click: () => ctx.request('failAsk'),
        claimSeconds: CLAIM_SECONDS,
        done: (said) => {
          if (said)
            failAsked(state, step.tty, ctx.time.now())
        },
      })
    },
  }
}
