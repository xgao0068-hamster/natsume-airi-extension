import type { Deform, FigureTransform, Point, Support } from './figure-motion'
import type { Streak } from './speed-lines'

import { StageModelHooks } from './stage-model-hooks'

import { contactShadow } from './shadow'
import { turnAlignment } from './crossfade'
import { BELT, BODY_KEYS, createDeform, deformSpecOf, DESIGN_SIZE, figureTransform, IDENTITY, isStill, keepInWindow, pivotOf, REDUCED_FIGURE_SCALE, transformPoint, turnAbout } from './figure-motion'
import { supportBody } from './skeleton'
import { seatHang } from './pendulum'
import { createInertia } from './inertia'
import { followHead, headViewOf, layoutSymbols } from './symbols'

/**
 * The layer of `StageScene` that moves the whole character: the figure, her shadow, what the physics and the springs
 * feel of it, and the comic marks.
 */

export abstract class StageFigure extends StageModelHooks {
  private readonly inertia = createInertia()
  /** The point that she turns and scales about now. */
  private figurePivot: Point = { x: 0, y: 0 }
  protected shadowOn = true

  /** Moves the springs of the skirt by what her waist and her window do. */
  protected updateCloth(): void {
    const body = this.bodyRect
    // Nothing draws the springs in the low tier, so they rest and ask for no frames.
    if (!body || this.calm || !this.skirtOn || !this.shown?.cloth || !this.rates.extras) {
      this.clothSwing.stop()
      return
    }
    const scale = this.size.height / DESIGN_SIZE.height
    // The skirt hangs from her belt, so it feels what really moves her belt: a hop, a slide, her upper body
    // going down. A turn about the belt leaves it where it is, so the turn goes to the skirt by itself.
    const waist = { x: body.x + body.width / 2, y: body.y + body.height * (1 - BELT) }
    const now = transformPoint(this.figureNow, this.figurePivot, this.deform ? this.deform(waist) : waist)
    const speed = this.previewPose?.wind ? { x: this.previewPose.wind, y: 0 } : this.windowSpeed
    this.clothSwing.step({
      nowMs: this.frameTime,
      moved: { x: (now.x - waist.x) / scale, y: (now.y - waist.y) / scale },
      speed: { x: speed.x / scale, y: speed.y / scale },
      turn: this.figureNow.bend + (this.figureNow.shift ?? 0),
    })
  }

  /** The short lines of a throw, a spin, or a sneeze for this frame. */
  private streaksNow(): Streak[] {
    const body = this.bodyRect
    const head = this.restHead()
    if (!body || !head || !this.streaksOn || this.reducedMotion || this.calm || !this.rates.extras) {
      this.speedLines.clear()
      return []
    }
    const mouth = { x: head.x, y: head.eye + (head.chin - head.eye) * 0.6 }
    return this.speedLines.step({
      nowMs: this.frameTime,
      velocity: this.thrown.airborne ? this.airSpeed : { x: 0, y: 0 },
      turned: this.turnedFast,
      burst: this.burst,
      body: { ...body, x: body.x + this.figureNow.x, y: body.y + this.figureNow.y },
      mouth: followHead(head, this.values, this.figureNow, this.figurePivot, this.shownDeform)(mouth),
      scale: this.size.height / DESIGN_SIZE.height,
    })
  }

  /** Moves the pendulum of the hair by what the head did. It is for the next frame. */
  protected updateHair(): void {
    const head = this.restHead()
    const seen = this.hairHead
    if (!head || !seen)
      return
    const now = transformPoint(this.figureNow, this.figurePivot, this.deform ? this.deform(seen.now) : seen.now)
    // During a play the hair moves with her head and does not swing on its own: the springs are told that
    // she stands, so a swing that was there comes to rest.
    const stands = this.gameMode
    this.hairSwing.step({
      nowMs: this.frameTime,
      moved: stands ? { x: 0, y: 0 } : { x: now.x - seen.rest.x, y: now.y - seen.rest.y },
      speed: stands ? { x: 0, y: 0 } : this.previewPose?.wind ? { x: this.previewPose.wind, y: 0 } : this.windowSpeed,
      headHeight: head.chin - head.top,
      lift: stands ? 0 : this.previewPose?.lift || this.thrown.lift,
    })
  }

  // ---------------------------------------------------------------------------
  // The motion of the whole character, and the comic marks
  // ---------------------------------------------------------------------------

  /**
   * Puts the offsets of the frame on the container of the models, and sets the turn at the belt that the draw
   * and the hit mask use. The hit mask reads the meshes where they are drawn, so it moves with her. Her figure, which the
   * main layer stands on the ground, stays as it is.
   */
  protected applyFigure(): void {
    const { bodyRect, geometry, size } = this
    const pose = this.shown?.pose ?? 'standing'
    const support: Support = pose === 'sit' ? 'seat' : pose === 'carry' ? 'grip' : this.thrown.airborne ? 'air' : 'feet'
    let next: Readonly<FigureTransform> = IDENTITY
    let deform: Deform | undefined
    if (bodyRect) {
      // A sitting body reaches down to the soles of the sit pose.
      const rect = support === 'seat' && geometry ? { ...bodyRect, height: geometry.sit.bottom - bodyRect.y } : bodyRect
      this.figurePivot = pivotOf(support, rect, geometry)
      const spec = deformSpecOf(support, rect, geometry)
      const offsets = supportBody(this.frame.body, support, this.performer.deepDip)
      if (this.swapDown && !this.reducedMotion) {
        // Gestures already have their own deeper dip. Never add the two.
        if (support === 'feet' || support === 'seat')
          offsets.dip = Math.max(offsets.dip ?? 0, 0.012 * this.swapDown)
        if (this.awaiting && this.shown && this.currentFit && support === 'feet') {
          const { feet, upper } = turnAlignment(this.shown.angle.yawDeg, this.awaiting.loaded.angle.yawDeg)
          const scale = this.currentFit.scale * DESIGN_SIZE.height / size.height * this.swapDown
          offsets.x = (offsets.x ?? 0) + feet * scale
          offsets.sway = (offsets.sway ?? 0) + (upper - feet) * scale
        }
      }
      if (support === 'feet' && this.walkLook.tilt !== 0)
        offsets.tilt = (offsets.tilt ?? 0) + this.walkLook.tilt
      for (const key of BODY_KEYS) {
        const added = this.grooveFrame.body[key]
        if (added !== undefined)
          offsets[key] = (offsets[key] ?? 0) + added
      }
      if (support === 'feet' && this.breathFrame?.shift)
        offsets.shift = (offsets.shift ?? 0) + this.breathFrame.shift
      const thrown = supportBody(this.thrown.body, support, false)
      if (this.previewPose?.bend)
        offsets.bend = (offsets.bend ?? 0) + this.previewPose.bend
      for (const key of BODY_KEYS) {
        const added = thrown[key]
        if (added !== undefined)
          offsets[key] = (offsets[key] ?? 0) + added
      }
      const share = this.reducedMotion ? REDUCED_FIGURE_SCALE : 1
      if (this.weight.hang !== 0)
        offsets.tilt = (offsets.tilt ?? 0) + this.weight.hang * 180 / Math.PI * share
      if (support === 'feet' || support === 'seat') {
        if (this.weight.lean !== 0)
          offsets.shift = (offsets.shift ?? 0) + this.weight.lean * share * 0.42
        // A knee under 0 gives: her upper body goes down.
        if (this.weight.knee !== 0)
          offsets.dip = (offsets.dip ?? 0) - this.weight.knee * share
      }
      // The lean of a walk bends her over her feet. It goes on while she turns back, as it comes out.
      const walkBend = support === 'feet' ? Math.max(-1.8, Math.min(1.8, this.walkLook.bend)) : 0
      if (walkBend !== 0)
        offsets.bend = (offsets.bend ?? 0) + walkBend
      // While she walks, only her window moves her: a shift of the figure would slide her feet. The bend of her
      // lean moves nothing near them.
      const wanted = figureTransform(this.walkLook.walking ? { bend: walkBend } : offsets, size.height, support, rect.width, rect.height)
      // At rest nothing is corrected: she stays where she stands.
      next = isStill(wanted) ? IDENTITY : keepInWindow(wanted, this.figurePivot, rect, size, { spec, free: support === 'air', pinned: support === 'grip' })
      if (this.onBoard && support === 'seat' && geometry)
        this.hang = seatHang(bodyRect, geometry.sit.seatY)
      // The swing turns her and the seat by the same angle about the same point.
      if (this.weight.swing !== 0 && this.onBoard && support === 'seat' && this.hang)
        next = turnAbout(next, this.figurePivot, this.hang, this.weight.swing)
      deform = createDeform(spec, next.bend, next.dip, next.sway, next.shift)
      this.bendOf = { spec, bend: next.bend }
    }
    this.figureNow = next
    this.deform = deform
    this.followLean(support === 'feet' ? this.walkLook.bendBase : 0)
    this.applyShadow(support)
    const origin = isStill(next) ? { x: 0, y: 0 } : this.figurePivot
    this.figure.pivot.set(origin.x, origin.y)
    // A weight transfer is a translation for all but the legs. Move the
    // container once, leaving the logical pose for shadows, hair and marks.
    this.transfer = support === 'feet' && !next.sway && !next.bend && !this.headDrop(this.shown?.pose)
      ? deform?.arm?.({ x: 0, y: 0 })
      : undefined
    const placement = this.transfer ? transformPoint(next, { x: 0, y: 0 }, this.transfer) : next
    this.figure.position.set(origin.x + placement.x, origin.y + placement.y)
    this.figure.rotation = next.angle
  }

  /**
   * The bubble keeps off her face where the lean of a walk has taken it. It is placed again when the face has
   * moved by a whole point, which the rock of the steps is left out of.
   */
  private followLean(bendDeg: number): void {
    const { bodyRect, faceRect } = this
    let shift = 0
    if (bendDeg !== 0 && bodyRect && faceRect) {
      const center = { x: faceRect.x + faceRect.width / 2, y: faceRect.y + faceRect.height / 2 }
      const bent = createDeform(deformSpecOf('feet', bodyRect, undefined), bendDeg * Math.PI / 180)
      shift = bent ? Math.round(bent(center).x - center.x) : 0
    }
    if (shift === this.faceShift)
      return
    this.faceShift = shift
    this.options.onGeometry()
  }

  private applyShadow(support: Support): void {
    const { bodyRect, geometry, size } = this
    // Her pose may still be loading, or she may be calm in the air: the state of her body says that she is off the ground.
    const off = this.motion.state === 'held' || this.motion.state === 'air'
    const wanted = this.shadowOn && !off && bodyRect
      ? contactShadow({
          support,
          onBoard: this.onBoard,
          surface: this.options.surface(),
          body: bodyRect,
          seatY: geometry?.sit.seatY,
          transform: this.figureNow,
          pivot: this.figurePivot,
          deform: this.shownDeform,
          window: size,
        })
      : undefined
    this.options.onShadow(this.shadowFade.step(wanted, this.frameTime))
  }

  /** What the physics of the models feels of the figure and the flight. It is for the next frame. */
  protected updateInertia(): void {
    const head = this.restHead()
    if (!head)
      return
    const rest = { x: head.x, y: (head.top + head.chin) / 2 }
    const deform = this.shownDeform
    const now = transformPoint(this.figureNow, this.figurePivot, deform ? deform(rest) : rest)
    this.push = this.inertia.step({
      nowMs: this.frameTime,
      head: { x: now.x - rest.x, y: now.y - rest.y },
      flight: this.thrown.airborne ? this.airSpeed : { x: 0, y: 0 },
    })
  }

  protected drawSymbols(): void {
    const active = this.symbols.step(this.frameTime)
    const head = active.length > 0 ? this.restHead() : undefined
    const marks = head
      ? layoutSymbols(active, {
          nowMs: this.frameTime,
          head,
          view: headViewOf(this.shown?.angle.yawDeg ?? 0),
          window: this.size,
          follow: followHead(head, this.values, this.figureNow, this.figurePivot, this.shownDeform),
          feet: this.bodyRect ? { x: this.bodyRect.x + this.bodyRect.width / 2, y: this.bodyRect.y + this.bodyRect.height } : undefined,
          bubble: this.options.bubbleRect(),
          reducedMotion: this.reducedMotion,
        })
      : []
    const streaks = this.streaksNow()
    this.streaking = streaks.length > 0
    this.burst = this.turnedFast = false
    this.symbolView.draw(marks, this.size, this.resolution, streaks)
  }
}
