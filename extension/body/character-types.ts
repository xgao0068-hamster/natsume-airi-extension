/**
 * The types of the character: what others give it and get from it, and what its parts share.
 */
import type { Rect, WindowRect } from './geometry'
import type { FallReason, TripReason } from '../shared/messages'
import type { Ease } from './ease'
import type { Leg, Target } from './hop'
import type { Impact, Landing, World } from './physics'
import type { Gait, Walk, WalkEdge, WalkPlan, WalkStep } from './walk'
import type { Slide } from './slide'
import type { Pending, SeatTarget } from './window-seat'
import type { GroundState, Timer } from './window-tracker'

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
  /** The window size that `x` and `y` are for. */
  size: { width: number, height: number }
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
export interface Goal {
  target: Target
  seat?: SeatTarget
}

export interface Trip {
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
export type Edge = WalkEdge & { y: number, id?: number }

/** What a walk is for: the way, the edge, and what comes after it. */
export interface StrollPlan {
  plan: WalkPlan
  edge: Edge
  then: 'arrive' | 'jump' | 'sit'
}

export interface Stroll extends StrollPlan {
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

export interface Layout {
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
export interface SitLayout {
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

export type Mode = 'stand' | 'held' | 'air'

/** The window under her, which left the list. */
export interface MissingWindow {
  id: number
  pid: number | undefined
  /** What became of it is known, and she is about to fall. */
  leaving?: boolean
}

export interface DragWatch {
  id: number
  /** When the button was seen up, or when the window moved last after that. */
  releasedAt?: number
}

/**
 * What of one character more than one part of her reads or writes. Each character has its own. What only one part
 * uses stays in that part.
 */
export interface Her {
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
  boardWait: object | undefined
  /** The window list was lost and no new one has come. */
  listLost: boolean
  missingWindow: MissingWindow | undefined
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
