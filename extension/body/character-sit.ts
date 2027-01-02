/**
 * Sitting on a window that she was put on by hand: the seat for the pointer, the line that shows it, and the
 * rules of the board below the top edge. The rules of the place itself are in `window-seat.ts`.
 */
import type { Rect, WindowRect } from './geometry'
import type { FallReason } from '../shared/messages'
import type { BodyState } from './physics'
import type { SeatTarget, SeatWindow } from './window-seat'
import type { CharacterPort, MoveResult, WindowTracker } from './window-tracker'
import type { FrameEvent, CharacterDeps, HintOut, Layout, SitLayout, Her } from './character-types'

import { FOOT_GAP } from '../shared/stage-frame'
import { SPACE_GONE_SECONDS } from './character-constants'
import { hasPoint, sameRect } from './character-layout'
import { MINW } from './ground'
import { covers, coversMost, ownToolbar } from './window-rules'
import { confirm, SEAT, target as seatTarget } from './window-seat'
import { SETTLE_SECONDS } from './window-tracker'

/** What this part needs from the rest of the character. */
export interface SittingHost {
  her: Her
  b: BodyState
  deps: CharacterDeps
  port: CharacterPort
  tracker: WindowTracker
  areaAt: (x: number, y: number) => Rect
  useArea: (area: Rect) => void
  middle: () => number
  emitFrame: (events?: FrameEvent[], force?: boolean) => void
  syncRate: () => void
  stopLoop: () => void
  startFall: (vx: number, vy: number, events: FrameEvent[], toFloor?: boolean, why?: string) => void
  noticeGone: (id: number | undefined, before: readonly WindowRect[], stillGone: () => boolean) => void
  windowGone: (id: number, before: readonly WindowRect[], after: ReadonlyMap<number, Rect>) => void
}

export function createSitting(host: SittingHost) {
  const { her, b, deps, port, tracker, areaAt, useArea, middle, emitFrame, syncRate, stopLoop, startFall, noticeGone, windowGone } = host
  let shownHint: string | undefined
  let seatTimer = false

  // ---------------------------------------------------------------------------
  // Sitting on a window that she was put on by hand
  // ---------------------------------------------------------------------------

  /** The range of the left edge of the box on a window while she sits: the whole board is inside the top edge. */
  function seatRange(f: Rect): { lo: number, hi: number } {
    const sit = her.layout?.sit
    if (!sit)
      return { lo: f.x, hi: f.x + f.w }
    const half = SEAT.boardWidth * sit.k / 2 + 8 * sit.k
    return { lo: f.x + half - sit.center, hi: f.x + f.w - half - sit.center }
  }

  /** The window that she sits on moved or changed its size. She keeps her place on it, or she falls. */
  function seatMoved(f: Rect, seated: { below: boolean }): MoveResult {
    const lay = her.layout
    const sit = lay?.sit
    if (!lay || !sit) {
      startFall(0, 0, ['left-window'], false, 'no-seat')
      return { ok: false, reason: 'no-seat' }
    }
    // The window left full screen, or its size is wrong for a moment. She stays where she is, and `watchBoard` decides.
    if (leftFullScreen(f))
      return { ok: true }
    let { lo, hi } = seatRange(f)
    if (hi < lo) {
      // A narrow window is not a reason to leave the board: she sits at its middle.
      if (!her.ground.board) {
        startFall(0, 0, ['left-window'], false, 'window-too-narrow')
        return { ok: false, reason: 'window-too-narrow' }
      }
      lo = hi = (lo + hi) / 2
    }
    // A window that is dragged to another display takes her to it.
    useArea(areaAt(Math.max(lo, Math.min(hi, f.x + her.seat)) + middle(), f.y + 1))
    const edge = f.y + (seated.below ? SEAT.boardDepth * sit.k : 0)
    // A window that comes up must leave her head in the work area. A new size does not drop her: her head may go
    // behind the menu bar. The board goes no higher than her window can, so on the board the head is always in it.
    if (!seated.below && her.ground.f && f.y < her.ground.f.y && edge - sit.height < lay.workArea.y - 1) {
      startFall(0, 0, ['left-window'], false, 'no-room-above')
      return { ok: false, reason: 'no-room-above' }
    }
    b.x = Math.max(lo, Math.min(hi, f.x + her.seat))
    // The board goes no higher than her window can.
    b.y = (seated.below ? Math.max(edge, highestSeat(lay, sit)) : edge) + sit.drop
    her.ground = { ...her.ground, f: { ...f } }
    emitFrame()
    return { ok: true }
  }

  /**
   * The highest seat line: the one of a stage window at the top of the work area. A higher window would go behind
   * the menu bar, or take her head off the screen.
   */
  function highestSeat(lay: Layout, sit: SitLayout): number {
    // In full screen the top is the one of the display. A moment in which the screen does not look full screen
    // must not move her down by the menu bar.
    const area = lay.displayArea
    const display = her.ground.fullscreen
      ? lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2))
      : undefined
    return (display ?? lay.workArea).y + lay.windowHeight - sit.drop
  }

  /** Whether the full-screen window under her has another size than when she sat. A window that only slides keeps its size. */
  function leftFullScreen(f: Rect): boolean {
    return her.ground.fullscreen === true && her.ground.f !== undefined
      && (Math.abs(f.w - her.ground.f.w) > 2 || Math.abs(f.h - her.ground.f.h) > 2)
  }

  // ---------------------------------------------------------------------------
  // On the board: a full-screen window, or one at the top of the screen
  // ---------------------------------------------------------------------------

  // A temporary layer, a menu, a notice, and a moment of wrong geometry must not drop her here. Only these do:
  // her window is gone, it left full screen, another desktop, or one window covers half of it. Each must hold for
  // `SETTLE_SECONDS`. Lifting her and a game take her off at once.

  function onBoard(): boolean {
    return her.mode === 'stand' && her.ground.kind === 'window' && her.ground.board === true
  }

  /** What is wrong with her window now, or `undefined`. */
  function boardTrouble(): FallReason | undefined {
    if (her.listLost)
      return 'windows-lost'
    const index = her.wins.findIndex(w => w.id === her.ground.id)
    const here = her.wins[index]
    if (!here)
      return 'window-gone'
    if (leftFullScreen(here))
      return 'left-full-screen'
    const front = her.wins.slice(0, index).filter(w => !(her.ground.fullscreen && ownToolbar(here, w)))
    return coversMost(here, front) ? 'covered' : undefined
  }

  /** Follows the window under the board, and starts or ends the wait for a fall. `prevWins` is the list before this one. */
  function watchBoard(prevWins: readonly WindowRect[]) {
    if (her.stopped || her.away || !onBoard()) {
      her.boardWait = undefined
      return
    }
    if (!boardTrouble()) {
      her.boardWait = undefined
      const f = her.ground.id === undefined ? undefined : her.frames.get(her.ground.id)
      if (f && !sameRect(her.ground.f, f))
        port.windowMoved(f, true)
      return
    }
    if (her.boardWait)
      return
    const wait = { prevWins }
    her.boardWait = wait
    const id = her.ground.id
    if (boardTrouble() === 'window-gone')
      noticeGone(id, prevWins, () => her.boardWait === wait && boardTrouble() === 'window-gone')
    // A list that changes and is still wrong does not start the wait again, and a list that is right ends it.
    deps.after(SETTLE_SECONDS, () => {
      if (her.boardWait !== wait)
        return
      her.boardWait = undefined
      if (her.stopped || her.away || !onBoard())
        return
      const why = boardTrouble()
      if (why)
        leaveBoard(why, wait.prevWins)
    })
  }

  function leaveBoard(why: FallReason, prevWins: readonly WindowRect[]) {
    if (why !== 'window-gone')
      return startFall(0, 0, ['left-window'], false, why)
    if (deps.now() - her.spaceChangedAt < SPACE_GONE_SECONDS)
      return startFall(0, 0, ['left-window'], true, 'space-change')
    // The follower knows whether the window closed or its application hid, and says the line.
    if (her.ground.id !== undefined)
      windowGone(her.ground.id, prevWins, her.frames)
    if (onBoard())
      startFall(0, 0, ['left-window'], false, why)
  }

  /** The window that she may sit on and the place of the seat for the pointer and the window now, or `undefined`. */
  function seatCandidate(): SeatTarget | undefined {
    const lay = her.layout
    const sit = lay?.sit
    if (!lay || !sit || !her.held || her.game || her.mode !== 'held')
      return undefined
    const area = lay.workArea
    // In full screen the pointer at the top brings out the toolbar, a window of its own in front of hers.
    // It is the title bar of that window, so it does not hide the edge.
    const shown = lay.fullscreen
      ? her.wins.filter(w => !her.wins.some(s => s !== w && covers(s, area) && ownToolbar(s, w)))
      : her.wins
    const candidates: SeatWindow[] = shown.map(w => ({ ...w, stand: w.w >= MINW }))
    // The stage window for her feet of now.
    const left = her.held.feet.x - lay.windowWidth / 2
    const top = her.held.feet.y + FOOT_GAP - lay.windowHeight
    const middle = left + sit.center
    // Her head goes highest when the window is at the top of the display. A window at the top of the work area or
    // higher was dragged to the top: wherever her head is then counts.
    const display = lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2)) ?? area
    const highestHead = display.y + lay.figureTop
    const head = top + lay.figureTop
    return seatTarget(
      candidates,
      area,
      sit.k,
      middle,
      head,
      top + lay.figureBottom,
      undefined,
      undefined,
      {
        reach: {
          head: top <= lay.displayArea.y + 1 ? Math.max(head, highestHead) : highestHead,
          seat: highestSeat(lay, sit),
        },
      },
    )
  }

  function hintKey(hint: HintOut): string {
    return hint.state === 'off' ? 'off' : `${hint.state}:${hint.x1}:${hint.x2}:${hint.y}`
  }

  function showHint(hint: HintOut) {
    const key = hintKey(hint)
    if (key === shownHint || (shownHint === undefined && hint.state === 'off'))
      return
    shownHint = hint.state === 'off' ? undefined : key
    deps.hint?.(hint)
  }

  /** Looks for a seat for the pointer now, and shows the line: dashed while the pointer moves, solid after it stayed 0.15 seconds. */
  function updateSeat() {
    const lay = her.layout
    if (!lay?.sit || !her.held || her.mode !== 'held') {
      her.pendingSeat = undefined
      return showHint({ state: 'off' })
    }
    her.pendingSeat = confirm(her.pendingSeat, seatCandidate(), her.held.pointer, deps.now())
    const tgt = her.pendingSeat?.target
    if (!her.pendingSeat || !tgt)
      return showHint({ state: 'off' })
    // The line is as wide as the board, cut to the part of the edge that no window in front hides.
    const half = SEAT.boardWidth * lay.sit.k / 2
    showHint({
      state: her.pendingSeat.ready ? 'sure' : 'hint',
      x1: Math.round(Math.max(tgt.spanLo, tgt.x - half)),
      x2: Math.round(Math.min(tgt.spanHi, tgt.x + half)),
      y: Math.round(tgt.y),
    })
    if (!her.pendingSeat.ready && !seatTimer) {
      // A pointer that stays sends nothing, so the wait is looked at again when it is over.
      seatTimer = true
      deps.after(Math.max(0.01, 0.15 - (deps.now() - her.pendingSeat.since)) + 0.005, () => {
        seatTimer = false
        if (!her.stopped && her.mode === 'held')
          updateSeat()
      })
    }
  }

  function clearSeat() {
    her.held = undefined
    her.pendingSeat = undefined
    showHint({ state: 'off' })
  }

  /** She sits on the window of `tgt`: the seat line of the pose is on the top edge, or on the board below it. */
  function sitOn(tgt: SeatTarget): boolean {
    const lay = her.layout
    const f = her.frames.get(tgt.id)
    if (!lay?.sit || !f)
      return false
    useArea(areaAt(tgt.x, f.y + 1))
    stopLoop()
    her.boardWait = undefined
    her.mode = 'stand'
    her.sitting = { below: tgt.below }
    b.vx = 0
    b.vy = 0
    b.x = tgt.x - lay.sit.center
    b.y = tgt.y + lay.sit.drop
    her.seat = b.x - f.x
    her.ground = { kind: 'window', id: tgt.id, f: { ...f }, seatedByDrag: true, fullscreen: lay.fullscreen && covers(f, lay.workArea), board: tgt.below }
    tracker.onGround('window', tgt.id)
    syncRate()
    emitFrame(['landed'], true)
    return true
  }

  return { seatRange, seatMoved, onBoard, watchBoard, seatCandidate, updateSeat, clearSeat, sitOn }
}
