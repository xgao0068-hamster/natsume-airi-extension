/**
 * From the window snapshots to the calls of the tracker: which change between two of them is a drag, which is a
 * move by something else, and which window is gone. The left button comes with each snapshot: a window that
 * moves while it is down is dragged, and else something else moved it.
 */
import type { Rect, WindowRect } from './geometry'
import type { CharacterPort, WindowTracker } from './window-tracker'
import type { CharacterDeps, DragWatch, Her } from './character-types'

import {
  MISSING_WINDOW_SECONDS,
  DRAG_SETTLE_SECONDS,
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

  // ---------------------------------------------------------------------------
  // From the snapshots to the calls of the tracker
  // ---------------------------------------------------------------------------

  /** Forgets the drag. The tracker is told by the caller, or it has stopped following. */
  function clearDrag() {
    her.drag = undefined
  }

  function endDrag() {
    if (!her.drag)
      return
    clearDrag()
    tracker.onDrop()
    syncRate()
  }

  /** The button is up. The drag is over when the window has come to rest. */
  function settleDrag(drag: DragWatch) {
    const at = deps.now()
    drag.releasedAt = at
    deps.after(DRAG_SETTLE_SECONDS, () => {
      if (her.drag === drag && drag.releasedAt === at)
        endDrag()
    })
  }

  function beginDrag(id: number) {
    her.drag = { id }
    // She follows to where her window is now, and the follower starts from that place: it reads this same
    // snapshot at once, so an earlier start would add the next step to this one and double the first speed.
    if (her.ground.kind === 'window' && her.ground.id === id)
      port.windowMoved(her.frames.get(id)!, false)
    tracker.onDrag(id)
    syncRate()
  }

  function observe(prev: ReadonlyMap<number, Rect>, prevWins: readonly WindowRect[], down: boolean) {
    const changed = her.wins.filter((w) => {
      const before = prev.get(w.id)
      return before !== undefined && !sameRect(before, w)
    })
    const drag = her.drag
    if (drag && !down) {
      if (drag.releasedAt === undefined || changed.some(w => w.id === drag.id))
        settleDrag(drag)
    }
    else if (drag?.releasedAt !== undefined) {
      // A new press: the drag before it is over.
      endDrag()
    }
    if (her.mode !== 'stand' || her.spaceChange)
      return
    // A window that is missing under the board is left to `watchBoard`.
    if (onBoard() && her.ground.id !== undefined && !her.frames.has(her.ground.id)) {
      endDrag()
      return
    }
    if (her.ground.kind === 'window' && her.ground.id !== undefined && !her.frames.has(her.ground.id)) {
      const id = her.ground.id
      if (her.missingWindow?.id === id)
        return
      endDrag()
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
    if (her.drag)
      return

    const hers = her.ground.kind === 'window' ? her.ground.id : undefined
    const front = her.wins[0]?.id
    if (down) {
      // The window that is pressed is hers, or it comes to the front. One that moves behind is an animation.
      const pressed = changed.find(w => w.id === hers) ?? changed.find(w => w.id === front)
      if (pressed)
        return beginDrag(pressed.id)
    }
    else if (changed.some(w => w.id === hers)) {
      // Moved by something else: the keyboard or a window manager.
      return tracker.onWindowEvent('moved')
    }
    if (changed.length === 0 && front !== undefined && front !== prevWins[0]?.id)
      tracker.onAppActivated()
  }

  return { clearDrag, endDrag, observe }
}
