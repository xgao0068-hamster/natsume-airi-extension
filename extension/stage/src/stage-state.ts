import type { BreathFrame } from './breath'
import type { Rates } from './governor'
import type { GrooveFrame } from './groove'
import type { DrawnFrame } from './drawn-face'
import type { Deform, DeformSpec, FigureTransform, Point } from './figure-motion'
import type { Pace } from './frame-rate'
import type { FlightFrame } from './flight'
import type { Rect, Size } from './geometry'
import type { HairPreviewPose } from './hair-preview'
import type { Mask } from './hit-mask'
import type { PerformanceFrame } from './performer'
import type { PoseId } from './pose'
import type { PoseAnchors, PoseGeometry } from './pose-anchors'
import type { SheenPart } from './material-light'
import type { SleeveTiming } from './sleeves'

import type { Application } from '@pixi/app'
import { Container } from '@pixi/display'

import type { GestureName } from '../../shared/performances'
import type { Inertia } from './inertia'
import type { MeshCapture } from './mesh-deform'
import type { ChannelValues } from './performance-data'
import type { Model, Loaded, Suite, StageSceneOptions } from './stage-types'
import { SHEEN_FADE_MS, maskCellPx, prefersReducedMotion } from './stage-types'
import type { FrameLoop } from './frame-loop'

import type { createAirMotion } from './air-pose'
import { createAlignment } from './air-pose'
import { createBodyTurn, speakingYaw } from './body-turn'
import { createClothSwing, createSkirtBlend } from './cloth-swing'
import { createDrawnFace } from './drawn-face'
import type { Ledger } from './stage-ledger'
import { paceOf, strideOf } from './frame-rate'
import { createMeter, FRAME_EVENT } from './frame-stats'
import { createGovernor, RATES } from './governor'
import { createGroove } from './groove'
import { DAY_TINT } from './light'
import { createSpeedLines } from './speed-lines'
import { createShadowFade } from './shadow'
import { Crossfader, TURN_RISE_MS } from './crossfade'
import { IDENTITY } from './figure-motion'
import { createHandover } from './handover'
import { createHairSwing } from './hair-swing'
import { CALM_MS, CALM_PX_PER_SECOND } from './motion-speed'
import { createSoftBody } from './soft'
import { createMask } from './hit-mask'
import { createPerformer } from './performer'
import { OpacityFilter } from './opacity-filter'
import { createPoseMotion } from './pose-motion'
import { SymbolView } from './symbol-view'
import { createSymbols } from './symbols'
import { createWalkView } from './walk-view'

/**
 * The bottom layer of `StageScene`: the state that more than one layer reads or writes, and how often she draws.
 */

/** The most frames a second while osu! is played. */
const GAME_FPS = 30

/**
 * What may be drawn at the rest rate while it moves no point by a pixel of the screen in a frame: the springs
 * while they come to rest, which move her body only, and a small move of the idle time, which moves her eyes
 * too. An action of a reaction, a walk, a throw, and a change of pose always have the full rate.
 */
const REST_WHEN_BODY_SLOW = ['hairSwing', 'skirt', 'soft'] as const

export abstract class StageState {
  /** When the stage draws. `StageScene` makes it: the frames of the page are asked for in its file only. */
  protected abstract readonly loop: FrameLoop

  protected constructor(protected readonly options: StageSceneOptions, app: Application) {
    this.app = app
    this.size = options.size
    this.resolution = options.resolution
    this.mask = createMask(options.size.width, options.size.height, maskCellPx)
    this.symbolView = new SymbolView(options.marks)
  }

  protected readonly app: Application
  protected readonly bodyTurn = createBodyTurn(0)
  protected turnAfterHands = false
  /** The suite of the standing pose. It owns the yaw. */
  protected suite: Suite | undefined
  /** The suites of the poses that are not standing, by pose, once their manifests are read. */
  protected readonly otherSuites = new Map<PoseId, Suite>()
  protected shown: Loaded | undefined
  /** The gestures that load now. */
  protected readonly gestureLoads = new Map<GestureName, Promise<void>>()
  /** When each loaded gesture was last on the screen or wanted. */
  protected readonly gestureUsedAt = new Map<GestureName, number>()
  /** Counts what ends a gesture that still loads: another action, a stop, and a change of the body. */
  protected actionTicket = 0
  /** The pose that the body asks for now. The model of it shows as soon as it is loaded. */
  protected wantedPose: PoseId = 'standing'
  protected anchors: PoseAnchors | undefined
  protected geometry: PoseGeometry | undefined
  protected readonly crossfader = new Crossfader<Model>(new OpacityFilter())
  /** Carries the previous drawing into the next pose. See `handover.ts`. */
  protected readonly handover = createHandover<Model>()
  /** Keep drawing the old model until both the head limits and the blink are ready. */
  protected awaiting: { loaded: Loaded, crossfadeMs: number, at: number, lead: number } | undefined
  protected swapAt = Number.NEGATIVE_INFINITY
  protected swapDown = 0
  protected sleeves: SleeveTiming | undefined
  /** Until then, a change of model belongs to a throw, and is quick. */
  protected quickFadeUntil = Number.NEGATIVE_INFINITY
  /** Counts the loads and the teardowns, so that a load that ends after a teardown knows it is stale. */
  protected generation = 0
  protected destroyed = false
  /** The scale and the position that all directions share. */
  protected currentFit: { scale: number, x: number, y: number } | undefined
  /** The pivot of the models, in the canvas. All poses share the canvas. */
  protected pivot: { x: number, y: number } | undefined
  /** The drawn area in the window, and the face in it. */
  protected bodyRect: Rect | undefined
  protected faceRect: Rect | undefined

  protected size: Size
  protected resolution: number
  protected mask: Mask
  protected lastShapeAt = Number.NEGATIVE_INFINITY
  protected lastMask: Mask | undefined

  /** The faces and the actions. See `performer.ts`. */
  protected readonly performer = createPerformer({ reducedMotion: prefersReducedMotion() })
  protected frame: PerformanceFrame = { values: {}, yaw: undefined, busy: 'none', body: {}, eyesHeld: false }
  /** The features that are drawn over her face: which of them show, and their pictures. See `drawn-face.ts`. */
  protected readonly drawnFace = createDrawnFace({ reducedMotion: prefersReducedMotion() })
  protected drawn: DrawnFrame | undefined
  protected thrown: FlightFrame = { phase: undefined, art: undefined, drawn: false, values: {}, body: {}, yaw: undefined, lift: 0, airborne: false, active: false }
  /** The face, the action, and the throw together: what the models are written with. */
  protected values: ChannelValues = {}
  protected push: Readonly<Inertia> = { side: 0, up: 0 }
  protected airWrites: ReturnType<ReturnType<typeof createAirMotion>['step']> = {}
  protected readonly alignment = createAlignment()
  /** How far each model is moved from the place of its pose, in canvas pixels. */
  protected readonly shifts = new WeakMap<Model, { x: number, y: number }>()
  /** Keep the new lids closed even if the first frame arrives late. */
  protected blinkUntil = Number.NEGATIVE_INFINITY
  /** The speed of the body in the air, for what the physics feels. */
  protected airSpeed = { x: 0, y: 0 }
  protected readonly hairSwing = createHairSwing({ reducedMotion: prefersReducedMotion() })
  /** The speed of the window while she flies or is carried, for the hair. */
  protected windowSpeed = { x: 0, y: 0 }
  /** The head of the shown model at the last draw, in the window: now and at rest. */
  protected hairHead: { now: Point, rest: Point } | undefined
  /** What the bend of this frame was made of. */
  protected bendOf: { spec: DeformSpec, bend: number } | undefined
  protected previewPose: HairPreviewPose | undefined

  /** The bend of the figure now. */
  protected deform: Deform | undefined
  protected transfer: Point | undefined
  /** The points of each model as its last draw moved them. The hit mask follows them. */
  protected readonly captures = new WeakMap<Model, MeshCapture>()
  /** Every model is in this container, so that the whole character can move. */
  protected readonly figure = new Container()
  protected figureNow: Readonly<FigureTransform> = IDENTITY
  protected readonly symbols = createSymbols()
  protected readonly symbolView: SymbolView
  protected readonly reducedMotion = prefersReducedMotion()
  /** The direction that an action asks for now. It comes before the yaw of the body. */
  protected actionYaw: number | undefined
  /** The make-do pose for being held, in the air, and landing. See `pose-motion.ts`. */
  protected readonly motion = createPoseMotion({ reducedMotion: prefersReducedMotion() })
  protected onBoard = false
  protected hang: { x: number, y: number } | undefined
  protected weight = { swing: 0, hang: 0, lean: 0, knee: 0 }

  protected poseValues = this.motion.step(0)
  /** Her side and the frame of her step while the body moves her window along an edge. See `walk-view.ts`. */
  protected readonly walkView = createWalkView({ reducedMotion: prefersReducedMotion() })
  protected walkLook = this.walkView.step(0)
  /** The directions of a walk were loaded, or could not be: her step is told from then on. */
  protected walkReady = false
  /** How far her lean has taken her face to the side, in whole points. */
  protected faceShift = 0
  /** What a frame is made of, for the preview. It is off in the extension. See `frame-stats.ts`. */
  protected traceFrames = false
  protected readonly meter = createMeter({
    now: () => performance.now(),
    mark: (name, start, end) => {
      if (this.traceFrames && name === 'frame') {
        const hz = this.loop.hertz
        const budgetMs = 1000 * strideOf(this.pace, hz, this.rates) / hz
        window.dispatchEvent(new CustomEvent(FRAME_EVENT, {
          detail: { end, renderMs: end - start, pace: this.pace, budgetMs },
        }))
      }
      performance.measure(`natsume:${name}`, { start, end })
      // A recording of the profiler has it by now. The page does not keep a list that only grows.
      performance.clearMeasures(`natsume:${name}`)
    },
  })
  protected slowBody = false
  protected slowAll = false
  /** How fast her body went in the frame before, in screen pixels a second. */
  protected bodySpeed = Number.POSITIVE_INFINITY
  /** She goes so slowly that the bend of the frame before serves this one too. */
  protected bendCalm = false
  /** Nothing moves but her breath and the air: then the hit mask is looked at less often. */
  protected quiet = false
  /** The account that is counted now for `stage-stats`, and what was true of the pace in the last frame. */
  protected ledger: Ledger | undefined
  protected moving: Readonly<Record<string, boolean>> = {}

  /** The pace that the last frame asked for. A faster one ends a sleep of the loop. */
  protected get pace(): Pace {
    return this.loop.pace
  }

  protected set pace(next: Pace) {
    this.loop.pace = next
  }
  protected counterRoll: number | undefined
  protected breathFrame: Readonly<BreathFrame> | undefined
  /** How she moves to a song or during a play. See `groove.ts`. */
  protected readonly groove = createGroove({ reducedMotion: prefersReducedMotion() })
  protected grooveFrame: GrooveFrame = { values: {}, body: {} }
  /** A play of osu! goes on: she draws less, and no more often than the rest rate. */
  protected gameMode = false
  /** She is quiet, in a game, in do-not-disturb, or hidden, as the last message about her body said. */
  protected calm = false
  protected readonly shadowFade = createShadowFade()

  /** The skirt follows her late. See `cloth-swing.ts`. */
  protected readonly clothSwing = createClothSwing({ reducedMotion: prefersReducedMotion() })
  protected skirtOn = true
  /** Goes from the springs of the stage to the physics of the model and back, with no jump. */
  protected readonly skirtBlend = createSkirtBlend()
  /** The soft pieces of the hair and the clothes. See `soft.ts`. */
  protected readonly soft = createSoftBody({ reducedMotion: prefersReducedMotion() })
  protected readonly speedLines = createSpeedLines()
  protected streaksOn = true
  protected streaking = false
  /** A sneeze came out in this frame. */
  protected burst = false
  protected turnedFast = false
  protected tint = DAY_TINT
  protected readonly governor = createGovernor()
  /** The light on her hair and cloth. See `material-light.ts`. */
  protected readonly sheenOn: Record<SheenPart, boolean> = { hair: true, bow: true, skirt: true, back: true }
  /** One clock for the whole scene, including both models in a turn. */
  protected sheenMs = SHEEN_FADE_MS

  protected frameTime = 0
  protected speech: { startedAt: number, durationMs: number } | undefined

  /**
   * What moves now. She only breathes when none of it does: the slow motion of the art is part of that, and so
   * are a blink and the slow move of her weight, which the rest rate draws well. So is what moves no point by a
   * pixel of the screen in a frame: the springs of `REST_WHEN_BODY_SLOW`, and an idle motion.
   */
  protected updateFrameRate(): void {
    const still = this.motion.state === 'standing' || this.motion.state === 'sitting'
    // A move to a song is slow and goes on for long, so the rest rate draws it, with what it stirs up.
    const grooving = this.groove.awake
    // The names go into the account of `stage-stats`, which says why she is not at rest.
    const moving = {
      airborne: !still,
      speech: this.speech !== undefined,
      crossfade: this.crossfader.fading || !!this.awaiting,
      performance: this.frame.busy === 'full',
      idleMotion: this.frame.busy === 'idle',
      drawnFace: this.drawnFace.moving,
      hairSwing: !grooving && this.hairSwing.awake,
      preview: this.previewPose !== undefined,
      weight: this.weight.swing !== 0 || this.weight.hang !== 0 || this.weight.lean !== 0 || this.weight.knee !== 0,
      symbols: this.symbols.active.length > 0,
      shadow: !grooving && this.shadowFade.moving,
      skirt: !grooving && (this.clothSwing.awake || this.skirtBlend.moving),
      soft: !grooving && this.soft.awake,
      streaks: this.streaking,
      walk: this.walkLook.walking,
      turn: this.walkView.turning,
      wobble: this.walkView.wobbling,
      align: this.alignment.running,
    }
    // Not even anything slow: then only her breath and the air move her.
    this.quiet = !grooving && !this.thrown.active && !this.hairSwing.awake && !this.clothSwing.awake && !this.skirtBlend.moving && !this.soft.awake && !Object.values(moving).some(Boolean)
    // The old drawing's alignment must not hold quiet springs at full speed on
    // the new one. During that settling window use the new drawing's own speed.
    const settledCut = this.frameTime - this.swapAt < TURN_RISE_MS + CALM_MS && this.bodySpeed < CALM_PX_PER_SECOND
    if (this.slowBody || settledCut) {
      for (const name of REST_WHEN_BODY_SLOW)
        moving[name] = false
    }
    if (this.slowAll)
      moving.idleMotion = false
    this.moving = moving
    this.pace = this.gameMode && !this.thrown.active && still
      ? 'rest'
      : paceOf({ thrown: this.thrown.active, moving: Object.values(moving) })
  }

  /** How often she may draw now, and whether the extras are on. */
  protected get rates(): Readonly<Rates> {
    const rates = RATES[this.governor.tier]
    // During a play, limit movement and frame rate. Only the governor changes the light.
    return this.gameMode
      ? { rest: Math.min(rates.rest, GAME_FPS), moving: GAME_FPS, fast: rates.fast, extras: false, segments: false, breeze: false, sheen: rates.sheen }
      : rates
  }

  /** The yaw that her body holds: that of the body, and partly to you while she speaks from a side. */
  protected bodyYaw(): number {
    return speakingYaw(this.bodyTurn.yawDeg, this.speech !== undefined, this.motion.state === 'standing')
  }
}
