/**
 * Whether her window is in sight, from the window list. The watch process asks for it in full screen: a line
 * that you cannot see must not count as said.
 */

interface Row {
  id: number
  layer: number
  x: number
  y: number
  w: number
  h: number
}

/**
 * The layer from which a window covers her. It is the one of the screen saver. A slide show or a game that
 * takes the whole display lies at this layer or above. The Dock, the menu bar, and the menus lie far below it.
 */
export const COVER_LAYER = 1000

/**
 * `list` is the on-screen windows, front to back. She is not in sight when her window is not in it, as on
 * another Space, or when a window of `COVER_LAYER` or above lies in front of its middle. Such a window must be
 * as large as hers: the pointer and the dot of the camera are small ones that lie this high.
 */
export function inSight(list: readonly Row[], ownWindowId: number): boolean {
  const index = list.findIndex(window => window.id === ownWindowId)
  if (index < 0)
    return false
  const own = list[index]!
  const x = own.x + own.w / 2
  const y = own.y + own.h / 2
  return !list.slice(0, index).some(window => window.layer >= COVER_LAYER && window.w >= own.w && window.h >= own.h
    && x >= window.x && x <= window.x + window.w && y >= window.y && y <= window.y + window.h)
}
