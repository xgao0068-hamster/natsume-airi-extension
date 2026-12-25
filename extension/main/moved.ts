/**
 * What was moved from Hammerspoon to the extension. The file `moved` has one item on each line. Without the
 * file, or without an item, that thing stays with Hammerspoon.
 *
 * The extension reads the file when it starts, and then tells over the control socket what it took over.
 * Hammerspoon goes by that answer and not by the file.
 */

import { deskItems } from '../shared/desk'

/** `menu-own`: the extension builds the menu of her head and carries out a pick (`own-menu.ts`). */
export const MOVED_ITEMS = ['voice', 'app-open', 'choice', ...deskItems, 'settings', 'listen', 'menu-own'] as const
export type MovedItem = typeof MOVED_ITEMS[number]

const MAX_CHARS = 4096

export async function readMoved(path: string, readText: (path: string) => Promise<string>): Promise<ReadonlySet<MovedItem>> {
  let text: string
  try {
    text = await readText(path)
  }
  catch {
    return new Set()
  }
  if (text.length > MAX_CHARS)
    return new Set()
  const lines = new Set(text.split('\n').map(line => line.trim()))
  return new Set(MOVED_ITEMS.filter(item => lines.has(item)))
}
