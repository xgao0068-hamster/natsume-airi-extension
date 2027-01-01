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
 * She can also go somewhere by herself (`go`): she crouches, jumps by the same physics as a throw, and comes
 * down on the Dock edge, on a top edge, or in a seat. `hop.ts` finds the jump. Along the edge that she stands
 * on she walks instead, and she can walk to where she jumps from: `walk.ts` has the rules of the step. A walk
 * stops at once when anything changes under her.
 *
 * She can also sit. While she is held, the pointer and the stage window come in (`drag`), and the rules of
 * `window-seat.ts` look for a top edge to sit on, and for the board below the top edge of a window at the top of
 * the screen. The line of the seat is dashed, and it is solid after the pointer has stayed for 0.15 seconds. If she
 * is let go with a solid line, she sits: the seat line of the sit pose is on the top edge (or on the board),
 * and she follows the window, falls, and is covered by the same rules as a body that stands. The sizes of
 * `window-seat.ts` are for a figure of 105 points to the seat. The figure here is as high as the stage says, so
 * the sizes are multiplied by the share of the two.
 *
 * The displays are one desktop (`screens.ts`), and a landing slides on (`slide.ts`). What only changes how
 * it is drawn is on when the world names the refresh rates of the displays: the flight is read between two
 * steps at the rate of the display, the window goes to a new place in a moment (`ease.ts`), and a frame
 * tells the stage how the window under her changed its speed.
 */
import type { Rect, WindowRect } from './geometry'
import type { FallReason, TripReason } from '../shared/messages'
import type { Ease } from './ease'
import type { Leg, Target } from './hop'
import type { BodyState, Impact, Landing, Segment, World } from './physics'
import type { Gait, Walk, WalkEdge, WalkPlan, WalkStep } from './walk'
import type { Screen } from './screens'
import type { Slide } from './slide'
import type { WindowSnapshot } from './window-scanner'
import type { Pending, SeatTarget, SeatWindow } from './window-seat'
import type { CharacterPort, GroundState, MoveResult, Timer, WindowLine, WindowTracker } from './window-tracker'

import { offsetAt, settleSeconds } from './ease'
import { follow, LEFT, MINW, RIGHT } from './ground'
import { HOP, ownWorld, planRoute, solveArc, targetSegments } from './hop'
import { body as figureOf, K, segments, snap, step } from './physics'
import { across } from './screens'
import { createSlide, SLIDE, stateAt } from './slide'
import { atEnd, createWalk, routeWalk, WALK, walkEnd, walkSeconds, walkStep, walkToward } from './walk'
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
/** The rate of the loop is the one of the display, between these two, in Hz. */
const MIN_RATE = 60
const MAX_RATE = 240
/** A change of the speed of the window under her below this, in points per second, moves nothing. */
export const JOLT_MIN = 200
/** A change of the sideways speed of her window above this makes her take half a step back. */
export const STEP_BACK_SPEED = 1800
const STEP_BACK_POINTS = 14
const STEP_BACK_EVERY_SECONDS = 0.6
/** A window that does not move for this long has stopped. */
const WINDOW_STILL_SECONDS = 0.08
/** Samples of a window that are farther apart than this are two moves. */
const WINDOW_GAP_SECONDS = 0.1
/** How long ahead the landing is looked for, in steps. */
const ETA_STEPS = 300
/** A floor that is higher than the last place by more than this is a step up to another display. */
const EDGE_STEP = 24
/** A place of a trip is looked for this far to each side of where it was asked for, in points. */
export const SAME_PLACE = 150
/** She does not come down nearer to the pointer than this, in points from her figure. */
export const POINTER_ROOM = 200
/** Her window came to the front: after this long she says that she is in the way. */
export const IN_THE_WAY_SECONDS = 3
/** A trip is at most this many jumps. */
const MAX_LEGS = 2
/** A window that she aims at may move this little and still be the same place. */
const AIM_EPSILON = 4
/** She sits down where she is when the seat moves her no farther to a side than this. */
const SIT_SHIFT = 40
/** She jumps down from the end of a window to this far past where she stands. */
const DOWN_STEP = 80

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
  /**
   * The refresh rate of each display of `displayBounds`, in Hz. With it the body draws at that rate and moves
   * smoothly (see the top of this file). Without it each change of her place is sent as it is.
   */
  displayRates?: number[]
  /** How far one cycle of her step goes, in points. Without it she does not walk. */
  stride?: number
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
  /** The window under her changed its speed by this, or a slide stopped at an edge. In points per second. */
  jolt?: { vx: number, vy: number }
  /** In the air: the seconds until she lands. */
  eta?: number
  /** She moves by herself. Absent means no. */
  own?: boolean
  /**
   * She walks: the direction, the frame of the step that goes with `x`, the speed in points per second, whether
   * the step is that of the loop, and how she goes.
   */
  walk?: { dir: -1 | 1, phase: number, speed: number, loop: boolean, pace: Gait }
}

/** A place that she goes to by herself. */
export interface TripCommand {
  id: number
  /** The work area of the display of the place. */
  area: { x: number, y: number, width: number, height: number }
  /** The middle of her body at the place, in screen points. */
  x: number
  /** `here`: a walk along the edge that she stands on, and nothing else. */
  on: 'floor' | 'window' | 'here'
  pose: 'stand' | 'sit'
  /** Where the pointer is now. */
  pointer?: { x: number, y: number }
  /** How she walks. Without it she goes as usual. */
  pace?: Exclude<Gait, 'usual'>
  /** She stops once on a long walk to look round. */
  pause?: boolean
  /** What she does after she looked down at the end of a window. Without it she stays there. */
  edge?: 'sit' | 'back' | 'down'
  /** The whole trip goes by jumps, as while a song plays. */
  noWalk?: boolean
}

export type TripReport
  = | { id: number, phase: 'crouch', look: { x: number, y: number }, landing: { x: number, y: number, width: number, height: number } }
    | { id: number, phase: 'walk', look: { x: number, y: number }, landing: { x: number, y: number, width: number, height: number }, ms: number }
    | { id: number, phase: 'pause' | 'edge' }
    | { id: number, phase: 'arrived', sat?: boolean }
    | { id: number, phase: 'failed' | 'interrupted', reason: TripReason, sat?: boolean }

/** Where a trip ends. */
interface Goal {
  target: Target
  seat?: SeatTarget
}

interface Trip {
  command: TripCommand
  /** The jumps that she made. */
  jumps: number
  /** The jump that she is in, and the goal of the whole trip. Absent between two jumps. */
  flight?: { leg: Leg, goal: Goal, last: boolean, aim: Rect | undefined }
  /** It goes no further after the jump that she is in. */
  stopping: boolean
  /** The walk that runs, and its last step. Absent while she stands. */
  stroll?: Stroll
  step?: WalkStep
  /** The window that she walks on, as it was. It is kept while she stops on it. */
  ledge?: { id: number, frame: Rect }
  /** She stopped on the way already. */
  paused?: boolean
}

/** A way along the edge that she stands on. */
type Edge = WalkEdge & { y: number, id?: number }

/** What a walk is for: the way, the edge, and what comes after it. */
interface StrollPlan {
  plan: WalkPlan
  edge: Edge
  then: 'arrive' | 'jump' | 'sit'
}

interface Stroll extends StrollPlan {
  walk: Walk
  /** The cycles that are left for after a stop on the way. */
  later: number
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
  /** What happens to a trip of her own. */
  trip?: (report: TripReport) => void
  /** The window that she is on came to the front a while ago. */
  inTheWay?: () => void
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
  /** Draw smoothly: the world named the refresh rates. */
  smooth: boolean
  rates: number[]
  /** The rate of the display that she is on, in Hz. */
  rate: number
  stride: number | undefined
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

/**
 * What of one character more than one part of her reads or writes. Each character has its own. What only one part
 * uses stays in that part.
 */
interface Her {
  layout: Layout | undefined
  mode: Mode
  ground: GroundState
  /** The distance from the left edge of the window to the left edge of the box, while she stands on it. */
  seat: number
  game: boolean
  fallingToFloor: boolean
  away: boolean
  spaceChange: object | undefined
  spaceChangedAt: number
  /** Set while she waits on the board to see whether the trouble with her window stays. */
  boardWait: { prevWins: readonly WindowRect[] } | undefined
  /** The window list was lost and no new one has come. */
  listLost: boolean
  missingWindow: { id: number } | undefined
  recentWindowMotion: { id: number, x: number, y: number, at: number } | undefined
  stopped: boolean
  /** She sits on the window of `ground`. `below` is true on the board below its top edge. */
  sitting: { below: boolean } | undefined
  // While she is held: where the pointer and the stage window are, and the seat that waits for the pointer to stay.
  held: { pointer: { x: number, y: number }, window: { x: number, y: number } } | undefined
  pendingSeat: Pending | undefined
  // The windows that she may stand on or that may cover her: the normal windows, front first.
  wins: WindowRect[]
  frames: Map<number, Rect>
  acc: number
  /** The slide after a landing that runs. `ground` is the bottom of the box without a hop. */
  slide: { spec: Slide, start: number, x0: number, ground: number, range?: { lo: number, hi: number } } | undefined
  /**
   * In the air, when she is drawn smoothly: the place before the last step, and how far to the place after it
   * she is drawn. `touch` is a landing that the steps reached and that is not drawn yet.
   */
  flight: { fromX: number, fromY: number, share: number, eta?: number, touch?: { landing: Landing, hit: Impact, share: number } } | undefined
  /** The way of the window to her place. */
  ease: Ease | undefined
  /** The next frame takes the window from here. With `seconds` it is the time between two samples of a window. */
  easeFrom: { x: number, y: number, seconds?: number } | undefined
  /** The speed of the window under her, and when it moved last. */
  windowSpeed: { x: number, y: number }
  movedAt: number
  /** The speed that her window had when it was gone. She takes it with her. */
  goneSpeed: { x: number, y: number } | undefined
  drag: DragWatch | undefined
  trip: Trip | undefined
  /** The wait after her window came to the front. */
  frontWait: object | undefined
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
    smooth: info.displayRates !== undefined,
    rates: info.displayRates ?? [],
    rate: MIN_RATE,
    stride: info.stride !== undefined && info.stride > 0 ? info.stride : undefined,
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
  const b: BodyState = { x: 0, y: 0, vx: 0, vy: 0 }
  const her: Her = {
    layout: undefined,
    mode: 'stand',
    ground: { kind: 'dock' },
    seat: 0,
    game: false,
    fallingToFloor: false,
    away: false,
    spaceChange: undefined,
    spaceChangedAt: Number.NEGATIVE_INFINITY,
    boardWait: undefined,
    listLost: false,
    missingWindow: undefined,
    recentWindowMotion: undefined,
    stopped: false,
    sitting: undefined,
    held: undefined,
    pendingSeat: undefined,
    wins: [],
    frames: new Map(),
    acc: 0,
    slide: undefined,
    flight: undefined,
    ease: undefined,
    easeFrom: undefined,
    windowSpeed: { x: 0, y: 0 },
    movedAt: Number.NEGATIVE_INFINITY,
    goneSpeed: undefined,
    drag: undefined,
    trip: undefined,
    frontWait: undefined,
  }
  /** Why she leaves a window, for the next frame. */
  let fellWhy: FallReason | undefined
  /** The reason that the follower logged last, just before it calls `fall`. */
  let trackerWhy: string | undefined
  let shownHint: string | undefined
  let seatTimer = false

  let loop: Timer | undefined
  let loopSeconds = K.dt
  let lastTick = 0
  let jolt: { vx: number, vy: number } | undefined
  let steppedAt = Number.NEGATIVE_INFINITY
  let pending: FrameEvent[] = []
  let seq: { x: number, y: number, kind: string, id: number | undefined, sit: string, full: boolean, walk: string } | undefined
  let dragTimer: Timer | undefined
  const frameHooks = new Set<() => void>()

  // ---------------------------------------------------------------------------
  // The display that she is on
  // ---------------------------------------------------------------------------

  /** The work area that has a point, or else the nearest one. */
  function areaAt(x: number, y: number): Rect {
    const lay = her.layout!
    return lay.areas.reduce((best, area) => distanceTo(area, x, y) < distanceTo(best, x, y) ? area : best)
  }

  /** The frame of a display, and what of it is in use now: a full-screen window takes all of it. */
  function screenOf(lay: Layout, area: Rect) {
    const fullFrame = lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2))
    return { fullFrame, view: viewport({ frame: area, fullFrame }, fullFrame ? her.wins : undefined) }
  }

  /** From now on the Dock edge and the room above are the ones of this display. The walls are the ones of the desktop. */
  function useArea(area: Rect) {
    if (!her.layout)
      return
    const lay = her.layout
    const { fullFrame, view } = screenOf(lay, area)
    lay.displayArea = area
    lay.fullscreen = view.fullscreen
    lay.workArea = view
    const screens: Screen[] = lay.areas.map((other) => {
      const each = screenOf(lay, other)
      return { bounds: each.fullFrame ?? each.view, world: worldOf(each.view, lay) }
    })
    const figure = { bh: lay.boxHeight, foot: lay.foot, middle: middle() }
    lay.world = { ...worldOf(view, lay), at: (x, base) => across(screens, x, base, figure) }
    const rate = fullFrame ? lay.rates[lay.displayBounds.indexOf(fullFrame)] : undefined
    lay.rate = rate !== undefined && Number.isFinite(rate) ? Math.max(MIN_RATE, Math.min(MAX_RATE, rate)) : MIN_RATE
  }

  /** Takes the display that she is over now. */
  function followDisplay() {
    if (her.layout)
      useArea(areaAt(b.x + middle(), b.y - her.layout.boxHeight / 2))
  }

  /** The world where the box is at `x` with its bottom at `base`. */
  function worldAt(x: number, base: number): World {
    return her.layout!.world.at?.(x, base) ?? her.layout!.world
  }

  /** The middle of the drawn body, from the left edge of the box. */
  function middle(): number {
    return her.layout ? (her.layout.fig.l + her.layout.fig.r) / 2 : 0
  }

  /** Takes the display of the middle of her body when the box is at a window place. */
  function useAreaOfWindow(windowX: number, windowY: number) {
    if (her.layout)
      useArea(areaAt(windowX + middle(), windowY + her.layout.windowHeight - her.layout.boxHeight / 2))
  }

  // ---------------------------------------------------------------------------
  // Frames
  // ---------------------------------------------------------------------------

  function standingOn(): StandingOn {
    if (her.mode !== 'stand')
      return { kind: 'air' }
    if (her.ground.kind === 'window' && her.ground.id !== undefined)
      return { kind: 'window', windowId: her.ground.id }
    return her.ground.kind === 'dock' ? { kind: 'dock' } : { kind: 'air' }
  }

  /**
   * Sends the place of the window. A frame without a change and without an event is not sent,
   * except when `force` is set: the main layer waits for an answer to a grab and a release.
   */
  function emitFrame(events: FrameEvent[] = [], force = false) {
    if (!her.layout || her.stopped)
      return
    const all = [...pending, ...events]
    pending = []
    const now = deps.now()
    const air = her.mode === 'air' ? her.flight : undefined
    let x = air ? air.fromX + (b.x - air.fromX) * air.share : b.x
    let y = (air ? air.fromY + (b.y - air.fromY) * air.share : b.y) - her.layout.windowHeight
    if (her.easeFrom) {
      const dx = her.easeFrom.x - x
      const dy = her.easeFrom.y - y
      her.ease = her.layout.smooth && Math.hypot(dx, dy) > 1.5
        ? { dx, dy, start: now, seconds: her.easeFrom.seconds ?? settleSeconds(dx, dy), shape: her.easeFrom.seconds === undefined ? 'settle' : 'linear' }
        : undefined
      her.easeFrom = undefined
    }
    if (her.ease) {
      const offset = offsetAt(her.ease, now)
      x += offset.x
      y += offset.y
      if (offset.done)
        her.ease = undefined
      else
        startLoop()
    }
    const on = standingOn()
    const id = on.kind === 'window' ? on.windowId : undefined
    const impact = b.hit
    b.hit = undefined
    const sit = her.mode === 'stand' ? her.sitting : undefined
    const sitKey = sit ? (sit.below ? 'board' : 'edge') : ''
    const walk = her.mode === 'stand' && her.trip?.stroll && her.trip.step
      ? { dir: her.trip.stroll.walk.dir, phase: her.trip.step.phase, speed: her.trip.step.speed, loop: her.trip.step.loop, pace: her.trip.stroll.walk.gait }
      : undefined
    const walkKey = walk ? `${walk.dir}:${walk.phase}:${walk.loop}` : ''
    const unchanged = seq !== undefined && seq.x === x && seq.y === y && seq.kind === on.kind && seq.id === id && seq.sit === sitKey && seq.full === her.layout.fullscreen && seq.walk === walkKey
    const jolted = jolt
    jolt = undefined
    if (!force && unchanged && all.length === 0 && !impact && !jolted && her.mode !== 'air')
      return
    seq = { x, y, kind: on.kind, id, sit: sitKey, full: her.layout.fullscreen, walk: walkKey }
    const frame: FrameOut = { x, y, standingOn: on, events: [...new Set(all)].slice(0, 8) }
    if (her.layout.fullscreen)
      frame.fullscreen = true
    if (her.trip)
      frame.own = true
    if (walk)
      frame.walk = walk
    if (fellWhy) {
      frame.fell = fellWhy
      fellWhy = undefined
    }
    if (sit)
      frame.sitting = { below: sit.below }
    if (impact)
      frame.impact = impact
    if (her.mode === 'air') {
      frame.vx = air?.touch ? air.touch.hit.vx : b.vx
      frame.vy = air?.touch ? air.touch.hit.vy : b.vy
      if (air?.eta !== undefined)
        frame.eta = air.eta
    }
    if (jolted)
      frame.jolt = jolted
    deps.emit(frame)
  }

  function syncRate() {
    let hz = SCAN_IDLE_HZ
    if (her.mode !== 'stand' || her.drag)
      hz = SCAN_ACTIVE_HZ
    else if (her.ground.kind === 'window')
      hz = SCAN_ON_WINDOW_HZ
    deps.scanRate(hz)
  }

  // ---------------------------------------------------------------------------
  // Why she left a window
  // ---------------------------------------------------------------------------

  /** Keeps the reason when she is on a window now. A reason is a code of `FALL_REASONS`, maybe with a detail after `:`. */
  function noteFall(why: string | undefined) {
    if (her.mode !== 'stand' || her.ground.kind !== 'window')
      return
    const head = why?.split(':')[0]
    fellWhy = FALL_REASONS.find(reason => reason === head) ?? 'unknown'
  }

  // ---------------------------------------------------------------------------
  // The ground
  // ---------------------------------------------------------------------------

  function platformSegments(): Segment[] {
    return !her.layout || her.layout.fullscreen ? [] : topEdges()
  }

  /** The top edges that she can stand on, whatever her own display shows. */
  function topEdges(): Segment[] {
    if (!her.layout)
      return []
    const platforms = her.wins.map(w => ({ ...w, stand: w.w >= MINW, top: areaAt(w.x + w.w / 2, w.y + 1).y }))
    return segments(platforms, {
      k: 1,
      bh: her.layout.boxHeight,
      foot: her.layout.foot,
      fig: her.layout.fig,
      left: LEFT,
      right: RIGHT,
    }).filter(s => s.y <= worldAt((s.lo + s.hi) / 2, s.y).floor)
  }

  /** The place inside the outer edges of the desktop at the height that she is at. */
  function clampX(x: number): number {
    if (!her.layout)
      return x
    const world = worldAt(x, her.layout.world.floor)
    return Math.max(world.left, Math.min(world.right, x))
  }

  /** The gap between the lowest point of the drawn body and the bottom of the window: the soles of the pose that she has. */
  function bodyFoot(): number {
    return her.layout && her.sitting && her.layout.sit ? her.layout.sit.legFoot : (her.layout?.foot ?? 0)
  }

  function figureRect(): Rect {
    if (!her.layout)
      return { x: b.x, y: b.y, w: 0, h: 0 }
    return figureOf(b.x, b.y, { k: 1, bh: her.layout.boxHeight, foot: bodyFoot(), fig: her.layout.fig })
  }

  /** Ends a slide where it is, on the ground. */
  function stopSlide() {
    if (her.slide)
      b.y = her.slide.ground
    her.slide = undefined
  }

  /** Stops the loop of the flight, of the slide after a landing, and of the way of the window. */
  function stopLoop() {
    loop?.stop()
    loop = undefined
    her.acc = 0
    her.flight = undefined
    stopSlide()
  }

  /** Something else moves her now, so the slide ends where it is. */
  function interruptSlide() {
    if (her.slide)
      stopLoop()
  }

  /** Runs `tick` at the rate of the display, or at the step of the physics when she is not drawn smoothly. */
  function startLoop() {
    if (her.stopped)
      return
    // A walk goes at the rate that the stage draws while she moves, so that the window and the step go together.
    const seconds = her.layout?.smooth && !her.trip?.stroll ? 1 / her.layout.rate : K.dt
    if (loop && seconds === loopSeconds)
      return
    if (loop)
      loop.stop()
    else {
      her.acc = 0
      lastTick = deps.now()
    }
    loopSeconds = seconds
    loop = deps.every(seconds, tick)
  }

  function standOnDock(events: FrameEvent[] = []) {
    if (!her.layout)
      return
    stopLoop()
    her.mode = 'stand'
    her.sitting = undefined
    her.boardWait = undefined
    b.vx = 0
    b.vy = 0
    b.x = clampX(b.x)
    b.y = her.layout.world.floor
    followDisplay()
    b.y = her.layout.world.floor
    her.ground = { kind: 'dock' }
    tracker.onGround('dock')
    syncRate()
    emitFrame(events, true)
  }

  function standOnSegment(segment: Segment, events: FrameEvent[] = []) {
    if (!her.layout)
      return
    const f = segment.id !== undefined ? her.frames.get(segment.id) : undefined
    if (!f || segment.id === undefined)
      return standOnDock(events)
    useArea(areaAt(Math.max(segment.lo, Math.min(segment.hi, b.x)) + middle(), f.y + 1))
    stopLoop()
    her.mode = 'stand'
    her.sitting = undefined
    b.vx = 0
    b.vy = 0
    b.x = Math.max(segment.lo, Math.min(segment.hi, b.x))
    b.y = segment.y
    her.seat = b.x - f.x
    her.ground = { kind: 'window', id: segment.id, f: { ...f }, seatedByDrag: false }
    tracker.onGround('window', segment.id)
    syncRate()
    emitFrame(events, true)
  }

  /** She lands. `lead` is the time since the landing, in seconds, and the slide is that far already. */
  function land(landing: Landing, lead: number) {
    if (her.trip?.flight)
      return landTrip(landing, lead)
    landOn(landing, lead)
  }

  function landOn(landing: Landing, lead: number) {
    const hit = b.hit
    const before = seq
    her.flight = undefined
    followDisplay()
    // A display whose floor is higher than the one that she came from takes her up in a moment, not at once.
    if (her.layout?.smooth && before && before.y - (landing.y - her.layout.windowHeight) > EDGE_STEP)
      her.easeFrom = { x: b.x, y: before.y }
    if (landing.floor === true || landing.id === undefined)
      standOnDock(['landed'])
    else
      standOnSegment(landing, ['landed'])
    if (her.mode === 'stand' && hit?.kind === 'land')
      startSlide(hit.vx, hit.vy, lead, landing.floor === true ? undefined : landing)
  }

  function startSlide(vx: number, vy: number, lead: number, segment: Segment | undefined) {
    const spec = createSlide(vx, vy, K.g)
    if (!spec)
      return
    const range = her.ground.kind === 'window' && segment ? { lo: segment.lo, hi: segment.hi } : undefined
    her.slide = { spec, start: deps.now() - lead, x0: b.x, ground: b.y, range }
    startLoop()
  }

  /** The slide after a landing. She stands already, and the window follows her. */
  function slideTick() {
    const current = her.slide!
    const state = stateAt(current.spec, deps.now() - current.start)
    const { dir } = current.spec
    let x = current.x0 + dir * state.distance
    let stopHere = false
    if (her.ground.kind === 'window') {
      const range = current.range
      if (range && (x < range.lo || x > range.hi)) {
        if (state.speed > SLIDE.leaveSpeed) {
          // Fast: she slides off the edge and falls.
          b.x = x
          b.y = current.ground - state.height
          return startFall(dir * state.speed, 0, ['left-window'], false, 'slid-off')
        }
        x = Math.max(range.lo, Math.min(range.hi, x))
        stopHere = true
      }
    }
    else {
      // The sides are the ones from where she is now, so a slide does not get past a step between two displays.
      const world = worldAt(b.x, current.ground)
      if (x < world.left || x > world.right) {
        x = Math.max(world.left, Math.min(world.right, x))
        stopHere = true
      }
      const floor = worldAt(x, current.ground).floor
      // The floor of the next display is lower: she goes off the step. Higher: she is taken up to it.
      if (floor > current.ground + 1) {
        b.x = x
        b.y = current.ground - state.height
        return startFall(dir * state.speed, 0, [])
      }
      if (floor < current.ground - 1) {
        if (seq)
          her.easeFrom = { x, y: seq.y }
        current.ground = floor
      }
    }
    if (stopHere && current.spec.speed > 0) {
      // She stops at the edge: a wobble, and the hops that are left go on in place.
      if (her.layout?.smooth && state.speed >= K.wallMin / 2)
        jolt = { vx: -dir * state.speed, vy: 0 }
      current.spec = { ...current.spec, speed: 0 }
      current.x0 = x
    }
    b.x = x
    b.y = current.ground - state.height
    if (state.done) {
      b.y = current.ground
      her.slide = undefined
    }
    // Her place on the window goes with her. It is measured from the frame that she was last placed on.
    if (her.ground.kind === 'window' && her.ground.f)
      her.seat = b.x - her.ground.f.x
    else
      followDisplay()
    emitFrame()
  }

  /** The seconds until she lands, from the steps ahead. */
  function timeToLand(world: World, segs: Segment[] | undefined): number | undefined {
    const ahead: BodyState = { x: b.x, y: b.y, vx: b.vx, vy: b.vy }
    for (let count = 1; count <= ETA_STEPS; count++) {
      if (step(ahead, K.dt, world, segs))
        return Math.max(0, count * K.dt - her.acc)
    }
    return undefined
  }

  /** The steps of the flight that are due, and the frame for now. */
  function flyTick(elapsed: number) {
    const lay = her.layout!
    const touch = her.flight?.touch
    if (her.flight && touch) {
      her.acc += elapsed
      if (her.acc < touch.share * K.dt) {
        her.flight.share = her.acc / K.dt / touch.share
        return emitFrame()
      }
      b.hit = touch.hit
      return land(touch.landing, her.acc - touch.share * K.dt)
    }
    her.acc += Math.min(elapsed, 0.25)
    // In a jump of her own she comes down where she aimed, and passes the other edges.
    checkAim()
    const aimed = her.trip?.flight
    const world = aimed ? ownWorld(lay.world) : lay.world
    const segs = aimed ? targetSegments(aimed.leg.to) : her.fallingToFloor ? undefined : platformSegments()
    let from: { x: number, y: number } | undefined
    while (her.acc >= K.dt) {
      her.acc -= K.dt
      from = { x: b.x, y: b.y }
      const landing = step(b, K.dt, world, segs)
      if (!landing)
        continue
      const hit = b.hit
      if (!lay.smooth || !hit || hit.kind !== 'land' || !(hit.vy > 0))
        return land(landing, 0)
      // How much of the step she needed to reach the edge.
      const share = Math.max(0, Math.min(1, (b.y - from.y) / (hit.vy * K.dt)))
      if (her.acc >= share * K.dt)
        return land(landing, her.acc - share * K.dt)
      b.hit = undefined
      her.flight = { fromX: from.x, fromY: from.y, share: her.acc / K.dt / share, touch: { landing, hit, share } }
      return emitFrame()
    }
    followDisplay()
    startLoop()
    if (lay.smooth) {
      if (from)
        her.flight = { fromX: from.x, fromY: from.y, share: 0, eta: timeToLand(world, segs) }
      if (her.flight)
        her.flight.share = her.acc / K.dt
    }
    emitFrame()
  }

  function tick() {
    const t = deps.now()
    const elapsed = Math.max(0, t - lastTick)
    lastTick = t
    if (her.layout && her.mode === 'air')
      return flyTick(elapsed)
    if (her.layout && her.mode === 'stand' && her.trip?.stroll)
      walkTick(elapsed)
    else if (her.layout && her.mode === 'stand' && her.slide)
      slideTick()
    else if (her.layout && her.mode === 'stand' && her.ease)
      emitFrame()
    if (her.mode !== 'air' && !(her.mode === 'stand' && (her.trip?.stroll || her.slide || her.ease)))
      stopLoop()
  }

  function startFall(vx: number, vy: number, events: FrameEvent[], toFloor = false, why?: string) {
    if (!her.layout)
      return
    // Whatever takes her off the ground now, she did not mean it.
    endTrip('interrupted', 'fell')
    noteFall(why)
    her.boardWait = undefined
    if (her.game)
      return standOnDock(events)
    const [cx, cy] = capSpeed(vx, vy)
    // In a hop she falls from where she is.
    const hopping = her.slide !== undefined && b.y < her.slide.ground - 1
    her.slide = undefined
    stopLoop()
    // She leaves a top edge. The landing sweep takes an edge that she is on or above, so she starts one point
    // below it, or she would land on the same edge in the first step.
    if (her.mode === 'stand' && her.ground.kind === 'window' && !hopping)
      b.y += 1
    her.mode = 'air'
    her.recentWindowMotion = undefined
    her.fallingToFloor = toFloor
    her.sitting = undefined
    her.ground = { kind: 'air' }
    b.vx = cx
    b.vy = cy
    tracker.onGround('air')
    syncRate()
    startLoop()
    // Drawn smoothly, she is between the place of the last step and the next one from the first frame on.
    if (her.layout.smooth)
      her.acc = K.dt
    emitFrame(events, true)
  }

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
    // The head must stay in the work area, as when she stands. The board goes no higher than her window can, so
    // on the board the head is always in it.
    if (!seated.below && edge - sit.height < lay.workArea.y - 1) {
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
    const middle = her.held.window.x + sit.center
    // Her head goes highest when the window is at the top of the display. A window that is at the top of the work
    // area or higher may be held there by the system, under the menu bar, so then the reach is where her head is.
    const display = lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2)) ?? area
    const highestHead = display.y + lay.figureTop
    const head = her.held.window.y + lay.figureTop
    return seatTarget(
      candidates,
      area,
      sit.k,
      middle,
      head,
      her.held.window.y + lay.figureBottom,
      undefined,
      undefined,
      {
        reach: {
          head: her.held.window.y <= lay.displayArea.y + 1 ? Math.max(head, highestHead) : highestHead,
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

  // ---------------------------------------------------------------------------
  // Going somewhere by herself
  // ---------------------------------------------------------------------------

  /** Ends the trip that runs, when one does, and tells how. */
  function endTrip(phase: 'failed' | 'interrupted', reason: TripReason, sat = false) {
    const current = her.trip
    if (!current)
      return
    her.trip = undefined
    // A walk stops where she is, at once.
    if (current.stroll)
      emitFrame([], true)
    deps.trip?.({ id: current.command.id, phase, reason, ...(sat ? { sat } : {}) })
  }

  function arrive(sat = false) {
    const current = her.trip
    if (!current)
      return
    her.trip = undefined
    deps.trip?.({ id: current.command.id, phase: 'arrived', ...(sat ? { sat } : {}) })
  }

  /** The figure in screen points when the box is at `x` with its bottom at `y`. */
  function figureAt(lay: Layout, x: number, y: number, sits: boolean): Rect {
    const foot = sits && lay.sit ? lay.sit.legFoot : lay.foot
    return figureOf(x, y, { k: 1, bh: lay.boxHeight, foot, fig: lay.fig })
  }

  function nearPointer(lay: Layout, command: TripCommand, target: Target, sits: boolean): boolean {
    const pointer = command.pointer
    return pointer !== undefined && distanceTo(figureAt(lay, target.x, target.y, sits), pointer.x, pointer.y) < POINTER_ROOM
  }

  /** The range of the box on a top edge, with the margin from its ends. */
  function inside(segment: { lo: number, hi: number }, x: number): number {
    const margin = Math.min(HOP.margin, (segment.hi - segment.lo) / 2)
    return Math.max(segment.lo + margin, Math.min(segment.hi - margin, x))
  }

  /** The work area of the display that a trip goes to. */
  function tripArea(lay: Layout, command: TripCommand): Rect | undefined {
    const x = command.area.x + command.area.width / 2
    const y = command.area.y + command.area.height / 2
    return lay.areas.find(area => hasPoint(area, x, y))
  }

  /** The top edges of a display. The window in front is left out: it is the one that is in use. */
  function restEdges(lay: Layout, area: Rect): Array<Segment & { id: number }> {
    const front = her.wins[0]?.id
    return topEdges().filter((s): s is Segment & { id: number } => {
      const f = s.id === undefined ? undefined : her.frames.get(s.id)
      return f !== undefined && s.id !== front && areaAt(f.x + f.w / 2, f.y + 1) === area
    })
  }

  /** The seats of the windows of a display, but for the one in front, near the place that was asked for. */
  function seats(lay: Layout, area: Rect, x: number): SeatTarget[] {
    const sit = lay.sit
    if (!sit)
      return []
    const { fullFrame, view } = screenOf(lay, area)
    const candidates: SeatWindow[] = her.wins.map(w => ({ ...w, stand: w.w >= MINW }))
    const half = SEAT.boardWidth * sit.k / 2 + 8 * sit.k
    const reach = { head: (fullFrame ?? area).y + lay.figureTop, seat: view.y + lay.windowHeight - sit.drop }
    const out: SeatTarget[] = []
    for (const w of candidates.slice(1)) {
      const center = Math.max(w.x + half, Math.min(w.x + w.w - half, x))
      const found = seatTarget(candidates, view, sit.k, center, undefined, 0, w.id, undefined, { reach })
      if (found && Math.abs(found.x - x) <= SAME_PLACE)
        out.push(found)
    }
    return out
  }

  /** The place of a trip as the box, or why there is none. */
  function goalOf(command: TripCommand): Goal | TripReason {
    const lay = her.layout!
    const area = tripArea(lay, command)
    if (!area)
      return 'no-screen'
    const { view } = screenOf(lay, area)
    if (view.fullscreen)
      return 'fullscreen'
    const x = command.x - middle()
    if (command.on === 'here') {
      const edge = currentEdge()
      if (!edge)
        return 'no-place'
      const at = Math.max(edge.lo, Math.min(edge.hi, x))
      return { target: { x: at, y: edge.y, lo: edge.lo, hi: edge.hi, ...(edge.id === undefined ? { floor: true } : { id: edge.id }) } }
    }
    const sits = command.pose === 'sit'
    let found: Goal[] = []
    if (command.on === 'floor') {
      // She does not sit on the Dock edge.
      if (sits)
        return 'no-place'
      const world = worldOf(view, lay)
      const at = Math.max(world.left, Math.min(world.right, x))
      found = [{ target: { x: at, y: world.floor, lo: world.left, hi: world.right, floor: true } }]
    }
    else if (sits) {
      const sit = lay.sit
      if (sit) {
        found = seats(lay, area, command.x).map(seat => ({
          seat,
          target: { x: seat.x - sit.center, y: seat.y + sit.drop, lo: seat.lo - sit.center, hi: seat.hi - sit.center, id: seat.id, still: true },
        }))
      }
    }
    else {
      found = restEdges(lay, area).map(s => ({ target: { x: inside(s, x), y: s.y, lo: s.lo, hi: s.hi, id: s.id } }))
    }
    // The nearest to the place that was asked for, and the front one of two that are as near.
    found = found.filter(goal => Math.abs(goal.target.x - x) <= SAME_PLACE)
      .sort((a, b) => Math.abs(a.target.x - x) - Math.abs(b.target.x - x))
    if (found.length === 0) {
      const front = her.wins[0]
      const inFront = command.on === 'window' && front !== undefined && areaAt(front.x + front.w / 2, front.y + 1) === area
        && command.x >= front.x && command.x <= front.x + front.w
      return inFront ? 'front-window' : 'no-place'
    }
    return found.find(goal => !nearPointer(lay, command, goal.target, sits)) ?? 'near-pointer'
  }

  function atGoal(goal: Goal): boolean {
    if (Math.abs(b.x - goal.target.x) >= 10 || Math.abs(b.y - goal.target.y) >= 10)
      return false
    if ((her.sitting !== undefined) !== (goal.seat !== undefined))
      return false
    return goal.target.floor ? her.ground.kind === 'dock' : her.ground.kind === 'window' && her.ground.id === goal.target.id
  }

  /** The goal of a trip from where she is, or why she does not go. */
  function aim(command: TripCommand): Goal | TripReason {
    if (!her.layout)
      return 'no-world'
    if (her.game)
      return 'game'
    if (her.mode !== 'stand' || her.away || her.drag)
      return 'busy'
    const goal = goalOf(command)
    if (typeof goal === 'string')
      return goal
    return atGoal(goal) ? 'already-there' : goal
  }

  /** The jumps from where she is to the goal of a trip, or why there are none. `made` jumps are behind her. */
  function routeOf(command: TripCommand, made = 0): { goal: Goal, legs: Leg[] } | TripReason {
    const goal = aim(command)
    if (typeof goal === 'string')
      return goal
    const lay = her.layout!
    const from = { x: b.x, y: b.y }
    const { target } = goal
    const sameEdge = her.sitting === undefined && goal.seat === undefined && Math.abs(from.y - target.y) < 1
      && (target.floor ? her.ground.kind === 'dock' : her.ground.kind === 'window' && her.ground.id === target.id)

    // Where she may come down on the way: the Dock edge and the other top edges, below the goal or above.
    const area = tripArea(lay, command)!
    const world = worldOf(screenOf(lay, area).view, lay)
    const edges = [
      { lo: world.left, hi: world.right, y: world.floor, floor: true, id: undefined as number | undefined },
      ...restEdges(lay, area).map(s => ({ lo: s.lo, hi: s.hi, y: s.y, floor: false, id: s.id as number | undefined })),
    ]
    const rests: Target[] = []
    for (const edge of edges) {
      for (const aim of new Set([(from.x + target.x) / 2, target.x, from.x].map(x => inside(edge, x)))) {
        const rest: Target = { x: aim, y: edge.y, lo: edge.lo, hi: edge.hi, ...(edge.floor ? { floor: true } : { id: edge.id }) }
        if (!nearPointer(lay, command, rest, false))
          rests.push(rest)
      }
    }
    const legs = planRoute({ from, goal: target, rests, world: ownWorld(lay.world), sameEdge, jumps: made === 0 ? 2 : 1 })
    return legs ? { goal, legs } : 'no-path'
  }

  // ---------------------------------------------------------------------------
  // Walking
  // ---------------------------------------------------------------------------

  /** The Dock edge that she is on. A display beside hers with the floor at the same height is part of it. */
  function floorEdge(lay: Layout): Edge {
    const worldOfArea = (area: Rect) => worldOf(screenOf(lay, area).view, lay)
    const here = areaAt(b.x + middle(), b.y - lay.boxHeight / 2)
    const own = worldOfArea(here)
    const level = (area: Rect) => !screenOf(lay, area).view.fullscreen && Math.abs(worldOfArea(area).floor - own.floor) <= 1
    let left = here
    let right = here
    for (;;) {
      const next = lay.areas.find(area => Math.abs(area.x + area.w - left.x) <= 1 && level(area))
      if (!next)
        break
      left = next
    }
    for (;;) {
      const next = lay.areas.find(area => Math.abs(right.x + right.w - area.x) <= 1 && level(area))
      if (!next)
        break
      right = next
    }
    return { lo: worldOfArea(left).left, hi: worldOfArea(right).right, y: own.floor, window: false }
  }

  /** The edge that she can walk along now: the Dock edge, or the part of the top edge under her that no window hides. */
  function currentEdge(): Edge | undefined {
    if (!her.layout || her.mode !== 'stand' || her.sitting || her.layout.fullscreen)
      return undefined
    if (her.ground.kind === 'dock')
      return floorEdge(her.layout)
    if (her.ground.kind !== 'window' || her.ground.id === undefined)
      return undefined
    const found = platformSegments().find(s => s.id === her.ground.id && b.x >= s.lo - 1 && b.x <= s.hi + 1)
    if (!found)
      return undefined
    // A window may hang off the desktop. She does not walk off with it.
    const world = worldAt(b.x, found.y)
    return { lo: Math.max(found.lo, world.left), hi: Math.min(found.hi, world.right), y: found.y, window: true, id: her.ground.id }
  }

  /** The walk that begins the way to a goal, or `undefined` when she does not walk for it. */
  function strollOf(command: TripCommand, goal: Goal): StrollPlan | undefined {
    const lay = her.layout!
    const edge = currentEdge()
    const stride = lay.stride
    if (!edge || !stride)
      return undefined
    const { target, seat: seatGoal } = goal
    if (command.on === 'here') {
      const way = Math.max(-WALK.far, Math.min(WALK.far, target.x - b.x))
      const plan = walkToward(b.x, b.x + way, edge, stride)
      return plan && { plan, edge, then: 'arrive' }
    }
    const sameEdge = seatGoal
      ? !seatGoal.below && edge.id === seatGoal.id
      : target.floor ? !edge.window && Math.abs(edge.y - target.y) < 1 : edge.id === target.id
    const world = ownWorld(lay.world)
    const found = routeWalk({
      from: { x: b.x, y: edge.y },
      // A seat on her own edge is walked to, and she sits down there.
      goal: seatGoal && sameEdge ? { x: seatGoal.x - middle(), y: edge.y } : target,
      edge,
      sameEdge,
      stride,
      jumps: x => solveArc({ x, y: edge.y }, target, world) !== undefined,
    })
    if (!found || nearPointer(lay, command, { x: found.to, y: edge.y, lo: edge.lo, hi: edge.hi }, false))
      return undefined
    return { plan: found, edge, then: found.jump ? 'jump' : seatGoal ? 'sit' : 'arrive' }
  }

  function beginStroll(current: Trip, next: StrollPlan) {
    const lay = her.layout!
    interruptSlide()
    stopLoop()
    her.ease = undefined
    her.easeFrom = undefined
    her.frontWait = undefined
    const { cycles, dir, to } = next.plan
    // A stop on the way to look round makes two walks of one.
    const now = current.command.pause && !current.paused && cycles >= 4 ? Math.floor(cycles / 2) : cycles
    const gait = current.command.pace ?? 'usual'
    const walk = createWalk(b.x, dir, now, lay.stride!, gait)
    b.x = walk.x0
    current.stroll = { ...next, walk, later: cycles - now }
    current.step = { x: walk.x0, phase: 0, loop: false, speed: 0, done: false }
    const under = next.edge.id === undefined ? undefined : her.frames.get(next.edge.id)
    current.ledge = next.edge.id !== undefined && under ? { id: next.edge.id, frame: { ...under } } : undefined
    if (her.ground.kind === 'window' && her.ground.f)
      her.seat = b.x - her.ground.f.x
    const rect = figureAt(lay, to, next.edge.y, false)
    deps.trip?.({
      id: current.command.id,
      phase: 'walk',
      look: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 },
      landing: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
      ms: Math.round((walkSeconds(cycles, gait) + (cycles > now ? WALK.pause : 0)) * 1000),
    })
    // The answer to the report may have ended the trip.
    if (her.trip !== current)
      return
    startLoop()
    emitFrame([], true)
  }

  function walkTick(elapsed: number) {
    const current = her.trip!
    const stroll = current.stroll!
    const walked = walkStep(stroll.walk, Math.min(0.1, elapsed))
    current.step = walked
    b.x = walked.x
    if (her.ground.kind === 'window' && her.ground.f)
      her.seat = b.x - her.ground.f.x
    else
      followDisplay()
    emitFrame()
    if (walked.done)
      walkDone(current, stroll)
  }

  /** She stands where a walk ended. */
  function walkDone(current: Trip, stroll: Stroll) {
    current.stroll = undefined
    emitFrame([], true)
    // Whatever runs after a wait is for this trip, and for no walk that began since.
    const later = (seconds: number, fn: () => void) => deps.after(seconds, () => {
      if (her.trip === current && !current.stroll && !current.flight)
        fn()
    })
    if (stroll.later > 0) {
      current.paused = true
      deps.trip?.({ id: current.command.id, phase: 'pause' })
      return later(WALK.pause, () => {
        const edge = currentEdge()
        if (!edge)
          return endTrip('interrupted', her.layout?.fullscreen ? 'fullscreen' : 'window-gone')
        const plan = walkToward(b.x, b.x + stroll.walk.dir * stroll.later * stroll.walk.stride, edge, stroll.walk.stride)
        if (!plan)
          return finishStroll(current, stroll.then)
        beginStroll(current, { plan, edge, then: stroll.then })
      })
    }
    if (atEnd({ dir: stroll.walk.dir, to: b.x }, stroll.edge, stroll.walk.stride)) {
      deps.trip?.({ id: current.command.id, phase: 'edge' })
      return later(WALK.peek, () => afterPeek(current, stroll))
    }
    finishStroll(current, stroll.then)
  }

  /** She looked down at the end of a window: she sits there, goes back, jumps down, or stays. */
  function afterPeek(current: Trip, stroll: Stroll) {
    // The way goes on: to a jump, or into a seat.
    if (stroll.then !== 'arrive')
      return finishStroll(current, stroll.then)
    const { dir, stride } = stroll.walk
    switch (current.command.edge) {
      case 'sit':
        return finishStroll(current, 'sit')
      case 'back': {
        const edge = currentEdge()
        const plan = edge && walkToward(b.x, b.x - dir * WALK.back * stride, edge, stride)
        if (!edge || !plan)
          break
        current.command = { ...current.command, edge: undefined, pause: false }
        return beginStroll(current, { plan, edge, then: 'arrive' })
      }
      case 'down': {
        const lay = her.layout!
        const area = areaAt(b.x + middle(), b.y - lay.boxHeight / 2)
        const command: TripCommand = {
          ...current.command,
          area: { x: area.x, y: area.y, width: area.w, height: area.h },
          x: b.x + middle() + dir * DOWN_STEP,
          on: 'floor',
          pose: 'stand',
          edge: undefined,
          pause: false,
        }
        const route = routeOf(command, current.jumps)
        if (typeof route === 'string')
          break
        current.command = command
        current.ledge = undefined
        return prepareLeg(route.legs)
      }
    }
    arrive()
  }

  /** What comes after a walk: she is there, she sits down, or she jumps on. */
  function finishStroll(current: Trip, then: StrollPlan['then']) {
    if (then === 'sit') {
      const found = seatHere()
      if (found) {
        current.ledge = undefined
        sitOn(found)
        if (her.trip === current)
          arrive(true)
        return
      }
      // A seat that was asked for and is not here is jumped into.
      if (current.command.pose !== 'sit')
        return arrive()
    }
    if (then === 'arrive')
      return arrive()
    const route = routeOf(current.command, current.jumps)
    if (route === 'already-there')
      return arrive()
    if (typeof route === 'string')
      return endTrip('interrupted', route)
    current.ledge = undefined
    prepareLeg(route.legs)
  }

  /** The seat that she can sit down into where she stands on a window, or `undefined`. */
  function seatHere(): SeatTarget | undefined {
    const lay = her.layout
    const sit = lay?.sit
    if (!lay || !sit || her.mode !== 'stand' || her.sitting || her.ground.kind !== 'window' || her.ground.id === undefined)
      return undefined
    const f = her.frames.get(her.ground.id)
    if (!f)
      return undefined
    const { fullFrame, view } = screenOf(lay, areaAt(b.x + middle(), f.y + 1))
    const candidates: SeatWindow[] = her.wins.map(w => ({ ...w, stand: w.w >= MINW }))
    const half = SEAT.boardWidth * sit.k / 2 + 8 * sit.k
    const reach = { head: (fullFrame ?? view).y + lay.figureTop, seat: view.y + lay.windowHeight - sit.drop }
    const here = b.x + sit.center
    const center = Math.max(f.x + half, Math.min(f.x + f.w - half, here))
    const found = seatTarget(candidates, view, sit.k, center, undefined, 0, her.ground.id, undefined, { reach })
    return found && Math.abs(found.x - here) <= SIT_SHIFT ? found : undefined
  }

  /** A walk, or the wait in it, ends when what she stands on changes. It runs with each new window list. */
  function watchStroll(floor: number) {
    const current = her.trip
    if (!current || current.flight || !her.layout || (!current.stroll && !current.ledge))
      return
    if (her.layout.fullscreen)
      return endTrip('interrupted', 'fullscreen')
    const ledge = current.ledge
    if (!ledge) {
      if (her.layout.world.floor !== floor)
        endTrip('interrupted', 'world-changed')
      return
    }
    const f = her.frames.get(ledge.id)
    if (!f)
      return endTrip('interrupted', 'window-gone')
    if (!sameRect(f, ledge.frame))
      return endTrip('interrupted', 'window-moved')
    const stroll = current.stroll
    if (!stroll)
      return
    // A window that came in front may hide the rest of the way.
    const edge = platformSegments().find(s => s.id === ledge.id && b.x >= s.lo - 1 && b.x <= s.hi + 1)
    const to = walkEnd(stroll.walk)
    if (!edge || to < edge.lo - 1 || to > edge.hi + 1)
      endTrip('interrupted', 'window-moved')
  }

  /** She looks to where she will land and crouches, and leaves the ground after a moment. */
  function prepareLeg(legs: Leg[]) {
    const current = her.trip!
    const lay = her.layout!
    const leg = legs[0]!
    const rect = figureAt(lay, leg.to.x, leg.to.y, false)
    deps.trip?.({
      id: current.command.id,
      phase: 'crouch',
      look: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 },
      landing: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
    })
    deps.after(HOP.crouch, () => {
      if (her.trip === current && !current.flight)
        launch()
    })
  }

  /** She leaves the ground. The way is looked for again: a window may have moved while she crouched. */
  function launch() {
    const current = her.trip!
    const made = current.jumps
    const route = routeOf(current.command, made)
    if (typeof route === 'string')
      return endTrip(made === 0 ? 'failed' : 'interrupted', route)
    if (made + route.legs.length > MAX_LEGS)
      return endTrip(made === 0 ? 'failed' : 'interrupted', 'no-path')
    const leg = route.legs[0]!
    const aim = leg.to.id === undefined ? undefined : her.frames.get(leg.to.id)
    interruptSlide()
    stopLoop()
    her.ease = undefined
    current.jumps += 1
    current.flight = { leg, goal: route.goal, last: route.legs.length === 1, aim: aim && { ...aim } }
    // Not `startFall`: she did not fall, so no reason is kept and nothing is told of a window that she left.
    her.mode = 'air'
    her.boardWait = undefined
    her.frontWait = undefined
    her.recentWindowMotion = undefined
    her.missingWindow = undefined
    her.fallingToFloor = false
    her.sitting = undefined
    her.ground = { kind: 'air' }
    b.vx = leg.arc.vx
    b.vy = leg.arc.vy
    b.hit = undefined
    tracker.onGround('air')
    syncRate()
    startLoop()
    if (her.layout!.smooth)
      her.acc = K.dt
    emitFrame([], true)
  }

  /** The window that she aims at is gone or has moved: from here on she falls as she would. */
  function checkAim() {
    const flying = her.trip?.flight
    if (!flying || flying.leg.to.id === undefined)
      return
    const now = her.frames.get(flying.leg.to.id)
    if (!now || !flying.aim || !same(now, flying.aim, AIM_EPSILON))
      endTrip('interrupted', 'window-gone')
  }

  /** The end of a jump of her own. */
  function landTrip(landing: Landing, lead: number) {
    const current = her.trip!
    const { leg, goal, last } = current.flight!
    const hit = landing.floor === true ? leg.to.floor === true : leg.to.id !== undefined && landing.id === leg.to.id
    if (!hit) {
      endTrip('interrupted', 'missed')
      return landOn(landing, lead)
    }
    current.flight = undefined
    her.flight = undefined
    followDisplay()
    if (last && goal.seat) {
      if (!sitOn(goal.seat)) {
        endTrip('interrupted', 'window-gone')
        return landOn(landing, lead)
      }
    }
    else {
      landOn(landing, lead)
    }
    // Something in the landing may have taken her off again.
    if (her.trip !== current)
      return
    if (current.stopping)
      return endTrip('interrupted', 'stopped')
    if (last)
      return arrive()
    deps.after((her.slide?.spec.seconds ?? 0) + HOP.rest, () => {
      if (her.trip !== current || current.flight)
        return
      const route = routeOf(current.command, current.jumps)
      if (typeof route === 'string')
        return endTrip('interrupted', route)
      prepareLeg(route.legs)
    })
  }

  /** She goes to another place by herself. Every command gets one end: arrived, failed, or interrupted. */
  function go(command: TripCommand) {
    if (her.stopped)
      return
    // In the air she ends the jump that she is in first.
    if (her.trip?.flight) {
      deps.trip?.({ id: command.id, phase: 'failed', reason: 'busy' })
      return
    }
    endTrip('interrupted', 'stopped')
    const goal = aim(command)
    const stroll = typeof goal === 'string' || command.noWalk ? undefined : strollOf(command, goal)
    if (stroll) {
      her.trip = { command, jumps: 0, stopping: false }
      return beginStroll(her.trip, stroll)
    }
    // A walk that was asked for by itself is not made up for with a jump.
    const route = typeof goal === 'string' ? goal : command.on === 'here' ? 'no-place' : routeOf(command)
    if (typeof route === 'string') {
      deps.trip?.({ id: command.id, phase: 'failed', reason: route })
      return
    }
    her.trip = { command, jumps: 0, stopping: false }
    prepareLeg(route.legs)
  }

  function stopTrip(id: number, sit = false) {
    const current = her.trip
    if (current?.command.id !== id)
      return
    if (current.flight) {
      current.stopping = true
      return
    }
    const found = sit ? seatHere() : undefined
    if (!found)
      return endTrip('interrupted', sit ? 'tired' : 'stopped')
    current.stroll = undefined
    current.ledge = undefined
    sitOn(found)
    if (her.trip === current)
      endTrip('interrupted', 'tired', true)
  }

  /** Her window came to the front: the one that is in use now is under her. */
  function watchFront(prevWins: readonly WindowRect[]) {
    const front = her.wins[0]?.id
    if (her.mode !== 'stand' || her.ground.kind !== 'window' || front !== her.ground.id) {
      her.frontWait = undefined
      return
    }
    if (prevWins[0] === undefined || prevWins[0].id === front || her.trip)
      return
    const wait = {}
    her.frontWait = wait
    deps.after(IN_THE_WAY_SECONDS, () => {
      if (her.frontWait !== wait || her.stopped || her.away || her.trip)
        return
      her.frontWait = undefined
      if (her.mode === 'stand' && her.ground.kind === 'window' && her.wins[0]?.id === her.ground.id)
        deps.inTheWay?.()
    })
  }

  // ---------------------------------------------------------------------------
  // The window under her: her balance
  // ---------------------------------------------------------------------------

  /**
   * The window under her is at a new place. Its speed is kept for a fall. Drawn smoothly: the change of the speed
   * goes to the stage, a hard one makes her step back, and a fast display gets the places between two samples.
   */
  function feelWindow(before: Rect | undefined, now: Rect) {
    if (!before)
      return
    const time = deps.now()
    const gap = time - her.movedAt
    her.movedAt = time
    const seconds = Math.max(1 / 120, Math.min(0.05, gap))
    const speed = { x: (now.x - before.x) / seconds, y: (now.y - before.y) / seconds }
    const last = gap <= WINDOW_GAP_SECONDS ? her.windowSpeed : { x: 0, y: 0 }
    her.windowSpeed = speed
    if (!her.layout?.smooth)
      return
    const change = { vx: speed.x - last.x, vy: speed.y - last.y }
    if (Math.hypot(change.vx, change.vy) >= JOLT_MIN)
      jolt = change
    if (!her.sitting && Math.abs(change.vx) >= STEP_BACK_SPEED && time - steppedAt >= STEP_BACK_EVERY_SECONDS) {
      // Her feet are left behind for half a step.
      steppedAt = time
      her.seat -= Math.sign(change.vx) * STEP_BACK_POINTS
      if (seq)
        her.easeFrom = { x: seq.x, y: seq.y }
    }
    else if (her.layout.rate > MIN_RATE && gap <= WINDOW_GAP_SECONDS && seq) {
      her.easeFrom = { x: seq.x, y: seq.y, seconds: Math.min(gap, 1 / 30) }
    }
    deps.after(WINDOW_STILL_SECONDS, () => {
      if (her.stopped || her.movedAt !== time || her.mode !== 'stand' || her.ground.kind !== 'window')
        return
      // It stopped: she goes on for a moment.
      if (Math.hypot(her.windowSpeed.x, her.windowSpeed.y) >= JOLT_MIN) {
        jolt = { vx: -her.windowSpeed.x, vy: -her.windowSpeed.y }
        her.windowSpeed = { x: 0, y: 0 }
        emitFrame()
      }
    })
  }

  // ---------------------------------------------------------------------------
  // What the tracker needs from her
  // ---------------------------------------------------------------------------

  const port: CharacterPort = {
    ground: () => her.ground,
    windows: () => her.wins,
    lifted: () => her.mode === 'held',
    body: figureRect,
    windowMoved(f: Rect): MoveResult {
      if (!her.layout || her.mode !== 'stand' || her.ground.kind !== 'window')
        return { ok: false, reason: 'not-standing' }
      if (her.ground.id !== undefined && !sameRect(her.ground.f, f)) {
        if (her.trip?.stroll || her.trip?.ledge)
          endTrip('interrupted', 'window-moved')
        interruptSlide()
        feelWindow(her.ground.f, f)
        const now = deps.now()
        if (her.recentWindowMotion?.id === her.ground.id && now - her.recentWindowMotion.at < MISSING_WINDOW_SECONDS)
          her.recentWindowMotion.at = now
        else
          her.recentWindowMotion = { id: her.ground.id, x: b.x, y: b.y, at: now }
      }
      if (her.sitting)
        return seatMoved(f, her.sitting)
      if (f.w < MINW) {
        startFall(0, 0, ['left-window'], false, 'window-too-narrow')
        return { ok: false, reason: 'window-too-narrow' }
      }
      // A window that is dragged to another display takes her to it.
      useArea(areaAt(f.x + her.seat + middle(), f.y + 1))
      const moved = follow({ win: f, scr: her.layout.workArea, k: 1, bh: her.layout.boxHeight, foot: her.layout.foot }, her.seat)
      if (!moved.ok) {
        startFall(0, 0, ['left-window'], false, moved.reason)
        return moved
      }
      b.x = moved.x
      b.y = f.y + her.layout.foot
      her.ground = { ...her.ground, f: { ...f } }
      emitFrame()
      return { ok: true }
    },
    fall(vx = 0, vy = 0, toFloor = false) {
      // Only a window that is gone gives its speed. One that was left on another desktop does not.
      const gone = trackerWhy === 'closed' || trackerWhy === 'minimized' || trackerWhy === 'app-hidden' || trackerWhy === 'window-gone'
      const taken = vx === 0 && vy === 0 && gone ? her.goneSpeed : undefined
      her.goneSpeed = undefined
      if (her.mode === 'stand')
        startFall(taken?.x ?? vx, taken?.y ?? vy, ['left-window'], toFloor, trackerWhy)
    },
    push(dx: number, vx: number) {
      // A window that someone drags does not push her off the board.
      if (!her.layout || her.mode !== 'stand' || onBoard())
        return
      if (her.trip?.stroll || her.trip?.ledge)
        endTrip('interrupted', 'window-moved')
      interruptSlide()
      const wanted = b.x + dx
      const next = clampX(wanted)
      if (her.ground.kind === 'window' && her.ground.id !== undefined && her.ground.f) {
        const f = her.frames.get(her.ground.id) ?? her.ground.f
        const range = her.sitting ? seatRange(f) : { lo: f.x + LEFT - her.layout.fig.l, hi: f.x + f.w - RIGHT - her.layout.fig.r }
        const { lo, hi } = range
        if (next < lo || next > hi) {
          b.x = Math.max(lo, Math.min(hi, next))
          startFall(vx, 0, ['pushed', 'left-window'], false, 'pushed')
          return
        }
        her.seat = next - f.x
      }
      b.x = next
      emitFrame(['pushed'])
    },
    pushed() {},
    toDock() {
      if (her.mode === 'stand') {
        if (her.trip?.stroll || her.trip?.ledge)
          endTrip('interrupted', 'window-moved')
        her.easeFrom = seq && { x: seq.x, y: seq.y }
        noteFall('game')
        standOnDock(['left-window'])
      }
    },
    stay: { active: () => true },
    away: () => her.away,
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
    windowFrames: () => her.frames,
    findWindow(id) {
      if (!her.frames.has(id))
        return undefined
      return {
        frame: () => her.frames.get(id),
        isFullScreen: () => {
          const frame = her.frames.get(id)
          return covers(frame, frame && her.layout ? areaAt(frame.x + frame.w / 2, frame.y + frame.h / 2) : undefined)
        },
      }
    },
    observe: () => () => {},
    say(line: WindowLine) {
      pending.push(line === 'close' ? 'say-close' : 'say-shake')
      if (her.mode === 'stand')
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
      if (her.stopped || her.away || her.mode !== 'stand' || !stillGone())
        return
      if (her.spaceChange || deps.now() - her.spaceChangedAt < SPACE_GONE_SECONDS)
        return
      const pid = before.find(w => w.id === id)?.pid
      const others = before.filter(w => w.id !== id && w.pid !== pid)
      if (others.length > 0 && others.every(w => !her.frames.has(w.id)))
        return
      emitFrame(['ledge-gone'], true)
    })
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

  // ---------------------------------------------------------------------------
  // The API of the body process
  // ---------------------------------------------------------------------------

  function setWorld(info: WorldInfo) {
    endTrip('interrupted', 'world-changed')
    interruptSlide()
    const previous = her.layout
    her.layout = layoutOf(info)
    her.away = false
    // She stays on her display. When it is gone, she goes to the main one. While she is held, the pointer
    // says where she is, and her own place is from before the grab.
    if (previous && her.mode === 'held' && her.held) {
      useArea(areaAt(her.held.pointer.x, her.held.pointer.y))
    }
    else {
      const x = previous ? b.x + (previous.fig.l + previous.fig.r) / 2 : info.windowX + middle()
      const y = previous ? b.y - previous.boxHeight / 2 : info.windowY + info.windowHeight - her.layout.boxHeight / 2
      useArea(her.layout.areas.find(area => hasPoint(area, x, y)) ?? her.layout.primary)
    }
    if (!previous) {
      her.mode = 'stand'
      b.x = clampX(info.windowX)
      b.y = her.layout.world.floor
      b.vx = 0
      b.vy = 0
      her.ground = { kind: 'dock' }
      syncRate()
      emitFrame([], true)
      return
    }
    // The window may have another size. The feet and the middle of the window stay where they are.
    b.x = clampX(b.x + (previous.windowWidth - her.layout.windowWidth) / 2)
    // A change of the displays takes her there in a moment. A change of the size is drawn at once.
    if (previous.windowWidth === her.layout.windowWidth && previous.windowHeight === her.layout.windowHeight)
      her.easeFrom = seq && { x: seq.x, y: seq.y }
    if (her.mode === 'stand' && her.ground.kind === 'dock') {
      b.y = her.layout.world.floor
      emitFrame([], true)
    }
    else if (her.mode === 'stand' && her.ground.kind === 'window' && her.ground.id !== undefined) {
      const f = her.frames.get(her.ground.id)
      if (f)
        port.windowMoved(f, true)
      else if (!onBoard())
        startFall(0, 0, ['left-window'], false, 'window-gone')
      watchBoard(her.wins)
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
    if (!her.layout || her.stopped)
      return
    endTrip('interrupted', 'held')
    her.frontWait = undefined
    clearDrag()
    her.boardWait = undefined
    her.mode = 'held'
    her.recentWindowMotion = undefined
    her.sitting = undefined
    her.ground = { kind: 'air' }
    stopLoop()
    her.ease = undefined
    her.easeFrom = undefined
    b.vx = 0
    b.vy = 0
    b.hit = undefined
    her.pendingSeat = undefined
    if (x !== undefined && y !== undefined)
      useArea(areaAt(x, y))
    her.held = x !== undefined && y !== undefined && windowX !== undefined && windowY !== undefined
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
    if (!her.layout || her.stopped || her.mode !== 'held')
      return
    her.held = { pointer: { x, y }, window: { x: windowX, y: windowY } }
    useArea(areaAt(x, y))
    updateSeat()
  }

  /** `x` and `y` are the pointer at the release. The last `drag` call may be older than it. */
  function release(vx: number, vy: number, windowX?: number, windowY?: number, x?: number, y?: number) {
    const lay = her.layout
    if (!lay || her.stopped)
      return
    const pointer = x !== undefined && y !== undefined ? { x, y } : her.held?.pointer
    // The display of the pointer takes her, and without a pointer the one of the window.
    if (pointer)
      useArea(areaAt(pointer.x, pointer.y))
    else if (windowX !== undefined && windowY !== undefined)
      useAreaOfWindow(windowX, windowY)
    if (windowX !== undefined && windowY !== undefined) {
      b.x = clampX(windowX)
      b.y = windowY + lay.windowHeight
      if (pointer && her.held)
        her.held = { pointer, window: { x: windowX, y: windowY } }
    }
    // She sits when the line is solid at the release, for the window that it shows. A line that is not yet solid,
    // or that moved away, means a drop as before: she stands on a top edge that is near, or she falls.
    let seatTgt: SeatTarget | undefined
    if (her.mode === 'held' && her.held && !her.game) {
      const tgt = seatCandidate()
      const final = confirm(her.pendingSeat, tgt, her.held.pointer, deps.now())
      if (final?.ready)
        seatTgt = final.target
    }
    clearSeat()
    // Where the window is now. From here it goes to her place, when that is not where she was let go.
    her.easeFrom = windowX !== undefined && windowY !== undefined ? { x: windowX, y: windowY } : undefined
    her.mode = 'air'
    tracker.onLift(false)
    if (her.game)
      return standOnDock(['landed'])
    if (seatTgt && sitOn(seatTgt))
      return
    const snapped = snap(platformSegments(), b.x, b.y, Math.hypot(...capSpeed(vx, vy)))
    if (snapped)
      return standOnSegment(snapped, ['landed'])
    startFall(vx, vy, [])
  }

  function home(windowX?: number, windowY?: number) {
    if (!her.layout || her.stopped)
      return
    endTrip('interrupted', 'home')
    clearDrag()
    clearSeat()
    // Held, the window is where the caller says. Else it is where the last frame put it.
    const from = her.mode === 'held' && windowX !== undefined && windowY !== undefined
      ? { x: windowX, y: windowY }
      : seq && { x: seq.x, y: seq.y }
    if (windowX !== undefined && windowY !== undefined)
      useAreaOfWindow(windowX, windowY)
    if (windowX !== undefined)
      b.x = windowX
    tracker.onLift(false)
    her.easeFrom = from
    standOnDock(['landed'])
  }

  function setGame(on: boolean) {
    her.game = on
    if (on)
      endTrip('interrupted', 'game')
    tracker.setGame(on)
    if (on && her.layout && her.mode !== 'held' && !(her.mode === 'stand' && her.ground.kind === 'dock')) {
      noteFall('game')
      her.easeFrom = seq && { x: seq.x, y: seq.y }
      standOnDock(['left-window'])
    }
  }

  function onSpaceChange() {
    if (her.stopped)
      return
    endTrip('interrupted', 'space-change')
    // WindowServer moves the old desktop's windows during a full-screen animation
    // before AppKit reports the Space change. Recover the seat if that shift took
    // the character off the display; a seat still on a display keeps its position.
    const origin = her.recentWindowMotion
    her.recentWindowMotion = undefined
    her.missingWindow = undefined
    her.goneSpeed = undefined
    her.spaceChangedAt = deps.now()
    clearDrag()
    const outsideDisplay = her.layout && (b.x < her.layout.world.left || b.x > her.layout.world.right)
    if (her.layout && outsideDisplay && origin && her.mode === 'stand' && her.ground.id === origin.id
      && deps.now() - origin.at < MISSING_WINDOW_SECONDS) {
      useAreaOfWindow(origin.x, origin.y - her.layout.windowHeight)
      b.x = origin.x
      b.y = origin.y
      emitFrame()
    }
    tracker.onSpaceChange()
    const pending = {}
    her.spaceChange = pending
    deps.after(MISSING_WINDOW_SECONDS, () => {
      if (her.spaceChange === pending)
        her.spaceChange = undefined
    })
  }

  function onSnapshot(list: WindowSnapshot) {
    if (her.stopped)
      return
    const ownId = her.layout?.ownWindowId
    const nowAway = ownId !== undefined && !list.some(w => w.id === ownId)
    if (nowAway !== her.away) {
      her.away = nowAway
      deps.log('desktop', { away: her.away })
      onSpaceChange()
    }
    // While the stage is hidden or missing, this list cannot move the character.
    if (her.away) {
      her.boardWait = undefined
      return
    }
    her.listLost = false
    const prev = her.frames
    const prevWins = her.wins
    const nextFrames = new Map<number, Rect>()
    const rows: WindowRect[] = []
    for (const w of list) {
      if (w.id === ownId || w.layer !== 0 || w.w < MIN_WINDOW_SIDE || w.h < MIN_WINDOW_SIDE)
        continue
      nextFrames.set(w.id, { x: w.x, y: w.y, w: w.w, h: w.h })
      rows.push({ id: w.id, pid: w.pid, x: w.x, y: w.y, w: w.w, h: w.h, opaque: true })
    }
    her.frames = nextFrames
    her.wins = rows
    if (her.layout) {
      const floor = her.layout.world.floor
      useArea(her.layout.displayArea)
      watchStroll(floor)
      if (her.mode === 'stand' && her.ground.kind === 'dock' && her.layout.world.floor !== floor) {
        her.easeFrom = seq && { x: seq.x, y: seq.y }
        standOnDock()
      }
      // A full-screen window came or went, and nothing else may move.
      if (seq && seq.full !== her.layout.fullscreen)
        emitFrame([], true)
    }
    observe(prev, prevWins)
    for (const hook of [...frameHooks])
      hook()
    watchBoard(prevWins)
    watchFront(prevWins)
  }

  /**
   * The window list is not known any more. She forgets the windows and goes to the Dock edge from a window.
   * Until a new snapshot comes, there is no window to stand or to sit on.
   */
  function windowsLost() {
    if (her.stopped)
      return
    endTrip('interrupted', 'windows-lost')
    clearDrag()
    const prevWins = her.wins
    her.wins = []
    her.frames = new Map()
    her.away = false
    if (her.layout)
      useArea(her.layout.displayArea)
    if (her.mode === 'held') {
      updateSeat()
    }
    else if (onBoard()) {
      // A new scanner usually sends a list before the wait is over.
      her.listLost = true
      watchBoard(prevWins)
    }
    else if (her.mode === 'stand') {
      noteFall('windows-lost')
      her.easeFrom = seq && { x: seq.x, y: seq.y }
      standOnDock(['left-window'])
    }
  }

  function stop() {
    her.trip = undefined
    her.frontWait = undefined
    her.stopped = true
    stopLoop()
    her.ease = undefined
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
    go,
    stopTrip,
    setGame,
    onSnapshot,
    onSpaceChange,
    windowsLost,
    stop,
    /** For tests and logs. */
    status() {
      return {
        mode: her.mode,
        ground: { ...her.ground },
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        away: her.away,
        game: her.game,
        dragging: her.drag !== undefined,
        sitting: her.sitting ? { ...her.sitting } : undefined,
        windows: her.wins.length,
      }
    },
  }
}

export type Character = ReturnType<typeof createCharacter>
