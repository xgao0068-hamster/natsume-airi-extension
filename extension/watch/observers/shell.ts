/**
 * A command in a terminal ended or failed. The port of `watch/shell.lua`: it says so when the command ran at
 * least `shellSeconds`, and you are not at that terminal. The command and its name are not logged.
 */
import type { WatchContext, Watcher } from '../context'

import { shellLine } from '../lines'
import { inFront } from './terminal'

export function createShell(ctx: WatchContext): Watcher {
  let front = ''
  return {
    sense(fact) {
      if (fact.kind === 'front') {
        front = fact.bundle ?? ''
        return
      }
      if (fact.kind !== 'command')
        return
      const min = ctx.config().shellSeconds
      if (min <= 0)
        return
      const verdict = shellLine(fact.entry, min)
      if (verdict.text === undefined) {
        ctx.log('shell-skip', verdict.why)
        return
      }
      if (inFront(front, fact.entry.app)) {
        ctx.log('shell-skip', 'watching')
        return
      }
      ctx.say('shell', verdict.ok ? 'giggle' : 'akimbo', verdict.text)
    },
  }
}
