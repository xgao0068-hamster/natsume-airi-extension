import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'
import type { Renderer } from '@pixi/core'

import type { GrooveBeat, GrooveInput } from './groove'
import type { Size } from './geometry'
import type { HairPreviewName } from './hair-preview'
import type { MultiAngle } from './multi-angle'
import type { MotionState } from './pose-motion'
import type { WalkPace } from './walk-view'

import { Application } from '@pixi/app'
import { GC_MODES } from '@pixi/constants'
import { ShaderSystem } from '@pixi/core'
import { install as installUnsafeEval } from '@pixi/unsafe-eval'
import { Live2DFactory, Live2DModel } from 'pixi-live2d-display/cubism4'

import type { MotionImpact, StageStats } from '../../shared/messages'
import type { ActionName, ActionPlayAs, FaceName, GestureName, SymbolName } from '../../shared/performances'
import type { ChannelValues } from './performance-data'
import type { Loaded, Suite, StageSceneOptions } from './stage-types'
import { isSide, SHEEN_FADE_MS, maskCellPx, EYE_OPEN, prefersReducedMotion, errorCode } from './stage-types'
import { StageLoading } from './stage-loading'

import { BLINK_ACTIONS, FACE_HOLD_DEFAULT_MS, gestureOf, isGesture, kneesOf, resolveFaceName } from '../../shared/performances'
import { createAirMotion, loadsAir } from './air-pose'
import { createBreath } from './breath'
import { createEyelid } from './face-life'
import { createFrameLoop } from './frame-loop'
import type { StageFacts } from './stage-ledger'
import { createLedger } from './stage-ledger'
import { STATS_EVENT, STATS_REPORT_EVENT } from './frame-stats'
import { RATES } from './governor'
import { DAY_TINT, hourOf, tintAt } from './light'
import { isTextureSwitch, TEXTURE_EVENT } from './texture-events'
import { isThrowSwitch, THROW_SWITCH_MS } from './crossfade'
import { DESIGN_SIZE, REDUCED_FIGURE_SCALE, shiftAngle } from './figure-motion'
import { createFlight } from './flight'
import { createBalance, createPendulum, createSeatSwing } from './pendulum'
import { afterLoad, artGoesWith, isLateGesture, playedAction, wantedPoseOf } from './gesture'
import { HAIR_PREVIEW_EVENT, hairPreviewPose, isHairPreviewName } from './hair-preview'
import { createMask } from './hit-mask'
import { resolveMultiAngleModelUrl } from './multi-angle'
import { installModelTextures } from './model-texture-resource'
import { unitOf } from './release'
import { poseOfMotion } from './pose'
import { applyResolution } from './resolution'
import { canRaiseHands } from './standing-hands'
import { WALK_VIEW } from './walk-view'

export type { BodyShape, StageSceneOptions } from './stage-types'

/**
 * The Live2D scene of the stage: the Pixi application, the models of one pose, the turn between
 * directions, the faces and actions, the motion of the whole character, the comic marks, the mouth,
 * and the hit mask.
 *
 * `StageScene` is one class in layers, each in its own file and extending the one before it: `stage-state.ts` (the
 * state that the layers share), `stage-placement.ts`, `stage-model-hooks.ts`, `stage-figure.ts`, `stage-mask.ts`,
 * `stage-turn.ts`, `stage-loading.ts`, and this file, which starts and ends the scene, draws the frame, and takes
 * what the page tells it. A layer uses only what is in it or below it, apart from `loop` and `loadAngle`.
 *
 * This file is the thin layer over Pixi and the Live2D library. The draw itself needs WebGL and
 * the Cubism Core. The light can be tested with a stand-in renderer. Each other rule that can be tested
 * without them is in its own file, with a test: `multi-angle.ts` (the turn), `placement.ts` (where she
 * stands), `pose-anchors.ts` (where the poses are), `hit-mask.ts` (the mask), `performer.ts` (faces and actions),
 * `figure-motion.ts` (the whole character and its bend), `flight.ts` (the throw), `mesh-deform.ts` (the bend on
 * the meshes), `inertia.ts` (what the physics feels of it), `hair-layer.ts`, `hair-field.ts`, and `hair-swing.ts`
 * (how the loose hair hangs), `symbols.ts` (the comic marks), `mouth.ts`, `frame-rate.ts` (how often it draws),
 * `shadow.ts` (the contact shadow), `breath.ts`, `face-life.ts` (the eyelids), `drawn-face.ts` and
 * `drawn-face-layer.ts` (the drawn mouths and eyes), `cloth-swing.ts` and
 * `cloth-field.ts` (the skirt that follows), `speed-lines.ts`, `light.ts`, `governor.ts` (what it may cost),
 * `soft.ts` (the soft pieces of the hair and the clothes), `mesh-refine.ts` (the points that they need),
 * `walk-view.ts` (her side while she walks), and `release.ts` (what it lets go of).
 *
 * The scene keeps three suites: the standing pose (six directions), the carried pose, and the sit pose
 * (the front only for each). The suite of a gesture loads when she does it and is released after a while, and so
 * do the three of the air, which load as she is picked up. What else is released, and when, is in `release.ts`.
 * The standing front loads first, and the page is ready after it. The carried and the sit pose load next in the
 * background, then the other standing directions, and each model gets its texture on the graphics card at once. So a change of pose is a cut to a model that is ready.
 */

/** The names of what is true of these, for the account of `stage-stats`. */
function reasonsOf(moving: Readonly<Record<string, boolean>>): string[] {
  return Object.keys(moving).filter(name => moving[name])
}
/**
 * Room for the standing directions, carried pose, seated pose, curtsy, two gestures (one follows the other), and
 * the three poses of the air in one Cubism heap.
 */
const cubismHeapBytes = 160 * 1024 * 1024

let unsafeEvalInstalled = false
/** An action that comes this soon after a tap on her is the answer to it. */
const tapAnswerMs = 800
/** The hour of the day is looked at this often for the light. */
const lightEveryMs = 10_000

/** The battery, as the browser says it. */
interface BatteryLike {
  charging: boolean
  level: number
  addEventListener: (type: 'chargingchange' | 'levelchange', listener: () => void) => void
}

/** The face that shows the most now, if one clearly shows. */
function strongestFace(faces: ReadonlyArray<{ name: FaceName, weight: number }>): FaceName | undefined {
  let most: { name: FaceName, weight: number } | undefined
  for (const face of faces) {
    if (face.weight > (most?.weight ?? 0.3))
      most = face
  }
  return most?.name
}

/** Lets a frame be drawn. A window that is hidden gets no frames, so it goes on after a while. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const late = window.setTimeout(resolve, 100)
    requestAnimationFrame(() => window.setTimeout(() => {
      window.clearTimeout(late)
      resolve()
    }, 0))
  })
}

export class StageScene extends StageLoading {
  /** She is turned from a side to speak. */
  private turnedToSpeak = false
  /** The gesture whose model loads for the action that is to start. */
  private pendingGesture: GestureName | undefined
  /** When your hand was on her last. */
  private tappedAt = Number.NEGATIVE_INFINITY
  /** The throw: what her body does from the launch to the landing. */
  private readonly flight = createFlight({ reducedMotion: prefersReducedMotion() })
  /** What the models of the air get in this frame, and the move that keeps her in place as one comes in. */
  private readonly airMotion = createAirMotion()
  /** The pose of the offline preview that shows the hair. */
  private preview: { name: HairPreviewName, at: number } | undefined
  private readonly onPreview = (event: Event): void => {
    const name = (event as CustomEvent<unknown>).detail
    if (isHairPreviewName(name))
      this.preview = { name, at: performance.now() }
    this.loop.wake()
  }
  /** How she hangs while held, keeps her balance on a moving window, and swings on the seat under a window. */
  private readonly pendulum = createPendulum()
  private readonly balance = createBalance()
  private readonly seatSwing = createSeatSwing({ reducedMotion: prefersReducedMotion() })

  private readonly onStats = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail
    this.traceFrames = detail === 'frames'
    this.meter.on = detail === true || this.traceFrames
    this.loop.wake()
  }

  /**
   * Counts for `ms` what she does, and gives the account of it. It draws nothing and wakes nothing, so that
   * what is counted is what goes on without it. `undefined` when one is counted already, or she is gone.
   */
  measure(ms: number): Promise<StageStats | undefined> {
    if (this.ledger || this.destroyed)
      return Promise.resolve(undefined)
    const wasOn = this.meter.on
    this.meter.on = true
    const ledger = createLedger({ atMs: performance.now(), pace: this.pace, reasons: reasonsOf(this.moving) })
    this.ledger = ledger
    return new Promise((resolve) => {
      window.setTimeout(() => {
        this.ledger = undefined
        if (this.destroyed)
          return resolve(undefined)
        ledger.parts(this.meter.report(true)?.parts ?? {})
        this.meter.on = wasOn
        resolve(ledger.finish(performance.now(), this.facts()))
      }, ms)
    })
  }

  /** Counts a message from the main layer into the account. Call what it returns when the message is handled. */
  noteMessage(type: string): () => void {
    const ledger = this.ledger
    if (!ledger)
      return () => {}
    const from = performance.now()
    return () => ledger.message(type, performance.now() - from)
  }

  private facts(): StageFacts {
    const rates = this.rates
    return {
      hertz: Math.round(this.loop.hertz * 10) / 10,
      tier: this.governor.tier,
      restFps: rates.rest,
      movingFps: rates.moving,
      width: this.app.renderer.view.width,
      height: this.app.renderer.view.height,
      resolution: this.app.renderer.resolution,
      models: this.visibleModels().length,
      breeze: rates.breeze,
      sheen: rates.sheen,
      extras: rates.extras,
      game: this.gameMode,
    }
  }

  /** When the stage draws. See `frame-loop.ts`. */
  protected override readonly loop = createFrameLoop({
    host: {
      requestFrame: callback => window.requestAnimationFrame(callback),
      cancelFrame: frame => window.cancelAnimationFrame(frame),
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: timer => window.clearTimeout(timer as number),
      now: () => performance.now(),
    },
    rates: () => this.rates,
    count: (what, ms) => this.meter.count(what, ms),
    draw: (deltaMs) => {
      const done = this.meter.start('frame')
      this.drawFrame(deltaMs)
      done()
      const report = this.meter.report()
      if (report) {
        this.ledger?.parts(report.parts)
        window.dispatchEvent(new CustomEvent(STATS_REPORT_EVENT, { detail: report }))
      }
    },
  })
  private readonly breath = createBreath({ reducedMotion: prefersReducedMotion() })
  private readonly onTexture = (event: Event): void => {
    const change = (event as CustomEvent<unknown>).detail
    if (!isTextureSwitch(change))
      return
    this.loop.wake()
    switch (change.part) {
      case 'shadow':
        this.shadowOn = change.on
        break
      case 'breath':
        this.breath.enabled = change.on
        break
      case 'skirt':
        this.skirtOn = change.on
        this.clothSwing.stop()
        break
      case 'speed':
        this.streaksOn = change.on
        break
      case 'soft':
        this.soft.switches.segments = change.on
        this.hairSwing.setSoft(change.on)
        break
      case 'breeze':
        this.soft.switches.breeze = change.on
        break
      case 'touch':
        this.soft.switches.touch = change.on
        break
      case 'sheenHair':
        this.sheenOn.hair = change.on
        break
      case 'sheenBow':
        this.sheenOn.bow = change.on
        break
      case 'sheenSkirt':
        this.sheenOn.skirt = change.on
        break
      case 'sheenBack':
        this.sheenOn.back = change.on
        break
      case 'light':
        this.lightOn = change.on
        this.lightHour = change.hour
        this.lightAt = Number.NEGATIVE_INFINITY
        break
      default:
        this.performer.setStyle({ [change.part]: change.on })
    }
  }
  private lightOn = true
  private lightHour: number | undefined
  private lightAt = Number.NEGATIVE_INFINITY

  private constructor(options: StageSceneOptions, app: Application) {
    super(options, app)
    app.stage.addChild(this.figure)
    window.addEventListener(HAIR_PREVIEW_EVENT, this.onPreview)
    window.addEventListener(TEXTURE_EVENT, this.onTexture)
    window.addEventListener(STATS_EVENT, this.onStats)
    this.meter.timeCalls(app, 'render', 'render')
    this.watchBattery()
  }

  /** Tells the governor how the battery is. A machine that does not say counts as on the charger. */
  private watchBattery(): void {
    const ask = (navigator as { getBattery?: () => Promise<BatteryLike> }).getBattery
    if (typeof ask !== 'function')
      return
    ask.call(navigator).then((battery) => {
      const read = () => this.governor.setBattery({ charging: battery.charging, level: battery.level })
      battery.addEventListener('chargingchange', read)
      battery.addEventListener('levelchange', read)
      read()
    }).catch(() => {})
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
    const core = window.Live2DCubismCore
    const runtime = Live2DFactory.runtimes.find(runtime => runtime.version === 4)
    if (!core || !runtime)
      throw new Error('cubism-runtime-missing')
    await runtime.ready()
    installModelTextures(error => options.onFault(errorCode('texture-decode-failed', error)))
    // Growing the Core 5-r.3 heap can leave existing models' parameter and mesh views
    // pointing at the previous buffer. Reserve before constructing the first model.
    core.Memory.initializeAmountOfMemory(cubismHeapBytes)

    const app = new Application({
      width: options.size.width,
      height: options.size.height,
      resolution: options.resolution,
      autoDensity: true,
      backgroundAlpha: 0,
      antialias: false,
    })
    // The stage alone takes textures off the graphics card (`release.ts`). Pixi would also take those that were
    // not drawn for a while, and those may be wanted at once.
    ;(app.renderer as Renderer).textureGC.mode = GC_MODES.MANUAL
    const scene = new StageScene(options, app)
    options.host.appendChild(app.view)
    app.view.addEventListener('webglcontextlost', (event) => {
      event.preventDefault()
      options.onFault('webgl-context-lost')
    })
    // The scene draws once after its models are placed. The loop draws every frame after that: one call
    // advances the models, draws them, and reads their geometry.
    try {
      await scene.open()
    }
    catch (error) {
      scene.destroy()
      throw error
    }
    return scene
  }

  /**
   * Loads one direction, hidden, and gives it the placement and the hooks of the scene. The work on the page is
   * done in steps with a frame between them, so that she does not stop while she is held; `atOnce` does it in one.
   * Its textures are on the graphics card when it is there.
   */
  protected override loadAngle(suite: Suite, angle: MultiAngle, generation: number, atOnce = false): Promise<Loaded | undefined> {
    // Being asked for is a use, so that what is uploaded now is not released before it shows.
    const unit = unitOf(suite.pose, angle.yawDeg)
    if (unit !== undefined)
      this.usedAt.set(unit, performance.now())
    const already = suite.loaded.get(angle.switchId)
    // A texture that was released, or that a lost context took, is decoded again before the model shows.
    if (already)
      return this.onCard(already) ? Promise.resolve(already) : this.upload(already, nextFrame).then(() => already)
    const pending = suite.loading.get(angle.switchId)
    if (pending)
      return pending

    const load = (async () => {
      try {
        const model = new Live2DModel<Cubism4InternalModel>({ autoUpdate: false, autoInteract: false })
        await Live2DFactory.setupLive2DModel(model, resolveMultiAngleModelUrl(suite.manifestUrl, angle), { autoUpdate: false, autoInteract: false })
        if (this.destroyed || generation !== this.generation) {
          model.destroy({ children: true })
          return undefined
        }

        const loaded: Loaded = { model, angle, pose: suite.pose, tilt: 0, lids: EYE_OPEN.map(() => createEyelid(angle.yawDeg)), eyeOpen: { eyeR: 1, eyeL: 1 } }
        const pause = atOnce ? () => Promise.resolve() : nextFrame
        await pause()
        await this.prepare(loaded, suite.manifest.switchParameter, pause)
        this.meterModel(loaded)
        model.anchor.set(0.5, 0.5)
        model.visible = false
        await this.upload(loaded, pause)
        if (this.destroyed || generation !== this.generation) {
          model.destroy({ children: true })
          return undefined
        }
        suite.loaded.set(angle.switchId, loaded)
        this.figure.addChild(model)
        this.placeModel(loaded)
        return loaded
      }
      finally {
        suite.loading.delete(angle.switchId)
      }
    })()
    suite.loading.set(angle.switchId, load)
    return load
  }

  /** A hand on her head: the hair under it goes down, and comes back. The point is of the window. */
  pressHead(x: number, y: number): void {
    this.soft.pressHead(x - this.figureNow.x, y - this.figureNow.y, this.size.height / DESIGN_SIZE.height, performance.now())
    this.updateFrameRate()
    this.loop.wake()
  }

  /** The window changed its size. The scene fits the body again. */
  resize(size: Size): void {
    if (this.destroyed || (size.width === this.size.width && size.height === this.size.height))
      return
    this.size = size
    this.app.renderer.resize(size.width, size.height)
    this.mask = createMask(size.width, size.height, maskCellPx)
    this.fitAndPlace()
    this.applyFigure()
    this.app.render()
    this.updateShape(true)
  }

  /**
   * The screen changed its ratio. The canvases get the new resolution and are drawn at once. Everything in
   * CSS pixels stays: the place, the hit mask, the pose, and a turn that runs.
   */
  setResolution(resolution: number): void {
    if (this.destroyed || !applyResolution(this.app.renderer, resolution, this.size))
      return
    this.resolution = resolution
    this.app.render()
    this.drawSymbols()
  }

  private drawFrame(deltaMS: number): void {
    const now = performance.now()
    this.frameTime = now
    if (now - this.lightAt >= lightEveryMs) {
      this.lightAt = now
      this.tint = this.lightOn ? tintAt(this.lightHour ?? hourOf(new Date())) : DAY_TINT
    }
    // A long pause counts as at most one slow frame.
    const elapsed = Math.min(50, Math.max(0, deltaMS))
    this.sheenMs = this.rates.sheen
      ? Math.min(SHEEN_FADE_MS, this.sheenMs + elapsed)
      : Math.max(0, this.sheenMs - elapsed)
    this.poseValues = this.motion.step(this.frameTime)
    this.performer.setSpeaking(this.speech !== undefined)
    const side = this.groove.armSide(now)
    const dance = side !== undefined && !this.gameMode && canRaiseHands(this.motion.state, this.standingYaw(),
      this.suite?.selector.current.switchId === 0, this.walkView.walking || this.walkView.turning || !!this.awaiting)
    this.frame = this.performer.step(now, dance ? side : undefined)
    if (this.turnAfterHands && !this.frame.hands)
      this.turnToYaw()
    this.thrown = this.flight.step(this.frameTime)
    this.airWrites = this.airMotion.step(this.frameTime, this.thrown)
    const move = this.alignment.step(this.frameTime)
    if (move && this.shown?.pose === move.pose) {
      this.shifts.set(this.shown.model, move)
      this.placeModel(this.shown)
    }
    this.stepWalk(this.frameTime)
    for (const cue of this.frame.cues ?? []) {
      if (cue.mark)
        this.symbols.mark(cue.mark, this.frameTime)
      if (cue.say)
        this.options.onSay(cue.say)
      if (cue.hairKick && this.frame.hands?.name === 'hairFlick' && !this.gameMode && !this.calm)
        this.hairSwing.kick(cue.hairKick)
      if (cue.swell)
        this.clothSwing.swell(cue.swell)
      this.burst ||= cue.burst === true
    }
    const { lean, knee } = this.balance.step(this.frameTime)
    this.weight = {
      swing: this.seatSwing.step(this.frameTime) * Math.PI / 180,
      hang: this.pendulum.step(this.frameTime),
      lean,
      knee,
    }
    this.updateWantedPose()
    this.easeHandover(deltaMS)
    this.releaseIdle()
    this.previewPose = this.preview && hairPreviewPose(this.preview.name, this.frameTime - this.preview.at)
    this.values = { ...this.frame.values }
    for (const [channel, value] of Object.entries(this.thrown.values) as Array<[keyof ChannelValues, number]>)
      this.values[channel] = Math.max(-1, Math.min(1, (this.values[channel] ?? 0) + value))
    // A gesture has limits for its head that a move would pass, and off the ground there is nothing to move to.
    // While she walks, and until she stands firm again, a song does not move her: the two do not add up.
    const offGround = this.motion.state !== 'standing' && this.motion.state !== 'sitting'
    const onHerWay = this.walkLook.walking || this.walkView.turning || this.walkView.wobbling
    this.grooveFrame = this.groove.step(
      this.frameTime, offGround || onHerWay || this.frame.gesture !== undefined || this.performer.dancing, this.motion.state === 'sitting',
    )
    for (const [channel, value] of Object.entries(this.grooveFrame.values) as Array<[keyof ChannelValues, number]>)
      this.values[channel] = Math.max(-1, Math.min(1, (this.values[channel] ?? 0) + value))
    this.breathFrame = this.breath.step(this.frameTime, {
      face: strongestFace(this.performer.faces),
      mayShift: this.motion.state === 'standing' && this.frame.body.shift === undefined && !this.groove.awake && !this.performer.holdsWeight(this.frameTime)
        && !this.calm && !this.walkLook.walking && !this.walkView.turning && !this.headDrop(this.shown?.pose),
      eyesAt: this.performer.eyesAt,
    })
    const action = this.frame.body.shift
    const beat = this.grooveFrame.body.shift
    this.counterRoll = undefined
    if (!offGround && !onHerWay && (action !== undefined || beat !== undefined || this.breathFrame?.shift))
      this.counterRoll = this.motion.state === 'sitting' ? shiftAngle((action ?? 0) + (beat ?? 0), true) : 0
    this.drawn = this.drawnFace.step({
      nowMs: this.frameTime,
      face: this.performer.wantedFace(this.frameTime),
      canShow: this.shown?.face !== undefined,
      speaking: this.speech !== undefined,
    })
    // She turns partly to you as she begins to speak from a side, and back when she is done.
    const toSpeak = this.bodyYaw() !== this.bodyTurn.yawDeg
    if (toSpeak !== this.turnedToSpeak) {
      this.turnedToSpeak = toSpeak
      this.turnToYaw()
    }
    const yaw = this.thrown.yaw ?? this.frame.yaw
    if (yaw !== this.actionYaw) {
      this.actionYaw = yaw
      this.turnToYaw()
    }
    // Before the models, so that their physics and the picture take the same share of the skirt.
    this.skirtBlend.step(this.skirtOn && !this.calm && this.rates.extras, this.frameTime)
    for (const model of this.visibleModels())
      model.update(deltaMS)
    this.restWalk()
    this.applyFigure()
    let done = this.meter.start('cloth')
    this.updateCloth()
    done()
    done = this.meter.start('soft')
    this.soft.step({
      nowMs: this.frameTime,
      swing: this.hairSwing.value,
      skirt: this.clothSwing.value,
      // During a play the soft pieces rest as well: no lag, no air, no dent.
      calm: this.calm || this.gameMode,
      allow: RATES[this.governor.tier],
    })
    done()
    this.options.onSwing?.(this.weight.swing, this.hang)
    this.options.onSeatFrame?.(deltaMS, !this.calm && !this.gameMode)
    this.updateInertia()
    done = this.meter.start('glint')
    this.updateGlint(deltaMS)
    done()
    this.app.render()
    done = this.meter.start('pace')
    this.measureMotion(deltaMS, now)
    done()
    done = this.meter.start('hair')
    this.updateHair()
    done()
    this.updateShape()
    done = this.meter.start('symbols')
    this.drawSymbols()
    done()
    if (this.speech && this.frameTime - this.speech.startedAt >= this.speech.durationMs)
      this.speech = undefined
    this.updateFrameRate()
    this.ledger?.frame(performance.now(), this.pace, reasonsOf(this.moving))
    this.governor.frame(performance.now() - now, now)
  }

  setGroove(input: GrooveInput): void {
    this.groove.set(input)
    this.loop.wake()
  }

  syncGroove(beat: GrooveBeat | undefined): void {
    this.groove.sync(beat, performance.now())
  }

  setGameMode(on: boolean): void {
    this.gameMode = on
    if (on) {
      this.clothSwing.stop()
      this.speedLines.clear()
    }
  }

  start(): void {
    this.loop.start()
  }

  // ---------------------------------------------------------------------------
  // Faces, actions, and speech
  // ---------------------------------------------------------------------------

  /** Shows a face for a while, or ends it with a neutral name. A name that is no face changes nothing. */
  setExpression(name: string, intensity = 1, holdMs = FACE_HOLD_DEFAULT_MS, idle = false, symbols = true): void {
    const face = resolveFaceName(name)
    if (face === undefined || this.destroyed)
      return
    const now = performance.now()
    const fresh = this.performer.setFace(face === 'neutral' ? undefined : face, now, { intensity, holdMs, idle })
    this.symbols.face(face, now, { fresh, idle, holdMs, symbols })
    this.loop.wake()
  }

  /** Your hand was on her: what answers it in the next moment does not wait for another gesture to end. */
  noteTap(): void {
    this.tappedAt = performance.now()
  }

  /** Runs an action one time. An idle one is drawn at the idle frame rate. */
  playAction(name: ActionName, idle = false, as: ActionPlayAs = {}): void {
    if (this.destroyed)
      return
    if (!BLINK_ACTIONS.includes(name))
      this.actionTicket += 1
    const turning = this.walkView.walking || this.walkView.turning || !!this.awaiting
    // An answer to you does not wait for the turn back from a walk: a gesture has the front only.
    if (!idle && !BLINK_ACTIONS.includes(name) && !this.walkView.walking && this.walkView.turning) {
      const now = performance.now()
      this.walkView.finish(now)
      this.stepWalk(now)
    }
    const front = (this.suite?.selector.current.switchId ?? 0) === 0
    // While a model of the air shows her landing, no gesture can show.
    const state = this.thrown.drawn && this.thrown.art ? 'landing' : this.motion.state
    if (!BLINK_ACTIONS.includes(name))
      this.pendingGesture = undefined
    const played = playedAction(name, state, front, this.reducedMotion)
    const pose = gestureOf(played)
    // A curtsy does not wait for its model: her body starts now, and the art goes with it only if it is there.
    if (pose && kneesOf(pose)) {
      const ready = (this.otherSuites.get(pose)?.loaded.size ?? 0) > 0
      this.startAction(played, idle, artGoesWith(pose, { state, front, walking: this.walkLook.walking, ready }), as)
      return
    }
    if (!isGesture(played) || wantedPoseOf(state, played, front) !== played) {
      // A gesture whose pose cannot show here moves her head and body only.
      this.startAction(played, idle, !isGesture(played) && canRaiseHands(state, this.standingYaw(), front, turning), as)
      return
    }
    // Its pose and its time start together, once the model is there.
    const ticket = this.actionTicket
    const askedAt = performance.now()
    this.pendingGesture = played
    void this.loadGesture(played).then(() => {
      if (this.destroyed || ticket !== this.actionTicket)
        return
      this.pendingGesture = undefined
      const ready = (this.otherSuites.get(played)?.loaded.size ?? 0) > 0
      // The preview waits for the model: you asked for this one, and look for it.
      const next = afterLoad(played, ready, !as.preview && isLateGesture(askedAt, performance.now()))
      if (next)
        this.startAction(next, idle, true, as)
    })
  }

  /** The action of this name ends before its time, and one whose model still loads does not start. */
  endAction(name: ActionName): void {
    if (this.destroyed)
      return
    if (this.pendingGesture === name) {
      this.pendingGesture = undefined
      this.actionTicket += 1
    }
    this.performer.end(name, performance.now())
    this.loop.wake()
  }

  private startAction(name: ActionName, idle: boolean, art = true, as: ActionPlayAs = {}): void {
    const now = performance.now()
    this.performer.play(name, now, idle, art, now - this.tappedAt < tapAnswerMs, as)
    this.symbols.action(name, now, idle)
    this.loop.wake()
  }

  /** One comic mark that comes with no face. */
  showMark(name: SymbolName): void {
    if (this.destroyed)
      return
    this.symbols.mark(name, performance.now())
    this.loop.wake()
  }

  /** The face and the action end, smoothly. */
  stopPerformance(): void {
    if (this.destroyed)
      return
    this.actionTicket += 1
    this.performer.stop(performance.now())
    this.symbols.clear()
    this.loop.wake()
  }

  lookAt(x: number, y: number, durationMs: number, eyesOnly = false): void {
    if (this.destroyed)
      return
    this.performer.look(x, y, performance.now(), durationMs, eyesOnly)
    this.loop.wake()
  }

  /**
   * Shows what her body does: held, sitting, in the air, landing, or standing. A held body is in the carried
   * pose, and a sitting body is in the sit pose. The air and the landing are the standing pose with the make-do
   * motion. The face for it comes from the main layer.
   */
  setMotion(state: MotionState, vx = 0, vy = 0, impact?: MotionImpact, calm = false, eta?: number): void {
    if (this.destroyed)
      return
    const now = performance.now()
    this.calm = calm
    if (isThrowSwitch(this.motion.state, state))
      this.quickFadeUntil = now + THROW_SWITCH_MS
    // A change of the body ends a gesture, so that she can be picked up at any time.
    if (state !== this.motion.state) {
      this.performer.dropGesture(now, true)
      this.actionTicket += 1
      // The frame still holds the gesture that was just dropped.
      this.frame = { ...this.frame, gesture: undefined, hands: undefined }
    }
    // Caught in the air, the rest of her goes on the way that she flew.
    if (state === 'held' && !calm)
      this.pendulum.hold(this.airSpeed.x)
    else if (calm)
      this.pendulum.stop()
    else if (this.pendulum.held)
      this.pendulum.release()
    if (state !== 'standing' && state !== 'sitting')
      this.balance.stop()
    this.motion.set(state, now, vx, vy)
    if (state === 'landing')
      this.soft.land()
    const makeDo = calm || this.reducedMotion || this.gameMode
    const drawn = state === 'air' && !makeDo && this.airReady()
    this.flight.set(state, now, { vx, vy, impact, calm, eta, drawn })
    // The pose of the air comes from the flight, so the flight moves on before the pose is chosen.
    if (drawn || this.thrown.drawn)
      this.thrown = this.flight.step(now)
    if (loadsAir(state, makeDo)) {
      void this.loadAir()
      // The standing front, to which she comes back, is decoded again now if the card let it go.
      const front = this.suite?.manifest.angles[0]
      if (this.suite && front && this.suite.loaded.has(front.switchId))
        void this.loadAngle(this.suite, front, this.generation)
    }
    this.airSpeed = state === 'air' ? { x: vx, y: vy } : { x: 0, y: 0 }
    this.windowSpeed = state === 'air' || state === 'held' ? { x: vx, y: vy } : { x: 0, y: 0 }
    this.updateFrameRate()
    // When she is picked up, the offsets of the action that runs go at once.
    this.performer.setStance(poseOfMotion(state))
    this.updateWantedPose()
    // Off her feet, or landed: a walk that ran is over.
    if (state !== 'standing')
      this.cutWalk()
    this.loop.wake()
  }

  /**
   * The body moves her window along an edge, or no longer does. `phase` is the frame of the step that goes with
   * the place of the window now, `speed` is in points per second, `loop` says that the frame is one of the loop,
   * and `pace` is how she goes.
   */
  setWalk(dir: -1 | 0 | 1, phase = 0, speed = 0, loop = false, pace: WalkPace = 'usual'): void {
    if (this.destroyed || (dir === 0 && !this.walkView.walking))
      return
    const now = performance.now()
    if (dir === 0) {
      this.walkView.stop(now, !this.calm)
    }
    else {
      if (!this.walkView.walking)
        this.readyWalkModels(dir)
      this.walkView.set(dir, phase, speed, now, { loop, pace, fromYawDeg: this.standingYaw() })
    }
    // The hair and the skirt feel the way of the window.
    this.windowSpeed = { x: dir === 0 ? 0 : speed, y: 0 }
    this.stepWalk(now)
    this.updateFrameRate()
    this.loop.wake()
  }

  /** The standing direction on the screen, if one is. */
  private standingYaw(): number | undefined {
    return this.shown?.pose === 'standing' ? this.shown.angle.yawDeg : undefined
  }

  /** Moves the walk on to `nowMs`, and turns her when the turn of the walk goes on. */
  private stepWalk(nowMs: number): void {
    const before = this.walkLook.yawDeg
    this.walkLook = this.walkView.step(nowMs, this.standingYaw(), this.actionYaw ?? this.bodyYaw())
    if (before !== this.walkLook.yawDeg)
      this.turnToYaw()
  }

  /** The step goes back to both feet together only when her side is off the screen, or stays for something else. */
  private restWalk(): void {
    if (this.walkView.walking || this.walkView.turning)
      return
    const shown = this.shown
    if (!shown || !isSide(shown) || this.shownYaw() === shown.angle.yawDeg)
      this.walkView.rest()
  }

  /** Her three-quarter direction and her side toward `dir` are brought back to the graphics card for the turn. */
  private readyWalkModels(dir: -1 | 1): void {
    const suite = this.suite
    if (!suite)
      return
    for (const angle of suite.manifest.angles) {
      const yaw = angle.yawDeg * dir
      if (yaw > 0 && yaw <= WALK_VIEW.yawDeg && suite.loaded.has(angle.switchId))
        void this.loadAngle(suite, angle, this.generation)
    }
  }

  /** A walk, and the turn back from one, end at once with no wobble: she left her feet. */
  private cutWalk(): void {
    if (!this.walkView.walking && !this.walkView.turning)
      return
    this.walkView.drop()
    this.walkLook = this.walkView.step(performance.now())
    this.turnToYaw()
  }

  /** A place of the pointer that drags her, in screen points, with the time of its event. */
  dragPointer(x: number, timeMs: number): void {
    this.pendulum.pointer(x, timeMs, performance.now())
    this.loop.wake()
  }

  /** The pointer lets her go. It returns the speed of her swing, in points per second, which goes with the throw. */
  releaseDrag(): { vx: number, vy: number } {
    const sway = this.pendulum.release()
    this.loop.wake()
    const share = this.reducedMotion ? REDUCED_FIGURE_SCALE : 1
    return { vx: sway.vx * share, vy: sway.vy * share }
  }

  /** The window that she is on changed its speed by this much, in points per second. */
  jolt(vx: number, vy: number): void {
    if (this.destroyed)
      return
    this.balance.jolt(vx, vy)
    this.loop.wake()
  }

  /** She sits on the board below the top edge of a window, or she does not any more. */
  setSwing(onBoard: boolean, calm: boolean): void {
    this.onBoard = onBoard
    this.seatSwing.set(onBoard, calm, performance.now())
    this.loop.wake()
  }

  startSpeech(durationMs: number): void {
    this.speech = { startedAt: performance.now(), durationMs }
    this.symbols.speech(this.speech.startedAt)
    this.updateFrameRate()
    this.loop.wake()
  }

  stopSpeech(): void {
    this.speech = undefined
    this.loop.wake()
  }

  // ---------------------------------------------------------------------------
  // The life of the scene
  // ---------------------------------------------------------------------------

  /** Stops drawing while the window is hidden, and starts again when it is shown. */
  setPaused(paused: boolean): void {
    if (this.destroyed)
      return
    if (paused) {
      this.cutWalk()
      this.loop.stop()
      // A mark does not wait for her to be shown again.
      this.symbols.clear()
      this.speedLines.clear()
      this.clothSwing.stop()
      this.skirtBlend.reset()
      this.soft.stop()
      this.symbolView.clear(this.size, this.resolution)
    }
    else
      this.loop.start()
  }

  destroy(): void {
    if (this.destroyed)
      return
    this.destroyed = true
    this.generation += 1
    window.removeEventListener(HAIR_PREVIEW_EVENT, this.onPreview)
    window.removeEventListener(TEXTURE_EVENT, this.onTexture)
    window.removeEventListener(STATS_EVENT, this.onStats)
    this.loop.stop()
    this.suite = undefined
    this.otherSuites.clear()
    this.gestureLoads.clear()
    this.usedAt.clear()
    this.shown = undefined
    this.lastMask = undefined
    this.app.destroy(true, { children: true, texture: true, baseTexture: true })
  }
}
