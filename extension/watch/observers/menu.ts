/**
 * Her head in the menu bar, with the menu. The port of `watch/tray.lua`. What is in the menu and what a pick
 * does stay with Hammerspoon (`menuitems.lua`, `natsume.command`): it sends the items, and hears the pick.
 * Without it there is no menu, since nothing could carry out a pick.
 */
import type { DeskMenu } from '../../shared/desk-menu'
import type { Helper } from '../helpers'
import type { WatchContext, Watcher } from '../context'

/** The id of the item that `natsume-bar` reports, or `undefined` for another line. */
export function parsePick(line: string): string | undefined {
  try {
    const pick = (JSON.parse(line) as { pick?: unknown } | null)?.pick
    return typeof pick === 'string' ? pick : undefined
  }
  catch {
    return undefined
  }
}

export function createMenu(ctx: WatchContext): Watcher {
  let menu: DeskMenu | undefined
  let helper: Helper | undefined
  let sent = ''

  const picked = (line: string): void => {
    const id = parsePick(line)
    // Only an id of the menu that is shown.
    if (id !== undefined && menu?.items.some(item => 'id' in item && item.id === id))
      ctx.pick(id)
  }

  const sync = (): void => {
    if (ctx.held() || !ctx.connected() || !menu?.shown) {
      helper?.stop()
      helper = undefined
      sent = ''
      return
    }
    const { shown: _shown, ...drawn } = menu
    const line = JSON.stringify(drawn)
    helper ??= ctx.helper('menu', picked)
    if (line !== sent) {
      sent = line
      helper.send(line)
    }
  }

  return {
    main: sync,
    sender: sync,
    menu(next) {
      menu = next
      sync()
    },
    stop: () => helper?.stop(),
  }
}
