/**
 * Do-not-disturb: she is hidden and says nothing while the file of the two shortcuts says `on`. The port of
 * `watch/focus.lua`.
 */
import type { WatchContext, Watcher } from '../context'

export function createFocus(ctx: WatchContext): Watcher {
  let file = false
  let on = false
  const update = (): void => {
    const now = ctx.config().focus && file
    if (now === on)
      return
    on = now
    ctx.own({ focus: on })
    ctx.quiet('dnd', on)
  }
  return {
    sense(fact) {
      if (fact.kind !== 'focus')
        return
      file = fact.on
      update()
    },
    configured: update,
  }
}
