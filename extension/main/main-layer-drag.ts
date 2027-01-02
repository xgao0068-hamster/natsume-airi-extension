import type { BodyInbound, BodyOutbound } from '../shared'
import type { BodyState } from './director'
import type { Point, Rect, TimerHandle } from './ports'
import type { StageWindowPort } from './stage-window'
import { THROW_SPEED } from '../shared/performances'
import { feetIn, frameIn } from '../shared/stage-frame'
import { withSway } from './drag-tracker'
import { containsPoint, sizeForScale, windowAt } from './geometry'

import { AIR_MOTION_INTERVAL_MS } from './main-layer-types'
import { MainLayerReaction } from './main-layer-reaction'

const ACTIVE_TICK_HZ = 60
/** The pointer goes to the body process at most this often while she is held, in milliseconds. About 60 times a second. */
const DRAG_REPORT_INTERVAL_MS = 16
/** The window is moved this often while it glides to the grip point under a pointer that does not move. */
const GLIDE_TICK_MS = 16
/** A pointer with no move for this long is still, and the sway ends. */
const STILL_AFTER_MS = 100

/** Dragging her, the pose for what she does, and the mouse in a game. */
export abstract class MainLayerDrag extends MainLayerReaction {
  /** The pointer of the drag that runs. */
  private dragPointer: Point | undefined
  private glideTimer: TimerHandle | undefined
  private stillTimer: TimerHandle | undefined
  /** The stage was last told a speed of the pointer that is not zero. */
  private swaying = false
  private lastDragReportAt = Number.NEGATIVE_INFINITY
  private lastHeldMotionAt = Number.NEGATIVE_INFINITY

  /** Tells the body process to stand on the Dock where the window is, so it does not go on holding or seating her. */
  protected sendHome(): void {
    const window = this.window
    if (!window || window.isDestroyed())
      return
    const { x, y } = this.feet()
    this.supervisor?.send({ v: 1, type: 'body.home', feetX: x, feetY: y })
  }

  protected handleDrag(window: StageWindowPort, phase: 'start' | 'move' | 'end', pointer: Point, time?: number, sway?: { vx: number, vy: number }): void {
    const now = this.deps.clock.now()
    if (phase === 'start') {
      // Before the window moves: where she is taken from.
      this.roaming?.dragStarted()
      this.usage?.count('lift')
      const feet = this.feet()
      this.stopDrag()
      this.anchor = feet
      // She is held by the collar of the carried pose: her feet glide until that point is under the pointer.
      const grip = this.shape()?.grip
      const inside = feetIn(sizeForScale(this.scale))
      this.drag.start(pointer, feet, now, grip && { x: grip.x - inside.x, y: grip.y - inside.y }, time)
      this.dragPointer = pointer
      this.lastDragReportAt = Number.NEGATIVE_INFINITY
      this.gate?.setDragging(true)
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: ACTIVE_TICK_HZ })
      this.callBody({ v: 1, type: 'body.grab', x: pointer.x, y: pointer.y, feetX: feet.x, feetY: feet.y })
      this.setMotion('held')
      if (this.drag.gliding)
        this.glide(window)
      return
    }
    if (phase === 'move') {
      const origin = this.drag.move(pointer, now, time)
      if (origin) {
        this.dragPointer = pointer
        this.moveDragged(window, origin, pointer)
        this.reportDrag(window, pointer, now)
        this.waitForStill()
      }
      return
    }
    this.clearDragTimers()
    const release = this.drag.end(pointer, now, time)
    this.dragPointer = undefined
    this.gate?.setDragging(false)
    // Without a body process nobody throws her. She stays where the pointer left her.
    if (!this.supervisor)
      this.setMotion('standing')
    if (!release)
      return
    this.moveDragged(window, release.position, pointer)
    const placed = this.feet()
    const velocity = withSway(release.velocity, sway, THROW_SPEED)
    this.roaming?.released(Math.hypot(velocity.x, velocity.y))
    this.callBody({
      v: 1,
      type: 'body.release',
      vx: velocity.x,
      vy: velocity.y,
      feetX: placed.x,
      feetY: placed.y,
      x: pointer.x,
      y: pointer.y,
    })
  }

  /**
   * While she is held, the body process gets the pointer and her feet (to look for a seat), and the stage gets the
   * speed of the pointer (for the sway). Both at most about 60 times a second, and the stage at most every 33 ms.
   */
  private reportDrag(window: StageWindowPort, pointer: Point, now: number): void {
    if (!this.reportPlace(pointer, now))
      return
    if (now - this.lastHeldMotionAt >= AIR_MOTION_INTERVAL_MS) {
      this.lastHeldMotionAt = now
      const speed = this.drag.speed(now)
      this.swaying = speed.x !== 0 || speed.y !== 0
      this.setMotion('held', speed.x, speed.y)
    }
  }

  /** Sends the pointer and her feet to the body process. It returns `false` when the last time is too near. */
  private reportPlace(pointer: Point, now: number): boolean {
    if (now - this.lastDragReportAt < DRAG_REPORT_INTERVAL_MS)
      return false
    this.lastDragReportAt = now
    const feet = this.feet()
    this.supervisor?.send({ v: 1, type: 'body.drag', x: pointer.x, y: pointer.y, feetX: feet.x, feetY: feet.y })
    return true
  }

  /** A pointer that stays sends nothing, so the window goes on to the grip point on a timer. */
  private glide(window: StageWindowPort): void {
    this.glideTimer = this.deps.clock.setTimeout(this.guard('drag-glide', () => {
      this.glideTimer = undefined
      const pointer = this.dragPointer
      if (this.disposed || window !== this.window || !pointer)
        return
      const now = this.deps.clock.now()
      const origin = this.drag.follow(now)
      if (origin && this.moveDragged(window, origin, pointer))
        this.reportPlace(pointer, now)
      if (this.drag.gliding)
        this.glide(window)
    }), GLIDE_TICK_MS)
  }

  /** When the pointer stops, the stage is told a speed of zero, so the body comes back upright. */
  private waitForStill(): void {
    this.clearTimer(this.stillTimer)
    this.stillTimer = this.deps.clock.setTimeout(this.guard('drag-still', () => {
      this.stillTimer = undefined
      if (!this.drag.active || !this.swaying)
        return
      this.swaying = false
      this.setMotion('held', 0, 0)
    }), STILL_AFTER_MS)
  }

  private clearDragTimers(): void {
    this.clearTimer(this.glideTimer)
    this.clearTimer(this.stillTimer)
    this.glideTimer = undefined
    this.stillTimer = undefined
    this.swaying = false
  }

  protected stopDrag(): void {
    this.clearDragTimers()
    this.drag.cancel()
    this.dragPointer = undefined
  }

  /** Moves her during a drag. It returns whether the window had to move. */
  private moveDragged(window: StageWindowPort, feet: Point, pointer: Point): boolean {
    const frame = windowAt(feet, this.scale)
    const highest = this.dragTop(frame, pointer) + feetIn(frame).y
    // Only the drag moves the window now, and one move is cheap: it is where the last move put it.
    return this.placeStage(window, { x: feet.x, y: Math.max(feet.y, highest) }, windowAt(this.feet(), this.scale))
  }

  /**
   * The highest place of a dragged window: the top of the display of the pointer. A panel window can go above
   * the screen, where her head and the line of the seat are not seen. A display with another one above it has
   * no such limit, so she can be carried up to that one.
   */
  private dragTop(frame: Rect, pointer: Point): number {
    const displays = this.deps.display.getDisplayBounds?.() ?? []
    const display = displays.find(bounds => containsPoint([bounds], pointer))
    if (!display)
      return Number.NEGATIVE_INFINITY
    // The room at the sides of the window has nothing of her in it.
    const inner = frameIn(frame)
    const above = displays.some(other => other.y + other.height <= display.y + 1
      && other.x < frame.x + inner.x + inner.width && frame.x + inner.x < other.x + other.width)
    return above ? Number.NEGATIVE_INFINITY : display.y
  }

  /** Sends a call to the body and drops the answer if it is late. The main layer never waits for it. */
  private callBody(message: BodyInbound): void {
    void this.supervisor?.call(message, answer => answer.type === 'body.frame')
  }

  /** Hiding or losing the input panel can end a hold without a matching mouse up. */
  protected cancelDrag(): boolean {
    if (!this.drag.active)
      return false
    this.stopDrag()
    this.gate?.setDragging(false)
    this.setMotion('standing')
    return true
  }

  /** Keep the delay here so replacing a stage cannot shorten it. */
  protected syncGameMouse(): void {
    if (!this.inGame) {
      if (this.mouseBlockedByGame && this.resumeMouseTimer === undefined) {
        this.resumeMouseTimer = this.deps.clock.setTimeout(this.guard('resume-mouse', () => {
          this.resumeMouseTimer = undefined
          this.mouseBlockedByGame = false
          this.gate?.setGame(false)
        }), 1000)
      }
      return
    }
    this.clearTimer(this.resumeMouseTimer)
    this.resumeMouseTimer = undefined
    if (this.mouseBlockedByGame)
      return
    this.mouseBlockedByGame = true
    this.gate?.setGame(true)
    const held = this.cancelDrag()
    if (held)
      this.sendHome()
    if (held || this.activeMenu !== undefined) {
      this.activeMenu = undefined
      // No bounds resets the native press and cancels AppKit menu tracking.
      const windowId = this.window?.nativeId?.()
      if (windowId)
        this.supervisor?.send({ v: 1, type: 'body.input-panel', windowId, ignore: true })
    }
  }

  /** Shows the pose for what the body does: held, sitting, in the air, landing, or standing. */
  protected setMotion(
    state: 'standing' | 'held' | 'sitting' | 'air' | 'landing',
    vx?: number,
    vy?: number,
    board = false,
    impact?: Extract<BodyOutbound, { type: 'body.frame' }>['impact'],
    eta?: number,
    own = false,
  ): void {
    // Only a seat that you gave her: her own trips are not your use of it.
    if (state === 'sitting' && this.motion !== 'sitting' && !own)
      this.usage?.count('sit')
    this.motion = state === 'landing' ? 'standing' : state
    // The stage ends a walk by itself when she does anything but stand.
    if (this.motion !== 'standing')
      this.walking = false
    this.board = state === 'sitting' && board
    this.director.motion(state satisfies BodyState, vx, vy, impact, own)
    this.postToStage({
      v: 1,
      type: 'motion.set',
      state,
      ...(vx === undefined ? {} : { vx }),
      ...(vy === undefined ? {} : { vy }),
      ...(state === 'sitting' ? { board } : {}),
      ...(impact === undefined ? {} : { impact }),
      ...(eta === undefined ? {} : { eta }),
      ...this.calmFlag(),
    })
    // Held and in the air, she does not move to a song.
    this.accompany.refresh()
  }
}
