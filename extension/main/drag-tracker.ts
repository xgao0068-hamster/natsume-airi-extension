import type { Point } from './ports'

interface Sample extends Point {
  at: number
}

/** The newest samples older than this are not used for the release speed. */
const SPEED_WINDOW_MS = 100
const MAX_SAMPLES = 8
/** The speed limit that the body message accepts. */
const MAX_SPEED = 100_000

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
 * The speed is a difference of two pointer samples. It is not physics: the body process
 * does the throw.
 */
export class DragTracker {
  private grabOffset: Point | undefined
  private samples: Sample[] = []
  private last: Point | undefined

  get active(): boolean {
    return this.grabOffset !== undefined
  }

  start(pointer: Point, windowOrigin: Point, now: number): Point {
    this.grabOffset = { x: pointer.x - windowOrigin.x, y: pointer.y - windowOrigin.y }
    this.samples = [{ ...pointer, at: now }]
    this.last = windowOrigin
    return windowOrigin
  }

  /** Returns the new window origin, or nothing when no drag runs. */
  move(pointer: Point, now: number): Point | undefined {
    if (!this.grabOffset)
      return undefined
    this.samples.push({ ...pointer, at: now })
    if (this.samples.length > MAX_SAMPLES)
      this.samples.shift()
    this.last = { x: pointer.x - this.grabOffset.x, y: pointer.y - this.grabOffset.y }
    return this.last
  }

  end(pointer: Point, now: number): DragRelease | undefined {
    if (!this.grabOffset)
      return undefined
    const position = this.move(pointer, now) ?? this.last ?? pointer
    const recent = this.samples.filter(sample => now - sample.at <= SPEED_WINDOW_MS)
    const first = recent[0]
    const final = recent[recent.length - 1]
    let velocity: Point = { x: 0, y: 0 }
    if (first && final && final.at > first.at) {
      const seconds = (final.at - first.at) / 1000
      velocity = {
        x: clamp((final.x - first.x) / seconds),
        y: clamp((final.y - first.y) / seconds),
      }
    }
    this.grabOffset = undefined
    this.samples = []
    this.last = undefined
    return { position, velocity }
  }

  cancel(): void {
    this.grabOffset = undefined
    this.samples = []
    this.last = undefined
  }
}

function clamp(value: number): number {
  if (!Number.isFinite(value))
    return 0
  return Math.max(-MAX_SPEED, Math.min(MAX_SPEED, value))
}
