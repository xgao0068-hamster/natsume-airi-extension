/**
 * Her head in the menu bar, with the menu. The port of `watch/tray.lua`. This only draws it and reports a
 * pick. The items come from the main layer. Only a menu that the extension built (`menu-own`) is drawn.
 */
import type { DrawnMenu } from '../../shared/desk-menu'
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
  let menu: DrawnMenu | undefined
  let helper: Helper | undefined
  let sent = ''

  const picked = (line: string): void => {
    const id = parsePick(line)
    // Only an id of the menu that is shown.
    if (id !== undefined && menu?.items.some(item => 'id' in item && item.id === id))
      ctx.pick(id)
  }

  const sync = (): void => {
    // Only a menu that the extension built is drawn: its picks can be carried out.
    if (ctx.held() || !menu?.shown || !menu.own) {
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
    menu(next) {
      menu = next
      sync()
    },
    stop: () => helper?.stop(),
  }
}
