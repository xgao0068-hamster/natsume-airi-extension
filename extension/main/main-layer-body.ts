import type { BodyInbound, BodyOutbound } from '../shared'
import type { Point } from './ports'
import type { StageWindowPort } from './stage-window'
import { FALL_LOG_SIZE, LIMITS } from '../shared'
import { frameIn } from '../shared/stage-frame'
import { homeBounds, sizeForScale, workAreaFor } from './geometry'

import { IDLE_TICK_HZ, AIR_MOTION_INTERVAL_MS } from './main-layer-types'
import { MainLayerDrag } from './main-layer-drag'
import { outlineAt, placeWindow, rememberPlace } from './screen-fit'

/** What she says when the window under her closes, and when it throws her off. One time in three, the body process decides. */
const LINE_CLOSE = '……掉下来了。'
const LINE_SHAKE = '……喂。'

/** What the body process sends, and what it is told about the world around her. */
export abstract class MainLayerBody extends MainLayerDrag {
  private game = false
  private lastAirMotionAt = Number.NEGATIVE_INFINITY

  /** Moves the window. It returns whether the place changed. */
  private moveWindow(window: StageWindowPort, origin: Point): boolean {
    const bounds = window.getBounds()
    const x = Math.round(origin.x)
    const y = Math.round(origin.y)
    if (x === bounds.x && y === bounds.y) {
      rememberPlace(window, bounds)
      return false
    }
    placeWindow(window, { ...bounds, x, y })
    return true
  }

  /** The watch of Raycast serves two things: the applications that it opens, and its panel. */
  protected startAppWatch(): void {
    if (this.speech?.wantsAppWatch || this.greeting?.enabled)
      this.supervisor?.send({ v: 1, type: 'body.app-watch', on: true })
  }

  protected useInputPanel(window: StageWindowPort): void {
    window.useInputPanel?.(message => this.supervisor?.send(message))
  }

  /**
   * A frame for a window of another size, moved so that the feet of the window of now are where the body has them.
   * The frame says which size it is for. Without that it is taken to be the size that the body was told last.
   */
  private placeForSize(frame: Extract<BodyOutbound, { type: 'body.frame' }>): Extract<BodyOutbound, { type: 'body.frame' }> {
    const told = frame.size ?? this.toldSize
    const window = this.window
    if (!told || !window || window.isDestroyed())
      return frame
    const now = window.getBounds()
    if (told.width === now.width && told.height === now.height)
      return frame
    return { ...frame, x: Math.round(frame.x + (told.width - now.width) / 2), y: Math.round(frame.y + told.height - now.height) }
  }

  protected handleFrame(received: Extract<BodyOutbound, { type: 'body.frame' }>): void {
    const frame = this.placeForSize(received)
    // The reason is kept even when the frame does not move the window.
    if (frame.fell)
      this.falls = [...this.falls, { at: new Date().toISOString(), reason: frame.fell }].slice(-FALL_LOG_SIZE)
    this.fullscreen = frame.fullscreen === true
    const window = this.window
    if (!window || window.isDestroyed() || this.drag.active)
      return
    // The frame position is the top left corner of the window, in the size of now.
    this.moveWindow(window, { x: frame.x, y: frame.y })
    // She keeps her balance on a window that moves. A quiet character adds nothing.
    if (frame.jolt && !this.calmFlag().calm)
      this.postToStage({ v: 1, type: 'motion.jolt', vx: frame.jolt.vx, vy: frame.jolt.vy })
    if (frame.events.includes('landed'))
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
    this.showMotion(frame)
    // The window is at its new place: the stage gets the frame of the step that goes with it.
    this.showWalk(frame.walk)
    this.roaming?.frame(frame)
    if (frame.events.includes('ledge-gone'))
      this.director.ledgeGone()
    this.reactToFall(frame)
    this.showLines(frame.events)
    // The left side of the frame is kept, so that the file means the same for a window with any room at its sides.
    if (frame.standingOn.kind === 'dock') {
      const size = sizeForScale(this.scale)
      const left = frame.x + frameIn(size).x
      const centerY = frame.y + size.height / 2
      if (left !== this.savedDockX || centerY !== this.savedDockY) {
        this.savedDockX = left
        this.savedDockY = centerY
        this.queuePlacementSave()
      }
    }
    if (frame.standingOn.kind !== 'air')
      this.followScreen()
  }

  /** Tells the stage how she walks now, and once that she no longer does. */
  private showWalk(walk: Extract<BodyOutbound, { type: 'body.frame' }>['walk']): void {
    if (walk)
      this.postToStage({ v: 1, type: 'walk.set', dir: walk.dir, phase: walk.phase, speed: walk.speed, loop: walk.loop, pace: walk.pace })
    else if (this.walking)
      this.postToStage({ v: 1, type: 'walk.set', dir: 0 })
    this.walking = walk !== undefined
  }

  /** The line of the seat goes on to the stage. The body process sends it only while she is held. */
  protected handleHint(hint: Extract<BodyOutbound, { type: 'body.hint' }>): void {
    if (!this.drag.active && hint.state !== 'off')
      return
    this.postToStage({
      v: 1,
      type: 'seat.hint',
      state: hint.state,
      ...(hint.x1 === undefined ? {} : { x1: hint.x1 }),
      ...(hint.x2 === undefined ? {} : { x2: hint.x2 }),
      ...(hint.y === undefined ? {} : { y: hint.y }),
    })
  }

  protected handleBodyRestarted(): void {
    const window = this.window
    if (!window || window.isDestroyed())
      return
    this.cancelDrag()
    this.showWalk(undefined)
    this.roaming?.bodyRestarted()
    this.fullscreen = false
    this.unseen = false
    // The body does not know where it was. The window goes home on its display, and the body ticks slowly again.
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), window.getBounds())
    placeWindow(window, homeBounds(area, this.scale))
    this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
    this.lastWorldKey = undefined
    this.sendWorld()
    this.syncGame(true)
  }

  /** Tells the body process the place it lives in: the screens, the window, and the drawn body in it. */
  protected sendWorld(): void {
    const window = this.window
    const figure = this.figure
    if (!window || window.isDestroyed() || !figure || !this.supervisor)
      return
    const bounds = window.getBounds()
    // The size of the window and the outline in it must be of one time. The window may have a new size that the stage
    // has not measured her in yet: the outline is then scaled to it, so nothing waits for the stage.
    const measured = { figure, sit: this.poses.sit, stride: this.stride }
    const outline = this.figureSize ? outlineAt(measured, this.figureSize, bounds) : measured
    const workArea = this.deps.display.getWorkArea()
    const workAreas = this.deps.display.getWorkAreas().slice(0, LIMITS.displays)
    const displayBounds = this.deps.display.getDisplayBounds?.().slice(0, LIMITS.displays)
    const displayRates = this.deps.display.getDisplayRates?.().slice(0, LIMITS.displays)
      .map(rate => Number.isFinite(rate) ? Math.max(0, Math.min(1000, rate)) : 0)
    const ownWindowId = window.nativeId?.()
    const message: BodyInbound = {
      v: 1,
      type: 'body.world',
      workArea: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height },
      // With one display `workArea` says it all.
      ...(workAreas.length > 1 ? { workAreas: workAreas.map(area => ({ x: area.x, y: area.y, width: area.width, height: area.height })) } : {}),
      ...(displayBounds?.length ? { displayBounds } : {}),
      ...(displayRates?.length ? { displayRates } : {}),
      windowWidth: bounds.width,
      windowHeight: bounds.height,
      windowX: bounds.x,
      windowY: bounds.y,
      figure: { x: outline.figure.x, y: outline.figure.y, width: outline.figure.width, height: outline.figure.height },
      ...(outline.stride === undefined ? {} : { stride: outline.stride }),
      ...(outline.sit ? { sit: { seatY: outline.sit.seatY, bottom: outline.sit.bottom } } : {}),
      ...(ownWindowId === undefined ? {} : { ownWindowId }),
    }
    // The window place is only for the first world. A later one that differs in nothing else is not sent again.
    const key = JSON.stringify({ ...message, windowX: 0, windowY: 0 })
    if (key === this.lastWorldKey)
      return
    this.lastWorldKey = key
    this.toldSize = { width: bounds.width, height: bounds.height }
    this.supervisor.send(message)
  }

  /** Tells the body process whether a game is in front. `force` sends it again, for a new process. */
  protected syncGame(force = false): void {
    const game = this.quietReasons.has('game') || this.deskQuiet.has('game')
    // A new process starts without a game, so `force` only matters when a game is on.
    if (game === this.game && !(force && game))
      return
    this.game = game
    this.supervisor?.send({ v: 1, type: 'body.game', on: game })
  }

  private showMotion(frame: Extract<BodyOutbound, { type: 'body.frame' }>): void {
    if (frame.standingOn.kind === 'air') {
      const now = this.deps.clock.now()
      // A hit is not held back: it comes in one frame only.
      if (frame.impact || this.motion !== 'air' || now - this.lastAirMotionAt >= AIR_MOTION_INTERVAL_MS) {
        this.lastAirMotionAt = now
        this.setMotion('air', frame.vx, frame.vy, false, frame.impact, frame.eta, frame.own)
      }
      return
    }
    if (frame.sitting) {
      // She sits on a window that she was put on by hand. The sit pose shows, and the board when she sits below the edge.
      if (this.motion !== 'sitting' || this.board !== frame.sitting.below)
        this.setMotion('sitting', undefined, undefined, frame.sitting.below, undefined, undefined, frame.own)
      return
    }
    if (frame.impact?.kind === 'land') {
      this.setMotion('landing', undefined, undefined, false, frame.impact, undefined, frame.own)
      return
    }
    // Sitting does not come from the air: a window that closes under her, a game, or a restart of the body ends it here.
    if (this.motion !== 'standing')
      this.setMotion(frame.events.includes('landed') ? 'landing' : 'standing', undefined, undefined, false, undefined, undefined, frame.own)
  }

  /** The window under her feet is gone, or it shook her off. She is startled or angry, with or without a line. */
  private reactToFall(frame: { events: readonly string[], standingOn: { kind: string } }): void {
    // A move to the Dock also leaves the window. That is no fall.
    if (frame.events.includes('left-window') && frame.standingOn.kind !== 'dock')
      this.director.trigger(frame.events.includes('pushed') ? 'shakenOff' : 'windowClosed')
  }

  /** The line of a window that closed or shook her off. The body process picks the one time in three. */
  private showLines(events: readonly string[]): void {
    if (this.quiet)
      return
    if (events.includes('say-close')) {
      if (!this.publish('fell'))
        this.postToStage({ v: 1, type: 'bubble.show', text: LINE_CLOSE })
      this.director.trigger('windowClosed')
    }
    if (events.includes('say-shake')) {
      if (!this.publish('shake'))
        this.postToStage({ v: 1, type: 'bubble.show', text: LINE_SHAKE })
      this.director.trigger('shakenOff')
    }
  }
}
