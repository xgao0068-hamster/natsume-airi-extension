/**
 * From the window snapshots to the calls of the tracker: which change between two of them is a drag, which is a
 * move by something else, and which window is gone.
 */
import type { Rect, WindowRect } from './geometry'
import type { CharacterPort, Timer, WindowTracker } from './window-tracker'
import type { CharacterDeps, DragWatch, Her } from './character-types'

import {
  DRAG_CONFIRM_SECONDS,
  MISSING_WINDOW_SECONDS,
  DRAG_END_SECONDS,
  DRAG_WATCH_SECONDS,
  WINDOW_STILL_SECONDS,
} from './character-constants'
import { sameRect } from './character-layout'

/** What this part needs from the rest of the character. */
export interface WatchHost {
  her: Her
  deps: CharacterDeps
  port: CharacterPort
  tracker: WindowTracker
  syncRate: () => void
  onBoard: () => boolean
  noticeGone: (id: number | undefined, before: readonly WindowRect[], stillGone: () => boolean) => void
  windowGone: (id: number, before: readonly WindowRect[], after: ReadonlyMap<number, Rect>) => void
}

export function createWatch(host: WatchHost) {
  const { her, deps, port, tracker, syncRate, onBoard, noticeGone, windowGone } = host
  let dragTimer: Timer | undefined

  // ---------------------------------------------------------------------------
  // From the snapshots to the calls of the tracker
  // ---------------------------------------------------------------------------

  function clearDrag() {
    dragTimer?.stop()
    dragTimer = undefined
    her.drag = undefined
  }

  function endDrag(why: string) {
    const current = her.drag
    if (!current)
      return
    clearDrag()
    if (current.confirmed)
      tracker.onMouse('up')
    deps.log('drag-end', { why })
    syncRate()
  }

  function watchDrag() {
    if (dragTimer)
      return
    dragTimer = deps.every(DRAG_WATCH_SECONDS, () => {
      const current = her.drag
      if (!current)
        return clearDrag()
      if (current.confirmed && deps.now() - current.lastChange > DRAG_END_SECONDS)
        endDrag('still')
    })
  }

  function beginDrag(id: number, first: Rect) {
    const token = {}
    her.drag = { id, first, confirmed: false, lastChange: deps.now(), token }
    syncRate()
    watchDrag()
    // One change only is a move by something else: the keyboard or a window manager.
    deps.after(DRAG_CONFIRM_SECONDS, () => {
      if (!her.drag || her.drag.token !== token || her.drag.confirmed)
        return
      const wasHers = her.ground.kind === 'window' && her.ground.id === id
      clearDrag()
      syncRate()
      if (wasHers)
        tracker.onWindowEvent('moved')
    })
  }

  function confirmDrag(current: DragWatch, rect: Rect) {
    current.confirmed = true
    if (her.ground.kind === 'window' && her.ground.id === current.id) {
      // She follows to where the window is now. The follower starts from that place: it reads this same snapshot
      // at once, so an earlier start would add the next step to this one and double the first speed that it measures.
      port.windowMoved(rect, false)
    }
    // The window that is pressed comes to the front. A window that moves behind the others is an animation.
    if (!(her.ground.kind === 'window' && her.ground.id === current.id) && her.wins[0]?.id !== current.id)
      return
    tracker.onMouse('down')
    tracker.onMouse('dragged')
  }

  function observe(prev: ReadonlyMap<number, Rect>, prevWins: readonly WindowRect[]) {
    if (her.mode !== 'stand' || her.spaceChange)
      return
    // A window that is missing under the board is left to `watchBoard`.
    if (onBoard() && her.ground.id !== undefined && !her.frames.has(her.ground.id)) {
      clearDrag()
      return
    }
    if (her.ground.kind === 'window' && her.ground.id !== undefined && !her.frames.has(her.ground.id)) {
      const id = her.ground.id
      if (her.missingWindow?.id === id)
        return
      clearDrag()
      her.goneSpeed = deps.now() - her.movedAt <= WINDOW_STILL_SECONDS * 2 ? { ...her.windowSpeed } : undefined
      const pending = { id }
      her.missingWindow = pending
      noticeGone(id, prevWins, () => her.missingWindow === pending && !her.frames.has(id))
      deps.after(MISSING_WINDOW_SECONDS, () => {
        if (her.missingWindow !== pending)
          return
        her.missingWindow = undefined
        if (!her.stopped && !her.away && !her.spaceChange && her.mode === 'stand' && her.ground.id === id && !her.frames.has(id))
          windowGone(id, prevWins, her.frames)
      })
      return
    }
    her.missingWindow = undefined
    her.goneSpeed = undefined
    const changed = her.wins.filter((w) => {
      const before = prev.get(w.id)
      return before !== undefined && !sameRect(before, w)
    })
    const front = her.wins[0]?.id
    const prevFront = prevWins[0]?.id

    if (her.drag) {
      const current = her.drag
      const moved = changed.some(w => w.id === current.id)
      if (moved) {
        current.lastChange = deps.now()
        if (!current.confirmed) {
          // A second change in a row: it is a drag.
          const rect = her.frames.get(current.id)
          if (rect && !sameRect(rect, current.first))
            confirmDrag(current, rect)
        }
      }
      return
    }

    if (changed.length === 1) {
      const w = changed[0]!
      beginDrag(w.id, { x: w.x, y: w.y, w: w.w, h: w.h })
      return
    }
    if (changed.length > 1) {
      // Many windows move at once: a window manager, or a change of desktop. Hers is moved by something else.
      if (her.ground.kind === 'window' && changed.some(w => w.id === her.ground.id))
        tracker.onWindowEvent('moved')
      return
    }
    if (front !== undefined && front !== prevFront)
      tracker.onAppActivated()
  }

  return { clearDrag, observe }
}
