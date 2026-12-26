/**
 * The three poses of the art that a throw goes through (PRO-1293): thrown up, falling, and landing. It says which
 * one shows, what the stage writes to it, what it leaves to the art, how a change between two models keeps her
 * in her place, and when the models are released. It does not touch Live2D, so a test can run it.
 *
 * The art has parameters of its own for the arms, the legs, the skirt, and the wind, and others that follow them a
 * little late: the forearms, the hands, the toes, the ends of her hair, and the twist of her waist. The stage
 * writes all of them. The numbers are those of the preview motions of the art, sampled. A follower is its driver a
 * fixed time ago, so it needs no memory and does not depend on how often the stage draws.
 */

import type { GestureName } from '../../shared/performances'
import type { AirSense, ArtPhase, FlightFrame } from './flight'
import type { ChannelValues } from './performance-data'
import type { AirPoseId, PoseId } from './pose'
import type { PoseAnchors } from './pose-anchors'
import type { MotionState, PoseValues } from './pose-motion'

import { HEAVY_FALL_SPEED } from '../../shared/performances'
import { APEX_SPEED, curve, DRAWN_CHANNELS } from './flight'
import { wantedPoseOf } from './gesture'
import { isAirPose } from './pose'
import { headOffsetOf } from './pose-anchors'
import { neutralPose } from './pose-motion'

/** After a throw the three models stay this long, so that the next one finds them. */
export const AIR_KEEP_MS = 30_000

/** Her eyes are shut this long over a change to or from one of these models, and then open slowly. */
export const AIR_BLINK_MS = 70

/** The models load as she is picked up, and not while she is quiet, in a game, hidden, or set to move little. */
export function loadsAir(state: MotionState, makeDo: boolean): boolean {
  return state === 'held' && !makeDo
}

/** Whether the models are needed now. They are released only after a while without this. */
export function airInUse(state: MotionState, flight: Pick<FlightFrame, 'art' | 'drawn'>, wanted: PoseId, visible: boolean): boolean {
  return (state !== 'standing' && state !== 'sitting') || (flight.drawn && flight.art !== undefined) || isAirPose(wanted) || visible
}

/** Keep expression roll small relative to the whole turn, including the dizzy face on landing. */
export const AIR_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  ParamAngleX: 20,
  ParamAngleY: 12,
  ParamAngleZ: 2,
  ParamBodyAngleZ: 3.5,
})

/** The longest a change between two of these models takes. Longer, and two pairs of feet and two skirts show. */
export const AIR_FADE_MS = 50
/** The changes of a throw: picked up to thrown, thrown to falling, falling to landing, and landing to standing. */
const AIR_CHANGES: ReadonlyArray<readonly [PoseId, PoseId]> = [['carry', 'toss_up'], ['toss_up', 'fall_flail'], ['fall_flail', 'land_cushion'], ['land_cushion', 'standing']]

/** How long a change from one pose to another takes, of the time that it would take. */
export function airFadeMs(from: PoseId | undefined, to: PoseId, usualMs: number): number {
  return AIR_CHANGES.some(([before, after]) => before === from && after === to) ? Math.min(usualMs, AIR_FADE_MS) : usualMs
}

export function airPoseOf(art: ArtPhase): AirPoseId {
  return art === 'fall' ? 'fall_flail' : art === 'land' ? 'land_cushion' : 'toss_up'
}

/**
 * The pose that the body asks for. A flight with the art of the air shows it from the launch to the end of the
 * landing, which is longer than the body says that it lands. Caught or seated, she is in that pose at once.
 */
export function wantedBodyPose(state: MotionState, gesture: GestureName | undefined, front: boolean, flight: Pick<FlightFrame, 'art' | 'drawn'>): PoseId {
  if (flight.drawn && flight.art && state !== 'held' && state !== 'sitting')
    return airPoseOf(flight.art)
  return wantedPoseOf(state, gesture, front)
}

/** The faces and actions for a model of the air: the arms and the waist are in the art, and the physics moves the arms. */
export function airChannels(values: Readonly<ChannelValues>): ChannelValues {
  const kept: ChannelValues = { ...values }
  for (const channel of DRAWN_CHANNELS)
    delete kept[channel]
  return kept
}

/** Of the make-do pose, a model of the air takes the lean to the side only. */
export function airPoseValues(pose: Readonly<PoseValues>): PoseValues {
  return { ...neutralPose(), bodyAngleZ: pose.bodyAngleZ }
}

// ---------------------------------------------------------------------------
// The parameters
// ---------------------------------------------------------------------------

/** What one model of the air gets in a frame: parameters to set, and a dip of the head to add, in degrees. */
export interface AirWrite {
  set: Record<string, number>
  headY: number
}

/** A frame of the followers, in the 60 frames a second that the art counts them in. */
const FRAME_S = 1 / 60

/** The preview of the way up, a value each 1/15 s: the swing of the arms, and the drag of the skirt. */
const TOSS_STEP_S = 1 / 15
const TOSS_ARMS = [0, 0.19, 0.43, 0.68, 0.89, 0.99, 0.99, 0.93, 0.85, 0.73, 0.61, 0.48, 0.35, 0.19, -0.02, -0.24, -0.45, -0.59, -0.65, -0.62, -0.54, -0.43, -0.29, -0.14, 0]
const TOSS_DRAG = [0.2, 0.36, 0.53, 0.7, 0.85, 0.96, 1, 0.99, 0.96, 0.91, 0.84, 0.77, 0.68, 0.59, 0.49, 0.32, 0.1, -0.13, -0.32, -0.43, -0.43, -0.33, -0.16, 0.03, 0.2]
const TOSS_S = 1.6
/** The pose of the top, where the way up ends. The ends of the hair then come down with the skirt. */
export const TOSS_HOVER: Readonly<Record<string, number>> = Object.freeze({
  ParamTossArmSwing: -0.65,
  ParamTossSkirtDrag: -0.32,
  ParamElbowFollow: -0.56,
  ParamWristFollow: -0.35,
  ParamAnkleFollow: -0.07,
  ParamHairEnd: 0.27,
  ParamHipTwist: -0.35,
})
/** Slower than this on the way up, she begins to come into the pose of the top. A weak throw begins later. */
const TOSS_RETURN_SPEED = 900
/** The change into the pose of the top takes at least this long, so that the steps of the speed do not show. */
const TOSS_HOVER_MS = 140
const TOSS_HAIR_FALLS_MS = 800
/** A throw up at this speed has the whole time that the followers are late. A weaker one is over sooner. */
const TOSS_FULL_SPEED = 1600

/** The preview of the way down, a value each 1/20 s: the arms, the legs, and the wind. It goes around. */
const FALL_STEP_S = 0.05
const FALL_ARMS = [0, 0.41, 0.81, 1, 0.85, 0.48, 0, -0.48, -0.85, -1, -0.85, -0.48, 0, 0.48, 0.85, 1, 0.85, 0.48, 0, -0.48, -0.85, -1, -0.81, -0.41, 0]
const FALL_LEGS = [-0.5, -0.15, 0.35, 0.8, 1, 0.85, 0.48, 0, -0.48, -0.85, -1, -0.85, -0.48, 0, 0.48, 0.85, 1, 0.87, 0.53, 0.1, -0.33, -0.67, -0.8, -0.7, -0.5]
const FALL_WIND = [0.55, 0.58, 0.67, 0.78, 0.88, 0.97, 1, 0.95, 0.83, 0.68, 0.52, 0.4, 0.35, 0.39, 0.51, 0.65, 0.79, 0.91, 0.95, 0.92, 0.85, 0.75, 0.65, 0.58, 0.55]
const FALL_S = 1.2
/** Near the ground she flails less: from this long before it, and down to this share. A short fall keeps its reach. */
const FALL_EASE_MS = 300
const FALL_EASE_SHARE = 0.5
const FALL_EASE_FROM_S = 0.3
/** The wind already lifts the feet. Keep each kick and its delayed ankle on the same smaller arc. */
const FALL_KICK = 0.6

/** The one dip of the landing: shares of its time, and how far down she is. */
const LAND_DIP: ReadonlyArray<readonly [number, number]> = [[0, 0], [0.29, 1], [0.59, 0.07], [0.73, 0.225], [0.94, 0], [1, 0]]
/** The time of the preview of the landing. A shorter landing has its followers less late. */
const LAND_PREVIEW_MS = 1800
/** A soft landing goes this much of the way down, and a hard one all of it. */
const LAND_LEAST = 0.3
/** Slower than this, a landing is as soft as can be. */
const LAND_SOFT_SPEED = 600
/** The head dips this far with her at the bottom of a hard landing, in degrees. */
const LAND_HEAD_DEG = 0.95

/** The shake of herself at the end of a hard landing, in shares of its time. Her body shakes then too. */
export const SHAKE_FROM = 0.7
export const SHAKE_TO = 0.92
export const SHAKES = 3
/** How far the shake goes: the waist to both sides, the hands and the ends of her hair out and back. */
const SHAKE_HIP = 0.45
const SHAKE_WRIST = 0.6
const SHAKE_HAIR = 0.5

/** The shake at a share of the landing, each turn weaker than the one before: `swing` from -1 to 1, `pulse` from 0 to 1. */
export function landShake(share: number): { swing: number, pulse: number } {
  const p = (share - SHAKE_FROM) / (SHAKE_TO - SHAKE_FROM)
  if (!(p > 0 && p < 1))
    return { swing: 0, pulse: 0 }
  const angle = 2 * Math.PI * SHAKES * p
  return { swing: (1 - p) * Math.sin(angle), pulse: (1 - p) * (1 - Math.cos(angle)) / 2 }
}

/** How late each follower is, in frames, and how much of the arms the twist of her waist takes. */
const LAG = Object.freeze({
  toss: { elbow: 5, wrist: 10, hair: 11, ankle: 5, hip: 2, twist: 0.55 },
  fall: { elbow: 3, wrist: 6, hair: 7, ankle: 5, hip: 2, twist: 0.82 },
  land: { elbow: 4, wrist: 8, hair: 10, ankle: 0, hip: 2, twist: 0.45 },
})

function clamp(value: number, low = 0, high = 1): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : low))
}

function smooth(value: number): number {
  const u = clamp(value)
  return u * u * (3 - 2 * u)
}

/** A preview that goes around, at a time. Before its start it is at its start. */
function sample(values: readonly number[], stepS: number, lengthS: number, atS: number): number {
  const at = (Math.max(0, atS) % lengthS) / stepS
  const from = Math.min(values.length - 2, Math.floor(at))
  return values[from]! + (values[from + 1]! - values[from]!) * (at - from)
}

function toss(elapsedS: number, lateness: number): Record<string, number> {
  const lag = LAG.toss
  const at = (values: readonly number[], frames: number): number => sample(values, TOSS_STEP_S, TOSS_S, elapsedS - frames * FRAME_S * lateness)
  return {
    ParamTossArmSwing: at(TOSS_ARMS, 0),
    ParamTossSkirtDrag: at(TOSS_DRAG, 0),
    ParamElbowFollow: at(TOSS_ARMS, lag.elbow),
    ParamWristFollow: at(TOSS_ARMS, lag.wrist),
    ParamAnkleFollow: at(TOSS_DRAG, lag.ankle),
    ParamHairEnd: at(TOSS_DRAG, lag.hair),
    ParamHipTwist: lag.twist * at(TOSS_ARMS, lag.hip),
  }
}

function fall(elapsedS: number, air: AirSense): Record<string, number> {
  const lag = LAG.fall
  const { leftMs } = air
  // A short fall is over before a whole round, so its followers are less late in the same share.
  const lateness = clamp((elapsedS + (leftMs ?? FALL_S * 1000) / 1000) / FALL_S, 0.25, 1)
  const near = leftMs === undefined ? 0 : (1 - clamp(leftMs / FALL_EASE_MS)) * clamp((elapsedS - FALL_EASE_FROM_S) / 0.15)
  const size = 1 - (1 - FALL_EASE_SHARE) * near
  const at = (values: readonly number[], frames: number): number => sample(values, FALL_STEP_S, FALL_S, elapsedS - frames * FRAME_S * lateness)
  return {
    ParamFallArmsFlail: size * at(FALL_ARMS, 0),
    ParamFallLegsKick: FALL_KICK * size * at(FALL_LEGS, 0),
    ParamFallWindFloat: at(FALL_WIND, 0),
    ParamElbowFollow: size * at(FALL_ARMS, lag.elbow),
    ParamWristFollow: size * at(FALL_ARMS, lag.wrist),
    ParamAnkleFollow: FALL_KICK * size * at(FALL_LEGS, lag.ankle),
    ParamHairEnd: at(FALL_WIND, lag.hair),
    ParamHipTwist: lag.twist * size * at(FALL_ARMS, lag.hip),
  }
}

/** How far down a landing at this speed goes, as a share of the deepest one. */
export function landDepth(speed: number): number {
  return LAND_LEAST + (1 - LAND_LEAST) * clamp((speed - LAND_SOFT_SPEED) / (HEAVY_FALL_SPEED - LAND_SOFT_SPEED))
}

function land({ sinceMs, ms, speed }: NonNullable<AirSense['land']>): AirWrite {
  const lag = LAG.land
  const depth = landDepth(speed)
  const lateness = Math.min(1, ms / LAND_PREVIEW_MS)
  const dip = (frames: number): number => curve(clamp((sinceMs - frames * FRAME_S * 1000 * lateness) / ms), LAND_DIP)
  const axis = (frames: number): number => -1 + 2 * depth * dip(frames)
  const { swing, pulse } = speed >= HEAVY_FALL_SPEED ? landShake(sinceMs / ms) : { swing: 0, pulse: 0 }
  return {
    set: {
      ParamLandCushion: axis(0),
      ParamElbowFollow: axis(lag.elbow),
      ParamWristFollow: clamp(axis(lag.wrist) + SHAKE_WRIST * pulse, -1, 1),
      ParamHairEnd: clamp(axis(lag.hair) + SHAKE_HAIR * pulse, -1, 1),
      ParamHipTwist: clamp(lag.twist * axis(lag.hip) + SHAKE_HIP * swing, -1, 1),
    },
    headY: -LAND_HEAD_DEG * depth * dip(0),
  }
}

/**
 * Plays the three poses over one flight after another. `step` takes a frame of the flight and gives what each
 * model gets: the one that fades out keeps what it had, so that it does not snap back while it can still be seen.
 */
export function createAirMotion() {
  let pose: AirPoseId | undefined
  let startedAt = 0
  let lastAt: number | undefined
  let hover = 0
  let hoverAt: number | undefined
  const writes: Partial<Record<AirPoseId, AirWrite>> = {}

  return {
    step(nowMs: number, frame: Pick<FlightFrame, 'art' | 'drawn' | 'air'>): Readonly<Partial<Record<AirPoseId, AirWrite>>> {
      const dt = lastAt === undefined ? 16 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      const { air } = frame
      const next = frame.drawn && frame.art ? airPoseOf(frame.art) : undefined
      if (next !== pose) {
        pose = next
        startedAt = nowMs
        hover = 0
        hoverAt = undefined
      }
      if (!pose || !air)
        return writes
      const elapsedS = (nowMs - startedAt) / 1000
      if (pose === 'toss_up') {
        const from = clamp(-air.launchVy * 0.6, APEX_SPEED + 100, TOSS_RETURN_SPEED)
        const wanted = smooth((from + air.vy) / (from - APEX_SPEED))
        hover += clamp(wanted - hover, -dt / TOSS_HOVER_MS, dt / TOSS_HOVER_MS)
        if (hover >= 0.999)
          hoverAt ??= nowMs
        const set = toss(elapsedS, clamp(-air.launchVy / TOSS_FULL_SPEED, 0.25, 1))
        const hairFell = hoverAt === undefined ? 0 : smooth((nowMs - hoverAt) / TOSS_HAIR_FALLS_MS)
        for (const [id, value] of Object.entries(set)) {
          let top = TOSS_HOVER[id]!
          if (id === 'ParamHairEnd')
            top += (TOSS_HOVER.ParamTossSkirtDrag! - top) * hairFell
          set[id] = value + (top - value) * hover
        }
        writes[pose] = { set, headY: 0 }
      }
      else if (pose === 'fall_flail') {
        writes[pose] = { set: fall(elapsedS, air), headY: 0 }
      }
      else if (air.land) {
        writes[pose] = land(air.land)
      }
      return writes
    },
  }
}

// ---------------------------------------------------------------------------
// Her place through a change of model
// ---------------------------------------------------------------------------

/** After a change of model, the move that keeps her where she was is gone within this time. */
export const ALIGN_MS = 150

/** A move of a model, in canvas pixels. */
export interface Shift { x: number, y: number }

/** The middle of her body in a pose, in the canvas of the standing pose as the stage places the pose. */
function centerOf(anchors: PoseAnchors, pose: PoseId): Shift | undefined {
  const center = anchors.bodyCenters[pose]
  if (!center)
    return undefined
  const [dx, dy] = headOffsetOf(anchors, pose)
  return { x: center[0] - dx, y: center[1] - dy }
}

/** Whether a change is her feet coming to the ground, or standing up from there: then her soles stay on it. */
function onTheGround(from: PoseId, to: PoseId): boolean {
  return (to === 'land_cushion' && from !== 'carry') || (from === 'land_cushion' && to === 'standing')
}

/**
 * Keeps her in her place when a model of the air comes in: the new model starts with the middle of her body where
 * that of the old one was, and goes to its own place in `ALIGN_MS`. Her soles come before that on the ground.
 */
export function createAlignment() {
  let move: (Shift & { pose: PoseId, at: number }) | undefined

  const offsetAt = (nowMs: number): (Shift & { pose: PoseId }) | undefined => {
    if (!move)
      return undefined
    const left = 1 - smooth((nowMs - move.at) / ALIGN_MS)
    return { pose: move.pose, x: move.x * left, y: move.y * left }
  }

  return {
    get running(): boolean {
      return move !== undefined
    },
    /** A change from the model of one pose to that of another. It returns the move of the new one now. */
    begin(anchors: PoseAnchors | undefined, from: PoseId, to: PoseId, nowMs: number): Shift {
      const rest = offsetAt(nowMs)
      move = undefined
      if (!anchors || (!isAirPose(from) && !isAirPose(to)))
        return { x: 0, y: 0 }
      const a = centerOf(anchors, from)
      const b = centerOf(anchors, to)
      if (!a || !b)
        return { x: 0, y: 0 }
      // A change that comes before the last one is over starts where she is then.
      const left = rest?.pose === from ? rest : { x: 0, y: 0 }
      const x = a.x - b.x + left.x
      const y = onTheGround(from, to) ? 0 : a.y - b.y + left.y
      if (x !== 0 || y !== 0)
        move = { pose: to, at: nowMs, x, y }
      return { x, y }
    },
    /** The move of the model that came in last, or `undefined` when it has none. The last one is exactly 0. */
    step(nowMs: number): (Shift & { pose: PoseId }) | undefined {
      const now = offsetAt(nowMs)
      if (move && nowMs - move.at >= ALIGN_MS)
        move = undefined
      return now
    },
  }
}
