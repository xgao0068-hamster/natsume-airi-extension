/**
 * The parts of her work, by the names that the control socket tells them with (`moved`, `moved-status`). The
 * name comes from the move from Hammerspoon, which is over: every part runs, and no file says which.
 */

import { deskItems } from '../shared/desk'

/** `menu-own`: the extension builds the menu of her head and carries out a pick (`own-menu.ts`). */
export const MOVED_ITEMS = ['voice', 'app-open', 'choice', ...deskItems, 'settings', 'listen', 'menu-own'] as const
export type MovedItem = typeof MOVED_ITEMS[number]

export const ALL_PARTS: ReadonlySet<MovedItem> = new Set(MOVED_ITEMS)
