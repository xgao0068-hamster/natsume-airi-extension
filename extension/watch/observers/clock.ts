/**
 * The clock in the menu bar, "10-26 14:05". The port of `plugins/menuclock/menuclock.lua`. The helper
 * `natsume-bar` draws it, sets its own timer for the next minute, and opens the Calendar at a click.
 */
import type { Helper } from '../helpers'
import type { WatchContext, Watcher } from '../context'

export function createClock(ctx: WatchContext): Watcher {
  let helper: Helper | undefined
  return {
    main() {
      // Not before Hammerspoon can have heard that its clock moved: never two of them.
      if (!ctx.held())
        helper ??= ctx.helper('clock', () => {})
    },
    stop: () => helper?.stop(),
  }
}
