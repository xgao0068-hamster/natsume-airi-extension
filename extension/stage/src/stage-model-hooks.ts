import type { ClothCore } from './cloth-field'
import type { FaceCore, FaceRenderer } from './drawn-face-layer'
import type { Deform, Point } from './figure-motion'
import type { PaintCore, Pixels } from './hair-paint'
import type { HairCore } from './hair-layer'
import type { PerformanceCore } from './performer'
import type { RefineCore } from './mesh-refine'
import type { WalkCore } from './walk-view'
import type { Material, MaterialCore, SheenFrame } from './material-light'
import type { SheenRenderer } from './material-light-view'

import type { BreathCore } from './breath'
import type { InertiaCore, LiftCore, SkirtCore } from './inertia'
import type { MeshCore, MeshLayer } from './mesh-deform'
import type { Picture } from './model-texture'
import type { ChannelValues } from './performance-data'
import type { Model, Loaded, ModelSheen } from './stage-types'
import { isSide, SHEEN_FADE_MS, EYE_OPEN, errorCode } from './stage-types'
import { StagePlacement } from './stage-placement'

import { GESTURES, isGesture, kneesOf } from '../../shared/performances'
import { AIR_LIMITS, airChannels, airPoseValues } from './air-pose'
import { writeBreath } from './breath'
import { clothLines, clothRuleOf, createClothDeform, measureCloth, NATSUME_CLOTH } from './cloth-field'
import { createFaceLayer, measureFace, spritesOf, writeFaceParameters } from './drawn-face-layer'
import { DrawnFaceView } from './drawn-face-view'
import { boxOf as sheenBoxOf, createGlint, materialsOf, sheenFaultCode, sheenFrame, sheenHead } from './material-light'
import { attachSheen } from './material-light-view'
import { DESIGN_SIZE, partOfMesh } from './figure-motion'
import { dressDeform, measureSkeleton } from './skeleton'
import { clampPose, gestureValues, limitsOf, sipMouthLimit } from './gesture'
import { placesOf, sharesPlace } from './handover'
import { bendTurnAt, hairRuleOf } from './hair-field'
import { chinOf, hairHangsAt, measureHair, shapeHair } from './hair-layer'
import { findPins, paintFollowsAt, paintLayer, tipWeights } from './hair-paint'
import { LOOSE_END, pushPhysics, SKIRT_OUTPUT, writeLift, writeSkirtShare } from './inertia'
import { createBendMemory, createMeshBender, createMeshCapture } from './mesh-deform'
import { refineCore } from './mesh-refine'
import { wearLayer, wornParts } from './soft'
import { REFINE } from './softness'
import { sleeveCut } from './sleeves'
import { mouthOpenAt } from './mouth'
import { writePerformance } from './performer'
import { ModelTextureResource } from './model-texture-resource'
import { isAirPose } from './pose'
import { writePose } from './pose-motion'
import { coverLimits, writeStandingHands } from './standing-hands'
import { writeWalkBody, writeWalkStep } from './walk-view'

/**
 * The layer of `StageScene` that hooks each model into the frame: the bend, the hair, the cloth, the drawn features,
 * and the light.
 */

/** The moves of a bend are used again only while the model was drawn this recently. */
const BEND_HELD_MS = 150
/** The outputs of the physics for the locks of hair. The hair that hangs takes their float over. */
const HAIR_OUTPUT = /^Param(?:Front|Back)_/

/** The widest picture of a texture that is read for the clothes in the hair. The rule was set at this size. */
const readWidth = 1024

/** The plain pixels of a texture of a model. */
async function readPixels(texture: { baseTexture: { resource?: unknown } }): Promise<Pixels> {
  const { resource } = texture.baseTexture
  if (!(resource instanceof ModelTextureResource))
    return pixelsOf((resource as { source: CanvasImageSource & Picture }).source)
  const { picture, done } = await resource.store.measure()
  try {
    return pixelsOf(picture as CanvasImageSource & Picture)
  }
  finally {
    done()
  }
}

function pixelsOf(source: CanvasImageSource & Picture): Pixels {
  const canvas = document.createElement('canvas')
  canvas.width = Math.min(readWidth, source.width)
  canvas.height = Math.round(source.height * canvas.width / source.width)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return context.getImageData(0, 0, canvas.width, canvas.height)
}

export abstract class StageModelHooks extends StagePlacement {
  private readonly drawnView = new DrawnFaceView()
  private readonly bend = createMeshBender()
  private readonly glint = createGlint()
  private glintNow = { amount: 0, sweep: 0 }
  /** The light of the model that is drawn now. */
  private sheenNow: SheenFrame | undefined

  /** Times the parts of a model for the preview: its update, the new points of its meshes, and its draw. */
  protected meterModel(loaded: Loaded): void {
    const internalModel = loaded.model.internalModel
    const renderer = internalModel.renderer as unknown as { doDrawModel?: unknown, _clippingManager?: object }
    this.meter.timeCalls(internalModel, 'update', 'model')
    this.meter.timeCalls(internalModel.coreModel, 'update', 'mesh')
    this.meter.timeCalls(internalModel, 'draw', 'draw')
    this.meter.timeCalls(renderer, 'doDrawModel', 'gl')
    this.meter.timeCalls(renderer._clippingManager, 'setupClippingContext', 'masks')
  }

  /** Hooks one model into the frame: the faces and actions, the switch parameter, the mouth, and the bend. */
  protected async prepare(loaded: Loaded, switchParameter: string, pause: () => Promise<void>): Promise<void> {
    const internalModel = loaded.model.internalModel
    const core = internalModel.coreModel
    // The ids of the model, for the loose ends of the hair and the skirt. Each direction has its own.
    const ids = (core as unknown as { getModel: () => { parameters: { ids: string[] } } }).getModel().parameters.ids
    // No frame ran yet, so every parameter is at its default: the hair is measured as it rests.
    loaded.hair = hairHangsAt(loaded.angle.yawDeg) ? measureHair(core as unknown as HairCore, loaded.pose) : undefined
    const images = await this.readTextures(loaded.model, pause)
    await pause()
    this.pinPaintedClothes(loaded, images)
    await pause()
    this.prepareSheen(loaded, images)
    await pause()
    const drawables = core as unknown as ClothCore
    const front = loaded.angle.yawDeg === 0
    const meshIds = Array.from({ length: drawables.getDrawableCount() }, (_, i) => String(drawables.getDrawableId(i)))
    loaded.bodyParts = meshIds.map(id => partOfMesh(id, loaded.pose, front))
    const clothes = clothRuleOf(loaded.pose)
    if (clothes) {
      ;(core as unknown as { update: () => void }).update()
      loaded.cloth = measureCloth(core as unknown as ClothCore, loaded.angle.yawDeg, { ...hairRuleOf(loaded.pose), ...clothes })
    }
    if (loaded.pose === 'sit') {
      ;(core as unknown as { update: () => void }).update()
      loaded.seatCloth = measureCloth(core as unknown as ClothCore, loaded.angle.yawDeg, { ...hairRuleOf(loaded.pose), ...NATSUME_CLOTH })
    }
    await pause()
    this.refine(loaded)
    if (loaded.cloth?.chin !== undefined)
      loaded.tips = tipWeights(drawables, hairRuleOf(loaded.pose).back, loaded.painted?.held)
    await pause()
    // A model of the air draws its own arms, waist, and float: see `air-pose.ts`.
    const air = isAirPose(loaded.pose) ? loaded.pose : undefined
    // What the art of the air floats with is written by its physics, so nothing is added to it.
    const looseEnds = air ? [] : ids.filter(id => LOOSE_END.test(id) && !(loaded.hair && HAIR_OUTPUT.test(id)))
    const valuesNow = (): ChannelValues => air ? airChannels(this.values) : this.values
    let pullBack: (() => void) | undefined
    const places = placesOf(ids, sharesPlace(loaded.pose, loaded.angle.switchId))
    const modelSkirt = ids.filter(id => SKIRT_OUTPUT.test(id))
    // The idle motion carries the breath, so the SDK breath is replaced, or she would breathe twice. The
    // library calls this slot after it saved the parameters and before the physics, so the hair and the
    // skirt follow the head and the body, and nothing adds up from frame to frame.
    ;(internalModel as unknown as { breath: { updateParameters: () => void } }).breath = {
      updateParameters: () => {
        writePerformance(core as unknown as PerformanceCore, valuesNow(), this.speech !== undefined, this.frame.eyesHeld, 'early')
        if (this.breathFrame)
          writeBreath(core as unknown as BreathCore, this.breathFrame)
        writeWalkBody(core as unknown as WalkCore, this.walkLook, isSide(loaded))
        pullBack = pushPhysics(core as unknown as InertiaCore, this.push)
      },
    }
    // The event runs after the motion, the expression, and the physics, and before the model is
    // updated. What the hook writes is the last word for this frame.
    internalModel.on('beforeModelUpdate', () => {
      // The head does not turn by the push of the physics.
      pullBack?.()
      pullBack = undefined
      core.setParameterValueById(switchParameter, loaded.angle.switchId)
      writePerformance(core as unknown as PerformanceCore, valuesNow(), this.speech !== undefined, this.frame.eyesHeld, 'late')
      writePose(core, air ? airPoseValues(this.poseValues) : this.poseValues)
      writeWalkStep(core as unknown as WalkCore, this.walkLook)
      this.writePreview(core as unknown as HairCore)
      // Where the stage swings this skirt, the physics of the model does not swing it a second time. With
      // reduced motion the springs of the stage stay still, so the model keeps its own. This comes before the
      // lift, which raises the skirt in a fall.
      if (!this.reducedMotion && loaded.cloth)
        writeSkirtShare(core as unknown as SkirtCore, modelSkirt, this.skirtBlend.model)
      writeLift(core as unknown as LiftCore, looseEnds, this.previewPose?.lift || this.thrown.lift)
      const speech = this.speech
      if (speech)
        core.setParameterValueById('ParamMouthOpenY', mouthOpenAt(this.frameTime - speech.startedAt, speech.durationMs))
      if (isGesture(loaded.pose)) {
        const gesture = this.frame.gesture?.name === loaded.pose ? this.frame.gesture : undefined
        // While its pose fades out, a hand that has ended stays at its end, and does not go by its motion.
        const elapsedMs = gesture?.elapsedMs ?? (this.frame.swapping && !kneesOf(loaded.pose) ? GESTURES[loaded.pose].ms : undefined)
        for (const { parameter, value } of gestureValues(loaded.pose, elapsedMs, this.reducedMotion, gesture?.knees, gesture?.size, gesture?.remaining)) {
          core.setParameterValueById(parameter, value)
          if (parameter === 'ParamTeaSip' && value > 0)
            clampPose(core, { ParamMouthOpenY: sipMouthLimit(value) })
        }
      }
      const write = air && this.airWrites[air]
      if (write) {
        for (const [parameter, value] of Object.entries(write.set))
          core.setParameterValueById(parameter, value)
        if (write.headY !== 0)
          core.addParameterValueById('ParamAngleY', write.headY)
      }
      // Close the old lids before the cut. The new model's own lids open from zero.
      const open = this.frameTime < this.blinkUntil ? 0 : 1 - (this.awaiting ? this.swapDown : 0)
      for (const [index, id] of EYE_OPEN.entries())
        core.setParameterValueById(id, loaded.lids[index]!.step(core.getParameterValueById(id) * open, this.frameTime))
      // Last, so that nothing goes past what the art of the pose can show.
      const hands = loaded.pose === 'standing' && loaded.angle.switchId === 0 && this.motion.state === 'standing' ? this.frame.hands : undefined
      const limits = hands ? coverLimits(hands) : limitsOf(loaded.pose)
      air ? clampPose(core, AIR_LIMITS) : this.performer.limitPose(core, this.frameTime, limits, this.counterRoll, !front && loaded.pose === 'standing')
      const change = this.crossfader.layers
      const role = change?.top === loaded.model ? 'over' : change?.below === loaded.model ? 'under' : 'alone'
      this.handover.write(core, loaded.model, role, this.frameTime, places)
      if (hands) {
        writeStandingHands(core, hands)
        clampPose(core, limits)
      }
      if (this.counterRoll !== undefined || air || loaded.pose === 'carry')
        core.setParameterValueById('ParamBodyAngleZ', 0)
      // The library puts the parameters back after the update, so the tilt is read here: the one of the meshes.
      if (loaded.hair?.perUnit)
        loaded.tilt = core.getParameterValueById('ParamAngleZ')
      if (loaded.sheen) {
        const value = (id: string): number => core.getParameterValueById(id)
        loaded.sheen.angles = { x: value('ParamAngleX'), y: value('ParamAngleY'), z: value('ParamAngleZ'), body: value('ParamBodyAngleX') }
      }
    })
    // The bend moves the points of the meshes while they are drawn (see `mesh-deform.ts`).
    ;(core as unknown as { update: () => void }).update()
    const skeleton = measureSkeleton(drawables, loaded.pose, front)
    const { CanvasOriginX: tx, CanvasOriginY: ty, PixelsPerUnit: scale } = core.getModel().canvasinfo
    const canvas = { a: scale, b: 0, c: 0, d: -scale, tx, ty }
    const draw = internalModel.draw.bind(internalModel)
    const memory = createBendMemory()
    /** Whether the last bend was left out. */
    let bentAgain = false
    let placed: Point | undefined
    /** When this model was drawn last: the moves of a model that was away are old. */
    let drawnAt = Number.NEGATIVE_INFINITY
    internalModel.draw = (gl: WebGLRenderingContext) => {
      const toWindow = this.toFigure(loaded.model)
      // While her body goes very slowly, the moves of the last bend are added to the new places of the meshes,
      // and nothing is worked out. Not twice in a row.
      const sameFeet = placed?.x === this.transfer?.x && placed?.y === this.transfer?.y
      placed = this.transfer
      const again: boolean = sameFeet && this.bendCalm && !bentAgain && this.frameTime - drawnAt < BEND_HELD_MS && memory.holds(toWindow)
      bentAgain = again
      drawnAt = this.frameTime
      if (again)
        this.meter.count('bendAgain')
      let hair: MeshLayer | undefined
      let deform: Deform | undefined
      if (!again) {
        let done = this.meter.start('shape')
        hair = skeleton(toWindow, this.shapeHairOf(loaded) ?? this.paintedOf(loaded), this.frame.hands?.name)
        done()
        done = this.meter.start('deform')
        deform = this.deformOf(loaded)
        done()
      }
      internalModel.renderer.setModelColor(this.tint.r, this.tint.g, this.tint.b, 1)
      // The light and the drawn features both read the places of the meshes as they are drawn, so both are
      // worked out inside the bend.
      const features = this.withDrawnFace(loaded, gl, () => draw(gl))
      const paint = (): void => {
        const done = this.meter.start('sheen')
        this.sheenNow = this.sheenOf(loaded)
        done()
        features()
        this.sheenNow = undefined
      }
      let capture = this.captures.get(loaded.model)
      if (!capture)
        this.captures.set(loaded.model, capture = createMeshCapture())
      const cut = this.sleeves && loaded === this.shown
        ? sleeveCut(this.sleeves, !this.awaiting, meshIds, canvas)
        : undefined
      if (!again && !deform && !hair && !cut) {
        capture.clear()
        memory.start(toWindow)
        return paint()
      }
      const done = this.meter.start('bend')
      this.bend({
        core: core as unknown as MeshCore,
        toWindow,
        deform,
        draw: () => {
          done()
          paint()
        },
        layer: hair,
        capture,
        memory,
        again,
        finish: cut,
      })
    }
    this.hookDrawnFace(loaded)
  }

  /** The pictures of the textures of a model, or none when they cannot be read. */
  private async readTextures(model: Model, pause: () => Promise<void>): Promise<Pixels[]> {
    try {
      const images: Pixels[] = []
      for (const texture of model.textures) {
        await pause()
        images.push(await readPixels(texture))
      }
      return images
    }
    catch (error) {
      this.options.onFault(errorCode('textures-unread', error))
      return []
    }
  }

  /** Gets the drawn features ready for a model. It runs last, so that its update hook comes after the others. */
  private hookDrawnFace(loaded: Loaded): void {
    const internalModel = loaded.model.internalModel
    const core = internalModel.coreModel as unknown as FaceCore & { update: () => void }
    core.update()
    const meshes = measureFace(core)
    if (!meshes)
      return
    loaded.face = createFaceLayer(core, internalModel.renderer as unknown as FaceRenderer, meshes)
    internalModel.on('beforeModelUpdate', () => {
      // After the eyelids, so that a change of eyes shuts and opens them.
      if (this.drawn && loaded.face)
        loaded.eyeOpen = writeFaceParameters(core, this.drawn)
    })
  }

  /** A draw of a model with the drawn features of this frame, if it has any. */
  private withDrawnFace(loaded: Loaded, gl: WebGLRenderingContext, draw: () => void): () => void {
    const { face } = loaded
    const frame = this.drawn
    if (!face || !frame)
      return draw
    const sprites = spritesOf(frame, loaded.eyeOpen)
    const { PixelsPerUnit } = (loaded.model.internalModel.coreModel as unknown as FaceCore).getModel().canvasinfo
    const { a, b } = this.toFigure(loaded.model)
    let sheet
    try {
      sheet = this.drawnView.sheet(gl, sprites, Math.hypot(a, b) / PixelsPerUnit * this.resolution)
    }
    catch (error) {
      // Her own face stays.
      this.options.onFault(errorCode('drawn-face-failed', error))
      return draw
    }
    // Without its pictures nothing of her own face is hidden.
    return !sheet && sprites.length > 0 ? draw : () => face.around(frame, sprites, sheet, draw)
  }

  /**
   * Holds the clothes that are painted into the hair meshes of a model. Where the hair does not hang they follow the
   * clothes. Without its textures the hair moves whole.
   */
  private pinPaintedClothes(loaded: Loaded, images: Pixels[]): void {
    const { model } = loaded
    const core = model.internalModel.coreModel
    const follow = paintFollowsAt(loaded.angle.yawDeg)
    try {
      const hair = follow ? measureHair(core as unknown as HairCore, loaded.pose) : loaded.hair
      if (!hair)
        return
      const found = findPins(core as unknown as PaintCore, hair.kinds, images, chinOf(hair), { follow })
      if (!('pins' in found))
        this.options.onFault(found.fault)
      else if (follow)
        loaded.painted = found.pins
      else
        hair.pins = found.pins
    }
    catch (error) {
      this.options.onFault(errorCode('hair-paint-failed', error))
    }
  }

  /** The move of the painted clothes of a model whose hair does not hang, for the meshes of this frame. */
  private paintedOf(loaded: Loaded): MeshLayer | undefined {
    if (!loaded.painted)
      return undefined
    return paintLayer(loaded.model.internalModel.coreModel as unknown as PaintCore, loaded.painted, this.toFigure(loaded.model))
  }

  /** Gives the hair, the bow, and the skirt of a model their light. Without its textures it has no bow light. */
  private prepareSheen(loaded: Loaded, images: Pixels[]): void {
    const internalModel = loaded.model.internalModel
    const core = internalModel.coreModel as unknown as MaterialCore
    try {
      const materials = materialsOf(core, images)
      const ids = materials.map((_, drawable) => String(core.getDrawableId(drawable)))
      const all = (wanted: Material): number[] => materials.flatMap((material, drawable) => material === wanted ? [drawable] : [])
      const [face, headband] = hairRuleOf(loaded.pose).head.map(name => ids.flatMap((id, drawable) => name.test(id) ? [drawable] : []))
      if (!materials.some(Boolean))
        return
      const sheen: ModelSheen = { face: face ?? [], headband: headband ?? [], bow: all('bow'), skirt: all('skirt'), angles: { x: 0, y: 0, z: 0, body: 0 } }
      loaded.sheen = sheen
      attachSheen((internalModel as unknown as { renderer: SheenRenderer }).renderer, {
        materials,
        // The clothes that are painted into the hair of a turned direction are no hair (PRO-1272).
        unlit: loaded.painted?.held,
        frame: () => this.sheenNow,
        onFault: error => this.options.onFault(sheenFaultCode(error)),
      })
    }
    catch (error) {
      this.options.onFault(sheenFaultCode(error))
    }
  }

  /** The light of a model for this draw, or `undefined` while she has none. */
  private sheenOf(loaded: Loaded): SheenFrame | undefined {
    const { sheen } = loaded
    if (!sheen || this.sheenMs === 0)
      return undefined
    const core = loaded.model.internalModel.coreModel as unknown as MaterialCore
    const head = sheenHead(sheenBoxOf(core, sheen.face), sheenBoxOf(core, sheen.headband))
    if (!head)
      return undefined
    // A turn requests the new yaw before the old drawing leaves. Do not swing the band
    // across the old head in the few frames before the cut.
    const yaw = this.suite?.selector.current === loaded.angle ? this.yawPast(loaded) : 0
    return sheenFrame({
      head,
      strength: this.sheenMs / SHEEN_FADE_MS,
      direction: loaded.angle.yawDeg,
      pose: loaded.pose,
      angles: { x: sheen.angles.x, y: sheen.angles.y, z: sheen.angles.z, yaw, lean: this.figureNow.angle * 180 / Math.PI },
      tint: this.tint,
      glint: this.glintNow,
      on: this.sheenOn,
      still: this.reducedMotion,
      bowBox: sheenBoxOf(core, sheen.bow),
      skirtBox: sheenBoxOf(core, sheen.skirt),
    })
  }

  /** The glint of the bow goes by how fast the body and the head turn. */
  protected updateGlint(deltaMS: number): void {
    const { shown } = this
    const angles = shown?.sheen?.angles
    const head = angles ? angles.body + angles.x * 0.5 : 0
    this.glintNow = this.glint.step(this.bodyYaw() + head, shown ? this.yawPast(shown) + head : 0, deltaMS)
  }

  /** How far the body has turned past the direction of a model, in degrees. */
  private yawPast(loaded: Loaded): number {
    return ((this.bodyYaw() - loaded.angle.yawDeg) % 360 + 540) % 360 - 180
  }

  /**
   * Gives the large triangles of the hair and the skirt more points, so that they bend with the pieces over them.
   * It comes after the measures, which count points, and before the first draw.
   */
  private refine(loaded: Loaded): void {
    const core = loaded.model.internalModel.coreModel as unknown as RefineCore
    if (loaded.hair)
      loaded.worn = wornParts(Array.from({ length: core.getDrawableCount() }, (_, drawable) => String(core.getDrawableId(drawable))), loaded.pose)
    try {
      refineCore(core, { ...REFINE, held: loaded.hair?.pins?.held ?? loaded.painted?.held })
    }
    catch (error) {
      this.options.onFault(errorCode('refine-failed', error))
    }
  }

  /** The move of the hair of a model for the meshes of this frame. It runs after the update of the model. */
  private shapeHairOf(loaded: Loaded): MeshLayer | undefined {
    const head = loaded.hair && this.restHead(loaded.pose)
    if (!loaded.hair || !head)
      return undefined
    const tilted = this.figureNow.angle
    const bent = this.bendOf
    const shaped = shapeHair(loaded.model.internalModel.coreModel as unknown as HairCore, loaded.hair, {
      toWindow: this.toFigure(loaded.model),
      head,
      tilt: loaded.tilt,
      swing: this.hairSwing.value,
      outer: y => tilted + (bent ? bendTurnAt(bent.spec, bent.bend, y) : 0),
      strands: this.soft.strands,
      breeze: this.soft.breeze,
      press: this.soft.press,
      // A quarter of a pixel of the display is not seen.
      still: 0.25 / this.app.renderer.resolution,
    })
    const layer = loaded.worn
      ? wearLayer(loaded.worn, shaped.layer, this.soft.worn, this.soft.press, this.size.height / DESIGN_SIZE.height)
      : shaped.layer
    if (loaded === this.shown)
      this.hairHead = { now: shaped.now, rest: shaped.rest }
    return layer
  }

  /**
   * The move of every point of a model: the skirt and the long hair first, and then the turn of the figure at
   * the belt. An arm goes with the upper body in one piece, and neither an arm nor a leg swings with the skirt.
   */
  private deformOf(loaded: Loaded): Deform | undefined {
    // The bend is measured on a standing body. It would go through the head of a squat, so that one has none.
    const figure = this.headDrop(loaded.pose) ? undefined : this.deform
    let cloth: Deform | undefined
    if (loaded.cloth && this.skirtBlend.share > 0) {
      const state = this.skirtBlend.show({ ...this.clothSwing.value, hair: this.soft.tail(this.hairSwing.value.long), soft: this.soft.cloth })
      cloth = createClothDeform(clothLines(loaded.cloth, this.toFigure(loaded.model)), state, this.size.height / DESIGN_SIZE.height, loaded.tips)
    }
    else if (loaded.seatCloth && this.skirtOn && this.soft.seat !== 0) {
      cloth = createClothDeform(clothLines(loaded.seatCloth, this.toFigure(loaded.model)), { puff: this.soft.seat, sway: 0, hair: 0 }, this.size.height / DESIGN_SIZE.height)
    }
    return dressDeform(loaded.bodyParts, figure, cloth, this.transfer)
  }

  private writePreview(core: HairCore): void {
    const pose = this.previewPose
    if (!pose)
      return
    core.setParameterValueById('ParamAngleX', pose.angleX)
    core.setParameterValueById('ParamAngleY', pose.angleY)
    core.setParameterValueById('ParamAngleZ', pose.angleZ)
  }
}
