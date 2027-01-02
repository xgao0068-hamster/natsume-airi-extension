/**
 * From the window snapshots to the calls of the tracker: which change between two of them is a drag, which is a
 * move by something else, and which window is gone. The left button comes with each snapshot: a window that
 * moves while it is down is dragged, and else something else moved it.
 */
import type { Rect, WindowRect } from './geometry'
import type { CharacterPort, GoneWhy, WindowTracker } from './window-tracker'
import type { CharacterDeps, DragWatch, FrameEvent, Her, MissingWindow } from './character-types'

import {
  MISSING_WINDOW_SECONDS,
  LOOK_DOWN_SECONDS,
  DRAG_SETTLE_SECONDS,
  WINDOW_STILL_SECONDS,
} from './character-constants'
import { sameRect } from './character-layout'
import { SETTLE_SECONDS } from './window-tracker'

/** What this part needs from the rest of the character. */
export interface WatchHost {
  her: Her
  deps: CharacterDeps
  port: CharacterPort
  tracker: WindowTracker
  syncRate: () => void
  emitFrame: (events?: FrameEvent[], force?: boolean) => void
}

export function createWatch(host: WatchHost) {
  const { her, deps, port, tracker, syncRate, emitFrame } = host
  /** The processes of the applications that are hidden now. */
  const hidden = new Set<number>()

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

  // ---------------------------------------------------------------------------
  // Her window is not in the list
  // ---------------------------------------------------------------------------

  /** What became of the window is asked of the system. The result is closed, hidden, or elsewhere. */
  function lost(id: number, pid: number | undefined, closed: boolean) {
    if (her.missingWindow?.id === id)
      return
    endDrag()
    her.goneSpeed = deps.now() - her.movedAt <= WINDOW_STILL_SECONDS * 2 ? { ...her.windowSpeed } : undefined
    const missing: MissingWindow = { id, pid }
    her.missingWindow = missing
    if (closed)
      return leave(missing, 'closed')
    if (pid !== undefined && hidden.has(pid))
      return leave(missing, 'app-hidden')
    // Elsewhere: on another desktop, minimized, or put away by its application. A change of desktop may not be
    // told yet, so it is waited for, once.
    const asked = deps.now()
    deps.after(SETTLE_SECONDS, () => leave(missing, her.spaceChangedAt >= asked - MISSING_WINDOW_SECONDS ? 'space-change' : 'window-gone'))
  }

  /** She leaves the missing window. Unless the desktop changed, she looks down for a beat first. */
  function leave(missing: MissingWindow, why: GoneWhy) {
    if (missing.leaving)
      return
    missing.leaving = true
    const stillThere = () => her.missingWindow === missing && !her.stopped && !her.away
      && her.mode === 'stand' && her.ground.id === missing.id && !her.frames.has(missing.id)
    // When something else took her off, or the window is back, there is nothing to do. A later list asks again.
    const fall = () => {
      if (stillThere())
        tracker.onGone(why)
      if (her.missingWindow === missing)
        her.missingWindow = undefined
    }
    if (why === 'space-change' || !stillThere())
      return fall()
    emitFrame(['ledge-gone'], true)
    deps.after(LOOK_DOWN_SECONDS, fall)
  }

  /** The system said that an application was hidden, or shown again. */
  function appHidden(pid: number, isHidden: boolean) {
    if (!isHidden) {
      hidden.delete(pid)
      return
    }
    hidden.add(pid)
    if (her.missingWindow?.pid === pid)
      leave(her.missingWindow, 'app-hidden')
  }

  /** `closed` names windows of the list before that the system no longer knows. */
  function observe(prev: ReadonlyMap<number, Rect>, prevWins: readonly WindowRect[], down: boolean, closed: readonly number[]) {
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
    if (her.mode !== 'stand')
      return
    const id = her.ground.kind === 'window' ? her.ground.id : undefined
    if (id !== undefined && !her.frames.has(id))
      return lost(id, prevWins.find(w => w.id === id)?.pid, closed.includes(id))
    her.missingWindow = undefined
    her.goneSpeed = undefined
    if (her.spaceChange || her.drag)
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
      return tracker.onMoved()
    }
    if (changed.length === 0 && front !== undefined && front !== prevWins[0]?.id)
      tracker.onAppActivated()
  }

  return { clearDrag, endDrag, observe, appHidden }
}
