/**
 * The menu of the little head in the menu bar. Hammerspoon hands its own over (`menuitems.lua`, from
 * `context-menu.json` and the states that it owns). With the item `menu-own` of `moved`, the extension builds
 * the menu itself (`main/own-menu.ts`), and takes from the one of Hammerspoon what only Hammerspoon can do.
 */
import type { InferOutput } from 'valibot'

import { array, boolean, literal, maxLength, minLength, optional, pipe, regex, strictObject, string, union } from 'valibot'

export const MAX_MENU_ITEMS = 32
/** An item of your own can be `open:` with a long address. */
export const menuIdSchema = pipe(string(), minLength(1), maxLength(1000))

export const menuItemSchema = union([
  strictObject({ sep: literal(true) }),
  strictObject({ id: menuIdSchema, name: pipe(string(), maxLength(120)), checked: boolean() }),
])

export const deskMenuEntries = {
  /** `desktop.menubar`. */
  shown: boolean(),
  items: pipe(array(menuItemSchema), maxLength(MAX_MENU_ITEMS)),
  /** The words under the pointer. */
  tip: pipe(string(), maxLength(64)),
  /** Whether the file of her head is there. Without it the menu bar has her name. */
  icon: boolean(),
}
export const deskMenuSchema = strictObject(deskMenuEntries)
export type DeskMenu = InferOutput<typeof deskMenuSchema>

/** What the watch process is given to draw. */
export const drawnMenuSchema = strictObject({
  ...deskMenuEntries,
  /** The extension built it: it is drawn also without Hammerspoon. */
  own: optional(boolean()),
  /** The colour of the dot on her head. A menu of Hammerspoon has it in the picture already. */
  dot: optional(pipe(string(), regex(/^#[0-9a-f]{6}$/))),
})
export type DrawnMenu = InferOutput<typeof drawnMenuSchema>
