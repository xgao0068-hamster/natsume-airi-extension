import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

import type { ClothModel } from './cloth-field'
import type { FaceLayer } from './drawn-face-layer'
import type { Eyelid } from './face-life'
import type { BodyPart } from './figure-motion'
import type { Rect, Size } from './geometry'
import type { HairPins } from './hair-paint'
import type { HairModel } from './hair-layer'
import type { Mask } from './hit-mask'
import type { MultiAngle, MultiAngleManifest, MultiAngleSelector } from './multi-angle'
import type { PoseDefinition, PoseId } from './pose'
import type { WornPart } from './soft'
import type { Shadow, Surface } from './shadow'
import type { SheenAngles } from './material-light'

import type { Live2DModel } from 'pixi-live2d-display/cubism4'

import { WALK_VIEW } from './walk-view'

/**
 * The types, constants, and small helpers that more than one file of the stage scene uses. See `stage-scene.ts`.
 */

export type Model = Live2DModel<Cubism4InternalModel>

/** One loaded direction of the pose. */
export interface Loaded {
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
export interface ModelSheen {
  face: number[]
  headband: number[]
  bow: number[]
  skirt: number[]
  angles: Omit<SheenAngles, 'yaw' | 'lean'> & { body: number }
}

export interface Suite {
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
export function isSide({ pose, angle }: Loaded): boolean {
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

/** Time to lose or regain all the material light after a change of tier. */
export const SHEEN_FADE_MS = 1000

/** The side of one cell of the hit mask, in CSS pixels. */
export const maskCellPx = 6

/** A drawn mesh with less opacity than this is not part of the body. */
export const minDrawableOpacity = 0.05

/** The parameters of the eye openings. */
export const EYE_OPEN = ['ParamEyeLOpen', 'ParamEyeROpen'] as const

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function errorCode(prefix: string, error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown'
  return `${prefix}:${name}`.slice(0, 60)
}
