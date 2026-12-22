import type { Point } from './ports'

interface Sample extends Point {
  at: number
}

/** The newest samples older than this are not used for the release speed. */
const SPEED_WINDOW_MS = 100
const MAX_SAMPLES = 8
/** The speed limit that the body message accepts. */
const MAX_SPEED = 100_000
/** The time that the window needs to glide, so the grip point comes under the pointer, in milliseconds (the move time of the tokens). */
export const GRIP_GLIDE_MS = 140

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
 */
export class DragTracker {
  private grabOffset: Point | undefined
  private glide: { from: Point, to: Point, since: number } | undefined
  private samples: Sample[] = []
  private last: Point | undefined

  get active(): boolean {
    return this.grabOffset !== undefined
  }

  /**
   * Starts a drag. `grip` is the point of the window that she is held by, in window coordinates. Without it the
   * window keeps the distance of the grab.
   */
  start(pointer: Point, windowOrigin: Point, now: number, grip?: Point): Point {
    this.grabOffset = { x: pointer.x - windowOrigin.x, y: pointer.y - windowOrigin.y }
    this.glide = grip && Number.isFinite(grip.x) && Number.isFinite(grip.y)
      ? { from: this.grabOffset, to: { x: grip.x, y: grip.y }, since: now }
      : undefined
    this.samples = [{ ...pointer, at: now }]
    this.last = windowOrigin
    return windowOrigin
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
  move(pointer: Point, now: number): Point | undefined {
    if (!this.grabOffset)
      return undefined
    this.samples.push({ ...pointer, at: now })
    if (this.samples.length > MAX_SAMPLES)
      this.samples.shift()
    const offset = this.offsetAt(now) ?? this.grabOffset
    this.last = { x: pointer.x - offset.x, y: pointer.y - offset.y }
    return this.last
  }

  /** The speed of the pointer now, in points per second, from the last samples. It is zero when the pointer has not moved lately. */
  speed(now: number): Point {
    const recent = this.samples.filter(sample => now - sample.at <= SPEED_WINDOW_MS)
    const first = recent[0]
    const final = recent[recent.length - 1]
    if (!first || !final || final.at <= first.at)
      return { x: 0, y: 0 }
    const seconds = (final.at - first.at) / 1000
    return { x: clamp((final.x - first.x) / seconds), y: clamp((final.y - first.y) / seconds) }
  }

  end(pointer: Point, now: number): DragRelease | undefined {
    if (!this.grabOffset)
      return undefined
    const position = this.move(pointer, now) ?? this.last ?? pointer
    const velocity = this.speed(now)
    this.cancel()
    return { position, velocity }
  }

  cancel(): void {
    this.grabOffset = undefined
    this.glide = undefined
    this.samples = []
    this.last = undefined
  }
}

function clamp(value: number): number {
  if (!Number.isFinite(value))
    return 0
  return Math.max(-MAX_SPEED, Math.min(MAX_SPEED, value))
}
