import type { Guard } from './guard'
import type { Clock, Point, Rect, TimerHandle } from './ports'

import { frameIn } from '../shared/stage-frame'
import { containsPoint, nearRect } from './geometry'

export interface MouseGateOptions {
  clock: Clock
  guard: Guard
  /** The pointer in screen points. It must be cheap and synchronous. */
  getCursor: () => Point
  getBounds: () => Rect
  /** Sets whether the window takes the mouse. `ignore: true` lets a click fall through. */
  setIgnoreMouse: (ignore: boolean) => void
  /** The pointer in window coordinates, on each check without a drag. */
  onPointer?: (local: Point) => void
  /** The time between checks while the pointer is near the window. The default is 16 ms. */
  nearIntervalMs?: number
  /** The time between checks while the pointer is far from the window. The default is 100 ms. */
  farIntervalMs?: number
}

/**
 * Decides, for each pointer move, whether the window takes the mouse or lets it through.
 *
 * The stage reports the rectangles of the body in window coordinates. The window ignores
 * the mouse, with forwarding on, unless the pointer is inside one of these rectangles or
 * a drag is in progress. A change is made only when the answer changes.
 *
 * The check reads the pointer position of the system instead of a mouse event of the
 * stage, because a window that ignores the mouse gets no click to learn from. It does
 * one point test per tick and no other work.
 */
export class MouseGate {
  private rects: readonly Rect[] = []
  private dragging = false
  private game = false
  /** Every click goes through until the pointer was on her once and has left. */
  private pass: { seen: boolean } | undefined
  private ignoring: boolean | undefined
  private timer: TimerHandle | undefined
  private running = false
  private nextDelayMs: number
  private readonly guardedCheck: () => void

  constructor(private readonly options: MouseGateOptions) {
    this.nextDelayMs = options.farIntervalMs ?? 100
    this.guardedCheck = options.guard('mouse-gate', () => {
      this.nextDelayMs = this.check()
    })
  }

  get ignoringMouse(): boolean | undefined {
    return this.ignoring
  }

  /** Game input belongs to the game even over a new hit region or during a hold. */
  setGame(on: boolean): void {
    if (this.game === on)
      return
    this.game = on
    this.dragging = false
    this.pass = undefined
    if (this.running)
      this.guardedCheck()
  }

  setRects(rects: readonly Rect[]): void {
    this.rects = rects
    if (this.running)
      this.guardedCheck()
  }

  setDragging(dragging: boolean): void {
    this.dragging = dragging && !this.game
    if (this.running)
      this.guardedCheck()
  }

  /**
   * She came down by herself, maybe where a click was about to go: clicks go through her until the pointer has
   * been on her and left.
   */
  passUntilLeft(): void {
    if (this.game)
      return
    this.pass = { seen: false }
    if (this.running) {
      this.apply(true)
      this.guardedCheck()
    }
  }

  start(): void {
    if (this.running)
      return
    this.running = true
    // Start by letting every click through, so a window without a body takes nothing.
    this.apply(true)
    this.schedule(this.options.nearIntervalMs ?? 16)
  }

  stop(): void {
    this.running = false
    if (this.timer !== undefined)
      this.options.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  private apply(ignore: boolean): void {
    if (this.ignoring === ignore)
      return
    this.ignoring = ignore
    this.options.setIgnoreMouse(ignore)
  }

  private check(): number {
    if (this.game) {
      this.apply(true)
      return this.options.farIntervalMs ?? 100
    }
    const bounds = this.options.getBounds()
    const cursor = this.options.getCursor()
    const local = { x: cursor.x - bounds.x, y: cursor.y - bounds.y }
    const inside = this.dragging || containsPoint(this.rects, local)
    if (this.pass) {
      if (inside)
        this.pass.seen = true
      // A drag that runs already is left alone.
      if (this.dragging || (!inside && this.pass.seen))
        this.pass = undefined
    }
    this.apply(this.pass !== undefined || !inside)
    if (!this.dragging)
      this.options.onPointer?.(local)
    // Near her frame, not near the window: the room at its sides is mostly empty (see `stage-frame.ts`).
    const frame = frameIn(bounds)
    const near = inside || nearRect({ x: bounds.x + frame.x, y: bounds.y, width: frame.width, height: bounds.height }, cursor, 32)
    return near ? (this.options.nearIntervalMs ?? 16) : (this.options.farIntervalMs ?? 100)
  }

  private schedule(delayMs: number): void {
    if (!this.running)
      return
    this.timer = this.options.clock.setTimeout(() => {
      this.timer = undefined
      if (!this.running)
        return
      this.guardedCheck()
      this.schedule(this.nextDelayMs)
    }, delayMs)
  }
}
