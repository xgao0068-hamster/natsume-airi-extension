import type { Renderer } from '@pixi/core'
import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

import type { BreathFrame } from './breath'
import type { Rates } from './governor'
import type { GrooveBeat, GrooveFrame, GrooveInput } from './groove'
import type { ClothCore, ClothModel } from './cloth-field'
import type { DrawnFrame } from './drawn-face'
import type { FaceCore, FaceLayer, FaceRenderer } from './drawn-face-layer'
import type { Eyelid } from './face-life'
import type { BodyPart, Deform, DeformSpec, FigureTransform, Point, Support } from './figure-motion'
import type { Pace } from './frame-rate'
import type { FlightFrame } from './flight'
import type { Rect, Size } from './geometry'
import type { HairPins, PaintCore, Pixels } from './hair-paint'
import type { HairCore, HairModel } from './hair-layer'
import type { HairPreviewName, HairPreviewPose } from './hair-preview'
import type { Mask } from './hit-mask'
import type { MultiAngle, MultiAngleManifest, MultiAngleSelector } from './multi-angle'
import type { PerformanceCore, PerformanceFrame } from './performer'
import type { PoseDefinition, PoseId } from './pose'
import type { PoseAnchors, PoseGeometry } from './pose-anchors'
import type { RefineCore } from './mesh-refine'
import type { WornPart } from './soft'
import type { Shadow, Surface } from './shadow'
import type { Streak } from './speed-lines'
import type { MotionState } from './pose-motion'
import type { WalkCore, WalkPace } from './walk-view'
import type { HeadBox } from './symbols'
import type { Material, MaterialCore, SheenAngles, SheenFrame, SheenPart } from './material-light'
import type { SheenRenderer } from './material-light-view'
import type { TapZone } from './tap-zones'

import { Application } from '@pixi/app'
import { ShaderSystem } from '@pixi/core'
import { Container } from '@pixi/display'
import { install as installUnsafeEval } from '@pixi/unsafe-eval'
import { Live2DFactory, Live2DModel } from 'pixi-live2d-display/cubism4'

import type { MotionImpact, StageStats } from '../../shared/messages'
import type { ActionName, FaceName, GestureName, SymbolName } from '../../shared/performances'
import type { BreathCore } from './breath'
import type { Inertia, InertiaCore, LiftCore, SkirtCore } from './inertia'
import type { MeshCapture, MeshCore, MeshLayer } from './mesh-deform'
import type { MotionPart } from './motion-speed'
import type { Picture } from './model-texture'
import type { ChannelValues } from './performance-data'

import { BLINK_ACTIONS, FACE_HOLD_DEFAULT_MS, GESTURE_NAMES, gestureOf, GESTURES, isGesture, kneesOf, resolveFaceName } from '../../shared/performances'
import { frameIn } from '../../shared/stage-frame'
import { AIR_BLINK_MS, AIR_KEEP_MS, AIR_LIMITS, airChannels, airFadeMs, airInUse, airPoseValues, createAirMotion, createAlignment, loadsAir, wantedBodyPose } from './air-pose'
import { createBodyTurn, speakingYaw } from './body-turn'
import { createBreath, writeBreath } from './breath'
import { clothLines, clothRuleOf, createClothDeform, measureCloth, NATSUME_CLOTH } from './cloth-field'
import { createClothSwing, createSkirtBlend } from './cloth-swing'
import { createDrawnFace } from './drawn-face'
import { createFaceLayer, measureFace, spritesOf, writeFaceParameters } from './drawn-face-layer'
import { DrawnFaceView } from './drawn-face-view'
import { createEyelid } from './face-life'
import { createFrameLoop } from './frame-loop'
import type { Ledger, StageFacts } from './stage-ledger'
import { createLedger } from './stage-ledger'
import { paceOf, strideOf } from './frame-rate'
import { createMeter, FRAME_EVENT, STATS_EVENT, STATS_REPORT_EVENT } from './frame-stats'
import { createGovernor, RATES } from './governor'
import { createGroove } from './groove'
import { DAY_TINT, hourOf, tintAt } from './light'
import { boxOf as sheenBoxOf, createGlint, materialsOf, sheenFaultCode, sheenFrame, sheenHead } from './material-light'
import { attachSheen } from './material-light-view'
import { createSpeedLines } from './speed-lines'
import { contactShadow, createShadowFade } from './shadow'
import { isTextureSwitch, TEXTURE_EVENT } from './texture-events'
import { crossfadeDuration, Crossfader, isThrowSwitch, QUICK_LEAD_MS, swapWeight, THROW_SWITCH_MS, TURN_LEAD_MS, TURN_RISE_MS, turnAlignment } from './crossfade'
import { BELT, BODY_KEYS, createDeform, deformSpecOf, DESIGN_SIZE, figureTransform, IDENTITY, isStill, keepInWindow, partOfMesh, pivotOf, REDUCED_FIGURE_SCALE, shiftAngle, transformPoint, turnAbout } from './figure-motion'
import { dressDeform, measureSkeleton, supportBody } from './skeleton'
import { createFlight } from './flight'
import { createBalance, createPendulum, createSeatSwing, seatHang } from './pendulum'
import { afterLoad, artGoesWith, clampPose, gesturesToRelease, gestureValues, isLateGesture, limitsOf, playedAction, sipMouthLimit, SWAP_FADE_MS, SWAP_SINK, wantedPoseOf } from './gesture'
import { createHandover, headLimits, placesOf, sharesPlace } from './handover'
import { bendTurnAt, hairRuleOf } from './hair-field'
import { chinOf, hairHangsAt, measureHair, shapeHair } from './hair-layer'
import { findPins, paintFollowsAt, paintLayer, tipWeights } from './hair-paint'
import { HAIR_PREVIEW_EVENT, hairPreviewPose, isHairPreviewName } from './hair-preview'
import { createHairSwing, turnKick } from './hair-swing'
import { createInertia, LOOSE_END, pushPhysics, SKIRT_OUTPUT, writeLift, writeSkirtShare } from './inertia'
import { compose, createBendMemory, createMeshBender, createMeshCapture } from './mesh-deform'
import { CALM_MS, CALM_PX_PER_SECOND, createMotionMeter, createSlowGate, motionPartOf } from './motion-speed'
import { createOutlineGate } from './outline-gate'
import { refineCore } from './mesh-refine'
import { createSoftBody, wearLayer, wornParts } from './soft'
import { REFINE } from './softness'
import { clearMask, createMask, fillMesh, maskContains, maskToRects } from './hit-mask'
import { computeModelFit } from './model-fit'
import { mouthOpenAt } from './mouth'
import { createPerformer, writePerformance } from './performer'
import {
  createMultiAngleSelector,
  isCurrentAngleTurn,
  parseMultiAngleManifest,
  resolveMultiAngleModelUrl,
  runAngleTurn,
} from './multi-angle'
import { installModelTextures, ModelTextureResource } from './model-texture-resource'
import { OpacityFilter } from './opacity-filter'
import { artInWindow, computeStandFit, faceRegion } from './placement'
import { AIR_POSE_IDS, anchorsUrl, isAirPose, POSES, PRELOAD_POSE_IDS, poseManifestUrl, poseOfMotion } from './pose'
import { canvasPointInWindow, headDropOf, headOffsetOf, parsePoseAnchors, poseChinInWindow, poseFit, poseGeometry } from './pose-anchors'
import { createPoseMotion, writePose } from './pose-motion'
import { applyResolution } from './resolution'
import { canRaiseHands, coverLimits, writeStandingHands } from './standing-hands'
import { SymbolView } from './symbol-view'
import { tapZone } from './tap-zones'
import { createSymbols, followHead, headBox, headViewOf, layoutSymbols } from './symbols'
import { createWalkView, WALK_VIEW, walkFadeMs, writeWalkBody, writeWalkStep } from './walk-view'

/**
 * The Live2D scene of the stage: the Pixi application, the models of one pose, the turn between
 * directions, the faces and actions, the motion of the whole character, the comic marks, the mouth,
 * and the hit mask.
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
 * `soft.ts` (the soft pieces of the hair and the clothes), `mesh-refine.ts` (the points that they need), and
 * `walk-view.ts` (her side while she walks).
 *
 * The scene keeps three suites: the standing pose (six directions), the carried pose, and the sit pose
 * (the front only for each). The suite of a gesture loads when she does it and is released after a while, and so
 * do the three of the air, which load as she is picked up. The standing front loads first, and the page is ready after it. The carried
 * and the sit pose load next in the background, then the other standing directions, and each model gets its
 * texture on the graphics card at once. So a change of pose is a crossfade between models that are ready.
 */

type Model = Live2DModel<Cubism4InternalModel>

/** One loaded direction of the pose. */
interface Loaded {
  model: Model
  angle: MultiAngle
  pose: PoseId
  /** The hair of the model, or `undefined` when none is known. */
  hair?: HairModel
  /** The clothes painted into the hair of a 3/4 or side direction, which follow the clothes. */
  painted?: HairPins
  tips?: ReadonlyMap<number, Float32Array>
  /** The tilt of the head that the meshes of the last frame were worked out with. */
  tilt: number
  /** The eyelids of this model, which shut fast and open slowly. */
  lids: readonly Eyelid[]
  /** Where the skirt of the model is, or `undefined` when it does not follow her. */
  cloth?: ClothModel
  /** The drawables that are an arm or a leg, which do not move by their height. */
  bodyParts?: ReadonlyArray<BodyPart | undefined>
  /** Puts the drawn features on the model, or `undefined` for one that cannot have them. */
  face?: FaceLayer
  /** How far her eyes were open at the last update, which drawn eyes follow. */
  eyeOpen: { eyeR: number, eyeL: number }
  /** The skirt of a sitting body, which only falls in and spreads as she sits down. */
  seatCloth?: ClothModel
  /** The small cloth of each drawable, for a model whose hair hangs. */
  worn?: ReadonlyArray<WornPart | undefined>
  /** What the light on her hair and cloth needs of this model, when it has any. */
  sheen?: ModelSheen
}

/** The meshes that the light reads, and the angles of the model in the last frame. */
interface ModelSheen {
  face: number[]
  headband: number[]
  bow: number[]
  skirt: number[]
  angles: Omit<SheenAngles, 'yaw' | 'lean'> & { body: number }
}

interface Suite {
  pose: PoseId
  manifestUrl: string
  manifest: MultiAngleManifest
  selector: MultiAngleSelector
  /** The loaded directions by `switchId`. */
  loaded: Map<number, Loaded>
  /** The directions that load now, so that none loads twice. */
  loading: Map<number, Promise<Loaded | undefined>>
}

/** Whether a model is one of the two sides of the standing pose, which she walks with. */
function isSide({ pose, angle }: Loaded): boolean {
  return pose === 'standing' && Math.abs(angle.yawDeg) === WALK_VIEW.yawDeg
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
  /**
   * Called in each frame with the angle of the swing that she sits on, in radians, and the point that it hangs
   * from, so that the page turns the seat with her.
   */
  onSwing?: (radians: number, hang: { x: number, y: number } | undefined) => void
  /**
   * Called in each frame with the time since the last one, so that the page moves what is on the seat in the frames
   * of the stage. `moves` is false while she is calm or in a game. A call asks for no frame of its own.
   */
  onSeatFrame?: (deltaMs: number, moves: boolean) => void
  /** Called when the places of the poses (the seat line, the grip point) are known or changed. */
  onGeometry: () => void
  /** A short word of an action, such as a sneeze, for the bubble. */
  onSay: (text: string) => void
  /** The canvas of the comic marks. */
  marks: HTMLCanvasElement
  /** The bubble while it is shown. The marks stay off it. */
  bubbleRect: () => Rect | undefined
  /** Called in each frame with the contact shadow, or with `undefined` when she has none. */
  onShadow: (shadow: Shadow | undefined) => void
  /** Whether her window stands on the bottom of the screen or on the top edge of a window. */
  surface: () => Surface
}

/** The time between two updates of the hit mask, in milliseconds. */
const shapeIntervalMs = 250
/** While nothing swings and she only breathes, her outline as good as stands, so it is resampled less often. */
const restShapeIntervalMs = 1000
/** The moves of a bend are used again only while the model was drawn this recently. */
const BEND_HELD_MS = 150
/** The most frames a second while osu! is played. */
const GAME_FPS = 30
/** Time to lose or regain all the material light after a change of tier. */
const SHEEN_FADE_MS = 1000
/** The side of one cell of the hit mask, in CSS pixels. */
const maskCellPx = 6
/** The outputs of the physics for the locks of hair. The hair that hangs takes their float over. */
const HAIR_OUTPUT = /^Param(?:Front|Back)_/
/** A drawn mesh with less opacity than this is not part of the body. */
const minDrawableOpacity = 0.05

/**
 * What may be drawn at the rest rate while it moves no point by a pixel of the screen in a frame: the springs
 * while they come to rest, which move her body only, and a small move of the idle time, which moves her eyes
 * too. An action of a reaction, a walk, a throw, and a change of pose always have the full rate.
 */
const REST_WHEN_BODY_SLOW = ['hairSwing', 'skirt', 'soft'] as const
/** A bend may be used for one more frame while her body goes less than this far in two frames, in screen pixels. */
const BEND_AGAIN_PX = 1

/** The names of what is true of these, for the account of `stage-stats`. */
function reasonsOf(moving: Readonly<Record<string, boolean>>): string[] {
  return Object.keys(moving).filter(name => moving[name])
}
/** The parameters of the eye openings. */
const EYE_OPEN = ['ParamEyeLOpen', 'ParamEyeROpen'] as const
/**
 * Room for the standing directions, carried pose, seated pose, curtsy, two gestures (one fades into the next), and
 * the three poses of the air in one Cubism heap.
 */
const cubismHeapBytes = 160 * 1024 * 1024

let unsafeEvalInstalled = false

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Two turns this near to each other are a fast turn, as in a spin. */
const fastTurnMs = 350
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

function errorCode(prefix: string, error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown'
  return `${prefix}:${name}`.slice(0, 60)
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

export class StageScene {
  protected readonly app: Application
  protected readonly bodyTurn = createBodyTurn(0)
  /** She is turned from a side to speak. */
  private turnedToSpeak = false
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
  /** The gesture whose model loads for the action that is to start. */
  private pendingGesture: GestureName | undefined
  /** Counts what ends a gesture that still loads: another action, a stop, and a change of the body. */
  protected actionTicket = 0
  /** When your hand was on her last. */
  private tappedAt = Number.NEGATIVE_INFINITY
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
  /** Until then, a change of model belongs to a throw, and is quick. */
  protected quickFadeUntil = Number.NEGATIVE_INFINITY
  /** Counts the loads and the teardowns, so that a load that ends after a teardown knows it is stale. */
  protected generation = 0
  protected destroyed = false

  /** The drawn area of the body, in the local space of the model. All directions share it. */
  private art: Rect | undefined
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
  private readonly drawnView = new DrawnFaceView()
  protected drawn: DrawnFrame | undefined
  /** The throw: what her body does from the launch to the landing. */
  private readonly flight = createFlight({ reducedMotion: prefersReducedMotion() })
  protected thrown: FlightFrame = { phase: undefined, art: undefined, drawn: false, values: {}, body: {}, yaw: undefined, lift: 0, airborne: false, active: false }
  /** The face, the action, and the throw together: what the models are written with. */
  protected values: ChannelValues = {}
  private readonly inertia = createInertia()
  protected push: Readonly<Inertia> = { side: 0, up: 0 }
  /** What the models of the air get in this frame, and the move that keeps her in place as one comes in. */
  private readonly airMotion = createAirMotion()
  protected airWrites: ReturnType<ReturnType<typeof createAirMotion>['step']> = {}
  protected readonly alignment = createAlignment()
  /** How far each model is moved from the place of its pose, in canvas pixels. */
  protected readonly shifts = new WeakMap<Model, { x: number, y: number }>()
  /** Keep the new lids closed even if the first frame arrives late. */
  protected blinkUntil = Number.NEGATIVE_INFINITY
  private airLoading = false
  private airUsedAt = Number.NEGATIVE_INFINITY
  /** The speed of the body in the air, for what the physics feels. */
  protected airSpeed = { x: 0, y: 0 }
  protected readonly hairSwing = createHairSwing({ reducedMotion: prefersReducedMotion() })
  /** The speed of the window while she flies or is carried, for the hair. */
  protected windowSpeed = { x: 0, y: 0 }
  /** The head of the shown model at the last draw, in the window: now and at rest. */
  protected hairHead: { now: Point, rest: Point } | undefined
  /** What the bend of this frame was made of. */
  protected bendOf: { spec: DeformSpec, bend: number } | undefined
  /** The pose of the offline preview that shows the hair. */
  private preview: { name: HairPreviewName, at: number } | undefined
  protected previewPose: HairPreviewPose | undefined
  private readonly onPreview = (event: Event): void => {
    const name = (event as CustomEvent<unknown>).detail
    if (isHairPreviewName(name))
      this.preview = { name, at: performance.now() }
    this.loop.wake()
  }

  /** The bend of the figure now. */
  protected deform: Deform | undefined
  protected transfer: Point | undefined
  private readonly bend = createMeshBender()
  /** The points of each model as its last draw moved them. The hit mask follows them. */
  protected readonly captures = new WeakMap<Model, MeshCapture>()
  /** Every model is in this container, so that the whole character can move. */
  protected readonly figure = new Container()
  protected figureNow: Readonly<FigureTransform> = IDENTITY
  /** The point that she turns and scales about now. */
  private figurePivot: Point = { x: 0, y: 0 }
  protected readonly symbols = createSymbols()
  protected readonly symbolView: SymbolView
  protected readonly reducedMotion = prefersReducedMotion()
  /** The direction that an action asks for now. It comes before the yaw of the body. */
  protected actionYaw: number | undefined
  /** The make-do pose for being held, in the air, and landing. See `pose-motion.ts`. */
  protected readonly motion = createPoseMotion({ reducedMotion: prefersReducedMotion() })
  /** How she hangs while held, keeps her balance on a moving window, and swings on the seat under a window. */
  private readonly pendulum = createPendulum()
  private readonly balance = createBalance()
  private readonly seatSwing = createSeatSwing({ reducedMotion: prefersReducedMotion() })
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

  private readonly onStats = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail
    this.traceFrames = detail === 'frames'
    this.meter.on = detail === true || this.traceFrames
    this.loop.wake()
  }

  /** How far the points of her meshes went since the last frame, and whether that has been little for a while. */
  private readonly motionMeter = createMotionMeter()
  private readonly bodyGate = createSlowGate()
  private readonly allGate = createSlowGate()
  protected slowBody = false
  protected slowAll = false
  /** How fast her body went in the frame before, in screen pixels a second. */
  protected bodySpeed = Number.POSITIVE_INFINITY
  /** She goes so slowly that the bend of the frame before serves this one too. */
  protected bendCalm = false
  /** The meshes of each model that are of her eyes and her mouth, by their names. */
  private readonly motionParts = new WeakMap<Model, MotionPart[]>()
  /** Nothing moves but her breath and the air: then the hit mask is looked at less often. */
  protected quiet = false
  /** The hit mask was looked at since it became quiet. */
  private lookedQuiet = false
  /** The account that is counted now for `stage-stats`, and what was true of the pace in the last frame. */
  protected ledger: Ledger | undefined
  protected moving: Readonly<Record<string, boolean>> = {}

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
  protected readonly loop = createFrameLoop({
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

  /** The pace that the last frame asked for. A faster one ends a sleep of the loop. */
  protected get pace(): Pace {
    return this.loop.pace
  }

  protected set pace(next: Pace) {
    this.loop.pace = next
  }
  private readonly breath = createBreath({ reducedMotion: prefersReducedMotion() })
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
  protected shadowOn = true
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
  private switchedAt = Number.NEGATIVE_INFINITY
  protected turnedFast = false
  protected tint = DAY_TINT
  private lightOn = true
  private lightHour: number | undefined
  private lightAt = Number.NEGATIVE_INFINITY
  protected readonly governor = createGovernor()
  /** The light on her hair and cloth. See `material-light.ts`. */
  protected readonly sheenOn: Record<SheenPart, boolean> = { hair: true, bow: true, skirt: true, back: true }
  /** One clock for the whole scene, including both models in a turn. */
  protected sheenMs = SHEEN_FADE_MS
  private readonly glint = createGlint()
  private glintNow = { amount: 0, sweep: 0 }
  /** The light of the model that is drawn now. */
  private sheenNow: SheenFrame | undefined

  protected frameTime = 0
  protected speech: { startedAt: number, durationMs: number } | undefined

  private constructor(protected readonly options: StageSceneOptions, app: Application) {
    this.app = app
    this.size = options.size
    this.resolution = options.resolution
    this.mask = createMask(options.size.width, options.size.height, maskCellPx)
    this.symbolView = new SymbolView(options.marks)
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

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  /** Reads a JSON file of the install folder. */
  private readJson(url: string): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      // `XMLHttpRequest` reads a file of the install folder. `fetch` does not read a `file:` URL.
      const request = new XMLHttpRequest()
      request.open('GET', url)
      request.responseType = 'json'
      request.onload = () => resolve(request.response)
      request.onerror = () => reject(new Error('json-unreadable'))
      request.send()
    })
  }

  private async openSuite(pose: PoseDefinition): Promise<Suite> {
    const manifestUrl = poseManifestUrl(pose, this.options.pageUrl)
    const manifest = parseMultiAngleManifest(await this.readJson(manifestUrl))
    return {
      pose: pose.id,
      manifestUrl,
      manifest,
      selector: createMultiAngleSelector(manifest),
      loaded: new Map(),
      loading: new Map(),
    }
  }

  protected async open(): Promise<void> {
    const suite = await this.openSuite(this.options.pose)
    this.suite = suite

    const generation = this.generation
    const first = suite.selector.update(this.bodyTurn.yawDeg)
    // Nothing is on the screen yet, so the first model waits for no frame.
    const loaded = await this.loadAngle(suite, first, generation, true)
    if (!loaded || this.destroyed)
      throw new Error('stage-destroyed')

    this.showFirst(loaded)
    // One frame at the first place gives the meshes their positions, so that the body can be measured.
    this.app.render()
    this.fitAndPlace()
    this.app.render()
    this.updateShape(true)
    void this.preloadAll(suite, generation)
  }

  /**
   * Loads one direction, hidden, and gives it the placement and the hooks of the scene. The work on the page is
   * done in steps with a frame between them, so that she does not stop while she is held; `atOnce` does it in one.
   * Its textures are on the graphics card when it is there.
   */
  protected loadAngle(suite: Suite, angle: MultiAngle, generation: number, atOnce = false): Promise<Loaded | undefined> {
    const already = suite.loaded.get(angle.switchId)
    // Pixi takes a texture off the card that was not drawn for long: it is decoded again before the model shows.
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
    loaded.bodyParts = Array.from({ length: drawables.getDrawableCount() }, (_, drawable) => partOfMesh(String(drawables.getDrawableId(drawable)), loaded.pose, front))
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
      if (!again && !deform && !hair) {
        capture.clear()
        memory.start(toWindow)
        return paint()
      }
      const done = this.meter.start('bend')
      this.bend(core as unknown as MeshCore, toWindow, deform, () => {
        done()
        paint()
      }, hair, capture, memory, again)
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

  /** A hand on her head: the hair under it goes down, and comes back. The point is of the window. */
  pressHead(x: number, y: number): void {
    this.soft.pressHead(x - this.figureNow.x, y - this.figureNow.y, this.size.height / DESIGN_SIZE.height, performance.now())
    this.updateFrameRate()
    this.loop.wake()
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

  private writePreview(core: HairCore): void {
    const pose = this.previewPose
    if (!pose)
      return
    core.setParameterValueById('ParamAngleX', pose.angleX)
    core.setParameterValueById('ParamAngleY', pose.angleY)
    core.setParameterValueById('ParamAngleZ', pose.angleZ)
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

  /** From the points of a model to where they are in the window, before the figure moves. */
  protected toFigure(model: Model): { a: number, b: number, c: number, d: number, tx: number, ty: number } {
    const internalModel = model.internalModel
    const { CanvasOriginX, CanvasOriginY, PixelsPerUnit } = internalModel.coreModel.getModel().canvasinfo
    // The units of the model grow upward, and the canvas grows downward.
    const canvas = { a: PixelsPerUnit, b: 0, c: 0, d: -PixelsPerUnit, tx: CanvasOriginX, ty: CanvasOriginY }
    model.transform.updateLocalTransform()
    return compose(compose(canvas, internalModel.localTransform), model.transform.localTransform)
  }

  private showFirst(loaded: Loaded): void {
    this.shown = loaded
    loaded.model.visible = true
    // Let the model run its first update, so that its meshes have their places before they are measured.
    loaded.model.update(16)
  }

  /**
   * Loads what is not loaded yet, one after another, so that a change of pose and a turn find their models ready:
   * the anchors, then the carried pose and the sit pose, then the other directions of the standing pose. A pose
   * is wanted first because she is picked up more often than she is turned.
   */
  private async preloadAll(suite: Suite, generation: number): Promise<void> {
    await this.preloadAnchors(generation)
    // First, so that the first walk turns through her three-quarter directions.
    await this.preloadWalkAngles(suite, generation)
    for (const id of PRELOAD_POSE_IDS) {
      if (this.destroyed || generation !== this.generation)
        return
      try {
        const other = await this.openSuite(POSES[id])
        if (this.destroyed || generation !== this.generation)
          return
        this.otherSuites.set(id, other)
        await this.preloadAngles(other, generation)
      }
      catch (error) {
        // A pose that did not load is shown as the standing pose, and loads again when it is wanted.
        this.options.onFault(errorCode('pose-preload-failed', error))
      }
    }
    await this.preloadAngles(suite, generation)
    // Last, so that they take nothing from the start or from a turn. Until one is there, its action plays without it.
    for (const name of GESTURE_NAMES) {
      if (this.destroyed || generation !== this.generation)
        return
      if (kneesOf(name))
        await this.loadGesture(name)
    }
  }

  /**
   * The directions of a walk, the three-quarter ones first. Her step is told to the body only after them, so that
   * her window does not set off while the front still shows. A direction that did not load does not hold it back.
   */
  private async preloadWalkAngles(suite: Suite, generation: number): Promise<void> {
    const angles = suite.manifest.angles
      .filter(angle => angle.yawDeg !== 0 && Math.abs(angle.yawDeg) <= WALK_VIEW.yawDeg)
      .sort((a, b) => Math.abs(a.yawDeg) - Math.abs(b.yawDeg))
    for (const angle of angles) {
      if (this.destroyed || generation !== this.generation)
        return
      try {
        await this.loadAngle(suite, angle, generation)
      }
      catch (error) {
        this.options.onFault(errorCode('preload-failed', error))
      }
    }
    if (this.destroyed || generation !== this.generation)
      return
    this.walkReady = true
    this.options.onGeometry()
  }

  private async preloadAngles(suite: Suite, generation: number): Promise<void> {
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
    // A pose that was asked for while it loaded shows now.
    if (suite.pose === this.wantedPose && suite.pose !== 'standing')
      void this.showWantedPose()
  }

  /** Whether every texture of a model is on the graphics card. */
  protected onCard(loaded: Loaded): boolean {
    const { CONTEXT_UID } = this.app.renderer as Renderer
    return loaded.model.textures.every(texture => texture.baseTexture._glTextures[CONTEXT_UID] !== undefined)
  }

  /**
   * Gives the textures of a model to the graphics card, one in a step. A model that is hidden is not drawn, so its
   * texture would go up at its first frame, and the change of pose would stop for that upload.
   */
  protected async upload(loaded: Loaded, pause: () => Promise<void>): Promise<void> {
    try {
      for (const texture of loaded.model.textures) {
        await pause()
        if (this.destroyed)
          return
        const renderer = this.app.renderer as Renderer
        const base = texture.baseTexture
        if (base._glTextures[renderer.CONTEXT_UID])
          continue
        if (base.resource instanceof ModelTextureResource)
          await base.resource.store.load()
        renderer.texture.bind(base, 0)
      }
    }
    catch (error) {
      this.options.onFault(errorCode('warm-up-failed', error))
    }
  }

  /**
   * Her three-quarter directions stay on the card, so that a walk after a long rest turns through them at once.
   * Her sides go up again while a three-quarter one shows.
   */
  protected keepTurnModels(): void {
    const { count } = (this.app.renderer as Renderer).textureGC
    for (const { angle, model } of this.suite?.loaded.values() ?? []) {
      if (Math.abs(angle.yawDeg) !== WALK_VIEW.turnStepDeg)
        continue
      for (const texture of model.textures)
        texture.baseTexture.touched = count
    }
  }

  /** While she is away from standing, the standing front stays on the card: she comes back to it in a move. */
  protected keepStanding(): void {
    const { state } = this.motion
    const front = this.suite?.loaded.get(0)
    if (!front || state === 'standing' || state === 'sitting')
      return
    const { count } = (this.app.renderer as Renderer).textureGC
    for (const texture of front.model.textures)
      texture.baseTexture.touched = count
  }

  /** Reads the anchors of the poses and works out where they are in the window. Without them the poses show at the standing place. */
  private async preloadAnchors(generation: number): Promise<void> {
    try {
      const anchors = parsePoseAnchors(await this.readJson(anchorsUrl(this.options.pageUrl)))
      if (this.destroyed || generation !== this.generation)
        return
      this.anchors = anchors
      this.updateFaceRegion()
      this.placeAll()
      this.updateGeometry()
    }
    catch (error) {
      this.options.onFault(errorCode('anchors-failed', error))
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
  private *allLoaded(): Generator<Loaded> {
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
    this.crossfader.setResolution(resolution)
    this.app.render()
    this.drawSymbols()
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

  protected visibleModels(): Model[] {
    const models: Model[] = []
    for (const loaded of this.allLoaded()) {
      if (loaded.model.visible)
        models.push(loaded.model)
    }
    return models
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
        this.motionMeter.add(model, drawable, capture?.get(drawable) ?? core.getDrawableVertices(drawable), toScreen, part)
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
      this.suite?.selector.current.switchId === 0, this.walkView.walking || this.walkView.turning || this.crossfader.fading || !!this.awaiting)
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
    this.releaseGestures()
    this.releaseAir()
    this.keepStanding()
    this.keepTurnModels()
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
    this.updateCrossfade(deltaMS)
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
  // The turn between directions
  // ---------------------------------------------------------------------------

  /**
   * Turns her to a yaw, in degrees. The scene picks the direction and fades to it. The carried pose and the
   * sit pose have the front only, so the yaw is kept for the moment she stands again.
   */
  setYaw(yawDeg: number): void {
    if (this.destroyed)
      return
    this.bodyTurn.set(yawDeg)
    this.turnToYaw()
    this.loop.wake()
  }

  /** The yaw that her body holds: that of the body, and partly to you while she speaks from a side. */
  protected bodyYaw(): number {
    return speakingYaw(this.bodyTurn.yawDeg, this.speech !== undefined, this.motion.state === 'standing')
  }

  /** The yaw that she shows: her side while she walks, else what an action asks for, else that of the body. */
  protected shownYaw(): number {
    return this.walkLook.yawDeg ?? this.actionYaw ?? this.bodyYaw()
  }

  protected turnToYaw(): void {
    const suite = this.suite
    if (!suite || this.destroyed)
      return
    const angle = suite.selector.update(this.shownYaw())
    // A gesture has the front only. When she turns away, it ends.
    if (angle.switchId !== 0) {
      this.performer.dropGesture(performance.now())
      this.actionTicket += 1
    }
    this.turnAfterHands = angle.switchId !== 0 && !!this.frame.hands && this.motion.state === 'standing'
    if (this.turnAfterHands)
      return
    if (this.wantedPose === 'standing' && angle !== this.shown?.angle)
      void this.showAngle(suite, angle)
  }

  /** Shows the model of the pose that the body asks for. A pose that is not loaded yet shows when its load ends. */
  protected async showWantedPose(): Promise<void> {
    const pose = this.wantedPose
    const suite = pose === 'standing' ? this.suite : this.otherSuites.get(pose)
    if (!suite || this.destroyed)
      return
    if (pose === 'standing') {
      const angle = suite.selector.update(this.shownYaw())
      if (angle !== this.shown?.angle)
        await this.showAngle(suite, angle)
      return
    }
    const angle = suite.manifest.angles[0]
    if (angle && angle !== this.shown?.angle)
      await this.showPoseAngle(suite, angle)
  }

  /** Shows the front of a pose that is not standing, after its model is loaded. */
  private async showPoseAngle(suite: Suite, angle: MultiAngle): Promise<void> {
    const generation = this.generation
    try {
      const loaded = await this.loadAngle(suite, angle, generation)
      // The scene is gone, or the body asked for another pose while the model loaded.
      if (!loaded || this.destroyed || generation !== this.generation || this.wantedPose !== suite.pose)
        return
      this.switchWhenPlaced(loaded, suite.manifest.crossfadeMs)
    }
    catch (error) {
      // The pose stays as it is: she keeps the pose that she has, and the next change tries again.
      this.options.onFault(errorCode('pose-failed', error))
    }
  }

  /** Only a loaded model can start the blink. Repeated requests must not restart it. */
  private switchWhenPlaced(loaded: Loaded, crossfadeMs: number): void {
    if (this.awaiting?.loaded === loaded || this.shown === loaded)
      return
    const at = performance.now()
    const quick = this.thrown.active || at < this.quickFadeUntil || loaded.pose === 'carry' || this.shown?.pose === 'carry'
    const hidden = this.frame.swapping && (this.frame.body.dip ?? 0) >= SWAP_SINK
      && (isGesture(loaded.pose) || (this.shown && isGesture(this.shown.pose)))
    const lead = hidden ? 0 : quick ? QUICK_LEAD_MS : TURN_LEAD_MS
    this.awaiting = { loaded, crossfadeMs, at, lead }
    this.loop.wake()
  }

  /** Keep a full frame at the bottom even when a slow frame crosses the deadline. */
  protected easeHandover(deltaMs: number): void {
    const now = this.frameTime
    this.swapDown = swapWeight(now - this.swapAt, 0)
    const pending = this.awaiting
    if (pending) {
      const { loaded, at, lead } = pending
      const stale = this.wantedPose !== loaded.pose || (loaded.pose === 'standing' && this.suite?.selector.current !== loaded.angle)
      if (stale) {
        this.awaiting = undefined
      }
      else {
        const since = now - at
        this.swapDown = swapWeight(Math.min(since, lead), lead)
        const shown = this.shown
        if (since >= lead && (!shown || !sharesPlace(shown.pose, shown.angle.switchId) || this.handover.fits(headLimits(loaded.pose)))) {
          this.awaiting = undefined
          this.swapAt = now
          this.switchTo(loaded, pending.crossfadeMs)
        }
      }
    }
    this.handover.ease(headLimits(this.wantedPose, this.shown?.pose), deltaMs)
  }

  /** Switch to a loaded model. The face and the action go on in the same frame. */
  private switchTo(loaded: Loaded, crossfadeMs: number): void {
    if (this.shown?.model === loaded.model)
      return
    // The way back from a gesture takes as long as the way into it.
    const left = this.shown && isGesture(this.shown.pose) ? this.otherSuites.get(this.shown.pose)?.manifest.crossfadeMs : undefined
    // A change of the turn of a walk, and one away from a side of hers: two bodies must not show long.
    const walkTurn = (this.walkView.walking || this.walkView.turning) && this.shown !== undefined && loaded.pose === 'standing'
      && (this.shown.pose === 'standing' || loaded.angle.switchId !== 0)
    const turnedDeg = walkTurn ? Math.abs(loaded.angle.yawDeg - this.shown!.angle.yawDeg) : 0
    const leavesSide = this.shown !== undefined && isSide(this.shown) && loaded.pose !== 'standing'
    if (this.shown?.pose === 'standing' && loaded.pose === 'standing') {
      const angle = turnKick(this.shown.angle.yawDeg, loaded.angle.yawDeg)
      this.hairSwing.kick(angle)
      this.clothSwing.turn(angle)
      this.soft.turn(angle)
      const now = performance.now()
      // The two quick steps of the turn of a walk are no spin.
      this.turnedFast = !walkTurn && now - this.switchedAt < fastTurnMs
      this.switchedAt = now
    }
    // She is picked up, or sits down: the cloth takes the weight of it.
    if (loaded.pose === 'carry' && this.shown && this.shown.pose !== 'carry' && this.soft.switches.touch && !this.calm) {
      this.hairSwing.drag()
      this.clothSwing.drop()
    }
    if (loaded.pose === 'sit' && this.shown && this.shown.pose !== 'sit')
      this.soft.sit()
    const from = this.shown?.pose
    if (from) {
      const now = performance.now()
      this.shifts.set(loaded.model, this.alignment.begin(this.anchors, from, loaded.pose, now))
      this.placeModel(loaded)
      this.blinkUntil = now + (isAirPose(from) || isAirPose(loaded.pose) ? AIR_BLINK_MS : 34)
    }
    const dropBefore = this.headDrop(from)
    this.shown = loaded
    // Her head went down or came up: the page places the bubble again, and tells where she is.
    if (this.headDrop(loaded.pose) !== dropBefore)
      this.options.onGeometry()
    // A change that she hides is over while she is down with her eyes shut.
    const usual = left ?? crossfadeMs
    const hidden = this.frame.swapping && (isGesture(loaded.pose) || left !== undefined)
    const fadeMs = airFadeMs(from, loaded.pose, hidden ? Math.min(usual, SWAP_FADE_MS) : usual)
    this.startCrossfade(loaded.model, walkFadeMs(walkTurn || leavesSide, fadeMs, turnedDeg))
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
    // A direction of the standing pose is not shown while she is held or sits. It shows when she stands again.
    if (!this.shown || this.shown.model === loaded.model || this.wantedPose !== 'standing')
      return

    this.switchWhenPlaced(loaded, suite.manifest.crossfadeMs)
  }

  /** The shipped poses cut without drawing a second model. See `crossfade.ts`. */
  private startCrossfade(incoming: Model, usualMs: number): void {
    const quick = this.thrown.active || performance.now() < this.quickFadeUntil
    const duration = crossfadeDuration(usualMs, quick)
    this.handover.begin(duration === 0)
    this.crossfader.start(incoming, this.visibleModels(), duration, this.resolution)
    // A later child draws on top.
    this.figure.addChild(incoming)
    this.lastShapeAt = Number.NEGATIVE_INFINITY
    this.updateFrameRate()
  }

  protected updateCrossfade(deltaMs: number): void {
    if (this.crossfader.step(deltaMs))
      this.lastShapeAt = Number.NEGATIVE_INFINITY
  }

  // ---------------------------------------------------------------------------
  // Gestures
  // ---------------------------------------------------------------------------

  /** Loads the suite of a gesture, hidden. A gesture that did not load shows as its move of the head only. */
  protected loadGesture(name: GestureName): Promise<void> {
    const pending = this.gestureLoads.get(name)
    if (pending)
      return pending
    const generation = this.generation
    const load = (async () => {
      try {
        const suite = this.otherSuites.get(name) ?? await this.openSuite(POSES[name])
        if (this.destroyed || generation !== this.generation)
          return
        this.otherSuites.set(name, suite)
        const loaded = await this.loadAngle(suite, suite.manifest.angles[0]!, generation)
        if (loaded)
          this.gestureUsedAt.set(name, performance.now())
      }
      catch (error) {
        this.options.onFault(errorCode('gesture-failed', error))
      }
      finally {
        this.gestureLoads.delete(name)
      }
    })()
    this.gestureLoads.set(name, load)
    return load
  }

  // ---------------------------------------------------------------------------
  // The poses of the air
  // ---------------------------------------------------------------------------

  protected airReady(): boolean {
    return AIR_POSE_IDS.every(id => (this.otherSuites.get(id)?.loaded.size ?? 0) > 0)
  }

  /**
   * Loads the three models of the air, hidden, one after another, as she is picked up. A flight that starts before
   * they are all there, or after one failed, goes with the make-do pose. The next time she is picked up tries again.
   */
  protected async loadAir(): Promise<void> {
    if (this.airLoading || this.airReady())
      return
    this.airLoading = true
    const generation = this.generation
    try {
      for (const id of AIR_POSE_IDS) {
        const suite = this.otherSuites.get(id) ?? await this.openSuite(POSES[id])
        if (this.destroyed || generation !== this.generation)
          return
        this.otherSuites.set(id, suite)
        await this.loadAngle(suite, suite.manifest.angles[0]!, generation)
      }
    }
    catch (error) {
      this.options.onFault(errorCode('air-failed', error))
    }
    finally {
      this.airLoading = false
      this.airUsedAt = performance.now()
    }
  }

  /** Releases the models of the air a while after she is back on her feet, so that they cost nothing at rest. */
  protected releaseAir(): void {
    if (this.airLoading)
      return
    const suites = AIR_POSE_IDS.flatMap(id => this.otherSuites.get(id) ?? [])
    if (suites.length === 0)
      return
    const now = performance.now()
    for (const suite of suites)
      this.keepTextures(suite)
    const visible = suites.some(suite => [...suite.loaded.values()].some(loaded => loaded.model.visible))
    if (airInUse(this.motion.state, this.thrown, this.wantedPose, visible)) {
      this.airUsedAt = now
      return
    }
    if (now - this.airUsedAt < AIR_KEEP_MS)
      return
    for (const suite of suites) {
      for (const { model } of suite.loaded.values()) {
        this.figure.removeChild(model)
        model.destroy({ children: true, texture: true, baseTexture: true })
      }
      this.otherSuites.delete(suite.pose)
    }
  }

  /** Releases the gestures that were not on the screen for a while, and all but the last one that is off it. */
  protected releaseGestures(): void {
    const now = performance.now()
    const idle: Array<{ name: GestureName, usedAt: number }> = []
    for (const name of GESTURE_NAMES) {
      const suite = this.otherSuites.get(name)
      if (!suite || this.gestureLoads.has(name))
        continue
      const inUse = this.wantedPose === name || this.shown?.pose === name
        || [...suite.loaded.values()].some(loaded => loaded.model.visible)
      if (kneesOf(name))
        this.keepTextures(suite)
      if (inUse)
        this.gestureUsedAt.set(name, now)
      else
        idle.push({ name, usedAt: this.gestureUsedAt.get(name) ?? now })
    }
    for (const name of gesturesToRelease(idle, now, this.gestureLoads.size > 0)) {
      for (const { model } of this.otherSuites.get(name)!.loaded.values()) {
        this.figure.removeChild(model)
        model.destroy({ children: true, texture: true, baseTexture: true })
      }
      this.otherSuites.delete(name)
      this.gestureUsedAt.delete(name)
    }
  }

  /**
   * Holds the textures of a model that stays on the graphics card. Pixi takes off those that were not drawn
   * for a while, and the upload at the next draw would make her late.
   */
  private keepTextures(suite: Suite): void {
    const { count } = (this.app.renderer as Renderer).textureGC
    for (const { model } of suite.loaded.values()) {
      for (const texture of model.textures)
        texture.baseTexture.touched = count
    }
  }

  /** The pose for the body and the gesture of this moment. */
  protected updateWantedPose(): void {
    const front = (this.suite?.selector.current.switchId ?? 0) === 0
    const pose = wantedBodyPose(this.motion.state, this.frame.gesture?.name, front, this.thrown)
    if (pose === this.wantedPose)
      return
    this.wantedPose = pose
    void this.showWantedPose()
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
  playAction(name: ActionName, idle = false): void {
    if (this.destroyed)
      return
    if (!BLINK_ACTIONS.includes(name))
      this.actionTicket += 1
    const turning = this.walkView.walking || this.walkView.turning || this.crossfader.fading || !!this.awaiting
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
      this.startAction(played, idle, artGoesWith(pose, { state, front, walking: this.walkLook.walking, ready }))
      return
    }
    if (!isGesture(played) || wantedPoseOf(state, played, front) !== played) {
      // A gesture whose pose cannot show here moves her head and body only.
      this.startAction(played, idle, !isGesture(played) && canRaiseHands(state, this.standingYaw(), front, turning))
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
      const next = afterLoad(played, ready, isLateGesture(askedAt, performance.now()))
      if (next)
        this.startAction(next, idle)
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

  private startAction(name: ActionName, idle: boolean, art = true): void {
    const now = performance.now()
    this.performer.play(name, now, idle, art, now - this.tappedAt < tapAnswerMs)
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
    if (this.walkView.walking || this.walkView.turning || this.crossfader.fading)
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
    this.crossfader.dispose()
    this.suite = undefined
    this.otherSuites.clear()
    this.gestureLoads.clear()
    this.gestureUsedAt.clear()
    this.shown = undefined
    this.lastMask = undefined
    this.app.destroy(true, { children: true, texture: true, baseTexture: true })
  }
}
