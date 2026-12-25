/**
 * The menu of the little head in the menu bar, as Hammerspoon hands it over. It builds the items
 * (`menuitems.lua`, from `context-menu.json` and the states that it owns) and runs what you pick. The
 * extension only draws it.
 */
import type { InferOutput } from 'valibot'

import { array, boolean, literal, maxLength, minLength, pipe, strictObject, string, union } from 'valibot'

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
