import type { Deform } from './figure-motion'
import type { Rect, Size } from './geometry'
import type { PoseId } from './pose'
import type { PoseGeometry } from './pose-anchors'
import type { HeadBox } from './symbols'

import type { Model, Loaded } from './stage-types'
import { minDrawableOpacity } from './stage-types'
import { StageState } from './stage-state'

import { frameIn } from '../../shared/stage-frame'
import { compose } from './mesh-deform'
import { computeModelFit } from './model-fit'
import { artInWindow, computeStandFit, faceRegion } from './placement'
import { canvasPointInWindow, headDropOf, headOffsetOf, poseChinInWindow, poseFit, poseGeometry } from './pose-anchors'
import { headBox } from './symbols'
import { WALK_VIEW } from './walk-view'

/**
 * The layer of `StageScene` that places the models: where she stands, where the poses and her head are, and what
 * the window shows of her.
 */

export abstract class StagePlacement extends StageState {
  /** The drawn area of the body, in the local space of the model. All directions share it. */
  private art: Rect | undefined

  /** From the points of a model to where they are in the window, before the figure moves. */
  protected toFigure(model: Model): { a: number, b: number, c: number, d: number, tx: number, ty: number } {
    const internalModel = model.internalModel
    const { CanvasOriginX, CanvasOriginY, PixelsPerUnit } = internalModel.coreModel.getModel().canvasinfo
    // The units of the model grow upward, and the canvas grows downward.
    const canvas = { a: PixelsPerUnit, b: 0, c: 0, d: -PixelsPerUnit, tx: CanvasOriginX, ty: CanvasOriginY }
    model.transform.updateLocalTransform()
    return compose(compose(canvas, internalModel.localTransform), model.transform.localTransform)
  }

  // ---------------------------------------------------------------------------
  // Placement
  // ---------------------------------------------------------------------------

  /** The area that a model draws now, in its local space, or `undefined` when it draws nothing. */
  private measureArt(model: Model): Rect | undefined {
    const internalModel = model.internalModel
    const core = internalModel.coreModel
    const transform = internalModel.localTransform
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    for (let drawable = 0; drawable < core.getDrawableCount(); drawable++) {
      if (!core.getDrawableDynamicFlagIsVisible(drawable) || core.getDrawableOpacity(drawable) < minDrawableOpacity)
        continue
      const vertices = internalModel.getDrawableVertices(drawable)
      for (let i = 0; i + 1 < vertices.length; i += 2) {
        const px = vertices[i]!
        const py = vertices[i + 1]!
        const x = transform.a * px + transform.c * py + transform.tx
        const y = transform.b * px + transform.d * py + transform.ty
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
      }
    }
    if (!(maxX > minX && maxY > minY))
      return undefined
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }

  /** Measures the first direction and works out one placement for all directions of the standing pose. */
  protected fitAndPlace(): void {
    const model = this.shown?.model
    if (!model)
      return
    if (!this.art)
      this.art = this.measureArt(model)

    const pivot = { x: model.pivot.x, y: model.pivot.y }
    this.pivot = pivot
    const fit = this.art
      ? computeStandFit(this.size, this.art, pivot)
      : undefined
    if (fit) {
      this.currentFit = fit
      this.bodyRect = artInWindow(fit, this.art!, pivot)
      this.updateFaceRegion()
    }
    else {
      // The drawn area could not be measured. Fall back to the fit of the whole canvas.
      const internalModel = model.internalModel
      const frame = frameIn(this.size)
      const generic = computeModelFit(frame, { width: internalModel.width, height: internalModel.height }, 'full-body', 0)
      this.currentFit = { ...generic, x: frame.x + generic.x }
      this.bodyRect = undefined
      this.faceRect = undefined
    }
    this.placeAll()
    this.updateGeometry()
  }

  /** The pose offsets align their heads with the standing art, so they share its keep-clear region. */
  protected updateFaceRegion(): void {
    const { bodyRect, currentFit, pivot, anchors } = this
    if (!bodyRect || !currentFit || !pivot)
      return
    const bottom = anchors && poseChinInWindow(anchors, currentFit, pivot, 'standing')
    this.faceRect = faceRegion(bodyRect, bottom)
  }

  /** The fit of the models of a pose: the standing fit, moved so that the head of the pose lies on the standing head. */
  private fitOf(pose: PoseId): { scale: number, x: number, y: number } | undefined {
    const fit = this.currentFit
    if (!fit || pose === 'standing' || !this.anchors)
      return fit
    return poseFit(fit, headOffsetOf(this.anchors, pose))
  }

  protected placeModel(loaded: Loaded): void {
    const fit = this.fitOf(loaded.pose)
    if (!fit)
      return
    loaded.model.scale.set(fit.scale, fit.scale)
    const shift = this.shifts.get(loaded.model)
    loaded.model.position.set(fit.x + fit.scale * (shift?.x ?? 0), fit.y + fit.scale * (shift?.y ?? 0))
  }

  protected placeAll(): void {
    for (const loaded of this.allLoaded())
      this.placeModel(loaded)
  }

  /** Every loaded model of every pose. */
  protected *allLoaded(): Generator<Loaded> {
    for (const loaded of this.suite?.loaded.values() ?? [])
      yield loaded
    for (const suite of this.otherSuites.values()) {
      for (const loaded of suite.loaded.values())
        yield loaded
    }
  }

  /** Works out the seat line and the grip point in the window, and tells the page when they changed. */
  protected updateGeometry(): void {
    const fit = this.currentFit
    const pivot = this.pivot
    if (!this.anchors || !fit || !pivot || !this.art)
      return
    this.geometry = poseGeometry(this.anchors, fit, pivot)
    this.options.onGeometry()
  }

  /**
   * The area of the body in the window and the face in it. They are `undefined` until the body is measured. In
   * a squat the body starts at her head there, and the soles stay.
   */
  get body(): { body: Rect | undefined, face: Rect | undefined } {
    const drop = this.headDrop(this.shown?.pose)
    let body = this.bodyRect
    let face = this.faceRect
    if (drop && body) {
      body = { ...body, y: body.y + drop, height: body.height - drop }
      face = faceRegion(body, this.chin)
    }
    return { body, face: face && this.faceShift ? { ...face, x: face.x + this.faceShift } : face }
  }

  /** The size of the window that the places of her body are for. */
  get layoutSize(): Size {
    return this.size
  }

  /** How far down the head of a pose is while it stands on the standing feet, in the window. */
  protected headDrop(pose: PoseId | undefined): number {
    const { anchors, currentFit } = this
    return pose && anchors && currentFit ? headDropOf(anchors, pose) * currentFit.scale : 0
  }

  /** The bend that the pose on the screen takes. */
  protected get shownDeform(): Deform | undefined {
    return this.headDrop(this.shown?.pose) ? undefined : this.deform
  }

  /** The height of the chin in the window, or `undefined` until the anchors are read. */
  get chin(): number | undefined {
    const { anchors, currentFit, pivot } = this
    const pose = this.shown && this.headDrop(this.shown.pose) ? this.shown.pose : 'standing'
    return anchors && currentFit && pivot ? poseChinInWindow(anchors, currentFit, pivot, pose) : undefined
  }

  /**
   * How far her window goes in one cycle of her step, in points, so that the planted foot stays where it is.
   * It is `undefined` until the anchors are read.
   */
  get stride(): number | undefined {
    const { anchors, currentFit, pivot } = this
    if (!this.walkReady || !anchors || !currentFit || !pivot)
      return undefined
    return canvasPointInWindow(currentFit, pivot, WALK_VIEW.cycleCanvasPx, 0).x - canvasPointInWindow(currentFit, pivot, 0, 0).x
  }

  /** The seat line, the soles of the sit pose, and the grip point of the carried pose, in the window. They are `undefined` until the anchors are read. */
  get poses(): PoseGeometry | undefined {
    return this.geometry
  }

  /** Where her head is at rest. The heads of all poses are at the standing head, apart from that of a squat. */
  protected restHead(pose: PoseId = this.shown?.pose ?? 'standing'): HeadBox | undefined {
    const { bodyRect, anchors, currentFit, pivot } = this
    if (!bodyRect)
      return undefined
    const top = anchors?.standingHeadTopY
    const eye = anchors?.standingEyeY
    const chin = anchors?.standingChinY
    if (!anchors || !currentFit || !pivot || top === undefined || eye === undefined || chin === undefined)
      return headBox(bodyRect, undefined)
    const drop = headDropOf(anchors, pose)
    const at = (y: number) => canvasPointInWindow(currentFit, pivot, anchors.canvas.width / 2, y + drop)
    return headBox(bodyRect, { x: at(top).x, top: at(top).y, eye: at(eye).y, chin: at(chin).y })
  }

  protected visibleModels(): Model[] {
    const models: Model[] = []
    for (const loaded of this.allLoaded()) {
      if (loaded.model.visible)
        models.push(loaded.model)
    }
    return models
  }
}
