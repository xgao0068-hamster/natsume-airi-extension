import type { Point } from './ports'

interface Sample extends Point {
  /** The time of the pointer event, or the time that the message came when the events have no time. */
  at: number
}

/** A time of a pointer event this far ahead of the time that has passed here is wrong, in milliseconds. */
const MAX_EVENT_LEAD_MS = 10_000

/** The newest samples older than this are not used for the release speed. */
const SPEED_WINDOW_MS = 100
const MAX_SAMPLES = 8
/** The speed limit that the body message accepts. */
const MAX_SPEED = 100_000
/** The time that the window needs to glide, so the grip point comes under the pointer, in milliseconds (the move time of the tokens). */
export const GRIP_GLIDE_MS = 140

/** A pointer slower than this, in points per second, puts her down: it does not throw her. */
export const STILL_POINTER_SPEED = 150

/**
 * The speed that she is let go with: that of the pointer, and that of the swing of her body about it. A swing
 * against a pointer that moves does not take speed away from the throw. A swing under a still pointer does
 * not get to the speed of a throw, so that putting her down stays putting her down.
 */
export function withSway(pointer: Point, sway: { vx: number, vy: number } | undefined, throwSpeed: number): Point {
  if (!sway)
    return pointer
  const still = Math.hypot(pointer.x, pointer.y) < STILL_POINTER_SPEED
  const add = (speed: number, swing: number): number =>
    still || Math.abs(speed) < STILL_POINTER_SPEED || Math.sign(speed) === Math.sign(swing) ? speed + swing : speed
  const x = add(pointer.x, sway.vx)
  const y = add(pointer.y, sway.vy)
  const total = Math.hypot(x, y)
  const share = still && total >= throwSpeed ? (throwSpeed - 1) / total : 1
  return { x: clamp(x * share), y: clamp(y * share) }
}

export interface DragRelease {
  /** Where the window goes, in screen points. */
  position: Point
  /** The speed of the pointer at the release, in points per second. */
  velocity: Point
}

/**
 * Follows a drag: where the window goes for each pointer position, and how fast the
 * pointer moved at the release.
 *
 * The stage reports the pointer in screen points. This class keeps the distance from the
 * pointer to the window corner that the grab had, so the window does not jump.
 * When the stage tells where she is held by (the collar of the carried pose), the distance glides to the
 * one that puts that point under the pointer, in `GRIP_GLIDE_MS`. She is held by the collar, and not by
 * the place that was pressed, and the move does not jump.
 * The speed is a difference of two pointer samples. It is not physics: the body process
 * does the throw.
 *
 * There are two clocks. `now` is the clock of the main layer, and the glide runs on it. The speed runs on the
 * times of the pointer events when the stage gives them: messages that waited arrive together, and their
 * arrival times would make a slow drag look like a fast throw.
 */
export class DragTracker {
  private grabOffset: Point | undefined
  private glide: { from: Point, to: Point, since: number } | undefined
  private samples: Sample[] = []
  private last: Point | undefined
  private pointer: Point | undefined
  /** The two clocks at the start of the drag, when the start had an event time. */
  private origin: { event: number, now: number } | undefined
  private lastEventTime = 0

  get active(): boolean {
    return this.grabOffset !== undefined
  }

  /** Whether the window still moves to the grip point, with or without a move of the pointer. */
  get gliding(): boolean {
    return this.glide !== undefined
  }

  /**
   * Starts a drag. `grip` is the point of the window that she is held by, in window coordinates. Without it the
   * window keeps the distance of the grab.
   */
  start(pointer: Point, windowOrigin: Point, now: number, grip?: Point, eventTime?: number): Point {
    this.grabOffset = { x: pointer.x - windowOrigin.x, y: pointer.y - windowOrigin.y }
    this.glide = grip && Number.isFinite(grip.x) && Number.isFinite(grip.y)
      ? { from: this.grabOffset, to: { x: grip.x, y: grip.y }, since: now }
      : undefined
    const timed = eventTime !== undefined && Number.isFinite(eventTime)
    this.origin = timed ? { event: eventTime, now } : undefined
    this.lastEventTime = timed ? eventTime : 0
    this.samples = [{ ...pointer, at: timed ? eventTime : now }]
    this.pointer = pointer
    this.last = windowOrigin
    return windowOrigin
  }

  /**
   * The time of a sample, or `undefined` for a pointer that must not count for the speed: its event has no
   * time, a time that is not a number, one that goes back, or one that is far ahead of the clock here.
   */
  private sampleTime(now: number, eventTime: number | undefined): number | undefined {
    const origin = this.origin
    if (!origin)
      return now
    if (eventTime === undefined || !Number.isFinite(eventTime) || eventTime < this.lastEventTime)
      return undefined
    if (eventTime - origin.event > now - origin.now + MAX_EVENT_LEAD_MS)
      return undefined
    this.lastEventTime = eventTime
    return eventTime
  }

  /** The distance from the pointer to the window corner at the time `now`. */
  private offsetAt(now: number): Point | undefined {
    const glide = this.glide
    if (!glide)
      return this.grabOffset
    const t = Math.max(0, Math.min(1, (now - glide.since) / GRIP_GLIDE_MS))
    // Ease out: the window comes fast to the pointer and settles.
    const k = 1 - (1 - t) ** 3
    const offset = { x: glide.from.x + (glide.to.x - glide.from.x) * k, y: glide.from.y + (glide.to.y - glide.from.y) * k }
    if (t >= 1) {
      this.grabOffset = offset
      this.glide = undefined
    }
    return offset
  }

  /** Returns the new window origin, or nothing when no drag runs. */
  move(pointer: Point, now: number, eventTime?: number): Point | undefined {
    if (!this.grabOffset)
      return undefined
    const at = this.sampleTime(now, eventTime)
    if (at !== undefined) {
      this.samples.push({ ...pointer, at })
      if (this.samples.length > MAX_SAMPLES)
        this.samples.shift()
    }
    this.pointer = pointer
    return this.follow(now)
  }

  /** The window origin at the time `now` for the pointer that did not move, while the window glides. */
  follow(now: number): Point | undefined {
    const pointer = this.pointer
    if (!this.grabOffset || !pointer)
      return undefined
    const offset = this.offsetAt(now) ?? this.grabOffset
    this.last = { x: pointer.x - offset.x, y: pointer.y - offset.y }
    return this.last
  }

  /**
   * The speed of the pointer, in points per second, from the last samples. With event times it is the speed at
   * the last event. Without them it is the speed at `now`, and zero when the pointer has not moved lately.
   */
  speed(now: number): Point {
    const to = this.origin ? this.lastEventTime : now
    const recent = this.samples.filter(sample => to - sample.at <= SPEED_WINDOW_MS)
    const first = recent[0]
    const final = recent[recent.length - 1]
    if (!first || !final || final.at <= first.at)
      return { x: 0, y: 0 }
    const seconds = (final.at - first.at) / 1000
    return { x: clamp((final.x - first.x) / seconds), y: clamp((final.y - first.y) / seconds) }
  }

  end(pointer: Point, now: number, eventTime?: number): DragRelease | undefined {
    if (!this.grabOffset)
      return undefined
    const before = this.samples[this.samples.length - 1]
    const position = this.move(pointer, now, eventTime) ?? this.last ?? pointer
    // A release without a usable time cannot tell how long the pointer stayed, so it is not a throw.
    const usable = this.samples[this.samples.length - 1] !== before
    const velocity = usable ? this.speed(now) : { x: 0, y: 0 }
    this.cancel()
    return { position, velocity }
  }

  cancel(): void {
    this.grabOffset = undefined
    this.glide = undefined
    this.samples = []
    this.last = undefined
    this.pointer = undefined
    this.origin = undefined
  }
}

function clamp(value: number): number {
  if (!Number.isFinite(value))
    return 0
  return Math.max(-MAX_SPEED, Math.min(MAX_SPEED, value))
}
