import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

import type { Rect, Size } from './geometry'
import type { Mask } from './hit-mask'
import type { MultiAngle, MultiAngleManifest, MultiAngleSelector } from './multi-angle'
import type { PoseDefinition } from './pose'

import { Application } from '@pixi/app'
import { ShaderSystem } from '@pixi/core'
import { extensions } from '@pixi/extensions'
import { Ticker, TickerPlugin, UPDATE_PRIORITY } from '@pixi/ticker'
import { install as installUnsafeEval } from '@pixi/unsafe-eval'
import { Live2DFactory, Live2DModel } from 'pixi-live2d-display/cubism4'

import { createBodyTurn } from './body-turn'
import { chooseExpression, EXPRESSION_HOLD_MS } from './expressions'
import { clearMask, createMask, fillMesh, maskContains, maskToRects } from './hit-mask'
import { computeModelFit } from './model-fit'
import { mouthOpenAt } from './mouth'
import {
  createMultiAngleSelector,
  crossfadeAlpha,
  isCurrentAngleTurn,
  parseMultiAngleManifest,
  resolveMultiAngleModelUrl,
  runAngleTurn,
} from './multi-angle'
import { OpacityFilter } from './opacity-filter'
import { artInWindow, computeStandFit, faceRegion } from './placement'
import { poseManifestUrl } from './pose'
import { createPoseMotion, writePose } from './pose-motion'

/**
 * The Live2D scene of the stage: the Pixi application, the models of one pose, the turn between
 * directions, the expression, the mouth, and the hit mask.
 *
 * This file is the thin layer over Pixi and the Live2D library. It has no unit test, because it needs
 * WebGL and the Cubism Core. What it does is on the black-box list. Every rule that can be tested
 * without them is in its own file, with a test: `multi-angle.ts` (the turn), `placement.ts` (where she
 * stands), `hit-mask.ts` (the mask), `expressions.ts`, and `mouth.ts`.
 */

type Model = Live2DModel<Cubism4InternalModel>

interface ModelExpression {
  Name?: string
  File: string
}

/** One loaded direction of the pose. */
interface Loaded {
  model: Model
  angle: MultiAngle
}

interface Suite {
  manifestUrl: string
  manifest: MultiAngleManifest
  selector: MultiAngleSelector
  /** The loaded directions by `switchId`. */
  loaded: Map<number, Loaded>
  /** The directions that load now, so that none loads twice. */
  loading: Map<number, Promise<Loaded | undefined>>
}

interface Crossfade {
  incoming: Model
  /** The directions below. They stay solid until the incoming one is solid. */
  underlays: Model[]
  fromOpacity: number
  elapsedMs: number
  durationMs: number
}

/** What the scene tells the page about the shape of her body. */
export interface BodyShape {
  /** The mask at its finest. The page uses it to tell whether a point is on her body. */
  mask: Mask
  /** The mask as a short list of rectangles for the main layer. */
  rects: Rect[]
}

export interface StageSceneOptions {
  /** The element that gets the canvas. */
  host: HTMLElement
  /** The URL of the stage page. The manifest of the pose is resolved against it. */
  pageUrl: string
  pose: PoseDefinition
  size: Size
  /** Device pixels for each CSS pixel. */
  resolution: number
  /** The most rectangles that the shape gives. */
  maxRects: number
  /** Called when the shape of the body is new. It is not called at a rate above `shapeIntervalMs`. */
  onShape: (shape: BodyShape) => void
  /** Called with a short code for a fault that the page should report. */
  onFault: (code: string) => void
}

/** The time between two updates of the hit mask, in milliseconds. */
const shapeIntervalMs = 100
/** The side of one cell of the hit mask, in CSS pixels. */
const maskCellPx = 6
/** A drawn mesh with less opacity than this is not part of the body. */
const minDrawableOpacity = 0.05
/** The frame rate of the stage. The display may be faster, and the stage does not need it. */
const maxFps = 60

let unsafeEvalInstalled = false

function errorCode(prefix: string, error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown'
  return `${prefix}:${name}`.slice(0, 60)
}

export class StageScene {
  private readonly app: Application
  private readonly bodyTurn = createBodyTurn(0)
  private suite: Suite | undefined
  private shown: Loaded | undefined
  private crossfade: Crossfade | undefined
  private readonly fadeFilters = new Map<Model, OpacityFilter>()
  /** Counts the loads and the teardowns, so that a load that ends after a teardown knows it is stale. */
  private generation = 0
  private destroyed = false

  /** The drawn area of the body, in the local space of the model. All directions share it. */
  private art: Rect | undefined
  /** The scale and the position that all directions share. */
  private currentFit: { scale: number, x: number, y: number } | undefined
  /** The drawn area in the window, and the face in it. */
  private bodyRect: Rect | undefined
  private faceRect: Rect | undefined

  private size: Size
  private mask: Mask
  private lastShapeAt = Number.NEGATIVE_INFINITY
  private lastMask: Mask | undefined

  private expressionName: string | undefined
  /** The make-do pose for being held, in the air, and landing. See `pose-motion.ts`. */
  private readonly motion = createPoseMotion({
    reducedMotion: typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  })

  private poseValues = this.motion.step(0)
  private poseStepAt = Number.NEGATIVE_INFINITY
  private expressionTimer: ReturnType<typeof setTimeout> | undefined
  private speech: { startedAt: number, durationMs: number } | undefined

  private constructor(private readonly options: StageSceneOptions, app: Application) {
    this.app = app
    this.size = options.size
    this.mask = createMask(options.size.width, options.size.height, maskCellPx)
  }

  /**
   * Starts the scene: loads the first direction, fits and measures it, and draws one frame.
   * The other directions load in the background after that.
   */
  static async create(options: StageSceneOptions): Promise<StageScene> {
    if (!unsafeEvalInstalled) {
      // The stage page does not allow `eval`. Pixi builds some shader code with `new Function`
      // by default, and this makes it use plain code instead.
      installUnsafeEval({ ShaderSystem })
      unsafeEvalInstalled = true
    }
    Live2DModel.registerTicker(Ticker)
    extensions.add(TickerPlugin)
    Ticker.shared.maxFPS = maxFps

    const app = new Application({
      width: options.size.width,
      height: options.size.height,
      resolution: options.resolution,
      autoDensity: true,
      backgroundAlpha: 0,
      antialias: false,
      sharedTicker: true,
    })
    const scene = new StageScene(options, app)
    options.host.appendChild(app.view)
    app.view.addEventListener('webglcontextlost', (event) => {
      event.preventDefault()
      options.onFault('webgl-context-lost')
    })
    // The scene draws once after its models are placed. The ticker draws every frame after that.
    try {
      await scene.open()
    }
    catch (error) {
      scene.destroy()
      throw error
    }
    return scene
  }

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  private async open(): Promise<void> {
    const manifestUrl = poseManifestUrl(this.options.pose, this.options.pageUrl)
    const response = await new Promise<unknown>((resolve, reject) => {
      // `XMLHttpRequest` reads a file of the install folder. `fetch` does not read a `file:` URL.
      const request = new XMLHttpRequest()
      request.open('GET', manifestUrl)
      request.responseType = 'json'
      request.onload = () => resolve(request.response)
      request.onerror = () => reject(new Error('manifest-unreadable'))
      request.send()
    })
    const manifest = parseMultiAngleManifest(response)
    const suite: Suite = {
      manifestUrl,
      manifest,
      selector: createMultiAngleSelector(manifest),
      loaded: new Map(),
      loading: new Map(),
    }
    this.suite = suite

    const generation = this.generation
    const first = suite.selector.update(this.bodyTurn.yawDeg)
    const loaded = await this.loadAngle(suite, first, generation)
    if (!loaded || this.destroyed)
      throw new Error('stage-destroyed')

    this.showFirst(loaded)
    // One frame at the first place gives the meshes their positions, so that the body can be measured.
    this.app.render()
    this.fitAndPlace()
    this.app.render()
    this.updateShape(true)
    void this.preloadOtherAngles(suite, generation)
  }

  /** Loads one direction, hidden, and gives it the placement and the hooks of the scene. */
  private loadAngle(suite: Suite, angle: MultiAngle, generation: number): Promise<Loaded | undefined> {
    const already = suite.loaded.get(angle.switchId)
    if (already)
      return Promise.resolve(already)
    const pending = suite.loading.get(angle.switchId)
    if (pending)
      return pending

    const load = (async () => {
      try {
        const model = new Live2DModel<Cubism4InternalModel>({ autoUpdate: false, autoInteract: false })
        await Live2DFactory.setupLive2DModel(model, resolveMultiAngleModelUrl(suite.manifestUrl, angle), { autoInteract: false })
        if (this.destroyed || generation !== this.generation) {
          model.destroy({ children: true })
          return undefined
        }

        const loaded: Loaded = { model, angle }
        this.prepare(loaded, suite.manifest.switchParameter)
        model.anchor.set(0.5, 0.5)
        model.visible = false
        suite.loaded.set(angle.switchId, loaded)
        this.app.stage.addChild(model)
        this.placeModel(model)
        return loaded
      }
      finally {
        suite.loading.delete(angle.switchId)
      }
    })()
    suite.loading.set(angle.switchId, load)
    return load
  }

  /** Hooks one model into the frame: no SDK breath, the switch parameter, and the mouth. */
  private prepare(loaded: Loaded, switchParameter: string): void {
    const internalModel = loaded.model.internalModel
    // The idle motion carries the breath. The SDK breath on top of it would breathe twice.
    delete (internalModel as { breath?: unknown }).breath

    const core = internalModel.coreModel
    // The event runs after the motion, the expression, and the physics, and before the model is
    // updated. What the hook writes is the last word for this frame.
    internalModel.on('beforeModelUpdate', () => {
      core.setParameterValueById(switchParameter, loaded.angle.switchId)
      // The pose is added on top of the motion and the physics. It moves once for each frame, whatever the number of models.
      const now = performance.now()
      if (now - this.poseStepAt >= 1) {
        this.poseStepAt = now
        this.poseValues = this.motion.step(now)
      }
      writePose(core, this.poseValues)
      const speech = this.speech
      if (speech) {
        const open = mouthOpenAt(performance.now() - speech.startedAt, speech.durationMs)
        core.setParameterValueById('ParamMouthOpenY', open)
        if (open === 0 && performance.now() - speech.startedAt >= speech.durationMs)
          this.speech = undefined
      }
    })
  }

  private showFirst(loaded: Loaded): void {
    this.shown = loaded
    loaded.model.visible = true
    loaded.model.autoUpdate = true
    // Let the model run its first update, so that its meshes have their places before they are measured.
    loaded.model.update(16)
  }

  /** Loads the other directions one after another, so that a turn finds them ready. */
  private async preloadOtherAngles(suite: Suite, generation: number): Promise<void> {
    for (const angle of suite.manifest.angles) {
      if (this.destroyed || generation !== this.generation)
        return
      try {
        await this.loadAngle(suite, angle, generation)
      }
      catch (error) {
        // A direction that did not load loads again on its first turn.
        this.options.onFault(errorCode('preload-failed', error))
      }
    }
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

  /** Measures the first direction and works out one placement for all directions. */
  private fitAndPlace(): void {
    const model = this.shown?.model
    if (!model)
      return
    if (!this.art)
      this.art = this.measureArt(model)

    const pivot = { x: model.pivot.x, y: model.pivot.y }
    const fit = this.art
      ? computeStandFit(this.size, this.art, pivot)
      : undefined
    if (fit) {
      this.currentFit = fit
      this.bodyRect = artInWindow(fit, this.art!, pivot)
      this.faceRect = faceRegion(this.bodyRect)
    }
    else {
      // The drawn area could not be measured. Fall back to the fit of the whole canvas.
      const internalModel = model.internalModel
      const generic = computeModelFit(this.size, { width: internalModel.width, height: internalModel.height }, 'full-body', 0)
      this.currentFit = generic
      this.bodyRect = undefined
      this.faceRect = undefined
    }
    this.placeAll()
  }

  private placeModel(model: Model): void {
    const fit = this.currentFit
    if (!fit)
      return
    model.scale.set(fit.scale, fit.scale)
    model.position.set(fit.x, fit.y)
  }

  private placeAll(): void {
    for (const loaded of this.suite?.loaded.values() ?? [])
      this.placeModel(loaded.model)
  }

  /** The window changed its size. The scene fits the body again. */
  resize(size: Size): void {
    if (this.destroyed || (size.width === this.size.width && size.height === this.size.height))
      return
    this.size = size
    this.app.renderer.resize(size.width, size.height)
    this.mask = createMask(size.width, size.height, maskCellPx)
    this.fitAndPlace()
    this.updateShape(true)
  }

  /** The area of the body in the window and the face in it. They are `undefined` until the body is measured. */
  get body(): { body: Rect | undefined, face: Rect | undefined } {
    return { body: this.bodyRect, face: this.faceRect }
  }

  // ---------------------------------------------------------------------------
  // The hit mask
  // ---------------------------------------------------------------------------

  /** Tells whether a point of the window is on her body. */
  contains(x: number, y: number): boolean {
    return this.lastMask ? maskContains(this.lastMask, x, y) : false
  }

  private visibleModels(): Model[] {
    const models: Model[] = []
    for (const loaded of this.suite?.loaded.values() ?? []) {
      if (loaded.model.visible)
        models.push(loaded.model)
    }
    return models
  }

  private positions = new Float32Array(0)

  private fillModelMask(model: Model): void {
    const internalModel = model.internalModel
    const core = internalModel.coreModel
    const local = internalModel.localTransform
    const world = model.transform.worldTransform
    // The matrix from the pixels of the canvas of the model to the pixels of the window.
    const a = world.a * local.a + world.c * local.b
    const b = world.b * local.a + world.d * local.b
    const c = world.a * local.c + world.c * local.d
    const d = world.b * local.c + world.d * local.d
    const tx = world.a * local.tx + world.c * local.ty + world.tx
    const ty = world.b * local.tx + world.d * local.ty + world.ty
    const { pixelsPerUnit, originalWidth, originalHeight } = internalModel

    for (let drawable = 0; drawable < core.getDrawableCount(); drawable++) {
      if (!core.getDrawableDynamicFlagIsVisible(drawable) || core.getDrawableOpacity(drawable) < minDrawableOpacity)
        continue
      const vertices = core.getDrawableVertices(drawable)
      if (this.positions.length < vertices.length)
        this.positions = new Float32Array(vertices.length)
      for (let i = 0; i + 1 < vertices.length; i += 2) {
        const px = vertices[i]! * pixelsPerUnit + originalWidth / 2
        const py = -vertices[i + 1]! * pixelsPerUnit + originalHeight / 2
        this.positions[i] = a * px + c * py + tx
        this.positions[i + 1] = b * px + d * py + ty
      }
      fillMesh(this.mask, this.positions.subarray(0, vertices.length), core.getDrawableVertexIndices(drawable), core.getDrawableVertexIndexCount(drawable))
    }
  }

  /** Fills the mask from the meshes that are drawn now and tells the page. It runs after the frame is drawn. */
  private updateShape(force = false): void {
    const now = performance.now()
    if (!force && now - this.lastShapeAt < shapeIntervalMs)
      return
    this.lastShapeAt = now

    clearMask(this.mask)
    for (const model of this.visibleModels())
      this.fillModelMask(model)
    // A finished mask is kept apart from the one that the next update fills.
    this.lastMask = { ...this.mask, data: this.mask.data.slice() }
    this.options.onShape({ mask: this.lastMask, rects: maskToRects(this.mask, this.options.maxRects) })
  }

  private readonly onFrameDone = (): void => {
    if (!this.destroyed)
      this.updateShape()
  }

  /** Starts the update of the hit mask after each frame. */
  start(): void {
    // The utility priority is below the render priority, so the mask follows the frame that was just drawn.
    Ticker.shared.add(this.onFrameDone, undefined, UPDATE_PRIORITY.UTILITY)
  }

  // ---------------------------------------------------------------------------
  // The turn between directions
  // ---------------------------------------------------------------------------

  /** Turns her to a yaw, in degrees. The scene picks the direction and fades to it. */
  setYaw(yawDeg: number): void {
    const suite = this.suite
    if (!suite || this.destroyed)
      return
    const yaw = this.bodyTurn.set(yawDeg)
    const angle = suite.selector.update(yaw)
    if (angle !== this.shown?.angle)
      void this.showAngle(suite, angle)
  }

  private async showAngle(suite: Suite, angle: MultiAngle): Promise<void> {
    await runAngleTurn({
      suite,
      angle,
      scene: () => ({ generation: this.generation, suite: this.suite }),
      turn: () => this.turnToAngle(suite, angle),
      shownAngle: () => this.shown?.angle,
      onError: error => this.options.onFault(errorCode('turn-failed', error)),
    })
  }

  private async turnToAngle(suite: Suite, angle: MultiAngle): Promise<void> {
    const turn = { generation: this.generation, suite, angle }
    const loaded = await this.loadAngle(suite, angle, turn.generation)
    // The yaw moved on while the direction loaded, or the scene is gone.
    if (!loaded || !isCurrentAngleTurn(turn, { generation: this.generation, suite: this.suite, selected: suite.selector.current }))
      return
    if (!this.shown || this.shown.model === loaded.model)
      return

    this.shown = loaded
    this.startCrossfade(loaded.model, suite.manifest.crossfadeMs)
    // The face of the new direction takes the expression that she has now.
    this.applyExpression()
  }

  /**
   * Fades a direction in over the directions that are visible.
   *
   * The directions below stay opaque until the new one is solid. A fade out of the old direction in
   * step with the fade in would show the desktop through both in the middle frames.
   */
  private startCrossfade(incoming: Model, durationMs: number): void {
    const underlays = this.visibleModels().filter(model => model !== incoming)
    Ticker.shared.remove(this.tickCrossfade, this)

    let fade = this.fadeFilters.get(incoming)
    if (!fade) {
      fade = new OpacityFilter()
      fade.opacity = 0
      this.fadeFilters.set(incoming, fade)
    }
    // A hidden direction did not update. Its first frame must not run the time that passed meanwhile.
    incoming.deltaTime = 0
    incoming.autoUpdate = true
    incoming.visible = true
    // A later child draws on top.
    this.app.stage.addChild(incoming)

    this.crossfade = { incoming, underlays, fromOpacity: fade.opacity, elapsedMs: 0, durationMs }
    this.updateFilters()
    if (durationMs <= 0) {
      this.finishCrossfade()
      return
    }
    Ticker.shared.add(this.tickCrossfade, this)
  }

  private readonly tickCrossfade = (): void => {
    const running = this.crossfade
    const fade = running && this.fadeFilters.get(running.incoming)
    if (!running || !fade)
      return
    running.elapsedMs += Ticker.shared.deltaMS
    const progress = crossfadeAlpha(running.elapsedMs, running.durationMs)
    fade.opacity = running.fromOpacity + (1 - running.fromOpacity) * progress
    if (progress >= 1)
      this.finishCrossfade()
  }

  private finishCrossfade(): void {
    const finished = this.crossfade
    if (!finished)
      return
    Ticker.shared.remove(this.tickCrossfade, this)
    this.crossfade = undefined
    for (const underlay of finished.underlays) {
      underlay.visible = false
      underlay.autoUpdate = false
    }
    // Every direction that was fading is solid or hidden now. A filter can go only after no model lists it.
    const filters = [...this.fadeFilters.values()]
    this.fadeFilters.clear()
    this.updateFilters()
    for (const filter of filters)
      filter.destroy()
  }

  /** A model that is not solid has its fade filter. The others have none. */
  private updateFilters(): void {
    for (const loaded of this.suite?.loaded.values() ?? []) {
      const fade = this.fadeFilters.get(loaded.model)
      const wanted = fade ? [fade] : null
      const current = loaded.model.filters
      const same = (current?.length ?? 0) === (wanted?.length ?? 0) && (current ?? []).every((filter, index) => filter === wanted?.[index])
      if (!same)
        loaded.model.filters = wanted
    }
  }

  // ---------------------------------------------------------------------------
  // Expression and speech
  // ---------------------------------------------------------------------------

  private expressionsOf(model: Model): Array<{ name: string, file: string }> {
    const settings = model.internalModel.settings as { expressions?: ModelExpression[] }
    return (settings.expressions ?? []).map(expression => ({ name: expression.Name ?? '', file: expression.File }))
  }

  /** Puts the current expression on the shown direction. A direction without that face keeps the plain face. */
  private applyExpression(): void {
    const model = this.shown?.model
    const manager = model?.internalModel.motionManager.expressionManager
    if (!model || !manager)
      return
    const choice = this.expressionName === undefined
      ? ({ kind: 'neutral' } as const)
      : chooseExpression(this.expressionsOf(model), this.expressionName)
    if (choice.kind === 'index')
      void manager.setExpression(choice.index)
    else
      manager.resetExpression()
  }

  /**
   * Shows a face. The face stays for a while and then goes back to the plain face.
   * A name that the direction does not have changes nothing.
   */
  setExpression(name: string): void {
    const model = this.shown?.model
    if (!model || this.destroyed)
      return
    const choice = chooseExpression(this.expressionsOf(model), name)
    if (choice.kind === 'missing')
      return

    if (this.expressionTimer !== undefined)
      clearTimeout(this.expressionTimer)
    this.expressionTimer = undefined
    this.expressionName = choice.kind === 'neutral' ? undefined : name
    this.applyExpression()
    if (choice.kind === 'index') {
      this.expressionTimer = setTimeout(() => {
        this.expressionTimer = undefined
        this.expressionName = undefined
        this.applyExpression()
      }, EXPRESSION_HOLD_MS)
    }
  }

  /**
   * Shows what her body does: held, in the air, landing, or standing. A held body is surprised. The face goes
   * back to plain when she is let go.
   */
  setMotion(state: 'standing' | 'held' | 'air' | 'landing', vx = 0, vy = 0): void {
    if (this.destroyed)
      return
    const before = this.motion.state
    this.motion.set(state, performance.now(), vx, vy)
    if (state === 'held' && before !== 'held')
      this.setExpression('surprised')
    else if (before === 'held' && state !== 'held')
      this.setExpression('neutral')
  }

  startSpeech(durationMs: number): void {
    this.speech = { startedAt: performance.now(), durationMs }
  }

  stopSpeech(): void {
    this.speech = undefined
  }

  // ---------------------------------------------------------------------------
  // The life of the scene
  // ---------------------------------------------------------------------------

  /** Stops drawing while the window is hidden, and starts again when it is shown. */
  setPaused(paused: boolean): void {
    if (this.destroyed)
      return
    if (paused)
      Ticker.shared.stop()
    else
      Ticker.shared.start()
  }

  destroy(): void {
    if (this.destroyed)
      return
    this.destroyed = true
    this.generation += 1
    if (this.expressionTimer !== undefined)
      clearTimeout(this.expressionTimer)
    Ticker.shared.remove(this.tickCrossfade, this)
    Ticker.shared.remove(this.onFrameDone)
    this.crossfade = undefined
    for (const filter of this.fadeFilters.values())
      filter.destroy()
    this.fadeFilters.clear()
    this.suite = undefined
    this.shown = undefined
    this.lastMask = undefined
    this.app.destroy(true, { children: true, texture: true, baseTexture: true })
  }
}
