import type { TapZone } from './tap-zones'

import type { MotionPart } from './motion-speed'
import type { Model } from './stage-types'
import { minDrawableOpacity } from './stage-types'
import { StageFigure } from './stage-figure'

import { compose } from './mesh-deform'
import { createMotionMeter, createSlowGate, motionPartOf } from './motion-speed'
import { createOutlineGate } from './outline-gate'
import { clearMask, fillMesh, maskContains, maskToRects } from './hit-mask'
import { poseChinInWindow } from './pose-anchors'
import { tapZone } from './tap-zones'

/**
 * The layer of `StageScene` that reads the drawn meshes: the hit mask, and how fast they move.
 */

/** The time between two updates of the hit mask, in milliseconds. */
const shapeIntervalMs = 250
/** While nothing swings and she only breathes, her outline as good as stands, so it is resampled less often. */
const restShapeIntervalMs = 1000
/** A bend may be used for one more frame while her body goes less than this far in two frames, in screen pixels. */
const BEND_AGAIN_PX = 1

export abstract class StageMask extends StageFigure {
  /** How far the points of her meshes went since the last frame, and whether that has been little for a while. */
  private readonly motionMeter = createMotionMeter()
  private readonly bodyGate = createSlowGate()
  private readonly allGate = createSlowGate()
  /** The meshes of each model that are of her eyes and her mouth, by their names. */
  private readonly motionParts = new WeakMap<Model, MotionPart[]>()
  /** The hit mask was looked at since it became quiet. */
  private lookedQuiet = false

  // ---------------------------------------------------------------------------
  // The hit mask
  // ---------------------------------------------------------------------------

  /** Classifies the height of a tap already checked against the body mask. */
  tapPart(y: number): TapZone | undefined {
    const { anchors, currentFit, pivot, shown, bodyRect, geometry } = this
    if (!anchors || !currentFit || !pivot || !bodyRect)
      return undefined
    const pose = shown?.pose ?? 'standing'
    const chin = poseChinInWindow(anchors, currentFit, pivot, pose)
    if (chin === undefined)
      return undefined
    const bottom = pose === 'sit' && geometry ? geometry.sit.bottom : bodyRect.y + bodyRect.height
    return tapZone(y, bodyRect.y + this.headDrop(pose), chin, bottom)
  }

  /** Tells whether a point of the window is on her body. */
  contains(x: number, y: number): boolean {
    return this.lastMask ? maskContains(this.lastMask, x, y) : false
  }

  /** The places in the window of the points of the meshes that the mask is filled from, in a row. */
  private positions = new Float32Array(0)
  /** Where the points of each mesh are in `positions`. */
  private readonly spans: Array<{ core: Model['internalModel']['coreModel'], drawable: number, from: number, to: number }> = []
  private readonly outline = createOutlineGate()

  /**
   * Puts the points of the shown meshes of a model into `positions` from `at`, as the last draw had them, and
   * returns where the next one goes. The bend, the skirt, and the hair are not worked out again here.
   */
  private placePoints(model: Model, at: number): number {
    const core = model.internalModel.coreModel
    // Where the figure rests, and then the move of the figure, as in the draw.
    const { a, b, c, d, tx, ty } = compose(this.toFigure(model), this.figure.transform.worldTransform)
    const capture = this.captures.get(model)
    let next = at

    for (let drawable = 0; drawable < core.getDrawableCount(); drawable++) {
      if (!core.getDrawableDynamicFlagIsVisible(drawable) || core.getDrawableOpacity(drawable) < minDrawableOpacity)
        continue
      const vertices = capture?.get(drawable) ?? core.getDrawableVertices(drawable)
      if (this.positions.length < next + vertices.length + 2) {
        const grown = new Float32Array((next + vertices.length + 2) * 2)
        grown.set(this.positions)
        this.positions = grown
      }
      // Which mesh this is, in steps that are not mistaken for a move: a mesh that comes or goes is seen.
      this.positions[next] = this.positions[next + 1] = -100_000 - drawable * 8
      next += 2
      const from = next
      for (let i = 0; i + 1 < vertices.length; i += 2) {
        const x = vertices[i]!
        const y = vertices[i + 1]!
        this.positions[next] = a * x + c * y + tx
        this.positions[next + 1] = b * x + d * y + ty
        next += 2
      }
      this.spans.push({ core, drawable, from, to: next })
    }
    return next
  }

  /** Measures how fast the points of her meshes go on the screen, as they were drawn in this frame. */
  protected measureMotion(deltaMS: number, nowMs: number): void {
    this.motionMeter.begin()
    /** The model that the fastest mesh of each part is of. */
    const of: Partial<Record<MotionPart, Model>> = {}
    for (const model of this.visibleModels()) {
      const core = model.internalModel.coreModel
      const toScreen = compose(this.toFigure(model), this.figure.transform.worldTransform)
      const capture = this.captures.get(model)
      let parts = this.motionParts.get(model)
      if (!parts)
        this.motionParts.set(model, parts = Array.from({ length: core.getDrawableCount() }, (_, drawable) => motionPartOf(String(core.getDrawableId(drawable)))))
      for (let drawable = 0; drawable < core.getDrawableCount(); drawable++) {
        if (!core.getDrawableDynamicFlagIsVisible(drawable) || core.getDrawableOpacity(drawable) < minDrawableOpacity)
          continue
        const part = parts[drawable]!
        const before = this.motionMeter.farthest(part).far
        this.motionMeter.add(model, drawable, capture?.forMotion(drawable) ?? core.getDrawableVertices(drawable), toScreen, part)
        if (this.motionMeter.farthest(part).far > before)
          of[part] = model
      }
    }
    // Pixels of the screen, not of the canvas, which is finer (see `resolution.ts`).
    const perPoint = (window.devicePixelRatio || 1) * 1000 / Math.max(1, deltaMS)
    const speedOf = (part: MotionPart): number => this.motionMeter.farthest(part).far * perPoint
    const body = speedOf('body')
    const face = speedOf('face')
    this.slowBody = this.bodyGate.step(body, nowMs)
    this.slowAll = this.allGate.step(Math.max(body, face), nowMs)
    // The faster of two frames: one that works the bend out anew shows the moves of two.
    this.bendCalm = Math.max(body, this.bodySpeed) * 2 * deltaMS / 1000 < BEND_AGAIN_PX
    this.bodySpeed = body
    if (this.slowBody)
      this.meter.count('bodySlow')
    if (this.slowAll)
      this.meter.count('allSlow')
    if (this.ledger) {
      const sample = (part: MotionPart, perSecond: number) => {
        const { drawable } = this.motionMeter.farthest(part)
        const model = of[part]
        return { perSecond, mesh: model && drawable !== undefined ? String(model.internalModel.coreModel.getDrawableId(drawable)) : undefined }
      }
      this.ledger.speed({ body: sample('body', body), face: sample('face', face) })
    }
  }

  /** Fills the mask from the meshes that are drawn now and tells the page. It runs after the frame is drawn. */
  protected updateShape(force = false): void {
    const now = performance.now()
    // The first look of a quiet time comes soon: the move before it may have ended after the last one.
    const interval = this.quiet && this.lookedQuiet ? restShapeIntervalMs : shapeIntervalMs
    if (!force && now - this.lastShapeAt < interval)
      return
    this.lastShapeAt = now
    this.lookedQuiet = this.quiet
    const done = this.meter.start('hit')

    this.spans.length = 0
    let count = 0
    for (const model of this.visibleModels())
      count = this.placePoints(model, count)
    // Most looks of a quiet time find her where the last fill had her.
    if (this.outline.due(this.positions, count, now, force)) {
      this.meter.count('fill')
      clearMask(this.mask)
      for (const { core, drawable, from, to } of this.spans)
        fillMesh(this.mask, this.positions.subarray(from, to), core.getDrawableVertexIndices(drawable), core.getDrawableVertexIndexCount(drawable))
      // A finished mask is kept apart from the one that the next update fills.
      this.lastMask = { ...this.mask, data: this.mask.data.slice() }
      this.options.onShape({ mask: this.lastMask, rects: maskToRects(this.mask, this.options.maxRects) })
    }
    done()
  }
}
