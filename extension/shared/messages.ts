import type { InferOutput } from 'valibot'
import type { DeskRequest, DeskState, DoneEntry, Notice, OsuCursor, StudyKept, UseDay } from './desk'

import {
  boolean,
  finite,
  integer,
  literal,
  maxLength,
  maxValue,
  minLength,
  minValue,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  string,
  union,
  variant,
} from 'valibot'

import { boundedArray, defineChannel } from './codec'
import { LIMITS } from './limits'
import { RAYCAST_COMMANDS } from './usage'
import { cardTicket, cardTtl, choiceId, choiceListSchema } from './choices'
import { agendaEntities, beatEntries, deskConfigSchema, deskEventEntries, deskFactsEntries, deskFlagEntries, deskKeepEntries, doneListSchema, senderEventNames } from './desk'
import { deskMenuEntries } from './desk-menu'
import { ACT_NAMES, ACTION_NAMES, GROOVE_MOVES, PREVIEW_SPEEDS, SYMBOL_NAMES } from './performances'
import { voiceConfigEntries } from '../voice/messages'

/**
 * The messages between the three layers and the control socket.
 *
 * Rules for every message:
 * - Every message is a strict object. A field that is not listed is rejected,
 *   so a window title or a clipboard text cannot ride along by accident.
 * - Every message has the protocol version `v` and a `type`.
 * - Text and arrays have a limit. See `LIMITS`.
 *
 * Coordinates are in screen points. A later change adds messages here and keeps the
 * existing ones. A change of meaning of an existing field raises `PROTOCOL_VERSION`.
 */
export const PROTOCOL_VERSION = 1

const version = literal(PROTOCOL_VERSION)

function bounded(min: number, max: number) {
  return pipe(number(), finite(), minValue(min), maxValue(max))
}

const coordinate = bounded(-1_000_000, 1_000_000)
/** The time of a pointer event in the clock of the page, in milliseconds. */
const eventTime = bounded(0, 1e12)
const velocity = bounded(-100_000, 100_000)
const sequence = pipe(number(), integer(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER))
const name = pipe(string(), minLength(1), maxLength(LIMITS.nameChars))
const text = pipe(string(), maxLength(LIMITS.textChars))
/** The name of an application. It is longer than the name of an expression can be. */
const appName = pipe(string(), minLength(1), maxLength(400))
const faultText = pipe(string(), maxLength(LIMITS.faultChars))
/** A hit on the ground, a side, or the top of the screen. The velocity is the one just before the hit. */
const impact = strictObject({ kind: picklist(['land', 'wall', 'ceiling']), vx: velocity, vy: velocity })
export type MotionImpact = InferOutput<typeof impact>

const rectangle = strictObject({
  x: coordinate,
  y: coordinate,
  width: bounded(0, 1_000_000),
  height: bounded(0, 1_000_000),
})
const nativeWindowId = pipe(number(), integer(), minValue(1), maxValue(0xFFFFFFFF))
const pointerFields = {
  phase: picklist(['down', 'move', 'up']),
  x: coordinate,
  y: coordinate,
  localX: coordinate,
  localY: coordinate,
  t: eventTime,
  double: boolean(),
  button: optional(literal('right')),
  doubleClickMs: optional(bounded(1, 60_000)),
}

// ---------------------------------------------------------------------------
// The account of the stage, for measuring on the real machine
// ---------------------------------------------------------------------------

/** How long the stage counts for one `stage-stats` question. */
export const STATS_MEASURE_MS = 10_000

const tally = pipe(number(), integer(), minValue(0), maxValue(1_000_000_000))
const span = bounded(0, 1e9)
/** A name of the code: a pace, a part of a frame, a reason, or a type of message. Never a text of the desktop. */
const statsName = pipe(string(), minLength(1), maxLength(32))
/** The id of a mesh of a model: longer than a name of the code. */
const modelName = pipe(string(), minLength(1), maxLength(96))

/**
 * What the stage did in a few seconds. It has numbers and names of the code only, so it can be printed and
 * passed on: no window title, application name, text, or place of the pointer.
 */
export const stageStatsSchema = strictObject({
  seconds: span,
  /** The rate of the display, the tier of the governor, and the rates of that tier. */
  hertz: span,
  tier: statsName,
  restFps: span,
  movingFps: span,
  /** The canvas in pixels of the display, and how many of them one point is. */
  width: span,
  height: span,
  resolution: span,
  /** How many models are drawn: two while one angle fades into another. */
  models: tally,
  breeze: boolean(),
  sheen: boolean(),
  extras: boolean(),
  game: boolean(),
  /** For each pace: the time that it was the pace, the frames drawn in it, and how often it began. */
  paces: boundedArray(strictObject({ name: statsName, ms: span, frames: tally, entered: tally }), 4),
  /** For each reason not to rest: the time that it was true, and how often it became true. */
  why: boundedArray(strictObject({ name: statsName, ms: span, rises: tally }), 32),
  /** For each part of a frame: how often it ran, and the time that it took. Some are counts only. */
  parts: boundedArray(strictObject({ name: statsName, calls: tally, ms: span }), 32),
  /** For each type of message from the main layer: how many, and the time to handle them. */
  messages: boundedArray(strictObject({ name: statsName, count: tally, ms: span }), 40),
  /**
   * How fast the points of her body and of her face went in the frames, in pixels of the screen a second:
   * the middle one, the one that nine in ten are under, and the fastest.
   */
  speeds: optional(boundedArray(strictObject({ name: statsName, frames: tally, median: span, p90: span, max: span }), 2)),
  /** The meshes that were the fastest in the most frames that went faster than a pixel in a frame. */
  fastest: optional(boundedArray(strictObject({ name: modelName, frames: tally, max: span }), 5)),
})
export type StageStats = InferOutput<typeof stageStatsSchema>

// ---------------------------------------------------------------------------
// Main layer -> stage (renderer process)
// ---------------------------------------------------------------------------

export const stageInboundSchema = variant('type', [
  strictObject({ v: version, type: literal('pointer.native'), ...pointerFields }),
  strictObject({
    v: version,
    type: literal('bubble.show'),
    text,
    /** How long the bubble stays, in milliseconds. The stage picks a time when it is absent. */
    ttlMs: optional(pipe(number(), integer(), minValue(500), maxValue(60_000))),
    /** A click on the bubble goes through to what is under it. */
    through: optional(boolean()),
  }),
  strictObject({ v: version, type: literal('bubble.hide') }),
  /** The card of choices under the bubble. The bubble stays as long as the card. */
  strictObject({ v: version, type: literal('choices.show'), ticket: cardTicket, items: choiceListSchema, ttlMs: cardTtl }),
  /** The card goes. `keepBubble`: the bubble is of a newer line by now, and is left alone. */
  strictObject({ v: version, type: literal('choices.hide'), keepBubble: optional(boolean()) }),
  /** A face. `intensity` is how strong it is, from 0 to 1, and `holdMs` how long it stays. `neutral` ends the face. */
  strictObject({
    v: version,
    type: literal('expression.set'),
    name,
    intensity: optional(bounded(0.1, 1)),
    holdMs: optional(pipe(number(), integer(), minValue(100), maxValue(600_000))),
    /** A face of an idle time fades at the idle frame rate. */
    idle: optional(boolean()),
    /** `false`: the face comes with no comic mark beside her head. */
    symbols: optional(boolean()),
  }),
  /** One action, one time. `idle` marks a small action of an idle time, which is drawn at the idle frame rate. */
  strictObject({
    v: version,
    type: literal('action.play'),
    name: picklist(ACTION_NAMES),
    idle: optional(boolean()),
    /** For the preview of the settings, see `ActionPlayAs`. */
    rate: optional(picklist(PREVIEW_SPEEDS)),
    preview: optional(boolean()),
  }),
  /** The action of this name ends before its time, when it still plays. */
  strictObject({ v: version, type: literal('action.end'), name: picklist(ACTION_NAMES) }),
  /** The face and the action end now, smoothly. */
  strictObject({ v: version, type: literal('perform.stop') }),
  /** One comic mark that comes with no face, as the dust of a landing. */
  strictObject({ v: version, type: literal('symbol.show'), name: picklist(SYMBOL_NAMES) }),
  /** She looks toward a side for a while. `x` and `y` are from -1 to 1, with `x` to the right and `y` up. */
  strictObject({
    v: version,
    type: literal('gaze.set'),
    x: bounded(-1, 1),
    y: bounded(-1, 1),
    durationMs: pipe(number(), integer(), minValue(100), maxValue(10_000)),
    /** Only the eyes move. The head stays. */
    eyesOnly: optional(boolean()),
  }),
  strictObject({ v: version, type: literal('facing.set'), degrees: bounded(-360, 360) }),
  /**
   * She walks: her side that way, at this frame of the step. The message comes with each move of her window, so
   * that the picture and the place go together. `dir` 0 ends the walk. `speed` is in points per second, with
   * the sign of the direction. It is 0 while she turns, before the first step. `loop` says that the frame is one
   * of the loop with two equal steps, and `pace` how she goes, which sets how much her body moves.
   */
  strictObject({
    v: version,
    type: literal('walk.set'),
    dir: picklist([-1, 0, 1]),
    phase: optional(bounded(0, 1)),
    speed: optional(velocity),
    loop: optional(boolean()),
    pace: optional(picklist(['usual', 'hurry', 'sleepy'])),
  }),
  /**
   * How she moves to what she hears, until the next one. `none` ends it. `level` is how large, and `relax`
   * how much she has let herself go after some time with one song.
   */
  strictObject({
    v: version,
    type: literal('groove.set'),
    energy: beatEntries.energy,
    move: picklist(['none', ...GROOVE_MOVES]),
    level: bounded(0, 1),
    relax: bounded(0, 1),
  }),
  /** The beat of the song, which her moves keep. Without `beat` there is none, and no move of `groove.set` shows. */
  strictObject({ v: version, type: literal('groove.beat'), beat: optional(strictObject(beatEntries)) }),
  /** A play of osu! goes on: the stage draws less, and no more often than it must. */
  strictObject({ v: version, type: literal('stage.mode'), game: boolean() }),
  strictObject({
    v: version,
    type: literal('speech.start'),
    durationMs: pipe(number(), integer(), minValue(0), maxValue(600_000)),
  }),
  strictObject({ v: version, type: literal('speech.stop') }),
  strictObject({ v: version, type: literal('visibility.set'), visible: boolean() }),
  /** Counts for this long what the stage does, and answers with `stats.report`. It changes nothing she shows. */
  strictObject({ v: version, type: literal('stats.measure'), ms: bounded(100, 30_000) }),
  /**
   * What she does with her body: held, sitting, in the air, landing, or standing. The stage shows a pose for it:
   * the carried pose while she is held, the sit pose while she sits, and the standing pose for the rest.
   * `vx` and `vy` are the speed of the pointer while she is held and the speed of the body in the air, in points
   * per second. `board` is true while she sits on the board below the top edge of a window. `impact` comes with
   * the message of the moment she hits something. `calm` is true while she is quiet, in a game, in
   * do-not-disturb, or hidden: the stage then adds nothing of its own to the throw, and nothing on her seat moves.
   */
  strictObject({
    v: version,
    type: literal('motion.set'),
    state: picklist(['standing', 'held', 'sitting', 'air', 'landing']),
    vx: optional(velocity),
    vy: optional(velocity),
    board: optional(boolean()),
    impact: optional(impact),
    calm: optional(boolean()),
    /** In the air: the seconds until she lands, when it is known. */
    eta: optional(bounded(0, 60)),
  }),
  /** The window that she is on changed its speed by this much, in points per second, with `vy` downward. */
  strictObject({ v: version, type: literal('motion.jolt'), vx: velocity, vy: velocity }),
  /**
   * The line that shows where she will sit while she is held. It is drawn at the top edge of a window, or at the
   * board below it, from `x1` to `x2`. The coordinates are screen points, so the stage can follow its own window
   * between two messages. `hint` is a dashed line, `sure` a solid one, and `off` hides it.
   */
  strictObject({
    v: version,
    type: literal('seat.hint'),
    state: picklist(['off', 'hint', 'sure']),
    x1: optional(coordinate),
    x2: optional(coordinate),
    y: optional(coordinate),
  }),
])
export type StageInbound = InferOutput<typeof stageInboundSchema>

// ---------------------------------------------------------------------------
// Stage -> main layer
// ---------------------------------------------------------------------------

export const stageOutboundSchema = variant('type', [
  strictObject({ v: version, type: literal('stage.ready') }),
  strictObject({
    v: version,
    type: literal('hit.region'),
    /** The rectangles of the body that take the mouse, in window coordinates. The rest is click-through. */
    rects: boundedArray(rectangle, LIMITS.hitRects),
  }),
  strictObject({
    v: version,
    type: literal('drag'),
    phase: picklist(['start', 'move', 'end']),
    x: coordinate,
    y: coordinate,
    /**
     * When the pointer event happened, in the clock of the page. The main layer takes the speed of the pointer
     * from it, because messages that waited arrive together.
     */
    t: optional(eventTime),
    /** With `end`: the speed of the swing of her body about the pointer, in points per second. */
    sway: optional(strictObject({ vx: velocity, vy: velocity })),
  }),
  strictObject({ v: version, type: literal('chat.open') }),
  /** A button of the card was picked. */
  strictObject({ v: version, type: literal('choice.pick'), ticket: cardTicket, id: choiceId }),
  strictObject({ v: version, type: literal('menu.open'), x: coordinate, y: coordinate }),
  strictObject({ v: version, type: literal('body.tap'), part: picklist(['head', 'face', 'body', 'skirt', 'feet']) }),
  /**
   * The drawn body in the window, in window coordinates. The body process stands her on a window edge
   * by it: its bottom is the sole, and its sides are the sides of the figure.
   * `sit` is where the seat line and the soles are when she sits, and `grip` is the point of the carried
   * pose that she is held by. They are in window coordinates, and they are absent until the stage has the anchors.
   */
  strictObject({
    v: version,
    type: literal('stage.figure'),
    rect: rectangle,
    /** The size of the window that the stage laid her out in. All the places of this message are in it. */
    size: optional(strictObject({ width: bounded(1, 1_000_000), height: bounded(1, 1_000_000) })),
    sit: optional(strictObject({ seatY: coordinate, bottom: coordinate })),
    grip: optional(strictObject({ x: coordinate, y: coordinate })),
    /** The height of the chin in the window. A point above it is on her head. */
    chin: optional(coordinate),
    /** How far one cycle of her step goes, in points, at the size that she is shown at. Without it she does not walk. */
    stride: optional(bounded(1, 10_000)),
  }),
  strictObject({ v: version, type: literal('stage.fault'), message: faultText }),
  strictObject({ v: version, type: literal('stats.report'), stats: stageStatsSchema }),
])
export type StageOutbound = InferOutput<typeof stageOutboundSchema>

// ---------------------------------------------------------------------------
// Main layer -> body process
// ---------------------------------------------------------------------------

const menuScales = [0.6, 0.8, 1, 1.25, 1.5, 2] as const
const menuAction = variant('type', [
  strictObject({ type: literal('chat') }),
  strictObject({ type: literal('size'), scale: picklist(menuScales) }),
  strictObject({ type: literal('home') }),
  strictObject({ type: literal('quiet') }),
  strictObject({ type: literal('hide') }),
  /** She stays where she is for the rest of the day, or no longer. */
  strictObject({ type: literal('stay') }),
  /** Forgets the places that she was put at. */
  strictObject({ type: literal('forget') }),
  /** Turns the greeting for Raycast on or off. */
  strictObject({ type: literal('greet') }),
  /** Opens the window of the settings. */
  strictObject({ type: literal('settings') }),
])

export const bodyInboundSchema = variant('type', [
  strictObject({ v: version, type: literal('body.activate-chat') }),
  strictObject({
    v: version, type: literal('body.menu-open'), windowId: nativeWindowId, request: sequence,
    x: coordinate, y: coordinate, scale: bounded(0.1, 4), quiet: boolean(), stay: optional(boolean()),
    /** Whether she greets you when you call Raycast. */
    greet: optional(boolean()),
    /** The extension has the settings: the menu gets the entry for its window. */
    settings: optional(boolean()),
  }),
  strictObject({
    v: version,
    type: literal('body.input-panel'),
    windowId: nativeWindowId,
    bounds: optional(rectangle),
    ignore: boolean(),
  }),
  strictObject({
    v: version,
    type: literal('body.configure'),
    /** The updates per second. 5 when idle, up to 60 while dragging or in the air. */
    tickHz: pipe(number(), integer(), minValue(1), maxValue(60)),
  }),
  /**
   * `x` and `y` are the pointer. `windowX` and `windowY` are the top left corner of the stage window
   * when she is picked up.
   */
  strictObject({
    v: version,
    type: literal('body.grab'),
    x: coordinate,
    y: coordinate,
    windowX: optional(coordinate),
    windowY: optional(coordinate),
  }),
  /**
   * The pointer and the stage window while she is held. The body process looks for a window to sit on by it.
   * `x` and `y` are the pointer, `windowX` and `windowY` the top left corner of the stage window.
   */
  strictObject({
    v: version,
    type: literal('body.drag'),
    x: coordinate,
    y: coordinate,
    windowX: coordinate,
    windowY: coordinate,
  }),
  /**
   * The speed is the one of the pointer. The body process caps its length. `windowX` and `windowY` are the
   * top left corner of the stage window at the release. Without them the body uses its last place.
   * `x` and `y` are the pointer at the release. Without them the body uses the last pointer that it got.
   */
  strictObject({
    v: version,
    type: literal('body.release'),
    vx: velocity,
    vy: velocity,
    windowX: optional(coordinate),
    windowY: optional(coordinate),
    x: optional(coordinate),
    y: optional(coordinate),
  }),
  strictObject({ v: version, type: literal('body.stop') }),
  /**
   * The place she lives in. The main layer sends it when the body process starts and again when the
   * window size, the figure, or the screen changes. The body process sends no frame before it.
   * `windowX` and `windowY` are the top left corner of the stage window now, used when the body has no place yet.
   * `figure` is the drawn body in window coordinates. `ownWindowId` is the number of the stage window, so
   * the body process can tell whether it is on the desktop in front of the user.
   * `workArea` is the work area of the main display, and `workAreas` are the work areas of all displays. The body
   * process picks the one that she is on. Without `workAreas` there is one display.
   */
  strictObject({
    v: version,
    type: literal('body.world'),
    workArea: rectangle,
    workAreas: optional(boundedArray(rectangle, LIMITS.displays)),
    displayBounds: optional(boundedArray(rectangle, LIMITS.displays)),
    windowWidth: bounded(1, 1_000_000),
    windowHeight: bounded(1, 1_000_000),
    windowX: coordinate,
    windowY: coordinate,
    figure: rectangle,
    /**
     * How often each display draws, in the order of `displayBounds`, 0 when the system does not say. With it she
     * is drawn between the steps of the physics, at the rate of the display that she is on.
     */
    displayRates: optional(boundedArray(bounded(0, 1000), LIMITS.displays)),
    /** Where the seat line and the soles are when she sits, in window coordinates. Without it she does not sit. */
    sit: optional(strictObject({ seatY: coordinate, bottom: coordinate })),
    ownWindowId: optional(pipe(number(), integer(), minValue(1), maxValue(0xFFFFFFFF))),
    /** The way of one cycle of her step, as `stage.figure` says it. Without it she jumps and does not walk. */
    stride: optional(bounded(1, 10_000)),
  }),
  /**
   * She goes to the Dock edge at once. `windowX` is the left edge of the window. Without it she keeps her place.
   * With `windowY`, the top edge of the window, too, she goes to the Dock edge of the display of that place.
   * Without it she stays on her display.
   */
  strictObject({ v: version, type: literal('body.home'), windowX: optional(coordinate), windowY: optional(coordinate) }),
  /** A game is in front, or it is not. In a game she goes to the Dock edge and stays there. */
  strictObject({ v: version, type: literal('body.game'), on: boolean() }),
  /**
   * She goes to another place by herself. `area` is the work area of the display, and `x` the middle of her body
   * there, in screen points. `on` is the Dock edge or the top edge of a window, which the body process picks, or
   * `here`: a walk along the edge that she stands on, and nothing else. `pointer` is where the pointer is: she does
   * not come down near it. The answer is `body.trip` with this `id`.
   *
   * For a walk: `pace` is how she goes, `pause` stops her once on the way to look round, and `edge` is what she
   * does after she looked down at the end of a window: sit there, go back, or jump down. Without it she stays.
   * With `noWalk` the whole trip goes by jumps, as while a song plays.
   */
  strictObject({
    v: version,
    type: literal('body.go'),
    id: sequence,
    area: rectangle,
    x: coordinate,
    on: picklist(['floor', 'window', 'here']),
    pose: picklist(['stand', 'sit']),
    pointer: optional(strictObject({ x: coordinate, y: coordinate })),
    pace: optional(picklist(['hurry', 'sleepy'])),
    pause: optional(boolean()),
    edge: optional(picklist(['sit', 'back', 'down'])),
    noWalk: optional(boolean()),
  }),
  /**
   * The trip with this `id` goes no further. A jump that is under way ends where it was aimed, and a walk stops
   * at once. With `sit` she sits down where she is, when she is on a window that has room.
   */
  strictObject({ v: version, type: literal('body.go-stop'), id: sequence, sit: optional(boolean()) }),
  /** Watch which application Raycast opens, or stop. */
  strictObject({ v: version, type: literal('body.app-watch'), on: boolean() }),
])
export type BodyInbound = InferOutput<typeof bodyInboundSchema>

// ---------------------------------------------------------------------------
// Body process -> main layer
// ---------------------------------------------------------------------------

/**
 * Why she left a window that she stood or sat on: a short code, with no window title, application name, or number.
 */
export const FALL_REASONS = [
  'closed',
  'minimized',
  'app-hidden',
  'window-gone',
  'window-hidden-after-space-change',
  'space-change',
  'covered',
  'shaken',
  'moved-by-other',
  'fullscreen',
  'left-full-screen',
  'window-too-narrow',
  'no-room-above',
  'card-too-narrow',
  'would-cover-selection',
  'no-seat',
  'pushed',
  'windows-lost',
  'unreadable',
  'game',
  'slid-off',
  'unknown',
] as const
export type FallReason = typeof FALL_REASONS[number]

/** How many of the latest reasons the main layer keeps. */
export const FALL_LOG_SIZE = 20

/** One entry of the answer to `falls`: the time in UTC and the code. */
export interface FallEntry {
  at: string
  reason: FallReason
}

/** Why she did not go, or did not get there: a short code, with no window title, application name, or number. */
export const TRIP_REASONS = [
  'no-world',
  'busy',
  'game',
  'no-screen',
  'fullscreen',
  'no-place',
  'front-window',
  'near-pointer',
  'no-path',
  'already-there',
  'held',
  'home',
  'stopped',
  'fell',
  'window-gone',
  'windows-lost',
  'space-change',
  'world-changed',
  'missed',
  'restarted',
  'timeout',
  'window-moved',
  'tired',
] as const
export type TripReason = typeof TRIP_REASONS[number]

const standingOn = variant('kind', [
  strictObject({ kind: literal('air') }),
  strictObject({ kind: literal('dock') }),
  /** The window id is the number the system gives to a window. It is not a title and not an app name. */
  strictObject({ kind: literal('window'), windowId: pipe(number(), integer(), minValue(1), maxValue(2_147_483_647)) }),
])

export const bodyOutboundSchema = variant('type', [
  strictObject({
    v: version, type: literal('body.menu-result'), windowId: nativeWindowId,
    request: sequence, action: optional(menuAction),
  }),
  strictObject({ v: version, type: literal('body.pointer'), windowId: nativeWindowId, ...pointerFields }),
  /**
   * A scroll on her with ⌥ held. `delta` is positive for a wheel pushed away or fingers that go up, whatever
   * the direction of scrolling of the system. `precise`: it is in points of a trackpad, not in lines of a wheel.
   */
  strictObject({ v: version, type: literal('body.scroll'), windowId: nativeWindowId, delta: bounded(-10_000, 10_000), precise: boolean() }),
  strictObject({ v: version, type: literal('body.heartbeat'), seq: sequence }),
  strictObject({
    v: version,
    type: literal('body.frame'),
    seq: sequence,
    /** The top left corner of the stage window. */
    x: coordinate,
    y: coordinate,
    /** The window size that `x` and `y` are for. The window may have another one by the time the frame arrives. */
    size: optional(strictObject({ width: bounded(1, 1_000_000), height: bounded(1, 1_000_000) })),
    standingOn,
    /** The speed of the body in points per second. It is only present in the air. */
    vx: optional(velocity),
    vy: optional(velocity),
    /** She sits on a window she was put on by hand. `below` is true when she sits on the board below the top edge. */
    sitting: optional(strictObject({ below: boolean() })),
    /** The window that she is on changed its speed by this much since the last frame, in points per second. */
    jolt: optional(strictObject({ vx: velocity, vy: velocity })),
    /** In the air: the seconds until she lands, when it is known. */
    eta: optional(bounded(0, 60)),
    /** She hit something since the last frame. */
    impact: optional(impact),
    /** She left a window in this frame, and why. */
    fell: optional(picklist(FALL_REASONS)),
    /** She is on a display that shows a full-screen window now. Absent means no. */
    fullscreen: optional(boolean()),
    /** She moves by herself: a walk, or a jump of her own and its landing. Absent means no. */
    own: optional(boolean()),
    /** She walks: what `walk.set` says, for the frame of the step that goes with `x`. */
    walk: optional(strictObject({
      dir: picklist([-1, 1]),
      phase: bounded(0, 1),
      speed: velocity,
      loop: optional(boolean()),
      pace: optional(picklist(['usual', 'hurry', 'sleepy'])),
    })),
    /**
     * `say-close` and `say-shake` ask for the line of a window that closed and of a window that shook her
     * off. The body process decides when to say them, one time in three. The text is in the main layer.
     * `ledge-gone` comes when the window under her is gone, and she has not fallen yet.
     */
    events: boundedArray(
      picklist(['landed', 'left-window', 'window-closed', 'covered', 'pushed', 'say-close', 'say-shake', 'ledge-gone']),
      LIMITS.frameEvents,
    ),
  }),
  /**
   * The line for the seat while she is held: where it is, and whether it is dashed (`hint`) or solid (`sure`).
   * It is sent when the state or the line changes, and `off` when there is no seat.
   */
  strictObject({
    v: version,
    type: literal('body.hint'),
    state: picklist(['off', 'hint', 'sure']),
    x1: optional(coordinate),
    x2: optional(coordinate),
    y: optional(coordinate),
  }),
  /**
   * A trip of `body.go`. `crouch` comes before each jump, and `walk` before each walk, with where it ends: `look`
   * is the middle of her body there and `landing` the figure, in screen points. `ms` is the longest that the
   * walk takes. On the way, `pause` says that she stopped to look round, and `edge` that she looks down at the
   * end of a window. Then one of the last three ends the trip. `sat`: she ended it sitting down where she was.
   */
  strictObject({
    v: version,
    type: literal('body.trip'),
    id: sequence,
    phase: picklist(['crouch', 'walk', 'pause', 'edge', 'arrived', 'failed', 'interrupted']),
    reason: optional(picklist(TRIP_REASONS)),
    look: optional(strictObject({ x: coordinate, y: coordinate })),
    landing: optional(rectangle),
    ms: optional(bounded(0, 600_000)),
    sat: optional(boolean()),
  }),
  /** The window that she is on came to the front a while ago, and it is still there. */
  strictObject({ v: version, type: literal('body.in-the-way') }),
  /** Her window went out of sight, or is in sight again. */
  strictObject({ v: version, type: literal('body.seen'), seen: boolean() }),
  strictObject({ v: version, type: literal('body.fault'), message: faultText }),
  /**
   * Whether the watch of `body.app-watch` runs now. `observing`: the system tells the watch when a window of
   * Raycast comes. Without that the panel is seen at the next look at the windows.
   */
  strictObject({ v: version, type: literal('body.app-watch'), running: boolean(), observing: optional(boolean()) }),
  /** The panel of Raycast came on the screen. `x` and `y` are its middle. Nothing that is in it is read. */
  strictObject({ v: version, type: literal('body.panel'), x: coordinate, y: coordinate }),
  /** Raycast opened this application. The name is only for the one line that she says. It is never logged. */
  strictObject({ v: version, type: literal('body.app-opened'), name: appName }),
])
export type BodyOutbound = InferOutput<typeof bodyOutboundSchema>

// ---------------------------------------------------------------------------
// Control socket -> main layer. One JSON object per line.
// ---------------------------------------------------------------------------

const settingsPath = pipe(string(), maxLength(1024))
const settingName = pipe(string(), maxLength(64))
const settingText = pipe(string(), maxLength(1000))
const settingValue = union([boolean(), pipe(number(), finite()), settingText, record(settingText, settingText)])

export const controlCommandSchema = variant('type', [
  strictObject({ v: version, type: literal('show') }),
  strictObject({ v: version, type: literal('hide') }),
  strictObject({ v: version, type: literal('home') }),
  strictObject({ v: version, type: literal('size'), scale: bounded(0.1, 4) }),
  /** Shows a bubble. The text is only displayed. It does not go to a model. */
  strictObject({ v: version, type: literal('say'), text }),
  strictObject({ v: version, type: literal('react'), name }),
  /** Does something from the fixed list: a trigger, a face, or an action (see `performances.ts`). */
  strictObject({ v: version, type: literal('act'), name: picklist(ACT_NAMES) }),
  /**
   * Moves the mouth for a line that the sender plays itself, for `durationMs`. 0 stops a mouth that this command
   * started. It is ignored while she is hidden or quiet.
   */
  strictObject({ v: version, type: literal('speak'), durationMs: pipe(number(), integer(), minValue(0), maxValue(600_000)) }),
  /**
   * The connection stays open, and the extension writes one `{"v":1,"event":<word>}` line for each of
   * `CONTROL_EVENTS`. The newest subscriber wins. While there is one, the sender shows the bubble of that event.
   */
  strictObject({ v: version, type: literal('subscribe') }),
  /** A question: the answer is `{"v":1,"ok":true,"state":<word>}` with one of `AIRI_CHAT_STATES`. It changes nothing. */
  strictObject({ v: version, type: literal('airi-state') }),
  /** A question: the answer is `{"v":1,"ok":true,"scale":<number>,"max":<number>}`, her size of now and the largest that her display has room for. It changes nothing. */
  strictObject({ v: version, type: literal('size-state') }),
  /**
   * One question of yours for the official chat. Only Raycast sends it, when you press Return. `text` goes out as
   * it is. This connection gets the lines of `AskEvent` (see `ask.ts`), and closing it takes the question back.
   * `opened`: the sender just opened AIRI, so a chat that has no model yet does not refuse the question.
   */
  strictObject({
    v: version,
    type: literal('ask'),
    protocol: pipe(number(), integer(), minValue(1)),
    text: pipe(string(), minLength(1), maxLength(LIMITS.controlLineBytes)),
    opened: optional(boolean()),
  }),
  /**
   * A question: the answer is `{"v":1,"ok":true,"falls":[{"at":<time>,"reason":<code>}]}` with the latest
   * `FALL_LOG_SIZE` reasons why she left a window, the oldest first. It changes nothing.
   */
  strictObject({ v: version, type: literal('falls') }),
  /**
   * A question: the places that she was put at, whether she stays today, and how the last trip of her own ended.
   * It changes nothing. A place has numbers only: a screen, a distance from its left side, and counts.
   */
  strictObject({ v: version, type: literal('places') }),
  /** A question: whether she listens to the beat now, and whether the permission for it is there. */
  strictObject({ v: version, type: literal('beats') }),
  /**
   * A question for measuring: the answer is `{"v":1,"ok":true,"pid":123}`, the process that draws her, so that
   * `npm run measure:cpu` reads the right one of the renderer processes. The answer also has
   * `"processes":[{"pid":124,"name":"natsume-body"}]`, her background processes, also when she has no page.
   */
  strictObject({ v: version, type: literal('stage-process') }),
  /**
   * A question for measuring: the stage counts for `STATS_MEASURE_MS`, and the answer is
   * `{"v":1,"ok":true,"stats":...}`, a `StageStats`. The answer comes after that time.
   */
  strictObject({ v: version, type: literal('stage-stats') }),
  /**
   * A question for the installer: the answer is `{"v":1,"ok":true,"png":<base64>}`, a picture of what the page of
   * her own window draws. It is not a picture of the screen, so it needs no permission.
   */
  strictObject({ v: version, type: literal('snapshot') }),
  /** She goes to another place now, as if it were time to. The count of the hour does not hold her back. */
  strictObject({ v: version, type: literal('roam') }),
  /**
   * She walks along the edge that she stands on: `by` points to a side, or until the middle of her body is at
   * the screen place `x`. A positive `by` goes to the right. One of the two is given.
   */
  strictObject({ v: version, type: literal('walk'), by: optional(bounded(-700, 700)), x: optional(coordinate) }),
  /**
   * Turns her to a direction by hand, for a test or a picture: the same range as `facing.set`. She goes back to
   * her own directions after a while. It is refused with one of `FACING_REFUSALS` while she cannot be turned.
   */
  strictObject({ v: version, type: literal('facing'), degrees: bounded(-360, 360) }),
  /** Brings the official chat window to the front, as a double click on her does. */
  strictObject({ v: version, type: literal('open-chat') }),
  /**
   * A line in Chinese that she shows and says: the extension finds the Japanese and makes the sound. The
   * sender has checked its own quiet rules. `japanese` is for a sentence that was put together and is in no
   * table. `id` comes back in the voice events of the subscriber.
   */
  strictObject({ v: version, type: literal('line'), id: pipe(sequence, minValue(1)), text, japanese: optional(text) }),
  /** Stops the sound that is heard or on its way. */
  strictObject({ v: version, type: literal('voice-stop') }),
  /** Starts no sound for this long, while the sender sets up the speaker again. */
  strictObject({ v: version, type: literal('voice-hold'), durationMs: pipe(number(), integer(), minValue(0), maxValue(60_000)) }),
  strictObject({ v: version, type: literal('voice-config'), ...voiceConfigEntries }),
  /** The reasons not to speak that only the sender knows, for the lines that the extension makes itself. */
  strictObject({ v: version, type: literal('voice-gate'), muted: boolean(), listening: boolean(), meeting: boolean() }),
  /** A voice command of the sender started: say nothing about an opened application for a moment. */
  strictObject({ v: version, type: literal('app-open-hold') }),
  /** The reasons to be quiet that only the sender knows, for the watchers that moved to the extension. */
  strictObject({ v: version, type: literal('desk'), ...deskFlagEntries }),
  /** The `desktop.*` settings of the sender. What it leaves out is the default. */
  strictObject({ v: version, type: literal('desk-config'), config: deskConfigSchema }),
  /** The menu of her head in the menu bar, when it moved. */
  strictObject({ v: version, type: literal('desk-menu'), ...deskMenuEntries }),
  /** The sender said a line of this kind: it counts for the hour. */
  strictObject({ v: version, type: literal('desk-spent'), kind: pipe(string(), maxLength(32)) }),
  /** The tea of the menu, or "move your wrist": the time at the desk starts anew. */
  strictObject({ v: version, type: literal('desk-event'), name: picklist(senderEventNames), ...deskEventEntries }),
  /** The sender hands over what it keeps of the watchers that are now the extension's. */
  strictObject({ v: version, type: literal('desk-keep'), ...deskKeepEntries }),
  /** The answer to the event `ask` with the same `id`. */
  strictObject({ v: version, type: literal('desk-facts'), id: pipe(sequence, minValue(1)), ...deskFactsEntries }),
  /** A card of the sender, for the line that it just sent. `id` is the ticket of the sender. */
  strictObject({ v: version, type: literal('choices'), id: cardTicket, items: choiceListSchema, ttlMs: cardTtl }),
  strictObject({ v: version, type: literal('choices-close'), id: cardTicket }),
  /** The reminders and events that the sender is done with, so that they are not said again. */
  strictObject({ v: version, type: literal('desk-reminded'), entries: doneListSchema }),
  /** You asked for access: the helper of the extension asks macOS. */
  strictObject({ v: version, type: literal('events-auth'), entity: picklist(agendaEntities) }),
  /** Same list as `moved`, without acknowledging a handoff. */
  strictObject({ v: version, type: literal('moved-status') }),
  /** Hammerspoon asks what to hand over, acknowledging the items in the answer. */
  strictObject({ v: version, type: literal('moved') }),
  /** Where `settings.json` of the sender is, and where it is read while that file does not exist. */
  strictObject({ v: version, type: literal('settings-file'), path: settingsPath, read: optional(settingsPath) }),
  /** The sender changed settings. The extension writes them: it is the only writer of the file. */
  strictObject({ v: version, type: literal('setting-set'), values: record(settingName, settingValue), remove: optional(boundedArray(settingName, 200)) }),
  /** Opens the window of the settings, like the entry of her menu. */
  strictObject({ v: version, type: literal('open-settings') }),
  /** A command of Raycast ran (PRO-1639). It has a name of a fixed list and nothing else, and is only counted. */
  strictObject({ v: version, type: literal('used'), name: picklist(RAYCAST_COMMANDS) }),
  /**
   * Where the voice vocabulary of the sender is, and its private part when there is one. Listening reads both
   * (the item `listen` of `moved`).
   */
  strictObject({ v: version, type: literal('listen-files'), vocabulary: settingsPath, private: optional(settingsPath) }),
  strictObject({
    v: version,
    type: literal('quiet'),
    on: boolean(),
    reason: optional(picklist(['meeting', 'dnd', 'game'])),
  }),
])
export type ControlCommand = InferOutput<typeof controlCommandSchema>

/** The events that a subscriber is told: a tap on the head, a window that closed, a window that shook her off. */
export const CONTROL_EVENTS = ['touch', 'fell', 'shake'] as const
export type ControlEvent = typeof CONTROL_EVENTS[number]

/**
 * What the subscriber is told of the settings window: the size, the voice switch, and whether she is shown, so
 * that Hammerspoon keeps the same; that its old panel is asked for; and that a key in the keychain is new.
 */
export type SettingsEvent
  = | { event: 'local', scale: number, muted?: boolean, hidden?: boolean }
    | { event: 'panel' }
    | { event: 'keys' }

/**
 * What the subscriber is told of the voice. Each `line` ends in `silent`, or in `speaking` and then `spoke`.
 * A line of the extension itself has the id 0.
 */
export type VoiceEvent
  = | { event: 'speaking', id: number, ms: number }
    | { event: 'spoke', id: number }
    | { event: 'silent', id: number }

/**
 * What the subscriber is told of the watchers that moved. `said`: a line of this kind was shown. `mark`: keep
 * this day, so that Hammerspoon can take over again. `ask`: answer with `desk-facts`. `nag`: she just told
 * you to stand up or to eat. `state`: the meeting, do-not-disturb, the game, and the kind of the application
 * in front, for what the sender still does with them.
 */
export type DeskEvent
  = | { event: 'said', kind: string, text?: string }
    | { event: 'mark', key: string, value: string }
    | { event: 'ask', id: number, what: 'greet' | 'bed' | 'back' | 'osu', freshBed?: boolean, quit?: boolean, wrist?: boolean }
    | ({ event: 'cursor' } & OsuCursor)
    | ({ event: 'study' } & StudyKept)
    | ({ event: 'use' } & UseDay)
    | { event: 'request', what: DeskRequest }
    | { event: 'nag', sit: boolean, meal: boolean }
    | ({ event: 'state' } & DeskState)
    /** You picked this item of the menu bar menu. */
    | { event: 'pick', id: string }
    | ({ event: 'reminded' } & DoneEntry)
    | ({ event: 'notify' } & Notice)
    /** What became of a card of the sender: the picked id, or that it went without a pick. */
    | { event: 'choice', id: number, pick?: string, gone?: boolean }

/**
 * What the subscriber is told of listening, while the extension has `listen`. `listen`: whether you are
 * recorded now (`busy`), whether the recorder holds the microphone (`mic`), and where the turn is. `turn` and
 * `react`: a step or a reaction that she showed, for the plugins that follow them. `command`: a command of hers
 * that another part runs. `reload`: reload Hammerspoon.
 */
export type ListenEvent
  = | { event: 'listen', busy: boolean, mic: boolean, phase: string }
    /** `ear`: the step is one where she listens to you. */
    | { event: 'turn', name: string, ear?: boolean }
    /** `text`: the line that goes with it, if any. `feedback`: the name of a feedback of the watchers. */
    | { event: 'react', kind: string, text?: string, feedback?: string }
    | { event: 'command', command: string }
    | { event: 'reload' }

/** Whether the official chat can answer now. See `main/airi-chat-state.ts`. */
export const AIRI_CHAT_STATES = ['idle', 'answering', 'no-model', 'no-session', 'unknown'] as const
export type AiriChatState = typeof AIRI_CHAT_STATES[number]

/** Why a `say` or `speak` did nothing: the `reason` of its answer. */
export const SILENT_REASONS = ['hidden', 'quiet'] as const
export type SilentReason = typeof SILENT_REASONS[number]

/**
 * A `show` that was taken while she stays hidden: the answer is ok, and `blocked` names what hides her. She comes
 * out when it ends.
 */
export const SHOW_BLOCKERS = ['dnd', 'meeting'] as const
export interface ShowBlocked { blocked: typeof SHOW_BLOCKERS[number] }

/** Why `facing` does not turn her now, besides `hidden` and `quiet`. `moving` is a walk or a trip of her own. */
export const FACING_REFUSALS = ['held', 'air', 'sitting', 'moving'] as const
export type FacingRefusal = typeof FACING_REFUSALS[number]

// ---------------------------------------------------------------------------
// Channels: a schema with a size limit
// ---------------------------------------------------------------------------

export const stageInboundChannel = defineChannel('stage-inbound', stageInboundSchema, LIMITS.messageBytes)
export const stageOutboundChannel = defineChannel('stage-outbound', stageOutboundSchema, LIMITS.messageBytes)
export const bodyInboundChannel = defineChannel('body-inbound', bodyInboundSchema, LIMITS.messageBytes)
export const bodyOutboundChannel = defineChannel('body-outbound', bodyOutboundSchema, LIMITS.messageBytes)
export const controlChannel = defineChannel('control', controlCommandSchema, LIMITS.controlLineBytes)
