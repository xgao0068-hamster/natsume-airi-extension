/**
 * The pure rules for windows: when she may jump on a window by herself, when she may go and sit on a
 * video window, which window is new, and whether two window positions are the same. The tracker that
 * follows the window she stands on is in `window-tracker.ts`.
 */
import type { Rect, WindowRect } from './geometry'

/** The limits for a jump up to a window without being asked. Times are in seconds. */
export const CLIMB = {
  /** She must be left alone at least this long. */
  idle: 600,
  /** At most one such jump in this time. */
  every: 3600,
  /** The check interval. */
  tick: 30,
  /** The user must have used the computer in the last this long. */
  userIdle: 120,
} as const

export interface ClimbState {
  /** The feature switch. It is off by default in the product. */
  on: boolean
  /** The ground she is on: `dock`, `window`, or something else. */
  ground: string
  /** Seconds since she was last touched. */
  herIdle?: number
  /** Seconds since the user last used the computer. */
  userIdle?: number
  /** A meeting or a do-not-disturb mode is on. */
  quiet?: boolean
  fullscreen?: boolean
  gaming?: boolean
  hidden?: boolean
  busy?: boolean
  /** A motion preview is on. A jump would break it, so she does not go, and the time is not recorded. */
  preview?: boolean
  /** The time of the last jump, in seconds. */
  lastClimb?: number
  now: number
}

export type ClimbRefusal
  = | 'off'
    | 'previewing'
    | 'not-on-dock'
    | 'unsuitable'
    | 'busy'
    | 'user-away'
    | 'recently-touched'
    | 'climbed-this-hour'

export type Verdict<R extends string>
  = | { ok: true }
    | { ok: false, reason: R }

/** Whether she may jump up to the front window by herself now. */
export function climbOk(s: ClimbState): Verdict<ClimbRefusal> {
  if (!s.on)
    return { ok: false, reason: 'off' }
  if (s.preview)
    return { ok: false, reason: 'previewing' }
  if (s.ground !== 'dock')
    return { ok: false, reason: 'not-on-dock' }
  if (s.hidden || s.quiet || s.fullscreen || s.gaming)
    return { ok: false, reason: 'unsuitable' }
  if (s.busy)
    return { ok: false, reason: 'busy' }
  if ((s.userIdle ?? 0) > CLIMB.userIdle)
    return { ok: false, reason: 'user-away' }
  if ((s.herIdle ?? 0) < CLIMB.idle)
    return { ok: false, reason: 'recently-touched' }
  if (s.lastClimb !== undefined && s.now - s.lastClimb < CLIMB.every)
    return { ok: false, reason: 'climbed-this-hour' }
  return { ok: true }
}

/** The limits for sitting on a video window. Times are in seconds. */
export const VIDEO = {
  /** The same window is not used again within this time. */
  again: 600,
  /** The check interval. */
  tick: 15,
} as const

export interface VideoState {
  on: boolean
  /** What plays now. `app` is an opaque identifier of the application that plays it. */
  video?: { playing: boolean, app?: string }
  /** The identifier of the front application. */
  front?: string
  fullscreen?: boolean
  quiet?: boolean
  gaming?: boolean
  hidden?: boolean
  busy?: boolean
  preview?: boolean
  /** The ground she is on. */
  ground: string
  /** The id of the window she stands on. */
  onId?: number
  /** The id of the video window. */
  winId?: number
  /** The time when she last sat on this window. */
  seen?: number
  now: number
}

export type VideoRefusal
  = | 'off'
    | 'previewing'
    | 'not-playing'
    | 'not-front'
    | 'unsuitable'
    | 'elsewhere'
    | 'already-on-it'
    | 'seen-recently'

/** Whether she may go and sit on the video window now. */
export function videoOk(s: VideoState): Verdict<VideoRefusal> {
  if (!s.on)
    return { ok: false, reason: 'off' }
  if (s.preview)
    return { ok: false, reason: 'previewing' }
  if (!(s.video && s.video.playing && s.video.app !== undefined))
    return { ok: false, reason: 'not-playing' }
  if (s.front !== s.video.app)
    return { ok: false, reason: 'not-front' }
  if (s.fullscreen || s.quiet || s.gaming || s.hidden || s.busy)
    return { ok: false, reason: 'unsuitable' }
  if (s.ground !== 'dock' && s.ground !== 'window')
    return { ok: false, reason: 'elsewhere' }
  if (s.winId !== undefined && s.onId === s.winId)
    return { ok: false, reason: 'already-on-it' }
  if (s.seen !== undefined && s.now - s.seen < VIDEO.again)
    return { ok: false, reason: 'seen-recently' }
  return { ok: true }
}

/**
 * The front window, when it was not in the previous list. Only the front window counts, so a burst
 * of new windows does not make her turn her head again and again. The first call has no previous list.
 */
export function newFront<T extends Pick<WindowRect, 'id'>>(prevIds: ReadonlySet<number> | undefined, wins: readonly T[]): T | undefined {
  const w = wins[0]
  if (!(w && prevIds) || prevIds.has(w.id))
    return undefined
  return w
}

/**
 * In a native full-screen space, the menu bar can slide in. The application then opens its own toolbar
 * as a separate window in front of the full-screen window. That toolbar is the title bar of the window
 * she stands on, so it does not cover her. `h` allows room for tabs and a bookmarks bar. `top` is the
 * height that the sliding menu bar takes.
 */
export const TOOLBAR = { h: 160, top: 50 } as const

/** Whether `w` is the own toolbar of the window `seat`: the same process, the same left edge and width, short, and at the top. */
export function ownToolbar(seat: WindowRect, w: WindowRect): boolean {
  return seat.pid !== undefined && w.pid === seat.pid && Math.abs(w.x - seat.x) <= 1 && Math.abs(w.w - seat.w) <= 1
    && w.h <= TOOLBAR.h && w.y <= seat.y + TOOLBAR.top
}

/**
 * Whether one window of `front` covers at least half of the area of `seat`. A menu, a notice, the control bar
 * of a player, and a small window stay below that.
 */
export function coversMost(seat: Rect, front: readonly Rect[]): boolean {
  return front.some((w) => {
    const width = Math.min(seat.x + seat.w, w.x + w.w) - Math.max(seat.x, w.x)
    const height = Math.min(seat.y + seat.h, w.y + w.h) - Math.max(seat.y, w.y)
    return width > 0 && height > 0 && width * height * 2 >= seat.w * seat.h
  })
}

/** Whether two positions are nearly the same, by default within 2 points on each of the four numbers. */
export function same(a: Rect | undefined, b: Rect | undefined, tol = 2): boolean {
  return a !== undefined && b !== undefined
    && Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol
}

/** Whether the frame `f` covers the whole screen `full`, within 2 points. A borderless game window does. */
export function covers(f: Rect | undefined, full: Rect | undefined): boolean {
  if (!(f && full))
    return false
  const tol = 2
  return f.x <= full.x + tol && f.y <= full.y + tol && f.x + f.w >= full.x + full.w - tol && f.y + f.h >= full.y + full.h - tol
}

export interface ScreenFacts {
  /** The screen shows a native full-screen space now. */
  inFullscreenSpace: boolean
  fullFrame: Rect
}

export interface FrontFullscreenInput {
  /** The frame of the front window of the front application. */
  frontFrame: Rect | undefined
  /** The screen that holds the frame. */
  screenAt: (frame: Rect) => ScreenFacts | undefined
  mainScreen: () => ScreenFacts | undefined
}

/**
 * Whether the front window is full screen on the screen that it is on, not on the main screen. A
 * second screen can show a full-screen space while the main screen does not.
 */
export function frontFullscreen(input: FrontFullscreenInput): boolean {
  const f = input.frontFrame
  const scr = (f ? input.screenAt(f) : undefined) ?? input.mainScreen()
  return scr !== undefined && (scr.inFullscreenSpace || covers(f, scr.fullFrame))
}
