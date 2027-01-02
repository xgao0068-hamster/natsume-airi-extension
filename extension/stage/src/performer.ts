/**
 * Plays the faces and actions of `performance-data.ts` over a model: the fades, the change from one to
 * another without a jump, the order and the springs of the head, the body, and the arms, the small life of a
 * held action, the gaze, the small movement while she speaks, what a direction that lacks a parameter does
 * instead, and the offsets of the whole character. It does not touch Live2D, so a test can run it. The scene
 * asks for one frame, writes it with `writePerformance`, and gives the body offsets to `figure-motion.ts`.
 *
 * The write must happen before the physics of the model and after the library saved the parameters:
 * then the hair and the skirt follow the head and the body, and nothing adds up from frame to frame.
 * `LATE_CHANNELS` are the exception, because the physics writes them too.
 */

import type { ActionName, ActionPlayAs, FaceName, GestureName } from '../../shared/performances'
import type { FaceWeights } from './face-life'
import type { BodyKey, BodyValues } from './figure-motion'
import type { HandoverCore, Limits } from './handover'
import type { ActionCue, ActionTracks, Channel, ChannelValues, MotionGroup, Track } from './performance-data'
import type { PoseId } from './pose'
import type { Spring } from './spring'
import type { StandingHands } from './standing-hands'
import type { Tempo } from './tempo'

import { BLINK_ACTIONS, FACE_HOLD_DEFAULT_MS, gestureOf, isCute, kneesOf } from '../../shared/performances'
import { SMILE_TIERS } from '../../shared/smile'
import { DRAWN_FROM, OWN_FACE_ACTIONS } from './drawn-face'
import { BRIDGE_LEAD_MS, BRIDGE_MS, bridgeLook, bridgeWeight, createFaceWeights, createGazeJump, facePartOf, shimmerAt, startleShake } from './face-life'
import { BODY_EPSILON, BODY_KEYS, limitBody, REDUCED_FIGURE_SCALE } from './figure-motion'
import { GESTURE_SETTLE_MS, handIsOut, sinkOf, SWAP_DOWN_MS, SWAP_SINK, swapAt } from './gesture'
import { createHeadLimits } from './head-limits'
import {
  ACTIONS,
  CHANNEL_GROUPS,
  CHANNEL_PARAMETERS,
  FACES,
  FALLBACKS,
  LATE_CHANNELS,
  MOTION_CHANNELS,
  MOTION_GROUPS,
  SCALED_CHANNELS,
  SPEECH_CHANNELS,
} from './performance-data'
import { hasSettled, restingSpring, stepSpring } from './spring'
import { coverLimits, handsAt, lowerHands, standingTrack } from './standing-hands'
import { ACTION_TEMPO, liftProgress, stepProgress, TEMPOS } from './tempo'

/** The time constant of the fade of a face. It is 95 % in three times this. */
const FACE_TAU_MS = 130
/** The time constant of what is left of an action that another one stopped. */
const RESIDUAL_TAU_MS = 130
const GAZE_TAU_MS = 160
/** Eyes that move slower than this, in shares of their range per second, stand still to whoever looks. */
const GAZE_STILL_SPEED = 0.06
/** With reduced motion, the head, the body, and the gaze move this much of the way. */
const REDUCED_MOTION_SCALE = 0.35
/** Below this, a value is no offset. A model at rest gets no write at all. */
const MIN_OFFSET = 0.002
/** She does not blink for this long after a face appears, or the blink would hide the face. */
export const FACE_BLINK_HOLD_MS = 800
/** One play of an action is up to this much larger or smaller, and faster or slower, than the table. */
export const VARIATION = 0.1
/** A blink that is asked for comes twice this often. One of the idle time is picked so already. */
export const DOUBLE_BLINK_SHARE = 0.15
/**
 * A blink of the idle time that comes this soon after a new look or the start of her speech waits this long,
 * so that the small things do not all start at once (PRO-1285).
 */
export const BLINK_CLEAR_MS = 200
export const BLINK_WAIT_MS = { least: 180, spread: 120 }
/** A look that is this far from the one before it is a new one, and no renewal. */
const NEW_LOOK = 0.1
/** The eyes of a held action move to another place after this long. */
const SACCADE_MS = 650
/** The share of an action at each end in which the drift of a held one comes and goes. */
const DRIFT_EDGE = 0.2
/**
 * A spontaneous action (an idle one) looks first: the eyes at once, the head `HEAD_LEAD_MS` later, the body
 * `BODY_LEAD_MS` later. Each part plays its tracks in the same time, so the eyes also come back first.
 */
export const HEAD_LEAD_MS = 120
export const BODY_LEAD_MS = 280
/** A short action leads by no more than this share of its length. */
const LEAD_SHARE = 0.3
/**
 * An action with no gaze of its own still looks where its head will go (PRO-1285): her eyes leave this much
 * before the head, and the head, the body, and the arms of a reaction start as much later.
 */
export const EYE_LEAD_MS = 80
/** How far the eyes go for a turn, a nod, and a tilt of the head, as a share of the track of the head. */
const HEAD_GAZE: ReadonlyArray<readonly [head: Channel, gaze: Channel, reaction: number, idle: number]> = [
  ['headX', 'gazeX', 0.6, 0.8],
  ['headY', 'gazeY', 0.6, 0.8],
  ['headZ', 'gazeX', 0.3, 0.3],
]
/** When her head has arrived, the eyes come back by this share of their way, this long after. */
const EYE_SETTLE_SHARE = 0.35
const EYE_SETTLE_MS = 350
/**
 * The reactions whose head moves in a rhythm or by a jolt, with no look before it: her eyes stay where they
 * are, and nothing of her waits for them.
 */
export const EYES_STAY: ReadonlySet<ActionName> = new Set<ActionName>(['nod', 'nodTwice', 'shake', 'shiver', 'sway', 'dizzySway', 'hairFlick', 'hiccup', 'stepDance', 'fidget', 'squirm', 'spin', 'flinch', 'crouch', 'deepCrouch'])
/** An action with a tilt or a turn of the head and none of the body: her waist and weight do this much of it. */
const BODY_FOLLOW: ReadonlyArray<readonly [head: Channel, body: Channel, share: number]> = [
  ['headZ', 'bodyZ', -0.15],
  ['headX', 'bodyX', 0.25],
]
/** A part of a track that stays in one place for longer than this is not left still (PRO-1285). */
export const HOLD_LIFE_MS = 700
/** A step of a track that changes by no more than this is a place where she stays. */
const HELD_SLACK = 0.12
/**
 * A held part swells away from its rest and back, and once comes a little back toward it, by shares of it. A
 * part that is held near its rest moves by `least` instead, or its share would be too small to see.
 */
const HELD_DRIFT = { share: 0.05, least: 0.01, most: 0.03 }
const HELD_REBOUND = { share: 0.08, least: 0.014, most: 0.05, ms: 500, at: 0.55 }
/** `least` is never more than this share of the place where the part stays. */
const HELD_LEAST_SHARE = 0.15
/**
 * The last return of a part to its rest does not fade out (PRO-1285): it arrives early, goes a little past
 * its rest, and stops.
 */
export const LANDING = { arrive: 0.7, past: 0.18, leastMs: 200 }
/** A part that is nearer to its rest than this when it starts back comes back as its track says. */
const LANDING_LEAST = 0.1
const BODY_LANDING: ReadonlyArray<readonly [BodyKey, number]> = [['dip', 0.007], ['bend', 1]]
/** A gesture begins to hide the change back to her standing pose this long before it ends. */
const SWAP_LEAD_MS = SWAP_DOWN_MS + 20
/** Where she was told to look, for the head, comes this much after the eyes. */
const GAZE_HEAD_LAG_MS = HEAD_LEAD_MS

/** The channels that change sides in a mirrored play. */
const MIRRORED: ReadonlySet<Channel> = new Set<Channel>(['headX', 'headZ', 'bodyX', 'bodyZ', 'gazeX', 'mouthX'])
const MIRRORED_BODY: ReadonlySet<BodyKey> = new Set<BodyKey>(['x', 'shift', 'sway', 'tilt', 'bend'])

function clamp(value: number, low = -1, high = 1): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : 0))
}

/**
 * The value of a track at `t` from 0 to 1. `progress` says how far a step has come (see `tempo.ts`). Without
 * it each step starts and ends smoothly.
 */
export function sampleTrack(track: Track, t: number, progress: typeof stepProgress = stepProgress, tempo: Tempo = TEMPOS.even): number {
  const first = track[0]
  if (!first || t <= first[0])
    return first?.[1] ?? 0
  for (let index = 1; index < track.length; index += 1) {
    const [to, value] = track[index]!
    if (t <= to) {
      const [from, before] = track[index - 1]!
      const u = to > from ? (t - from) / (to - from) : 1
      return before + (value - before) * progress(tempo, track, index, u)
    }
  }
  return track.at(-1)![1]
}

function addInto<K extends string>(target: Partial<Record<K, number>>, source: Partial<Record<K, number>>, weight = 1): void {
  for (const [key, value] of Object.entries(source) as Array<[K, number]>)
    target[key] = (target[key] ?? 0) + value * weight
}

/**
 * The time that the tracks of a part that starts `lagMs` later are read at. It still ends with the action,
 * so the part runs a little faster instead of going on after the end.
 */
export function laggedTime(elapsedMs: number, durationMs: number, lagMs: number): number {
  return Math.max(0, elapsedMs - lagMs) * durationMs / (durationMs - lagMs)
}

/** From 0 to 1 and back over `u` from 0 to 1, at rest at both ends. */
function swell(u: number): number {
  return u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2
}

/**
 * What a part that stays in one place does at `t`, from 0 to 1 of the action: a slow drift over the whole of
 * the stay, and one small rebound past its middle. It is 0 where the stay begins and ends.
 */
export function heldLife(track: Track, t: number, durationMs: number): number {
  const index = track.findIndex(([to], at) => at > 0 && t <= to)
  if (index < 0)
    return 0
  const [from, before] = track[index - 1]!
  const [to, value] = track[index]!
  const stayMs = (to - from) * durationMs
  if (stayMs <= HOLD_LIFE_MS || Math.abs(value - before) > HELD_SLACK)
    return 0
  const level = (value + before) / 2
  const size = ({ share, least, most }: { share: number, least: number, most: number }): number =>
    Math.sign(level) * Math.min(most, Math.max(Math.abs(level) * share, Math.min(least, Math.abs(level) * HELD_LEAST_SHARE)))
  const u = (t - from) / (to - from)
  const reboundShare = Math.min(0.7, HELD_REBOUND.ms / stayMs)
  return size(HELD_DRIFT) * swell(u) - size(HELD_REBOUND) * swell((u - HELD_REBOUND.at) / reboundShare + 0.5)
}

/**
 * The value of a track at `t` in its last step, which goes back to its rest, or `undefined` when `t` is not
 * in that step or the step is too short or starts too near the rest for it to show.
 */
export function landing(track: Track, t: number, durationMs: number, least = LANDING_LEAST): number | undefined {
  if (track.length < 3)
    return undefined
  const [from, value] = track[track.length - 2]!
  const [to, rest] = track[track.length - 1]!
  if (rest !== 0 || t <= from || Math.abs(value) < least || (to - from) * durationMs < LANDING.leastMs)
    return undefined
  const u = Math.min(1, (t - from) / (to - from))
  if (u < LANDING.arrive) {
    const v = u / LANDING.arrive
    return value * (1 - v * v * (3 - 2 * v))
  }
  return -value * LANDING.past * Math.sin(Math.PI * (u - LANDING.arrive) / (1 - LANDING.arrive))
}

/** A number from -1 to 1 that is fixed for each step, without a pattern that the eye finds. */
function scatter(step: number): number {
  const value = Math.sin(step * 12.9898) * 43_758.5453
  return (value - Math.floor(value)) * 2 - 1
}

/** The tracks of an action: the ones for a pose that has the front only, when `front` asks and it has them. */
function tracksOf(name: ActionName, front: boolean): ActionTracks {
  const definition = ACTIONS[name]
  return (front && definition.front) || definition
}

/** `even` reads the tracks without the rhythm of the action, for the preview to compare. */
function sampleTracks<K extends string>(name: ActionName, elapsedMs: number, tracks: Partial<Record<K, Track>>, even: boolean): Partial<Record<K, number>> {
  const t = clamp(elapsedMs / ACTIONS[name].durationMs, 0, 1)
  const tempo = TEMPOS[even ? 'even' : ACTION_TEMPO[name]]
  const values: Partial<Record<K, number>> = {}
  for (const [key, track] of Object.entries(tracks) as Array<[K, Track]>) {
    // The eyes and the mouth keep the curve of their own: their tracks are the changes of the face.
    const paced = key in BODY_EPSILON || CHANNEL_GROUPS[key as string as Channel] !== undefined
    values[key] = sampleTrack(track, t, key === 'lift' ? liftProgress : stepProgress, paced ? tempo : TEMPOS.even)
  }
  return values
}

/** The values of an action at `elapsedMs` after its start. */
export function sampleAction(name: ActionName, elapsedMs: number, front = false, even = false): ChannelValues {
  return sampleTracks<Channel>(name, elapsedMs, tracksOf(name, front).tracks, even)
}

/** The face that an action makes where no face was asked for, at `elapsedMs` after its start. */
export function sampleFace(name: ActionName, elapsedMs: number, even = false): ChannelValues {
  return sampleTracks<Channel>(name, elapsedMs, ACTIONS[name].ownFace ?? {}, even)
}

/** The offsets of the whole character at `elapsedMs` after the start of an action. */
export function sampleBody(name: ActionName, elapsedMs: number, front = false, even = false): BodyValues {
  return sampleTracks<BodyKey>(name, elapsedMs, tracksOf(name, front).body ?? {}, even)
}

function yawOf(name: ActionName, elapsedMs: number): number | undefined {
  const definition = ACTIONS[name]
  const t = elapsedMs / definition.durationMs
  let yaw: number | undefined
  for (const [from, degrees] of definition.yaw ?? []) {
    if (t >= from)
      yaw = degrees === 0 ? undefined : degrees
  }
  return yaw
}

export interface PerformanceFrame {
  hands?: StandingHands
  /**
   * The gesture that plays now, and how far into it she is. `knees` is what goes with her knees. `size` is
   * the random amplitude. `remaining` brings the hand back to rest before another gesture.
   */
  gesture?: { name: GestureName, elapsedMs: number, knees?: number, size?: number, remaining?: number }
  values: ChannelValues
  /** The direction that an action asks for, or `undefined` for the direction she has. */
  yaw: number | undefined
  /** She is hiding a change of pose: the change fades fast (see `swapAt`). */
  swapping?: boolean
  /** `full` while something of a reaction moves, `idle` while only a small idle action moves, else `none`. */
  busy: 'full' | 'idle' | 'none'
  /** The offsets of the whole character. See `figure-motion.ts`. */
  body: BodyValues
  /** The marks and words of the action whose time came with this frame. */
  cues?: ActionCue[]
  /** A face just appeared: a blink of the motions does not close the eyes now. */
  eyesHeld: boolean
}

export interface PerformerOptions {
  /** The system asks for reduced motion: the head, the body, and the gaze move less, and she does not turn. */
  reducedMotion?: boolean
  /** A number from 0 to 1, for how large, how fast, and which way round a play is. */
  random?: () => number
}

interface FaceLayer {
  name: FaceName
  weight: number
  target: number
  /** When the face starts to go, in the clock of the frames. */
  until: number
  idle: boolean
  /** How much of each part of the face is on, and when it appeared. */
  parts: FaceWeights
  shownAt: number
  /** The last time that it was asked for. */
  askedAt: number
}

interface Playing {
  name: ActionName
  startedAt: number
  idle: boolean
  /** It began in a pose that has the front only. */
  front: boolean
  hands?: StandingHands['name']
  /** How many of its cues have gone out. */
  cued: number
  /** The preview plays it: its cues show no word of hers. */
  silent?: boolean
  /** She was picked up while it ran: its offsets of the whole character are gone. */
  noBody?: boolean
  /** The art of its pose goes with it: for a gesture whose pose can show, and one that goes on a body of its own. */
  art: boolean
  /** How large and how fast this play is, and whether left and right are changed. */
  amplitude: number
  rate: number
  mirrored: boolean
  /** How much of the face of its own she makes, from 0 to 1. */
  ownShare: number
  /** A face was asked for while it ran: its own does not come back. */
  borrowed: boolean
  /** It has begun to hide the change back to her standing pose. */
  leaving: boolean
  /** It was told to end before its time: it is over at this moment. */
  endAt?: number
}

/**
 * The gesture of an action whose pose is a hand, which a change of pose has to be hidden for. Where its art
 * does not go with the action, as on the seat, there is no change.
 */
function handOf(name: ActionName, art = true): GestureName | undefined {
  const gesture = gestureOf(name)
  return art && gesture && !kneesOf(gesture) ? gesture : undefined
}

/** The time of an action in its own tracks. */
function timeOf(current: Playing, nowMs: number): number {
  return (nowMs - current.startedAt) * current.rate
}

function isOver(current: Playing, nowMs: number): boolean {
  return timeOf(current, nowMs) >= ACTIONS[current.name].durationMs || (current.endAt !== undefined && nowMs >= current.endAt)
}

const GAZE_CHANNELS: ReadonlySet<Channel> = new Set<Channel>(['gazeX', 'gazeY'])

/** The part of her that a channel moves with. */
type Part = MotionGroup | 'eyes' | 'face'

function partOf(channel: Channel): Part {
  return GAZE_CHANNELS.has(channel) ? 'eyes' : CHANNEL_GROUPS[channel] ?? 'face'
}

/** Whether the eyes of a play go by the track of its head, because it has no gaze of its own. */
function eyesGoFirst(current: Playing): boolean {
  const { tracks } = tracksOf(current.name, current.front)
  if (BLINK_ACTIONS.includes(current.name) || tracks.gazeX || tracks.gazeY || !HEAD_GAZE.some(([head]) => tracks[head]))
    return false
  // A look of her own has always started with the eyes. A click response starts all at once.
  return current.idle || !(EYES_STAY.has(current.name) || ACTIONS[current.name].bodyFirst)
}

/** The time that the tracks of a part of a play are read at. */
function partTime(current: Playing, part: Part, elapsed: number): number {
  const { durationMs: duration, bodyFirst } = ACTIONS[current.name]
  // The mouth and the lids are not part of the look: they keep their own time.
  if (!current.idle || part === 'face' || BLINK_ACTIONS.includes(current.name)) {
    if (part === 'eyes' || part === 'face')
      return laggedTime(elapsed, duration, 0)
    const wait = eyesGoFirst(current) ? EYE_LEAD_MS : 0
    return laggedTime(elapsed, duration, (bodyFirst && part !== 'arm' ? 0 : MOTION_GROUPS[part].lagMs) + wait)
  }
  const lead = Math.min(BODY_LEAD_MS, duration * LEAD_SHARE)
  // The chest leads the body. The hips and the arms arrive after it, in the same order as in a reaction.
  const after = part === 'eyes' || part === 'head' ? 0 : MOTION_GROUPS[part].lagMs - MOTION_GROUPS.body.lagMs
  const lag = part === 'eyes' ? 0 : part === 'head' ? lead * HEAD_LEAD_MS / BODY_LEAD_MS : lead + after
  return Math.max(0, elapsed - lag) * duration / (duration - Math.max(lead, lag))
}

/** The values of a play, with the parts of her each at their own time, its size, and its side. */
function playValues(current: Playing, nowMs: number, even: boolean): ChannelValues {
  const elapsed = timeOf(current, nowMs)
  const atPart = new Map<Part, ChannelValues>()
  const values: ChannelValues = {}
  const { tracks } = tracksOf(current.name, current.front)
  const { durationMs } = ACTIONS[current.name]
  const sampleAt = (part: Part): ChannelValues => {
    let sample = atPart.get(part)
    if (!sample) {
      sample = sampleAction(current.name, partTime(current, part, elapsed), current.front, even)
      atPart.set(part, sample)
    }
    return sample
  }
  const add = (channel: Channel, value: number): void => {
    let to = channel
    let sized = MOTION_CHANNELS.has(channel) ? value * current.amplitude : value
    if (current.mirrored) {
      if (MIRRORED.has(channel))
        sized = -sized
      to = channel === 'armL' ? 'armR' : channel === 'armR' ? 'armL' : channel
    }
    values[to] = (values[to] ?? 0) + sized
  }
  for (const channel of Object.keys(tracks) as Channel[]) {
    const part = partOf(channel)
    let value = sampleAt(part)[channel]!
    if (!even && (part === 'head' || part === 'body')) {
      const t = clamp(partTime(current, part, elapsed) / durationMs, 0, 1)
      value = landing(tracks[channel]!, t, durationMs) ?? value + heldLife(tracks[channel]!, t, durationMs)
    }
    // Only her own yawn waits for the cover. Speech and a requested face keep their mouths.
    if (current.hands === 'yawning' && (channel === 'mouthOpen' || channel === 'jaw' || channel === 'mouthO')) {
      const t = elapsed / durationMs
      value *= clamp(Math.min(t - 0.24, 0.76 - t) / 0.09, 0, 1)
    }
    add(channel, value)
  }
  if (current.ownShare > 0 && ACTIONS[current.name].ownFace) {
    const face = sampleFace(current.name, partTime(current, 'face', elapsed), even)
    for (const [channel, value] of Object.entries(face) as Array<[Channel, number]>)
      add(channel, value * current.ownShare)
  }
  if (eyesGoFirst(current)) {
    const now = sampleAt('eyes')
    const was = sampleAction(current.name, partTime(current, 'eyes', Math.max(0, elapsed - EYE_SETTLE_MS)), current.front, even)
    for (const [head, gaze, reaction, idle] of HEAD_GAZE) {
      const at = now[head] ?? 0
      const before = was[head] ?? 0
      // What of the way the head has been at for a while, on the same side.
      const arrived = at * before > 0 ? Math.sign(at) * Math.min(Math.abs(at), Math.abs(before)) : 0
      if (at !== 0)
        add(gaze, (current.idle ? idle : reaction) * (at - EYE_SETTLE_SHARE * arrived))
    }
  }
  for (const [head, body, share] of BODY_FOLLOW) {
    if (tracks[head] && !tracks[body])
      add(body, share * sampleAt('body')[head]!)
  }
  return values
}

function playBody(current: Playing, nowMs: number, even: boolean): BodyValues {
  if (current.noBody)
    return {}
  const at = partTime(current, 'hips', timeOf(current, nowMs))
  const sample = sampleBody(current.name, at, current.front, even)
  const { durationMs } = ACTIONS[current.name]
  const gesture = gestureOf(current.name)
  // The art that goes with her knees follows her height, so that one stays as its track says.
  if (!even && !(gesture && kneesOf(gesture))) {
    const tracks = tracksOf(current.name, current.front).body ?? {}
    for (const [key, least] of BODY_LANDING) {
      const landed = tracks[key] && landing(tracks[key], clamp(at / durationMs, 0, 1), durationMs, least)
      if (landed !== undefined)
        sample[key] = landed
    }
  }
  const body: BodyValues = {}
  for (const [key, value] of Object.entries(sample) as Array<[BodyKey, number]>)
    body[key] = value * current.amplitude * (current.mirrored && MIRRORED_BODY.has(key) ? -1 : 1)
  return body
}

/** A held action is not still: the head and the body drift a little, and the eyes move now and then. */
function addDrift(current: Playing, nowMs: number, values: ChannelValues, body: BodyValues): void {
  const tracks = tracksOf(current.name, current.front)
  if (!tracks.body && !tracks.tracks.headY && !tracks.tracks.headZ)
    return
  const t = timeOf(current, nowMs) / ACTIONS[current.name].durationMs
  const edge = Math.max(0, Math.min(1, t / DRIFT_EDGE, (1 - t) / DRIFT_EDGE))
  const weight = edge * edge * (3 - 2 * edge)
  if (weight <= 0)
    return
  const step = Math.floor(nowMs / SACCADE_MS)
  addInto(values, {
    headX: 0.05 * Math.sin(nowMs / 380),
    headZ: tracks.body?.shift ? 0 : 0.06 * Math.sin(nowMs / 470 + 1),
    bodyX: 0.04 * Math.sin(nowMs / 610 + 2),
    gazeX: 0.13 * scatter(step),
    gazeY: 0.08 * scatter(step + 7),
  }, weight)
  // Less where the action bends her itself: its beats have to keep their sizes.
  if (!current.noBody && !tracks.body?.shift)
    body.bend = (body.bend ?? 0) + (tracks.body?.bend ? 0.25 : 0.6) * Math.sin(nowMs / 640) * weight
}

export function createPerformer(options: PerformerOptions = {}) {
  const random = options.random ?? Math.random
  let faces: FaceLayer[] = []
  let playing: Playing | undefined
  let blinking: Playing | undefined
  let hands: StandingHands | undefined
  let lowering: ReturnType<typeof lowerHands> | undefined
  let nextPlay: { name: ActionName, idle: boolean, art: boolean, as: ActionPlayAs, hide: boolean } | undefined

  function putHandsDown(nowMs: number): void {
    if (playing)
      playing.hands = undefined
    if (hands && !lowering)
      lowering = lowerHands(hands, nowMs)
  }

  /** What is left of an action or a blink on the eyes and the mouth after something stopped it. It goes to zero. */
  let residual: ChannelValues = {}
  /** The springs of the moving channels and of the whole character. One that rests is not in the list. */
  const channelSprings = new Map<Channel, Spring>()
  const bodySprings = new Map<BodyKey, Spring>()
  /** The stiffness of the last action. The springs go on under it after it ends. */
  let stiffness = 1
  let stance: PoseId = 'standing'
  let faceAt = Number.NEGATIVE_INFINITY
  /** Where she was told to look, the newest last. The head reads it `GAZE_HEAD_LAG_MS` later than the eyes. */
  let looks: Array<{ x: number, y: number, from: number, until: number, eyesOnly: boolean }> = []
  let gazeNow = { x: 0, y: 0 }
  let headGazeNow = { x: 0, y: 0 }
  const gazeJump = createGazeJump()
  /** The faces in between that run now. */
  let bridges: Array<{ channels: ChannelValues, startedAt: number, strength: number }> = []
  /** The preview turns these off to compare. Reduced motion has neither. */
  const style = { rhythm: true, face: true }
  const lively = (): boolean => style.face && !options.reducedMotion
  const even = (): boolean => !style.rhythm || options.reducedMotion === true
  const lookAt = (atMs: number) => looks.findLast(look => look.from <= atMs && atMs < look.until)
  let speaking = false
  let speechWeight = 0
  /** When her eyes last went somewhere new, when she last began to speak, and when her last blink starts. */
  let lookedAt = Number.NEGATIVE_INFINITY
  let spokeAt = Number.NEGATIVE_INFINITY
  let blinkedAt = Number.NEGATIVE_INFINITY
  let spoke = false
  let lastAt: number | undefined
  /** The springs rest after an idle action, so they stay at the idle frame rate. */
  let springsIdle = false

  function start(name: ActionName, nowMs: number, idle: boolean, front: boolean, vary: boolean): Playing {
    // A cute pose is the same each time: its curves are the moves of its art.
    const size = (): number => (vary && !isCute(name) ? 1 + (random() * 2 - 1) * VARIATION : 1)
    const amplitude = size()
    const rate = name === 'wave' ? 1 : size()
    // A lively one plays in full also in a scene of her own: at the idle frame rate a hop stutters.
    const mirrored = vary && ACTIONS[name].mirror === true && random() < 0.5
    const borrowed = faceAsked(nowMs)
    return { name, startedAt: nowMs, idle: idle && !ACTIONS[name].lively, cued: 0, front, art: true, amplitude, rate, mirrored, ownShare: borrowed ? 0 : 1, borrowed, leaving: false }
  }

  /** What the preview asks of a play: a slower time, and no word. */
  function slow(play: Playing, as: ActionPlayAs): void {
    play.rate *= as.rate ?? 1
    play.silent = as.preview === true
  }

  /** Whether a face that was asked for is on. */
  function faceAsked(nowMs: number): boolean {
    return faces.some(layer => layer.target > 0 && nowMs < layer.until)
  }

  /** When the change of pose that is being hidden began, and how far down she goes for it. */
  let swapSince: number | undefined
  let swapSink = SWAP_SINK
  /** The gesture that the frame still names, while she is on her way down for a change of pose. */
  let held: { gesture: PerformanceFrame['gesture'], until: number } | undefined

  /** Starts to hide a change of pose, unless she is on her way down for one already. */
  function startSwap(nowMs: number, sink: number): void {
    if (swapSince === undefined || nowMs - swapSince >= SWAP_DOWN_MS) {
      swapSince = nowMs
      swapSink = sink
    }
    else {
      swapSink = Math.max(swapSink, sink)
    }
  }

  /** The gesture whose hands show now. */
  function shownHand(nowMs: number): PerformanceFrame['gesture'] {
    if (held && nowMs < held.until)
      return held.gesture
    const name = playing && !isOver(playing, nowMs) ? handOf(playing.name, playing.art) : undefined
    return name ? { name, elapsedMs: timeOf(playing!, nowMs) } : undefined
  }

  /** A gesture that waits while the hand of the one that plays comes back. */
  let waiting: { name: ActionName, idle: boolean, art: boolean, as: ActionPlayAs, since: number, elapsedMs: number } | undefined

  /** `hide` hides the change of pose that this action makes, when it makes one. */
  function begin(name: ActionName, nowMs: number, idle: boolean, art: boolean, hide: boolean, as: ActionPlayAs): void {
    waiting = undefined
    const before = shownHand(nowMs)
    const knees = [name, playing?.name].some(item => item !== undefined && gestureOf(item) !== undefined && !handOf(item))
    held = undefined
    if (hide && !knees && before?.name !== handOf(name, art)) {
      // The hand of the old one is at its rest by now, or has none that shows.
      held = { gesture: before && { ...before, remaining: 0 }, until: (swapSince !== undefined && nowMs - swapSince < SWAP_DOWN_MS ? swapSince : nowMs) + SWAP_DOWN_MS }
      startSwap(nowMs, Math.max(sinkOf(before?.name), sinkOf(handOf(name, art))))
    }
    release(playing, nowMs)
    playing = start(name, nowMs, idle, stance !== 'standing' && ACTIONS[name].front !== undefined, true)
    playing.art = art
    slow(playing, as)
    if (art && stance === 'standing' && !options.reducedMotion)
      playing.hands = standingTrack(name)
    stiffness = ACTIONS[name].stiffness ?? 1
  }

  /**
   * Whether the gesture that plays has its hand out, and `name` is another one that may wait for it. One that
   * goes on a body of its own answers a click, and does not wait.
   */
  function waitsFor(name: ActionName, nowMs: number): boolean {
    const from = playing && gestureOf(playing.name)
    const to = gestureOf(name)
    return from !== undefined && to !== undefined && from !== to && !kneesOf(to) && handIsOut(from, waiting?.elapsedMs ?? timeOf(playing!, nowMs))
  }

  /** The blink or the action that is stopped goes on as a residual on the eyes, so that they do not jump. */
  function release(current: Playing | undefined, nowMs: number): void {
    if (!current)
      return
    for (const [channel, value] of Object.entries(playValues(current, nowMs, even())) as Array<[Channel, number]>) {
      if (!CHANNEL_GROUPS[channel])
        residual[channel] = (residual[channel] ?? 0) + value
    }
  }

  /** How far her knees are down now, of the most that the action asks for, from 0 to 1. */
  function kneeShare(name: ActionName): number {
    const deepest = Math.max(0, ...(ACTIONS[name].body?.dip ?? []).map(([, value]) => value))
    return deepest > 0 ? clamp((bodySprings.get('dip')?.value ?? 0) / deepest, 0, 1) : 0
  }

  /** The gesture of the action that plays. A pose that goes on a body of its own follows her knees. */
  function gestureNow(current: Playing, nowMs: number): PerformanceFrame['gesture'] {
    const name = gestureOf(current.name)
    if (!name)
      return undefined
    const elapsedMs = timeOf(current, nowMs)
    const follows = kneesOf(name)
    // The wave must reach its authored palm and finger positions, even on a small play.
    const reach = name === 'wave' ? 1 : Math.min(1, current.amplitude)
    if (!follows && waiting) {
      // The hand stays where it was in its own time, and goes back to its rest from there.
      const u = clamp((nowMs - waiting.since) / GESTURE_SETTLE_MS, 0, 1)
      return { name, elapsedMs: waiting.elapsedMs, size: reach, remaining: 1 - u * u * (3 - 2 * u) }
    }
    // The hand only goes less far than the art, and never farther: some parts are on their limit already.
    if (!follows)
      return { name, elapsedMs, ...(reach < 1 ? { size: reach } : {}) }
    return current.art && !current.front ? { name, elapsedMs, knees: follows.reach[current.name]! * kneeShare(current.name) } : undefined
  }

  /** Whether a face or the action that runs has her eyes shut already. */
  function eyesShut(nowMs: number): boolean {
    return (playing !== undefined && (playValues(playing, nowMs, even()).eyeOpenL ?? 0) <= -0.5)
      || faces.some(layer => nowMs < layer.until && (FACES[layer.name].channels.eyeOpenL ?? 0) * layer.target <= -0.5)
  }

  const limitHead = createHeadLimits()
  return {
    limitPose(core: HandoverCore, nowMs: number, limits: Limits | undefined, balance?: number, turned = false): void {
      limitHead(core, nowMs, limits, balance)
      // The turned models have no covering hand. Ease out the same lean
      // during the sneeze: it lifts the hem a second time, on top of dip.
      if (turned && playing?.name === 'sneeze') {
        const cover = handsAt('sneeze', timeOf(playing, nowMs) / ACTIONS.sneeze.durationMs)
        if (cover)
          core.setParameterValueById('ParamBodyLean', core.getParameterValueById('ParamBodyLean') * (coverLimits(cover)?.ParamBodyLean ?? 1))
      }
    },
    get deepDip(): boolean {
      return playing?.name === 'deepCrouch' || playing?.name === 'crouch' || playing?.name === 'bow'
        || playing?.name === 'curtsy' || playing?.name === 'curtsyLight'
    },
    /** A full dance or jump already has its own weight transfer. */
    get dancing(): boolean {
      return playing?.name === 'stepDance' || playing?.name === 'hopTwice'
    },
    /** Keep her weight centered through the stunned look, the pout and the idle hips pose. */
    holdsWeight(nowMs: number): boolean {
      return (playing?.name === 'hips' && playing.idle)
        || (lookAt(nowMs)?.eyesOnly === true && faces.some(face => face.idle && face.target > 0
          && nowMs < face.until && (face.name === 'blank' || face.name === 'puffed')))
    },

    /** When her eyes last did something of their own: a blink or a look. */
    get eyesAt(): number {
      return Math.max(lookedAt, blinkedAt)
    },

    /** The faces that are on or going, the strongest last. */
    get faces(): ReadonlyArray<{ name: FaceName, weight: number }> {
      return faces.map(layer => ({ name: layer.name, weight: lively() ? layer.parts.weight('eye') : layer.weight }))
    },

    /**
     * The face that was asked for and is still on, unless it is a weak one, or an action with a face of its own
     * came after it and runs now. The drawn features go by it.
     */
    wantedFace(nowMs: number): FaceName | undefined {
      const layer = faces.findLast(item => item.target >= DRAWN_FROM && nowMs < item.until)
      if (!layer || (playing && OWN_FACE_ACTIONS.has(playing.name) && playing.startedAt >= layer.askedAt))
        return undefined
      return layer.name
    },

    /** Turns the rhythm of the actions, or the order of the parts of a face, off and on. */
    setStyle(next: { rhythm?: boolean, face?: boolean }): void {
      style.rhythm = next.rhythm ?? style.rhythm
      style.face = next.face ?? style.face
    },

    /**
     * Shows a face, or ends the face with `undefined`. The one that is on fades out while the new one fades in.
     * It returns `true` when the face newly appears, and `false` when it was on already and only stays longer.
     */
    setFace(name: FaceName | undefined, nowMs: number, show: { intensity?: number, holdMs?: number, idle?: boolean } = {}): boolean {
      const { intensity = 1, holdMs = FACE_HOLD_DEFAULT_MS, idle = false } = show
      const fresh = name !== undefined && !faces.some(item => item.name === name && item.target > 0 && nowMs < item.until)
      // The face that shows now, if the new one is another.
      const before = fresh && lively() ? faces.findLast(item => item.name !== name && item.target > 0 && item.parts.weight('eye') > 0.2) : undefined
      if (before && name !== undefined)
        bridges.push({ channels: bridgeLook(before.name, name), startedAt: nowMs, strength: clamp(intensity, 0, 1) })
      for (const layer of faces) {
        layer.target = 0
        layer.until = Number.POSITIVE_INFINITY
        layer.idle = idle
      }
      if (name === undefined)
        return false
      let layer = faces.find(item => item.name === name)
      if (!layer) {
        layer = { name, weight: 0, target: 0, until: 0, idle, parts: createFaceWeights(before ? BRIDGE_LEAD_MS : 0, SMILE_TIERS[name] !== undefined), shownAt: nowMs, askedAt: nowMs }
        faces.push(layer)
      }
      if (fresh)
        layer.shownAt = nowMs
      layer.target = clamp(intensity, 0, 1)
      layer.until = nowMs + holdMs
      layer.askedAt = nowMs
      layer.idle = idle
      if (fresh) {
        faceAt = nowMs
        // A blink that runs would hide the face that appears.
        release(blinking, nowMs)
        blinking = undefined
      }
      return fresh
    },

    /**
     * `art` is `false` when an action plays without the pose that would go on it. A gesture that is not
     * `urgent` waits a moment for the hand of the gesture before it to come back; one that answers your hand
     * does not.
     */
    play(name: ActionName, nowMs: number, idle = false, art = true, urgent = false, as: ActionPlayAs = {}): void {
      if (BLINK_ACTIONS.includes(name)) {
        const blink = name === 'blink' && !idle && random() < DOUBLE_BLINK_SHARE ? 'blinkDouble' : name
        if (nowMs - faceAt < FACE_BLINK_HOLD_MS || (idle && eyesShut(nowMs)))
          return
        const busy = idle && nowMs - Math.max(lookedAt, spokeAt) < BLINK_CLEAR_MS
        blinkedAt = nowMs + (busy ? BLINK_WAIT_MS.least + random() * BLINK_WAIT_MS.spread : 0)
        blinking = start(blink, blinkedAt, idle, false, false)
        slow(blinking, as)
        return
      }
      if (hands) {
        release(playing, nowMs)
        putHandsDown(nowMs)
        playing = undefined
        nextPlay = { name, idle, art, as, hide: !urgent }
        return
      }
      if (!urgent && waitsFor(name, nowMs)) {
        // The hand that is on its way back goes on from where it is.
        waiting = { name, idle, art, as, since: waiting?.since ?? nowMs, elapsedMs: waiting?.elapsedMs ?? timeOf(playing!, nowMs) }
        // She goes down while the hand comes back.
        startSwap(waiting.since, Math.max(sinkOf(gestureOf(playing!.name)), sinkOf(gestureOf(name))))
        return
      }
      begin(name, nowMs, idle, art, !urgent, as)
    },

    /**
     * The pose that she is in now. The offsets of the whole character turn about another point in another
     * pose, so what is left of an older action is dropped. When she is picked up, the offsets of the action
     * that runs go at once too.
     */
    setStance(next: PoseId): void {
      if (next === stance)
        return
      waiting = undefined
      // Your hand on her does not wait: the change shows at once.
      held = undefined
      swapSince = undefined
      hands = lowering = nextPlay = undefined
      if (playing)
        playing.hands = undefined
      stance = next
      bodySprings.clear()
      if (next !== 'carry' || !playing)
        return
      playing.noBody = true
      // The acting of a lively one would mix with the face of being picked up: it ends.
      if (ACTIONS[playing.name].lively) {
        release(playing, lastAt ?? playing.startedAt)
        playing = undefined
      }
    },

    /**
     * The action of this name ends before its time, as it would at its end: she presses down, and the pose
     * changes back while she is down with her eyes shut. It does nothing when another one plays by now.
     */
    end(name: ActionName, nowMs: number): void {
      if (nextPlay?.name === name)
        nextPlay = undefined
      if (waiting?.name === name)
        waiting = undefined
      if (playing?.name !== name || playing.leaving)
        return
      const hand = handOf(playing.name, playing.art)
      if (!hand) {
        release(playing, nowMs)
        putHandsDown(nowMs)
        playing = undefined
        return
      }
      playing.leaving = true
      playing.endAt = nowMs + SWAP_LEAD_MS
      startSwap(nowMs, sinkOf(hand))
    },

    /** The gesture that runs ends, smoothly. Another action goes on. */
    dropGesture(nowMs: number, bodyChanged = false): void {
      putHandsDown(nowMs)
      // A pickup or a flight takes over at once, even when it uses the standing model.
      if (bodyChanged)
        hands = lowering = nextPlay = undefined
      if (nextPlay && gestureOf(nextPlay.name))
        nextPlay = undefined
      else if (nextPlay)
        nextPlay.art = false
      waiting = undefined
      held = undefined
      const name = playing && gestureOf(playing.name)
      if (!playing || !name)
        return
      // Such an action has a body of its own, which goes on without the art.
      if (kneesOf(name)) {
        playing.art = false
        return
      }
      release(playing, nowMs)
      playing = undefined
    },

    /**
     * She looks to a side for a while. `x` is to the right and `y` up, from -1 to 1. The eyes go first and the
     * head follows. With `eyesOnly` the head stays.
     */
    look(x: number, y: number, nowMs: number, durationMs: number, eyesOnly = false): void {
      // Only the newest one that began before the lag of the head is still read.
      const old = looks.findLastIndex(look => look.from <= nowMs - GAZE_HEAD_LAG_MS)
      const before = lookAt(nowMs)
      if (Math.hypot(clamp(x) - (before?.x ?? 0), clamp(y) - (before?.y ?? 0)) > NEW_LOOK)
        lookedAt = nowMs
      looks = [...looks.slice(Math.max(0, old)), { x: clamp(x), y: clamp(y), from: nowMs, until: nowMs + durationMs, eyesOnly }]
    },

    setSpeaking(value: boolean): void {
      speaking = value
    },

    /** The face and the action end, smoothly. */
    stop(nowMs: number): void {
      for (const layer of faces)
        layer.target = 0
      release(playing, nowMs)
      release(blinking, nowMs)
      putHandsDown(nowMs)
      nextPlay = undefined
      playing = undefined
      blinking = undefined
      waiting = undefined
      held = undefined
      looks = []
    },

    step(nowMs: number, danceSide?: number): PerformanceFrame {
      const dt = lastAt === undefined ? 16 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      if (speaking && !spoke)
        spokeAt = nowMs
      spoke = speaking
      const values: ChannelValues = {}
      let busy: PerformanceFrame['busy'] = 'none'

      const faceStep = 1 - Math.exp(-dt / FACE_TAU_MS)
      for (const layer of faces) {
        if (nowMs >= layer.until)
          layer.target = 0
        layer.weight += (layer.target - layer.weight) * faceStep
        layer.parts.step(layer.target, nowMs, dt)
        const definition = FACES[layer.name]
        const weightOf = (channel: Channel): number => lively() ? layer.parts.weight(facePartOf(channel)) : layer.weight
        for (const [channel, value] of Object.entries(definition.channels) as Array<[Channel, number]>) {
          // The puffed face looks left by default. The sulk supplies its own mirrored gaze.
          if (channel === 'gazeX' && layer.name === 'puffed' && layer.idle && lookAt(nowMs)?.eyesOnly)
            continue
          values[channel] = (values[channel] ?? 0) + value * weightOf(channel)
        }
        for (const wobble of definition.wobble ?? []) {
          const offset = wobble.amp * Math.sin(2 * Math.PI * (nowMs / wobble.periodMs + wobble.phase))
          values[wobble.channel] = (values[wobble.channel] ?? 0) + offset * weightOf(wobble.channel)
        }
        const shimmer = lively() ? shimmerAt(layer.name, nowMs - layer.shownAt) * weightOf('ballForm') : 0
        if (shimmer !== 0)
          values.ballForm = (values.ballForm ?? 0) + shimmer
        const moving = lively() ? !layer.parts.settled() : Math.abs(layer.target - layer.weight) > 0.01
        if (moving || shimmer !== 0 || definition.wobble)
          busy = busy === 'full' || !layer.idle ? 'full' : 'idle'
      }
      faces = faces.filter(layer => layer.target > 0 || (lively() ? !layer.parts.settled() : layer.weight > MIN_OFFSET))
      bridges = bridges.filter(bridge => nowMs - bridge.startedAt < BRIDGE_MS)
      for (const bridge of bridges) {
        addInto(values, bridge.channels, bridgeWeight(nowMs - bridge.startedAt) * bridge.strength)
        busy = busy === 'none' ? 'idle' : busy
      }

      if (lowering) {
        hands = lowering(nowMs)
        if (!hands) {
          lowering = undefined
          if (nextPlay) {
            begin(nextPlay.name, nowMs, nextPlay.idle, nextPlay.art, nextPlay.hide, nextPlay.as)
            nextPlay = undefined
          }
        }
      }
      // She has gone down while she waited, so the change that follows is hidden already.
      if (waiting && nowMs - waiting.since >= GESTURE_SETTLE_MS)
        begin(waiting.name, nowMs, waiting.idle, waiting.art, false, waiting.as)
      const hand = playing && handOf(playing.name, playing.art)
      if (playing && hand && !playing.leaving && !waiting && (ACTIONS[playing.name].durationMs - timeOf(playing, nowMs)) / playing.rate <= SWAP_LEAD_MS) {
        playing.leaving = true
        startSwap(nowMs, sinkOf(hand))
      }
      if (playing && isOver(playing, nowMs))
        playing = undefined
      // Use the existing handover for an interruption, including a turn or
      // another action. Only the lift belongs to the authored dance clock.
      const dance = !playing && stance === 'standing' && !options.reducedMotion && danceSide !== undefined
      if (!dance && hands?.side !== undefined)
        putHandsDown(nowMs)
      if (!lowering && dance) {
        const phase = Math.min(1, (hands?.side === undefined ? 0 : hands.phase) + dt / 450)
        hands = { name: 'stepDance', phase, side: danceSide * Math.max(0, (phase - 0.8) * 5) }
      }
      else if (!lowering) {
        hands = playing?.hands ? handsAt(playing.hands, timeOf(playing, nowMs) / ACTIONS[playing.name].durationMs, playing.mirrored) : undefined
      }
      if (playing && ACTIONS[playing.name].ownFace) {
        playing.borrowed ||= faceAsked(nowMs)
        playing.ownShare += ((playing.borrowed ? 0 : 1) - playing.ownShare) * faceStep
      }
      if (blinking && isOver(blinking, nowMs))
        blinking = undefined

      const cues: ActionCue[] = []
      if (playing) {
        const list = ACTIONS[playing.name].cues ?? []
        const t = timeOf(playing, nowMs) / ACTIONS[playing.name].durationMs
        while (playing.cued < list.length && list[playing.cued]![0] <= t) {
          const cue = list[playing.cued]![1]
          cues.push(playing.silent ? { ...cue, say: undefined } : cue)
          playing.cued += 1
        }
      }

      const targets: ChannelValues = playing ? playValues(playing, nowMs, even()) : {}
      const bodyTargets: BodyValues = playing ? playBody(playing, nowMs, even()) : {}
      // Only the sulk uses idle hips. Keep the hand pose and head movement without the weight transfer.
      if (playing?.name === 'hips' && playing.idle) {
        delete targets.bodyZ
        delete bodyTargets.bend
        delete bodyTargets.sway
        delete bodyTargets.dip
      }
      else if (playing && !options.reducedMotion)
        addDrift(playing, nowMs, targets, bodyTargets)
      if (blinking)
        addInto(values, playValues(blinking, nowMs, even()))
      const yaw = playing && !playing.front && !options.reducedMotion ? yawOf(playing.name, timeOf(playing, nowMs)) : undefined
      if (playing)
        springsIdle = playing.idle

      // The head, the body, and the arms follow their tracks on springs. The rest follows as it is.
      let swinging = false
      for (const channel of new Set([...channelSprings.keys(), ...Object.keys(targets) as Channel[]])) {
        const group = CHANNEL_GROUPS[channel]
        const target = targets[channel] ?? 0
        if (!group) {
          addInto(values, { [channel]: target })
          continue
        }
        const spring = channelSprings.get(channel) ?? restingSpring()
        stepSpring(spring, target, dt, MOTION_GROUPS[group].omega * stiffness)
        if (!playing && hasSettled(spring, 0, MIN_OFFSET)) {
          channelSprings.delete(channel)
          continue
        }
        channelSprings.set(channel, spring)
        values[channel] = (values[channel] ?? 0) + spring.value
        swinging ||= !playing
      }
      const moved: BodyValues = {}
      for (const key of BODY_KEYS) {
        let spring = bodySprings.get(key)
        const target = bodyTargets[key] ?? 0
        if (!spring && target === 0)
          continue
        spring ??= restingSpring()
        stepSpring(spring, target, dt, MOTION_GROUPS.hips.omega * stiffness)
        if (!playing && hasSettled(spring, 0, BODY_EPSILON[key])) {
          bodySprings.delete(key)
          continue
        }
        bodySprings.set(key, spring)
        moved[key] = spring.value
        swinging ||= !playing
      }

      // She presses down for a change of pose, on top of what the action does, and as low as that at least.
      const swap = swapSince === undefined ? undefined : swapAt(nowMs - swapSince)
      if (swap) {
        const dip = moved.dip ?? 0
        moved.dip = dip + (Math.max(dip, swapSink) - dip) * swap.down - swap.hop
        busy = 'full'
      }
      else if (swapSince !== undefined && nowMs > swapSince) {
        swapSince = undefined
      }

      const decay = Math.exp(-dt / RESIDUAL_TAU_MS)
      let left = false
      for (const [channel, value] of Object.entries(residual) as Array<[Channel, number]>) {
        const next = value * decay
        if (Math.abs(next) < MIN_OFFSET) {
          delete residual[channel]
          continue
        }
        residual[channel] = next
        left = true
      }
      addInto(values, residual)

      const body = limitBody(moved)
      const shake = lively() && stance === 'standing' ? startleShake(faces, nowMs) : 0
      if (shake !== 0) {
        body.x = (body.x ?? 0) + shake
        busy = 'full'
      }
      for (const key of Object.keys(body) as BodyKey[]) {
        const value = body[key]! * (options.reducedMotion ? REDUCED_FIGURE_SCALE : 1)
        body[key] = Math.abs(value) < BODY_EPSILON[key] ? 0 : value
      }

      const gazeStep = 1 - Math.exp(-dt / GAZE_TAU_MS)
      const eyes = lookAt(nowMs)
      const head = lookAt(nowMs - GAZE_HEAD_LAG_MS)
      const toward = (from: { x: number, y: number }, to: { x: number, y: number } | undefined) => ({
        x: from.x + ((to?.x ?? 0) - from.x) * gazeStep,
        y: from.y + ((to?.y ?? 0) - from.y) * gazeStep,
      })
      const gazeWas = [gazeNow, headGazeNow]
      gazeNow = lively() ? gazeJump.step({ x: eyes?.x ?? 0, y: eyes?.y ?? 0 }, dt) : toward(gazeNow, eyes)
      headGazeNow = toward(headGazeNow, head?.eyesOnly ? undefined : head)
      if ([gazeNow, headGazeNow].some(at => Math.abs(at.x) > MIN_OFFSET || Math.abs(at.y) > MIN_OFFSET))
        addInto(values, { gazeX: gazeNow.x * 0.9, gazeY: gazeNow.y * 0.7, headX: headGazeNow.x * 0.2, headY: headGazeNow.y * 0.15 })
      // A look that is held is not motion. A pointer that rests near her renews one for hours.
      const gazing = [gazeNow, headGazeNow].some((at, index) => Math.hypot(at.x - gazeWas[index]!.x, at.y - gazeWas[index]!.y) * 1000 > GAZE_STILL_SPEED * dt)

      speechWeight += ((speaking ? 1 : 0) - speechWeight) * faceStep
      if (speechWeight > MIN_OFFSET) {
        // Small movements of the head and the body while she talks. The periods differ, so it does not look like a loop.
        addInto(values, {
          headX: 0.08 * Math.sin(nowMs / 430),
          headY: 0.06 * Math.sin(nowMs / 270),
          bodyZ: 0.06 * Math.sin(nowMs / 610),
        }, speechWeight)
      }

      // A blink of the idle time is not counted: the rate of her breathing draws it well, as it draws the
      // eyelids of the art, and at its own rate she would draw twice as often for a tenth of the time.
      if (lowering || (playing && !playing.idle) || (blinking && !blinking.idle) || left || speaking || (swinging && !springsIdle))
        busy = 'full'
      else if (busy === 'none' && (playing || gazing || swinging))
        busy = 'idle'

      for (const channel of Object.keys(values) as Channel[]) {
        const scale = options.reducedMotion && MOTION_CHANNELS.has(channel) ? REDUCED_MOTION_SCALE : 1
        values[channel] = clamp(values[channel]! * scale)
      }
      // Her lids shut for the change, over whatever the face does with them.
      if (swap && swap.shut > 0) {
        for (const channel of ['eyeOpenL', 'eyeOpenR'] as const) {
          const open = values[channel] ?? 0
          values[channel] = open + (-1 - open) * swap.shut
        }
      }
      if (held && nowMs >= held.until)
        held = undefined
      const gesture = held ? held.gesture : playing && gestureNow(playing, nowMs)
      return { values, yaw, busy, body, hands, eyesHeld: nowMs - faceAt < FACE_BLINK_HOLD_MS, ...(gesture ? { gesture } : {}), ...(swap ? { swapping: true } : {}), ...(cues.length > 0 ? { cues } : {}) }
    },
  }
}

export type Performer = ReturnType<typeof createPerformer>

/** What the writer needs from the core model of one direction. */
export interface PerformanceCore {
  /** The library gives an index beyond `getParameterCount` for an id that the model does not have. */
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  getParameterMinimumValue: (index: number) => number
  getParameterMaximumValue: (index: number) => number
  getParameterDefaultValue: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
  addParameterValueById: (id: string, value: number) => void
}

function indexOf(core: PerformanceCore, id: string): number | undefined {
  const index = core.getParameterIndex(id)
  return index >= 0 && index < core.getParameterCount() ? index : undefined
}

/**
 * Turns the values of a frame into what one direction can show: a channel that it lacks goes to its
 * fallbacks. While she speaks, the mouth channels are left out.
 */
export function resolveChannels(core: PerformanceCore, values: Readonly<ChannelValues>, speaking: boolean): ChannelValues {
  const resolved: ChannelValues = {}
  const has = (channel: Channel): boolean => CHANNEL_PARAMETERS[channel].some(id => indexOf(core, id) !== undefined)
  for (const [channel, value] of Object.entries(values) as Array<[Channel, number]>) {
    if (speaking && SPEECH_CHANNELS.has(channel))
      continue
    if (has(channel)) {
      resolved[channel] = (resolved[channel] ?? 0) + value
      continue
    }
    for (const { to, scale } of FALLBACKS[channel] ?? []) {
      if (has(to) && !(speaking && SPEECH_CHANNELS.has(to)))
        resolved[to] = (resolved[to] ?? 0) + value * scale
    }
  }
  return resolved
}

/**
 * Lays a frame over a model, on top of what its motion and expression wrote already. With `eyesHeld`, an
 * eye that a motion closed more than its default is opened first.
 *
 * The scene writes a frame in two `pass`es: `early`, before the physics, so that the hair and the skirt
 * follow, and `late`, after it, for `LATE_CHANNELS`. Without a pass it writes all of them.
 */
export function writePerformance(core: PerformanceCore, values: Readonly<ChannelValues>, speaking: boolean, eyesHeld = false, pass?: 'early' | 'late'): void {
  if (eyesHeld && pass !== 'late') {
    for (const id of [...CHANNEL_PARAMETERS.eyeOpenL, ...CHANNEL_PARAMETERS.eyeOpenR]) {
      const index = indexOf(core, id)
      if (index !== undefined && core.getParameterValueById(id) < core.getParameterDefaultValue(index))
        core.setParameterValueById(id, core.getParameterDefaultValue(index))
    }
  }
  for (const [channel, value] of Object.entries(resolveChannels(core, values, speaking)) as Array<[Channel, number]>) {
    const norm = clamp(value)
    if (Math.abs(norm) < MIN_OFFSET || (pass !== undefined && LATE_CHANNELS.has(channel) !== (pass === 'late')))
      continue
    for (const id of CHANNEL_PARAMETERS[channel]) {
      const index = indexOf(core, id)
      if (index === undefined)
        continue
      const low = core.getParameterMinimumValue(index)
      const high = core.getParameterMaximumValue(index)
      if (SCALED_CHANNELS.has(channel)) {
        core.setParameterValueById(id, clamp(core.getParameterValueById(id) * (1 + norm), low, high))
      }
      else {
        const rest = core.getParameterDefaultValue(index)
        core.addParameterValueById(id, norm >= 0 ? norm * (high - rest) : norm * (rest - low))
      }
    }
  }
}
