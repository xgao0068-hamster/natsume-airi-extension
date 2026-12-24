/**
 * The body of the character in the body process: where she is, whether she is held, in the air, or
 * standing on the Dock or on a window, and what makes her fall.
 *
 * This file does not touch the operating system. The host gives it the clock, timers, and a place to
 * send frames, and feeds it the window snapshots. It uses the rules of `physics.ts`, `ground.ts`, and
 * `window-tracker.ts`. The tracker was made for a host that has the pointer and the notifications of the
 * system. The body process has only the snapshots, so `snapshot-watch` below turns the changes between
 * two snapshots into the same calls: a window that changes in two snapshots in a row is dragged, one that
 * changes once was moved by something else, and one that is gone was closed or hidden.
 *
 * Coordinates are screen points, and `y` grows downward. The "box" is the stage window. Her figure is the
 * drawn body in it: the stage reports that rectangle, and the feet are its bottom edge.
 *
 * She can also sit. While she is held, the pointer and the stage window come in (`drag`), and the rules of
 * `window-seat.ts` look for a top edge to sit on, and for the board below the top edge of a window at the top of
 * the screen. The line of the seat is dashed, and it is solid after the pointer has stayed for 0.15 seconds. If she
 * is let go with a solid line, she sits: the seat line of the sit pose is on the top edge (or on the board),
 * and she follows the window, falls, and is covered by the same rules as a body that stands. The sizes of
 * `window-seat.ts` are for a figure of 105 points to the seat. The figure here is as high as the stage says, so
 * the sizes are multiplied by the share of the two.
 */
import type { Rect, WindowRect } from './geometry'
import type { FallReason } from '../shared/messages'
import type { BodyState, Impact, Landing, Segment, World } from './physics'
import type { WindowSnapshot } from './window-scanner'
import type { Pending, SeatTarget, SeatWindow } from './window-seat'
import type { CharacterPort, GroundState, MoveResult, Timer, WindowLine, WindowTracker } from './window-tracker'

import { follow, LEFT, MINW, RIGHT } from './ground'
import { advance, body as figureOf, K, recover, segments, snap } from './physics'
import { FALL_REASONS } from '../shared/messages'
import { covers, coversMost, ownToolbar, same } from './window-rules'
import { confirm, SEAT, target as seatTarget, viewport } from './window-seat'
import { createWindowTracker, SETTLE_SECONDS } from './window-tracker'

/** The scan rates that the character asks for, in Hz. The body process takes the larger of this and the rate that was configured. */
export const SCAN_IDLE_HZ = 5
/** While she stands on a window, a drag of that window is seen early. */
export const SCAN_ON_WINDOW_HZ = 20
/** While she is held or in the air, or a window moves. */
export const SCAN_ACTIVE_HZ = 60

/** A window smaller than this in a direction is not a window for her: it neither holds nor covers her. */
export const MIN_WINDOW_SIDE = 40
/** A change of a window frame below this many points is no change. */
const MOVE_EPSILON = 0.5
/** A window that changed once and does not change in this many seconds was not dragged. */
const DRAG_CONFIRM_SECONDS = 0.25
/** Let the Space notification arrive before interpreting a missing window as closed. */
const MISSING_WINDOW_SECONDS = 0.6
/**
 * This long after her window is gone she is told to look down. It is a part of the wait before the fall, and it
 * gives a change of desktop the time to be reported.
 */
export const LEDGE_NOTICE_SECONDS = 0.15
/** A drag that does not change in this many seconds is over. */
const DRAG_END_SECONDS = 0.2
const DRAG_WATCH_SECONDS = 0.05
/** A missing window this soon after a Space switch is on the desktop that was left. */
const SPACE_GONE_SECONDS = 2
/** The tick of the follower in the tracker. It is driven by the snapshots, not by a timer. */
const FRAME_HOOK_SECONDS = 1 / 30

export interface WorldInfo {
  /** The work area of the main display. */
  workArea: { x: number, y: number, width: number, height: number }
  /** The work areas of all displays. Without it `workArea` is the only one. */
  workAreas?: ReadonlyArray<{ x: number, y: number, width: number, height: number }>
  displayBounds?: ReadonlyArray<{ x: number, y: number, width: number, height: number }>
  windowWidth: number
  windowHeight: number
  /** The top left corner of the stage window. Used when the character has no place yet. */
  windowX: number
  windowY: number
  /** The drawn body in window coordinates. */
  figure: { x: number, y: number, width: number, height: number }
  /**
   * The seat line and the soles of the sit pose in window coordinates. Without it she does not sit: a drop on
   * a window makes her stand, as before.
   */
  sit?: { seatY: number, bottom: number }
  /** The number of the stage window. It is in the snapshot when the window is on the desktop in front of the user. */
  ownWindowId?: number
}

export type FrameEvent = 'landed' | 'left-window' | 'window-closed' | 'covered' | 'pushed' | 'say-close' | 'say-shake' | 'ledge-gone'

export type StandingOn
  = | { kind: 'air' }
    | { kind: 'dock' }
    | { kind: 'window', windowId: number }

export interface FrameOut {
  /** The top left corner of the stage window. */
  x: number
  y: number
  standingOn: StandingOn
  vx?: number
  vy?: number
  events: FrameEvent[]
  /** She is on a display that shows a full-screen window now. Absent means no. */
  fullscreen?: boolean
  /** She sits on a window that she was put on by hand. `below` is true when she sits on the board below the top edge. */
  sitting?: { below: boolean }
  /** She hit the ground, a side, or the top since the last frame. The velocity is the one just before the hit. */
  impact?: Impact
  /** She left a window in this frame, and why. */
  fell?: FallReason
}

export interface CharacterDeps {
  /** A monotonic clock, in seconds. */
  now: () => number
  after: (seconds: number, fn: () => void) => void
  every: (seconds: number, fn: () => void) => Timer
  /** A short code and small fields. Never a title or a name. */
  log: (event: string, detail?: Record<string, unknown>) => void
  emit: (frame: FrameOut) => void
  /** The scan rate that she needs now. */
  scanRate: (hz: number) => void
  /** The line of the seat while she is held. Without it the character does not tell it. */
  hint?: (hint: HintOut) => void
}

/** The line that shows where she will sit. `hint` is dashed and `sure` is solid. Without a seat the state is `off` and there is no line. */
export type HintOut
  = | { state: 'off' }
    | { state: 'hint' | 'sure', x1: number, x2: number, y: number }

interface Layout {
  /** The work area of the display that she is on. `world` is made from it. */
  workArea: Rect
  displayArea: Rect
  displayBounds: Rect[]
  fullscreen: boolean
  /** The work areas of all displays, and the one of the main display. */
  areas: Rect[]
  primary: Rect
  windowWidth: number
  windowHeight: number
  /** The height from the top of the figure to the bottom of the window. */
  boxHeight: number
  /** The gap between the sole and the bottom of the window. */
  foot: number
  /** The top and the bottom of the figure in the window. */
  figureTop: number
  figureBottom: number
  fig: { l: number, r: number }
  /** What she needs to sit, or `undefined` when the stage has not told it. */
  sit: SitLayout | undefined
  world: World
  ownWindowId: number | undefined
}

/** The numbers of the sit pose in the box. */
interface SitLayout {
  /** The sizes of `window-seat.ts` times this: the height from the head to the seat, over the headroom of the rules. */
  k: number
  /** The height from the seat line to the bottom of the window. The bottom of the box is this far below the edge she sits on. */
  drop: number
  /** The gap between the soles of the sit pose and the bottom of the window. */
  legFoot: number
  /** The height from the top of the figure to the seat line. */
  height: number
  /** The middle of the figure, from the left edge of the box. */
  center: number
}

type Mode = 'stand' | 'held' | 'air'

interface DragWatch {
  id: number
  first: Rect
  confirmed: boolean
  lastChange: number
  token: object
}

function areaOf(area: { x: number, y: number, width: number, height: number }): Rect {
  return { x: area.x, y: area.y, w: area.width, h: area.height }
}

/**
 * The places that the box may be on a display. The stage window stays below the top of the area, so the top of
 * the figure can go no higher than `figureTop` below it. The system does not promise this for a panel window:
 * the body process keeps it here, and the main layer keeps a dragged window below the top of the display.
 */
function worldOf(area: Rect, lay: Pick<Layout, 'fig' | 'boxHeight' | 'foot' | 'figureTop'>): World {
  const left = area.x - lay.fig.l
  const right = Math.max(left, area.x + area.w - lay.fig.r)
  return { left, right, top: area.y + lay.figureTop, bh: lay.boxHeight, floor: area.y + area.h + lay.foot }
}

function hasPoint(area: Rect, x: number, y: number): boolean {
  return x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h
}

/** The distance from a point to a rectangle. It is zero inside. */
function distanceTo(area: Rect, x: number, y: number): number {
  return Math.hypot(Math.max(area.x - x, 0, x - area.x - area.w), Math.max(area.y - y, 0, y - area.y - area.h))
}

function layoutOf(info: WorldInfo): Layout {
  const primary = areaOf(info.workArea)
  const areas = info.workAreas && info.workAreas.length > 0 ? info.workAreas.map(areaOf) : [primary]
  const figure = info.figure
  const bottom = Math.min(info.windowHeight, figure.y + figure.height)
  const foot = Math.max(0, info.windowHeight - bottom)
  const boxHeight = Math.max(1, info.windowHeight - figure.y)
  const fig = { l: figure.x, r: figure.x + figure.width }
  const sit = sitLayoutOf(info, boxHeight, fig)
  return {
    workArea: primary,
    displayArea: primary,
    displayBounds: info.displayBounds?.map(areaOf) ?? [],
    fullscreen: false,
    areas,
    primary,
    windowWidth: info.windowWidth,
    windowHeight: info.windowHeight,
    boxHeight,
    foot,
    figureTop: figure.y,
    figureBottom: bottom,
    fig,
    sit,
    world: worldOf(primary, { fig, boxHeight, foot, figureTop: figure.y }),
    ownWindowId: info.ownWindowId,
  }
}

function sitLayoutOf(info: WorldInfo, boxHeight: number, fig: { l: number, r: number }): SitLayout | undefined {
  const sit = info.sit
  if (!sit)
    return undefined
  const height = sit.seatY - info.figure.y
  // The seat is below the head, and the soles are not above the seat. Anything else is a measure that went wrong.
  if (!(height > 0 && sit.bottom >= sit.seatY && sit.seatY < info.windowHeight && boxHeight > 0))
    return undefined
  return {
    k: height / SEAT.headroom,
    drop: info.windowHeight - sit.seatY,
    legFoot: Math.max(0, info.windowHeight - sit.bottom),
    height,
    center: (fig.l + fig.r) / 2,
  }
}

/** The speed, capped in length to `K.maxV`. A value that is not finite is zero. */
export function capSpeed(vx: number, vy: number): [number, number] {
  const x = Number.isFinite(vx) ? vx : 0
  const y = Number.isFinite(vy) ? vy : 0
  const v = Math.hypot(x, y)
  if (v > K.maxV)
    return [x * K.maxV / v, y * K.maxV / v]
  return [x, y]
}

function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  return a !== undefined && b !== undefined && same(a, b, MOVE_EPSILON)
}

export function createCharacter(deps: CharacterDeps) {
  let layout: Layout | undefined
  const b: BodyState = { x: 0, y: 0, vx: 0, vy: 0 }
  let mode: Mode = 'stand'
  let ground: GroundState = { kind: 'dock' }
  /** The distance from the left edge of the window to the left edge of the box, while she stands on it. */
  let seat = 0
  let game = false
  let fallingToFloor = false
  let away = false
  let spaceChange: object | undefined
  let spaceChangedAt = Number.NEGATIVE_INFINITY
  /** Set while she waits on the board to see whether the trouble with her window stays. */
  let boardWait: { prevWins: readonly WindowRect[] } | undefined
  /** The window list was lost and no new one has come. */
  let listLost = false
  /** Why she leaves a window, for the next frame. */
  let fellWhy: FallReason | undefined
  /** The reason that the follower logged last, just before it calls `fall`. */
  let trackerWhy: string | undefined
  let missingWindow: { id: number } | undefined
  let recentWindowMotion: { id: number, x: number, y: number, at: number } | undefined
  let stopped = false
  /** She sits on the window of `ground`. `below` is true on the board below its top edge. */
  let sitting: { below: boolean } | undefined
  // While she is held: where the pointer and the stage window are, the seat that waits for the pointer to stay, and its line.
  let held: { pointer: { x: number, y: number }, window: { x: number, y: number } } | undefined
  let pendingSeat: Pending | undefined
  let shownHint: string | undefined
  let seatTimer = false

  // The windows that she may stand on or that may cover her: the normal windows, front first.
  let wins: WindowRect[] = []
  let frames = new Map<number, Rect>()

  let loop: Timer | undefined
  let acc = 0
  let lastTick = 0
  let pending: FrameEvent[] = []
  let seq: { x: number, y: number, kind: string, id: number | undefined, sit: string, full: boolean } | undefined
  let drag: DragWatch | undefined
  let dragTimer: Timer | undefined
  const frameHooks = new Set<() => void>()

  // ---------------------------------------------------------------------------
  // The display that she is on
  // ---------------------------------------------------------------------------

  /** The work area that has a point, or else the nearest one. */
  function areaAt(x: number, y: number): Rect {
    const lay = layout!
    return lay.areas.reduce((best, area) => distanceTo(area, x, y) < distanceTo(best, x, y) ? area : best)
  }

  /** From now on the walls, the Dock edge, and the room above are the ones of this display. */
  function useArea(area: Rect) {
    if (!layout)
      return
    const fullFrame = layout.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2))
    const screen = viewport({ frame: area, fullFrame }, fullFrame ? wins : undefined)
    layout.displayArea = area
    layout.fullscreen = screen.fullscreen
    layout.workArea = screen
    layout.world = worldOf(screen, layout)
  }

  /** The middle of the drawn body, from the left edge of the box. */
  function middle(): number {
    return layout ? (layout.fig.l + layout.fig.r) / 2 : 0
  }

  /** Takes the display of the middle of her body when the box is at a window place. */
  function useAreaOfWindow(windowX: number, windowY: number) {
    if (layout)
      useArea(areaAt(windowX + middle(), windowY + layout.windowHeight - layout.boxHeight / 2))
  }

  // ---------------------------------------------------------------------------
  // Frames
  // ---------------------------------------------------------------------------

  function standingOn(): StandingOn {
    if (mode !== 'stand')
      return { kind: 'air' }
    if (ground.kind === 'window' && ground.id !== undefined)
      return { kind: 'window', windowId: ground.id }
    return ground.kind === 'dock' ? { kind: 'dock' } : { kind: 'air' }
  }

  /**
   * Sends the place of the window. A frame without a change and without an event is not sent,
   * except when `force` is set: the main layer waits for an answer to a grab and a release.
   */
  function emitFrame(events: FrameEvent[] = [], force = false) {
    if (!layout || stopped)
      return
    const all = [...pending, ...events]
    pending = []
    const x = b.x
    const y = b.y - layout.windowHeight
    const on = standingOn()
    const id = on.kind === 'window' ? on.windowId : undefined
    const impact = b.hit
    b.hit = undefined
    const sit = mode === 'stand' ? sitting : undefined
    const sitKey = sit ? (sit.below ? 'board' : 'edge') : ''
    const unchanged = seq !== undefined && seq.x === x && seq.y === y && seq.kind === on.kind && seq.id === id && seq.sit === sitKey && seq.full === layout.fullscreen
    if (!force && unchanged && all.length === 0 && !impact && mode !== 'air')
      return
    seq = { x, y, kind: on.kind, id, sit: sitKey, full: layout.fullscreen }
    const frame: FrameOut = { x, y, standingOn: on, events: [...new Set(all)].slice(0, 8) }
    if (layout.fullscreen)
      frame.fullscreen = true
    if (fellWhy) {
      frame.fell = fellWhy
      fellWhy = undefined
    }
    if (sit)
      frame.sitting = { below: sit.below }
    if (impact)
      frame.impact = impact
    if (mode === 'air') {
      frame.vx = b.vx
      frame.vy = b.vy
    }
    deps.emit(frame)
  }

  function syncRate() {
    let hz = SCAN_IDLE_HZ
    if (mode !== 'stand' || drag)
      hz = SCAN_ACTIVE_HZ
    else if (ground.kind === 'window')
      hz = SCAN_ON_WINDOW_HZ
    deps.scanRate(hz)
  }

  // ---------------------------------------------------------------------------
  // Why she left a window
  // ---------------------------------------------------------------------------

  /** Keeps the reason when she is on a window now. A reason is a code of `FALL_REASONS`, maybe with a detail after `:`. */
  function noteFall(why: string | undefined) {
    if (mode !== 'stand' || ground.kind !== 'window')
      return
    const head = why?.split(':')[0]
    fellWhy = FALL_REASONS.find(reason => reason === head) ?? 'unknown'
  }

  // ---------------------------------------------------------------------------
  // The ground
  // ---------------------------------------------------------------------------

  function platformSegments(): Segment[] {
    if (!layout || layout.fullscreen)
      return []
    const platforms = wins.map(w => ({ ...w, stand: w.w >= MINW, top: areaAt(w.x + w.w / 2, w.y + 1).y }))
    return segments(platforms, {
      k: 1,
      bh: layout.boxHeight,
      foot: layout.foot,
      fig: layout.fig,
      left: LEFT,
      right: RIGHT,
    }).filter(s => s.y <= layout!.world.floor)
  }

  function clampX(x: number): number {
    return layout ? Math.max(layout.world.left, Math.min(layout.world.right, x)) : x
  }

  /** The gap between the lowest point of the drawn body and the bottom of the window: the soles of the pose that she has. */
  function bodyFoot(): number {
    return layout && sitting && layout.sit ? layout.sit.legFoot : (layout?.foot ?? 0)
  }

  function figureRect(): Rect {
    if (!layout)
      return { x: b.x, y: b.y, w: 0, h: 0 }
    return figureOf(b.x, b.y, { k: 1, bh: layout.boxHeight, foot: bodyFoot(), fig: layout.fig })
  }

  /** Stops the flight or the recovery step after a landing. */
  function stopLoop() {
    loop?.stop()
    loop = undefined
    acc = 0
    b.recover = undefined
  }

  /** Something else moves her now, so the recovery step ends where it is. */
  function stopRecovery() {
    if (b.recover !== undefined)
      stopLoop()
  }

  function startLoop() {
    if (loop || stopped)
      return
    acc = 0
    lastTick = deps.now()
    loop = deps.every(K.dt, tick)
  }

  function standOnDock(events: FrameEvent[] = []) {
    if (!layout)
      return
    stopLoop()
    mode = 'stand'
    sitting = undefined
    boardWait = undefined
    b.vx = 0
    b.vy = 0
    b.x = clampX(b.x)
    b.y = layout.world.floor
    ground = { kind: 'dock' }
    tracker.onGround('dock')
    syncRate()
    emitFrame(events, true)
  }

  function standOnSegment(segment: Segment, events: FrameEvent[] = []) {
    if (!layout)
      return
    const f = segment.id !== undefined ? frames.get(segment.id) : undefined
    if (!f || segment.id === undefined)
      return standOnDock(events)
    useArea(areaAt(Math.max(segment.lo, Math.min(segment.hi, b.x)) + middle(), f.y + 1))
    stopLoop()
    mode = 'stand'
    sitting = undefined
    b.vx = 0
    b.vy = 0
    b.x = Math.max(segment.lo, Math.min(segment.hi, b.x))
    b.y = segment.y
    seat = b.x - f.x
    ground = { kind: 'window', id: segment.id, f: { ...f }, seatedByDrag: false }
    tracker.onGround('window', segment.id)
    syncRate()
    emitFrame(events, true)
  }

  function land(landing: Landing) {
    // Standing ends the flight loop and with it the recovery step, so the step is kept over it.
    const rest = b.recover
    if (landing.floor === true || landing.id === undefined)
      standOnDock(['landed'])
    else
      standOnSegment(landing, ['landed'])
    if (rest !== undefined && mode === 'stand') {
      b.recover = rest
      startLoop()
    }
  }

  /** The short step after a landing. She stands already, and the window follows her. */
  function recoveryTick(elapsed: number) {
    acc += Math.min(elapsed, 0.25)
    while (acc >= K.dt && b.recover !== undefined) {
      acc -= K.dt
      recover(b, K.dt)
    }
    // Her place on the window goes with her. It is measured from the frame that she was last placed on.
    if (ground.kind === 'window' && ground.f)
      seat = b.x - ground.f.x
    if (b.recover === undefined)
      stopLoop()
    emitFrame()
  }

  function tick() {
    const t = deps.now()
    const elapsed = Math.max(0, t - lastTick)
    lastTick = t
    if (layout && mode === 'stand' && b.recover !== undefined)
      return recoveryTick(elapsed)
    if (!layout || mode !== 'air')
      return stopLoop()
    const result = advance(b, acc, elapsed, layout.world, fallingToFloor ? undefined : platformSegments())
    acc = result.acc
    if (result.landed) {
      land(result.landed)
      return
    }
    emitFrame()
  }

  function startFall(vx: number, vy: number, events: FrameEvent[], toFloor = false, why?: string) {
    if (!layout)
      return
    noteFall(why)
    boardWait = undefined
    if (game)
      return standOnDock(events)
    const [cx, cy] = capSpeed(vx, vy)
    stopLoop()
    // She leaves a top edge. The landing sweep takes an edge that she is on or above, so she starts one point
    // below it, or she would land on the same edge in the first step.
    if (mode === 'stand' && ground.kind === 'window')
      b.y += 1
    mode = 'air'
    recentWindowMotion = undefined
    fallingToFloor = toFloor
    sitting = undefined
    ground = { kind: 'air' }
    b.vx = cx
    b.vy = cy
    tracker.onGround('air')
    syncRate()
    startLoop()
    emitFrame(events, true)
  }

  // ---------------------------------------------------------------------------
  // Sitting on a window that she was put on by hand
  // ---------------------------------------------------------------------------

  /** The range of the left edge of the box on a window while she sits: the whole board is inside the top edge. */
  function seatRange(f: Rect): { lo: number, hi: number } {
    const sit = layout?.sit
    if (!sit)
      return { lo: f.x, hi: f.x + f.w }
    const half = SEAT.boardWidth * sit.k / 2 + 8 * sit.k
    return { lo: f.x + half - sit.center, hi: f.x + f.w - half - sit.center }
  }

  /** The window that she sits on moved or changed its size. She keeps her place on it, or she falls. */
  function seatMoved(f: Rect, seated: { below: boolean }): MoveResult {
    const lay = layout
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
      if (!ground.board) {
        startFall(0, 0, ['left-window'], false, 'window-too-narrow')
        return { ok: false, reason: 'window-too-narrow' }
      }
      lo = hi = (lo + hi) / 2
    }
    // A window that is dragged to another display takes her to it.
    useArea(areaAt(Math.max(lo, Math.min(hi, f.x + seat)) + middle(), f.y + 1))
    const edge = f.y + (seated.below ? SEAT.boardDepth * sit.k : 0)
    // The head must stay in the work area, as when she stands. The board goes no higher than her window can, so
    // on the board the head is always in it.
    if (!seated.below && edge - sit.height < lay.workArea.y - 1) {
      startFall(0, 0, ['left-window'], false, 'no-room-above')
      return { ok: false, reason: 'no-room-above' }
    }
    b.x = Math.max(lo, Math.min(hi, f.x + seat))
    // The board goes no higher than her window can.
    b.y = (seated.below ? Math.max(edge, highestSeat(lay, sit)) : edge) + sit.drop
    ground = { ...ground, f: { ...f } }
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
    const display = ground.fullscreen
      ? lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2))
      : undefined
    return (display ?? lay.workArea).y + lay.windowHeight - sit.drop
  }

  /** Whether the full-screen window under her has another size than when she sat. A window that only slides keeps its size. */
  function leftFullScreen(f: Rect): boolean {
    return ground.fullscreen === true && ground.f !== undefined
      && (Math.abs(f.w - ground.f.w) > 2 || Math.abs(f.h - ground.f.h) > 2)
  }

  // ---------------------------------------------------------------------------
  // On the board: a full-screen window, or one at the top of the screen
  // ---------------------------------------------------------------------------

  // A temporary layer, a menu, a notice, and a moment of wrong geometry must not drop her here. Only these do:
  // her window is gone, it left full screen, another desktop, or one window covers half of it. Each must hold for
  // `SETTLE_SECONDS`. Lifting her and a game take her off at once.

  function onBoard(): boolean {
    return mode === 'stand' && ground.kind === 'window' && ground.board === true
  }

  /** What is wrong with her window now, or `undefined`. */
  function boardTrouble(): FallReason | undefined {
    if (listLost)
      return 'windows-lost'
    const index = wins.findIndex(w => w.id === ground.id)
    const here = wins[index]
    if (!here)
      return 'window-gone'
    if (leftFullScreen(here))
      return 'left-full-screen'
    const front = wins.slice(0, index).filter(w => !(ground.fullscreen && ownToolbar(here, w)))
    return coversMost(here, front) ? 'covered' : undefined
  }

  /** Follows the window under the board, and starts or ends the wait for a fall. `prevWins` is the list before this one. */
  function watchBoard(prevWins: readonly WindowRect[]) {
    if (stopped || away || !onBoard()) {
      boardWait = undefined
      return
    }
    if (!boardTrouble()) {
      boardWait = undefined
      const f = ground.id === undefined ? undefined : frames.get(ground.id)
      if (f && !sameRect(ground.f, f))
        port.windowMoved(f, true)
      return
    }
    if (boardWait)
      return
    const wait = { prevWins }
    boardWait = wait
    const id = ground.id
    if (boardTrouble() === 'window-gone')
      noticeGone(id, prevWins, () => boardWait === wait && boardTrouble() === 'window-gone')
    // A list that changes and is still wrong does not start the wait again, and a list that is right ends it.
    deps.after(SETTLE_SECONDS, () => {
      if (boardWait !== wait)
        return
      boardWait = undefined
      if (stopped || away || !onBoard())
        return
      const why = boardTrouble()
      if (why)
        leaveBoard(why, wait.prevWins)
    })
  }

  function leaveBoard(why: FallReason, prevWins: readonly WindowRect[]) {
    if (why !== 'window-gone')
      return startFall(0, 0, ['left-window'], false, why)
    if (deps.now() - spaceChangedAt < SPACE_GONE_SECONDS)
      return startFall(0, 0, ['left-window'], true, 'space-change')
    // The follower knows whether the window closed or its application hid, and says the line.
    if (ground.id !== undefined)
      windowGone(ground.id, prevWins, frames)
    if (onBoard())
      startFall(0, 0, ['left-window'], false, why)
  }

  /** The window that she may sit on and the place of the seat for the pointer and the window now, or `undefined`. */
  function seatCandidate(): SeatTarget | undefined {
    const lay = layout
    const sit = lay?.sit
    if (!lay || !sit || !held || game || mode !== 'held')
      return undefined
    const area = lay.workArea
    // In full screen the pointer at the top brings out the toolbar, a window of its own in front of hers.
    // It is the title bar of that window, so it does not hide the edge.
    const shown = lay.fullscreen
      ? wins.filter(w => !wins.some(s => s !== w && covers(s, area) && ownToolbar(s, w)))
      : wins
    const candidates: SeatWindow[] = shown.map(w => ({ ...w, stand: w.w >= MINW }))
    const middle = held.window.x + sit.center
    // Her head goes highest when the window is at the top of the display. A window that is at the top of the work
    // area or higher may be held there by the system, under the menu bar, so then the reach is where her head is.
    const display = lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2)) ?? area
    const highestHead = display.y + lay.figureTop
    const head = held.window.y + lay.figureTop
    return seatTarget(
      candidates,
      area,
      sit.k,
      middle,
      head,
      held.window.y + lay.figureBottom,
      undefined,
      undefined,
      {
        reach: {
          head: held.window.y <= lay.displayArea.y + 1 ? Math.max(head, highestHead) : highestHead,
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
    const lay = layout
    if (!lay?.sit || !held || mode !== 'held') {
      pendingSeat = undefined
      return showHint({ state: 'off' })
    }
    pendingSeat = confirm(pendingSeat, seatCandidate(), held.pointer, deps.now())
    const tgt = pendingSeat?.target
    if (!pendingSeat || !tgt)
      return showHint({ state: 'off' })
    // The line is as wide as the board, cut to the part of the edge that no window in front hides.
    const half = SEAT.boardWidth * lay.sit.k / 2
    showHint({
      state: pendingSeat.ready ? 'sure' : 'hint',
      x1: Math.round(Math.max(tgt.spanLo, tgt.x - half)),
      x2: Math.round(Math.min(tgt.spanHi, tgt.x + half)),
      y: Math.round(tgt.y),
    })
    if (!pendingSeat.ready && !seatTimer) {
      // A pointer that stays sends nothing, so the wait is looked at again when it is over.
      seatTimer = true
      deps.after(Math.max(0.01, 0.15 - (deps.now() - pendingSeat.since)) + 0.005, () => {
        seatTimer = false
        if (!stopped && mode === 'held')
          updateSeat()
      })
    }
  }

  function clearSeat() {
    held = undefined
    pendingSeat = undefined
    showHint({ state: 'off' })
  }

  /** She sits on the window of `tgt`: the seat line of the pose is on the top edge, or on the board below it. */
  function sitOn(tgt: SeatTarget): boolean {
    const lay = layout
    const f = frames.get(tgt.id)
    if (!lay?.sit || !f)
      return false
    useArea(areaAt(tgt.x, f.y + 1))
    stopLoop()
    boardWait = undefined
    mode = 'stand'
    sitting = { below: tgt.below }
    b.vx = 0
    b.vy = 0
    b.x = tgt.x - lay.sit.center
    b.y = tgt.y + lay.sit.drop
    seat = b.x - f.x
    ground = { kind: 'window', id: tgt.id, f: { ...f }, seatedByDrag: true, fullscreen: lay.fullscreen && covers(f, lay.workArea), board: tgt.below }
    tracker.onGround('window', tgt.id)
    syncRate()
    emitFrame(['landed'], true)
    return true
  }

  // ---------------------------------------------------------------------------
  // What the tracker needs from her
  // ---------------------------------------------------------------------------

  const port: CharacterPort = {
    ground: () => ground,
    windows: () => wins,
    lifted: () => mode === 'held',
    body: figureRect,
    windowMoved(f: Rect): MoveResult {
      if (!layout || mode !== 'stand' || ground.kind !== 'window')
        return { ok: false, reason: 'not-standing' }
      if (ground.id !== undefined && !sameRect(ground.f, f)) {
        stopRecovery()
        const now = deps.now()
        if (recentWindowMotion?.id === ground.id && now - recentWindowMotion.at < MISSING_WINDOW_SECONDS)
          recentWindowMotion.at = now
        else
          recentWindowMotion = { id: ground.id, x: b.x, y: b.y, at: now }
      }
      if (sitting)
        return seatMoved(f, sitting)
      if (f.w < MINW) {
        startFall(0, 0, ['left-window'], false, 'window-too-narrow')
        return { ok: false, reason: 'window-too-narrow' }
      }
      // A window that is dragged to another display takes her to it.
      useArea(areaAt(f.x + seat + middle(), f.y + 1))
      const moved = follow({ win: f, scr: layout.workArea, k: 1, bh: layout.boxHeight, foot: layout.foot }, seat)
      if (!moved.ok) {
        startFall(0, 0, ['left-window'], false, moved.reason)
        return moved
      }
      b.x = moved.x
      b.y = f.y + layout.foot
      ground = { ...ground, f: { ...f } }
      emitFrame()
      return { ok: true }
    },
    fall(vx = 0, vy = 0, toFloor = false) {
      if (mode === 'stand')
        startFall(vx, vy, ['left-window'], toFloor, trackerWhy)
    },
    push(dx: number, vx: number) {
      // A window that someone drags does not push her off the board.
      if (!layout || mode !== 'stand' || onBoard())
        return
      stopRecovery()
      const wanted = b.x + dx
      const next = clampX(wanted)
      if (ground.kind === 'window' && ground.id !== undefined && ground.f) {
        const f = frames.get(ground.id) ?? ground.f
        const range = sitting ? seatRange(f) : { lo: f.x + LEFT - layout.fig.l, hi: f.x + f.w - RIGHT - layout.fig.r }
        const { lo, hi } = range
        if (next < lo || next > hi) {
          b.x = Math.max(lo, Math.min(hi, next))
          startFall(vx, 0, ['pushed', 'left-window'], false, 'pushed')
          return
        }
        seat = next - f.x
      }
      b.x = next
      emitFrame(['pushed'])
    },
    pushed() {},
    toDock() {
      if (mode === 'stand') {
        noteFall('game')
        standOnDock(['left-window'])
      }
    },
    stay: { active: () => true },
    away: () => away,
  }

  const frameTimers = new Set<Timer>()
  const tracker: WindowTracker = createWindowTracker({
    character: () => port,
    now: deps.now,
    after: deps.after,
    every(seconds, fn) {
      if (seconds <= FRAME_HOOK_SECONDS) {
        // The follower reads the snapshots. It runs when a snapshot is new, so a speed is the distance
        // between two real samples, and a timer that beats with the scan does not make false spikes.
        frameHooks.add(fn)
        return { stop: () => void frameHooks.delete(fn) }
      }
      const timer = deps.every(seconds, fn)
      frameTimers.add(timer)
      return { stop: () => { timer.stop(); frameTimers.delete(timer) } }
    },
    windowFrames: () => frames,
    findWindow(id) {
      if (!frames.has(id))
        return undefined
      return {
        frame: () => frames.get(id),
        isFullScreen: () => {
          const frame = frames.get(id)
          return covers(frame, frame && layout ? areaAt(frame.x + frame.w / 2, frame.y + frame.h / 2) : undefined)
        },
      }
    },
    observe: () => () => {},
    say(line: WindowLine) {
      pending.push(line === 'close' ? 'say-close' : 'say-shake')
      if (mode === 'stand')
        emitFrame([], true)
    },
    log(event, detail) {
      if (event === 'window' && typeof detail?.fall === 'string')
        trackerWhy = detail.fall
      deps.log(event, detail)
    },
  }, { read: 'list', game: false })

  // ---------------------------------------------------------------------------
  // From the snapshots to the calls of the tracker
  // ---------------------------------------------------------------------------

  function clearDrag() {
    dragTimer?.stop()
    dragTimer = undefined
    drag = undefined
  }

  function endDrag(why: string) {
    const current = drag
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
      const current = drag
      if (!current)
        return clearDrag()
      if (current.confirmed && deps.now() - current.lastChange > DRAG_END_SECONDS)
        endDrag('still')
    })
  }

  function beginDrag(id: number, first: Rect) {
    const token = {}
    drag = { id, first, confirmed: false, lastChange: deps.now(), token }
    syncRate()
    watchDrag()
    // One change only is a move by something else: the keyboard or a window manager.
    deps.after(DRAG_CONFIRM_SECONDS, () => {
      if (!drag || drag.token !== token || drag.confirmed)
        return
      const wasHers = ground.kind === 'window' && ground.id === id
      clearDrag()
      syncRate()
      if (wasHers)
        tracker.onWindowEvent('moved')
    })
  }

  function confirmDrag(current: DragWatch, rect: Rect) {
    current.confirmed = true
    if (ground.kind === 'window' && ground.id === current.id) {
      // She follows to where the window is now. The follower starts from that place: it reads this same snapshot
      // at once, so an earlier start would add the next step to this one and double the first speed that it measures.
      port.windowMoved(rect, false)
    }
    // The window that is pressed comes to the front. A window that moves behind the others is an animation.
    if (!(ground.kind === 'window' && ground.id === current.id) && wins[0]?.id !== current.id)
      return
    tracker.onMouse('down')
    tracker.onMouse('dragged')
  }

  /** The window that lost its place: closed or minimized, or hidden together with its application. */
  function windowGone(id: number, before: readonly WindowRect[], after: ReadonlyMap<number, Rect>) {
    const pid = before.find(w => w.id === id)?.pid
    const mates = before.filter(w => w.id !== id && w.pid !== undefined && w.pid === pid)
    // Other windows of the same application that vanished in the same snapshot: the application hid.
    if (mates.length > 0 && mates.every(w => !after.has(w.id)))
      tracker.onAppEvent('hidden')
    else
      tracker.onWindowEvent('destroyed')
  }

  /**
   * Tells that the window under her is gone, at the start of the wait before the fall. A change of desktop goes
   * through the same wait, and is left out: it is reported, or every window of the other applications is gone.
   */
  function noticeGone(id: number | undefined, before: readonly WindowRect[], stillGone: () => boolean) {
    deps.after(LEDGE_NOTICE_SECONDS, () => {
      if (stopped || away || mode !== 'stand' || !stillGone())
        return
      if (spaceChange || deps.now() - spaceChangedAt < SPACE_GONE_SECONDS)
        return
      const pid = before.find(w => w.id === id)?.pid
      const others = before.filter(w => w.id !== id && w.pid !== pid)
      if (others.length > 0 && others.every(w => !frames.has(w.id)))
        return
      emitFrame(['ledge-gone'], true)
    })
  }

  function observe(prev: ReadonlyMap<number, Rect>, prevWins: readonly WindowRect[]) {
    if (mode !== 'stand' || spaceChange)
      return
    // A window that is missing under the board is left to `watchBoard`.
    if (onBoard() && ground.id !== undefined && !frames.has(ground.id)) {
      clearDrag()
      return
    }
    if (ground.kind === 'window' && ground.id !== undefined && !frames.has(ground.id)) {
      const id = ground.id
      if (missingWindow?.id === id)
        return
      clearDrag()
      const pending = { id }
      missingWindow = pending
      noticeGone(id, prevWins, () => missingWindow === pending && !frames.has(id))
      deps.after(MISSING_WINDOW_SECONDS, () => {
        if (missingWindow !== pending)
          return
        missingWindow = undefined
        if (!stopped && !away && !spaceChange && mode === 'stand' && ground.id === id && !frames.has(id))
          windowGone(id, prevWins, frames)
      })
      return
    }
    missingWindow = undefined
    const changed = wins.filter((w) => {
      const before = prev.get(w.id)
      return before !== undefined && !sameRect(before, w)
    })
    const front = wins[0]?.id
    const prevFront = prevWins[0]?.id

    if (drag) {
      const current = drag
      const moved = changed.some(w => w.id === current.id)
      if (moved) {
        current.lastChange = deps.now()
        if (!current.confirmed) {
          // A second change in a row: it is a drag.
          const rect = frames.get(current.id)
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
      if (ground.kind === 'window' && changed.some(w => w.id === ground.id))
        tracker.onWindowEvent('moved')
      return
    }
    if (front !== undefined && front !== prevFront)
      tracker.onAppActivated()
  }

  // ---------------------------------------------------------------------------
  // The API of the body process
  // ---------------------------------------------------------------------------

  function setWorld(info: WorldInfo) {
    stopRecovery()
    const previous = layout
    layout = layoutOf(info)
    away = false
    // She stays on her display. When it is gone, she goes to the main one. While she is held, the pointer
    // says where she is, and her own place is from before the grab.
    if (previous && mode === 'held' && held) {
      useArea(areaAt(held.pointer.x, held.pointer.y))
    }
    else {
      const x = previous ? b.x + (previous.fig.l + previous.fig.r) / 2 : info.windowX + middle()
      const y = previous ? b.y - previous.boxHeight / 2 : info.windowY + info.windowHeight - layout.boxHeight / 2
      useArea(layout.areas.find(area => hasPoint(area, x, y)) ?? layout.primary)
    }
    if (!previous) {
      mode = 'stand'
      b.x = clampX(info.windowX)
      b.y = layout.world.floor
      b.vx = 0
      b.vy = 0
      ground = { kind: 'dock' }
      syncRate()
      emitFrame([], true)
      return
    }
    // The window may have another size. The feet and the middle of the window stay where they are.
    b.x = clampX(b.x + (previous.windowWidth - layout.windowWidth) / 2)
    if (mode === 'stand' && ground.kind === 'dock') {
      b.y = layout.world.floor
      emitFrame([], true)
    }
    else if (mode === 'stand' && ground.kind === 'window' && ground.id !== undefined) {
      const f = frames.get(ground.id)
      if (f)
        port.windowMoved(f, true)
      else if (!onBoard())
        startFall(0, 0, ['left-window'], false, 'window-gone')
      watchBoard(wins)
    }
    else {
      emitFrame([], true)
    }
  }

  /**
   * She is picked up. `x` and `y` are the pointer and `windowX` and `windowY` the stage window. With them, a window
   * under her is looked at at once, and without them it is looked at with the first `drag` call.
   */
  function grab(x?: number, y?: number, windowX?: number, windowY?: number) {
    if (!layout || stopped)
      return
    clearDrag()
    boardWait = undefined
    mode = 'held'
    recentWindowMotion = undefined
    sitting = undefined
    ground = { kind: 'air' }
    stopLoop()
    b.vx = 0
    b.vy = 0
    b.hit = undefined
    pendingSeat = undefined
    if (x !== undefined && y !== undefined)
      useArea(areaAt(x, y))
    held = x !== undefined && y !== undefined && windowX !== undefined && windowY !== undefined
      ? { pointer: { x, y }, window: { x: windowX, y: windowY } }
      : undefined
    tracker.onGround('air')
    tracker.onLift(true)
    syncRate()
    emitFrame([], true)
    updateSeat()
  }

  /** The pointer and the stage window move while she is held. The line of the seat follows them. */
  function heldMoved(x: number, y: number, windowX: number, windowY: number) {
    if (!layout || stopped || mode !== 'held')
      return
    held = { pointer: { x, y }, window: { x: windowX, y: windowY } }
    useArea(areaAt(x, y))
    updateSeat()
  }

  /** `x` and `y` are the pointer at the release. The last `drag` call may be older than it. */
  function release(vx: number, vy: number, windowX?: number, windowY?: number, x?: number, y?: number) {
    const lay = layout
    if (!lay || stopped)
      return
    const pointer = x !== undefined && y !== undefined ? { x, y } : held?.pointer
    // The display of the pointer takes her, and without a pointer the one of the window.
    if (pointer)
      useArea(areaAt(pointer.x, pointer.y))
    else if (windowX !== undefined && windowY !== undefined)
      useAreaOfWindow(windowX, windowY)
    if (windowX !== undefined && windowY !== undefined) {
      b.x = clampX(windowX)
      b.y = windowY + lay.windowHeight
      if (pointer && held)
        held = { pointer, window: { x: windowX, y: windowY } }
    }
    // She sits when the line is solid at the release, for the window that it shows. A line that is not yet solid,
    // or that moved away, means a drop as before: she stands on a top edge that is near, or she falls.
    let seatTgt: SeatTarget | undefined
    if (mode === 'held' && held && !game) {
      const tgt = seatCandidate()
      const final = confirm(pendingSeat, tgt, held.pointer, deps.now())
      if (final?.ready)
        seatTgt = final.target
    }
    clearSeat()
    mode = 'air'
    tracker.onLift(false)
    if (game)
      return standOnDock(['landed'])
    if (seatTgt && sitOn(seatTgt))
      return
    const snapped = snap(platformSegments(), b.x, b.y, Math.hypot(...capSpeed(vx, vy)))
    if (snapped)
      return standOnSegment(snapped, ['landed'])
    startFall(vx, vy, [])
  }

  function home(windowX?: number, windowY?: number) {
    if (!layout || stopped)
      return
    clearDrag()
    clearSeat()
    if (windowX !== undefined && windowY !== undefined)
      useAreaOfWindow(windowX, windowY)
    if (windowX !== undefined)
      b.x = windowX
    tracker.onLift(false)
    standOnDock(['landed'])
  }

  function setGame(on: boolean) {
    game = on
    tracker.setGame(on)
    if (on && layout && mode !== 'held' && !(mode === 'stand' && ground.kind === 'dock')) {
      noteFall('game')
      standOnDock(['left-window'])
    }
  }

  function onSpaceChange() {
    if (stopped)
      return
    // WindowServer moves the old desktop's windows during a full-screen animation
    // before AppKit reports the Space change. Recover the seat if that shift took
    // the character off the display; a seat still on a display keeps its position.
    const origin = recentWindowMotion
    recentWindowMotion = undefined
    missingWindow = undefined
    spaceChangedAt = deps.now()
    clearDrag()
    const outsideDisplay = layout && (b.x < layout.world.left || b.x > layout.world.right)
    if (layout && outsideDisplay && origin && mode === 'stand' && ground.id === origin.id
      && deps.now() - origin.at < MISSING_WINDOW_SECONDS) {
      useAreaOfWindow(origin.x, origin.y - layout.windowHeight)
      b.x = origin.x
      b.y = origin.y
      emitFrame()
    }
    tracker.onSpaceChange()
    const pending = {}
    spaceChange = pending
    deps.after(MISSING_WINDOW_SECONDS, () => {
      if (spaceChange === pending)
        spaceChange = undefined
    })
  }

  function onSnapshot(list: WindowSnapshot) {
    if (stopped)
      return
    const ownId = layout?.ownWindowId
    const nowAway = ownId !== undefined && !list.some(w => w.id === ownId)
    if (nowAway !== away) {
      away = nowAway
      deps.log('desktop', { away })
      onSpaceChange()
    }
    // While the stage is hidden or missing, this list cannot move the character.
    if (away) {
      boardWait = undefined
      return
    }
    listLost = false
    const prev = frames
    const prevWins = wins
    const nextFrames = new Map<number, Rect>()
    const rows: WindowRect[] = []
    for (const w of list) {
      if (w.id === ownId || w.layer !== 0 || w.w < MIN_WINDOW_SIDE || w.h < MIN_WINDOW_SIDE)
        continue
      nextFrames.set(w.id, { x: w.x, y: w.y, w: w.w, h: w.h })
      rows.push({ id: w.id, pid: w.pid, x: w.x, y: w.y, w: w.w, h: w.h, opaque: true })
    }
    frames = nextFrames
    wins = rows
    if (layout) {
      const floor = layout.world.floor
      useArea(layout.displayArea)
      if (mode === 'stand' && ground.kind === 'dock' && layout.world.floor !== floor)
        standOnDock()
      // A full-screen window came or went, and nothing else may move.
      if (seq && seq.full !== layout.fullscreen)
        emitFrame([], true)
    }
    observe(prev, prevWins)
    for (const hook of [...frameHooks])
      hook()
    watchBoard(prevWins)
  }

  /**
   * The window list is not known any more. She forgets the windows and goes to the Dock edge from a window.
   * Until a new snapshot comes, there is no window to stand or to sit on.
   */
  function windowsLost() {
    if (stopped)
      return
    clearDrag()
    const prevWins = wins
    wins = []
    frames = new Map()
    away = false
    if (layout)
      useArea(layout.displayArea)
    if (mode === 'held') {
      updateSeat()
    }
    else if (onBoard()) {
      // A new scanner usually sends a list before the wait is over.
      listLost = true
      watchBoard(prevWins)
    }
    else if (mode === 'stand') {
      noteFall('windows-lost')
      standOnDock(['left-window'])
    }
  }

  function stop() {
    stopped = true
    stopLoop()
    clearDrag()
    clearSeat()
    tracker.onGround('air')
    for (const timer of frameTimers)
      timer.stop()
    frameTimers.clear()
    frameHooks.clear()
  }

  return {
    setWorld,
    grab,
    /** The pointer and the stage window moved while she is held. */
    drag: heldMoved,
    release,
    home,
    setGame,
    onSnapshot,
    onSpaceChange,
    windowsLost,
    stop,
    /** For tests and logs. */
    status() {
      return {
        mode,
        ground: { ...ground },
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        away,
        game,
        dragging: drag !== undefined,
        sitting: sitting ? { ...sitting } : undefined,
        windows: wins.length,
      }
    },
  }
}

export type Character = ReturnType<typeof createCharacter>
