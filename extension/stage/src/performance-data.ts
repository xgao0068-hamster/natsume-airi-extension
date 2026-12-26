/**
 * The channel data of every face and action. The performer (`performer.ts`) lays it over the model.
 * The art files of the model are not changed.
 *
 * A channel is one thing that she can move, with one or two Live2D parameters behind it. Its value is
 * normalized: 0 is the default of the parameter, 1 is its maximum, and -1 its minimum. The eye openings
 * are the one exception: there the value scales what the motions wrote already, so a blink of the idle
 * motion stays. -1 is a closed eye, 0 is no change, and a value above 0 opens the eye wider.
 *
 * The motion is mostly in the head, body, and arm channels. An action also has `body` tracks: a bend of
 * the upper body at the belt, a move of the upper body down or aside, a slide, a small tilt, and a hop (see
 * `figure-motion.ts`). None of them changes the length or the width of a part of her: her bones do not give.
 *
 * The tracks give the shape in time. The performer makes the body and the arms follow the head a little
 * later, and lets each of them swing past its place once and settle.
 *
 * The signs (which way a head turns, which mouth value puckers) are read from the parameter names and
 * from the expression files of the art. The black-box test judges the look, and a wrong sign is changed here.
 */

import type { ActionName, FaceName, SymbolName } from '../../shared/performances'
import type { BodyKey } from './figure-motion'

import { ACTION_MS, GESTURES } from '../../shared/performances'
import { LOPSIDED, SMILE_CAPS, SMILE_TIERS } from '../../shared/smile'

export const CHANNEL_PARAMETERS = Object.freeze({
  eyeOpenL: ['ParamEyeLOpen'],
  eyeOpenR: ['ParamEyeROpen'],
  eyeSmile: ['ParamEyeLSmile', 'ParamEyeRSmile'],
  eyeForm: ['ParamEyeLForm', 'ParamEyeRForm'],
  eyeSquint: ['ParamEyeLSquint', 'ParamEyeRSquint'],
  gazeX: ['ParamEyeBallX'],
  gazeY: ['ParamEyeBallY'],
  ballForm: ['ParamEyeBallForm'],
  browY: ['ParamBrowLY', 'ParamBrowRY'],
  browYL: ['ParamBrowLY'],
  browYR: ['ParamBrowRY'],
  browAngle: ['ParamBrowLAngle', 'ParamBrowRAngle'],
  browAngleL: ['ParamBrowLAngle'],
  browAngleR: ['ParamBrowRAngle'],
  browForm: ['ParamBrowLForm', 'ParamBrowRForm'],
  mouthForm: ['ParamMouthForm'],
  mouthOpen: ['ParamMouthOpenY'],
  mouthO: ['ParamO'],
  mouthX: ['ParamMouthX'],
  pucker: ['ParamMouthPuckerWiden'],
  shrug: ['ParamMouthShrug'],
  press: ['ParamMouthPressLipOpen'],
  funnel: ['ParamMouthFunnel'],
  cornerL: ['ParamMouthCornerL'],
  cornerR: ['ParamMouthCornerR'],
  jaw: ['ParamJawOpen'],
  puff: ['ParamCheekPuff'],
  cheek: ['ParamCheek'],
  headX: ['ParamAngleX'],
  headY: ['ParamAngleY'],
  headZ: ['ParamAngleZ'],
  bodyX: ['ParamBodyAngleX'],
  bodyY: ['ParamBodyAngleY'],
  bodyZ: ['ParamBodyAngleZ'],
  lean: ['ParamBodyLean'],
  armL: ['ParamArmLSwing'],
  armR: ['ParamArmRSwing'],
  bust: ['ParamBustY'],
} as const satisfies Record<string, readonly string[]>)

export type Channel = keyof typeof CHANNEL_PARAMETERS
export type ChannelValues = Partial<Record<Channel, number>>

/** The channels that scale what is on the parameter already. */
export const SCALED_CHANNELS: ReadonlySet<Channel> = new Set<Channel>(['eyeOpenL', 'eyeOpenR'])

/** The channels of the head, the body, and the arms: they make a motion, and reduced motion makes them small. */
export const MOTION_CHANNELS: ReadonlySet<Channel> = new Set<Channel>([
  'headX',
  'headY',
  'headZ',
  'bodyX',
  'bodyY',
  'bodyZ',
  'lean',
  'armL',
  'armR',
  'bust',
  'gazeX',
  'gazeY',
])

/**
 * The channels that the physics of the models writes too: the arm swing and the shape of the iris are
 * outputs of the physics with their full weight, so what is written before the physics is lost. These are
 * written after it.
 */
export const LATE_CHANNELS: ReadonlySet<Channel> = new Set<Channel>(['armL', 'armR', 'ballForm'])

/**
 * The order in which the parts of her arrive: the head first, then the chest, then the hips (the offsets of
 * the whole character), and the arms last. The hair and the skirt come after them by their own physics.
 * `lagMs` is how much later the tracks of a part start, and `omega` how stiff its spring is (see `spring.ts`).
 */
export const MOTION_GROUPS = Object.freeze({
  head: { lagMs: 0, omega: 26 },
  body: { lagMs: 55, omega: 20 },
  hips: { lagMs: 90, omega: 19 },
  arm: { lagMs: 145, omega: 16 },
})
export type MotionGroup = keyof typeof MOTION_GROUPS

/** The part that each moving channel belongs to. A channel that is not here has no spring: eyes and mouth are quick. */
export const CHANNEL_GROUPS: Readonly<Partial<Record<Channel, MotionGroup>>> = Object.freeze({
  headX: 'head',
  headY: 'head',
  headZ: 'head',
  bodyX: 'body',
  bodyY: 'body',
  bodyZ: 'body',
  lean: 'body',
  bust: 'body',
  armL: 'arm',
  armR: 'arm',
})

/** While she speaks, the mouth belongs to the speech. A face and an action leave these channels alone. */
export const SPEECH_CHANNELS: ReadonlySet<Channel> = new Set<Channel>(['mouthOpen', 'mouthO', 'funnel', 'jaw', 'puff'])

/**
 * What a direction that does not have the parameter of a channel does instead. The targets are channels
 * that the side and back directions have: eyes, brows, mouth shape and opening, head, and body.
 */
export const FALLBACKS: Readonly<Partial<Record<Channel, ReadonlyArray<{ to: Channel, scale: number }>>>> = Object.freeze({
  eyeSmile: [{ to: 'eyeOpenL', scale: -0.35 }, { to: 'eyeOpenR', scale: -0.35 }],
  eyeSquint: [{ to: 'eyeOpenL', scale: -0.4 }, { to: 'eyeOpenR', scale: -0.4 }],
  eyeForm: [{ to: 'browY', scale: 0.5 }],
  browAngle: [{ to: 'browY', scale: 0.5 }],
  browAngleL: [{ to: 'browYL', scale: 0.5 }],
  browAngleR: [{ to: 'browYR', scale: 0.5 }],
  browForm: [{ to: 'browY', scale: 0.3 }],
  mouthO: [{ to: 'mouthOpen', scale: 1 }],
  funnel: [{ to: 'mouthOpen', scale: 0.6 }],
  jaw: [{ to: 'mouthOpen', scale: 0.7 }],
  pucker: [{ to: 'mouthForm', scale: 0.5 }],
  shrug: [{ to: 'mouthForm', scale: -0.5 }],
  press: [{ to: 'mouthForm', scale: 0.3 }],
  mouthX: [{ to: 'headZ', scale: 0.2 }],
  cornerL: [{ to: 'mouthForm', scale: 0.5 }],
  cornerR: [{ to: 'mouthForm', scale: 0.5 }],
  puff: [{ to: 'mouthForm', scale: -0.5 }],
  cheek: [{ to: 'headY', scale: -0.12 }],
  armL: [{ to: 'bodyZ', scale: 0.2 }],
  armR: [{ to: 'bodyZ', scale: -0.2 }],
  bust: [{ to: 'bodyY', scale: 0.3 }],
})

/** A part of a face that keeps moving while the face is on: `amp * sin(2π (t / periodMs + phase))`. */
export interface Wobble {
  channel: Channel
  amp: number
  periodMs: number
  phase: number
}

export interface FaceDefinition {
  /** The name that the card and the preview use. */
  label: string
  /** The values of the face. Each face moves the head or the body too, so it shows from behind. */
  channels: ChannelValues
  wobble?: readonly Wobble[]
}

/** `eyes` writes the same opening to both eyes. */
function eyes(value: number): ChannelValues {
  return { eyeOpenL: value, eyeOpenR: value }
}

/** The caps of the three smiles (`shared/smile.ts`). Every smile below is made from them. */
const { daily: DAILY, happy: HAPPY, delighted: DELIGHTED } = SMILE_CAPS
/**
 * The mouth of a smile at the most of its tier, not quite even. A direction without the corners adds half of the left one to
 * the shape, so there too it comes to the cap and no higher.
 */
function smiling(cap: number): ChannelValues {
  return { mouthForm: cap - LOPSIDED / 2, cornerL: LOPSIDED }
}

export const FACES: Readonly<Record<FaceName, FaceDefinition>> = Object.freeze({
  smile: { label: '笑', channels: { ...eyes(-DAILY.eyeShut), ...smiling(DAILY.mouthForm), eyeSmile: DAILY.eyeSmile, browY: 0.15, browAngle: 0.1, cheek: DAILY.cheek, headZ: DAILY.headZ } },
  sad: { label: '难过', channels: { ...eyes(-0.15), mouthForm: -0.8, browY: -0.5, eyeForm: -0.8, browAngle: 0.9, browForm: 0.4, headY: -0.35 } },
  angry: { label: '生气', channels: { ...eyes(-0.1), mouthForm: -0.5, browY: -0.8, eyeForm: 0.6, browAngle: -0.8, eyeSquint: 0.1, headY: -0.15, lean: 0.2 } },
  surprised: { label: '惊讶', channels: { ...eyes(0.1), ballForm: -0.35, mouthOpen: 0.45, mouthO: 0.4, browY: 0.8, browAngle: 0.3, headY: 0.2, lean: -0.2 } },
  shy: { label: '害羞', channels: { cheek: 1, mouthForm: 0.4, gazeY: -0.4, eyeSquint: 0.35, browAngle: 0.5, headY: -0.25, headZ: -0.2, bodyX: -0.15 } },
  sleepy: { label: '困', channels: { ...eyes(-0.7), browY: -0.3, eyeSquint: 0.2, browAngle: 0.3, headY: -0.3, headZ: 0.2 } },
  smug: {
    label: '得意',
    channels: { ...eyes(-0.3), eyeSmile: 0.3, browY: 0.4, browAngleL: -0.3, browAngleR: 0.3, browYL: 0.2, mouthForm: HAPPY.mouthForm * 0.7, cornerL: HAPPY.mouthForm * 0.6, headY: 0.3, headZ: HAPPY.headZ, bodyY: 0.2 },
  },
  speechless: {
    label: '无语',
    channels: { ...eyes(-0.45), gazeX: 0.7, gazeY: 0.2, browY: -0.15, mouthForm: -0.15, press: -0.8, headY: -0.1, headZ: -0.1 },
  },
  disgust: {
    label: '嫌弃',
    channels: { ...eyes(-0.35), eyeSquint: 0.6, eyeForm: 0.8, browYL: -0.7, browYR: -0.2, browAngle: -0.5, mouthForm: -0.9, shrug: 0.8, mouthX: 0.5, headX: -0.35, lean: -0.35 },
  },
  aggrieved: {
    label: '委屈',
    channels: { eyeForm: -1, ballForm: 0.8, browY: 0.1, browAngle: 1, browForm: 0.6, mouthForm: -0.6, pucker: -0.5, press: -0.5, cheek: 0.4, gazeY: 0.5, headY: -0.3 },
  },
  worried: {
    label: '担心',
    channels: { ...eyes(0.1), eyeForm: -0.5, browY: 0.4, browAngle: 0.8, mouthForm: -0.35, mouthOpen: 0.2, headZ: 0.25, lean: 0.2 },
  },
  puzzled: {
    label: '疑惑',
    channels: { eyeOpenR: -0.3, browYL: 0.8, browYR: -0.3, browAngleR: -0.3, mouthForm: -0.1, mouthX: -0.6, headZ: 0.45 },
  },
  serious: {
    label: '认真',
    channels: { ...eyes(-0.05), eyeForm: 0.4, browY: -0.35, browAngle: -0.35, mouthForm: -0.05, press: -0.6, lean: 0.35, headY: -0.05 },
  },
  thinking: {
    label: '思考',
    channels: { gazeX: -0.6, gazeY: 0.8, browYL: 0.4, browYR: -0.2, mouthForm: -0.15, mouthX: 0.6, press: -0.3, headZ: -0.3, headY: 0.2 },
  },
  expectant: {
    label: '期待',
    channels: { ...eyes(0.2), ballForm: 0.7, browY: 0.6, ...smiling(HAPPY.mouthForm), cheek: HAPPY.cheek, lean: 0.45, headY: 0.15 },
  },
  startled: {
    label: '惊吓',
    channels: { ...eyes(0.35), ballForm: -0.6, browY: 1, browAngle: 0.4, mouthOpen: 0.65, mouthForm: -0.4, mouthO: 0.3, lean: -0.5, headY: 0.2, armL: 0.4, armR: 0.4 },
  },
  awkward: {
    label: '尴尬',
    channels: { ...eyes(-0.1), gazeX: -0.6, gazeY: -0.2, browY: 0.2, browAngle: 0.5, mouthForm: 0.3, cornerR: -0.6, mouthX: 0.5, cheek: 0.6, headX: 0.25, headZ: -0.15 },
  },
  relieved: {
    label: '松一口气',
    // Her eyes nearly open and her mouth shut: half-shut and parted read as sleepy and cross.
    channels: { ...eyes(-DAILY.eyeShut * 1.5), eyeSmile: DAILY.eyeSmile * 0.6, browY: 0.2, browAngle: 0.1, mouthForm: DAILY.mouthForm * 0.8, headY: -0.2, headZ: -DAILY.headZ * 1.5, bodyY: -0.25, lean: -0.15 },
  },
  puffed: {
    label: '鼓腮生气',
    channels: { puff: 0.7, ...eyes(-0.1), eyeForm: 0.8, browY: -0.6, browAngle: -0.9, mouthForm: -0.4, press: -1, headX: 0.35, gazeX: -0.5, cheek: 0.4 },
  },
  pout: {
    label: '撅嘴',
    channels: { pucker: -1, mouthForm: -0.3, funnel: 0.2, browY: -0.2, browAngle: 0.3, gazeX: 0.6, gazeY: -0.3, ...eyes(-0.2), headX: -0.25, headY: -0.1, cheek: 0.25 },
  },
  mischief: {
    label: '坏笑',
    channels: { eyeSmile: 0.3, eyeSquint: 0.25, eyeForm: 0.6, browAngle: -0.55, browYL: 0.3, browYR: -0.4, mouthForm: HAPPY.mouthForm * 0.6, cornerL: HAPPY.mouthForm * 0.6, cornerR: HAPPY.mouthForm * 0.15, mouthOpen: HAPPY.mouthOpen, headY: -0.25, headZ: -HAPPY.headZ },
  },
  wink: {
    label: '单眼眨',
    channels: { eyeOpenR: -1, eyeOpenL: 0.05, browYL: 0.4, browYR: -0.4, ...smiling(HAPPY.mouthForm), cheek: HAPPY.cheek, headZ: HAPPY.headZ, bodyZ: 0.2 },
  },
  bliss: {
    label: '眯眼享受',
    channels: { ...eyes(-HAPPY.eyeShut), eyeSmile: HAPPY.eyeSmile, browY: 0.15, browAngle: 0.2, ...smiling(HAPPY.mouthForm), cheek: HAPPY.cheek, headY: 0.1, headZ: HAPPY.headZ },
  },
  blank: {
    label: '发呆',
    channels: { ...eyes(-0.2), gazeY: -0.15, ballForm: -0.4, mouthOpen: 0.2, headZ: 0.15, headY: -0.1 },
  },
  yawn: {
    label: '打哈欠',
    channels: { ...eyes(-0.9), eyeSquint: 0.5, browY: 0.4, browAngle: 0.3, mouthOpen: 0.8, jaw: 0.6, mouthO: 0.8, headY: 0.3, lean: -0.2 },
  },
  dizzy: {
    label: '晕',
    channels: { ...eyes(-0.45), ballForm: -0.75, mouthForm: -0.3, mouthOpen: 0.35, browY: 0.2, browAngle: 0.6, headY: -0.15 },
    wobble: [
      { channel: 'gazeX', amp: 0.9, periodMs: 700, phase: 0 },
      { channel: 'gazeY', amp: 0.9, periodMs: 700, phase: 0.25 },
      { channel: 'headZ', amp: 0.25, periodMs: 1400, phase: 0 },
    ],
  },
  squeeze: {
    label: '紧闭眼',
    channels: { ...eyes(-1), eyeSquint: 1, browY: -0.4, browAngle: 0.7, mouthForm: -0.4, mouthOpen: 0.35, headY: -0.25, bodyY: -0.2 },
  },
  brace: {
    label: '咬牙忍着',
    channels: { ...eyes(-0.8), eyeSquint: 0.8, eyeForm: 0.8, browY: -0.7, browAngle: -0.7, mouthForm: -0.8, mouthOpen: 0.2, press: 0.5, headY: -0.3, lean: 0.3 },
  },
  // The faces with drawn features (`drawn-face.ts`). Their channels make the old face that is nearest, which
  // is what shows where the drawn ones cannot.
  catSmile: {
    label: '猫猫笑',
    // Open eyes, a little round with the outer corners up, the lower lid pushed up by the smile.
    channels: { eyeSmile: DELIGHTED.eyeSmile * 0.6, eyeForm: 0.35, browY: 0.45, browAngle: 0.15, ...smiling(DELIGHTED.mouthForm), cheek: DELIGHTED.cheek / 2, headY: 0.15, headZ: -DELIGHTED.headZ, bodyZ: -0.2 },
  },
  catSmug: {
    label: '猫猫得意',
    channels: { ...eyes(-DELIGHTED.eyeShut * 0.8), eyeSmile: 0.2, browYL: 0.7, browYR: -0.35, mouthForm: DELIGHTED.mouthForm * 0.9, headY: 0.3, headZ: DELIGHTED.headZ, lean: -0.2 },
  },
  catPlead: {
    label: '猫猫求你',
    channels: { ballForm: 0.8, browY: 0.5, browAngle: 1, mouthForm: 0.5, gazeY: 0.65, headY: -0.4, headZ: 0.15, lean: 0.2 },
  },
  catGiggle: {
    label: '猫猫偷笑',
    channels: { ...eyes(-0.2), eyeSmile: DELIGHTED.eyeSmile * 0.7, gazeX: 0.85, browY: 0.2, ...smiling(DELIGHTED.mouthForm), mouthOpen: DELIGHTED.mouthOpen, cheek: DELIGHTED.cheek * 0.8, headY: -0.2, headZ: -DELIGHTED.headZ },
  },
  tongueOut: {
    label: '吐舌头',
    channels: { eyeOpenR: -1, browYL: 0.4, browYR: -0.4, mouthForm: DELIGHTED.mouthForm * 0.8, mouthOpen: DELIGHTED.mouthOpen, cheek: DELIGHTED.cheek * 0.6, headY: -0.15, headZ: -DELIGHTED.headZ, bodyZ: -0.2 },
  },
  starEyes: {
    label: '星星眼',
    channels: { ...eyes(0.1), ballForm: 0.7, browY: 0.8, ...smiling(DELIGHTED.mouthForm), cheek: DELIGHTED.cheek * 0.6, headY: 0.25, headZ: DELIGHTED.headZ, bodyZ: -0.15, lean: 0.2 },
  },
  heartEyes: {
    label: '爱心眼',
    channels: { cheek: DELIGHTED.cheek, browY: 0.35, browAngle: 0.4, ...smiling(DELIGHTED.mouthForm), headY: 0.1, headZ: -DELIGHTED.headZ, lean: 0.3 },
  },
  scrunch: {
    label: '用力闭眼',
    channels: { ...eyes(-1), eyeSquint: 1, browY: -0.3, browAngle: 0.6, mouthForm: -0.3, mouthOpen: 0.6, headY: -0.1, headZ: 0.45, bodyY: -0.2, lean: -0.25 },
  },
  beanStare: {
    label: '豆豆眼',
    channels: { ballForm: -0.4, browY: 0.15, mouthOpen: 0.15, headY: 0.1, headZ: -0.3 },
  },
  teary: {
    label: '泪汪汪',
    channels: { eyeForm: -0.7, browY: -0.2, browAngle: 1, browForm: 0.4, mouthForm: -0.7, mouthOpen: 0.2, cheek: 0.25, headY: -0.15, headZ: -0.35 },
  },
  drool: {
    label: '流口水',
    channels: { ...eyes(-0.1), eyeSmile: 0.2, browY: 0.5, mouthForm: 0.6, mouthOpen: 0.35, gazeY: 0.3, cheek: 0.3, headY: 0.2, headZ: 0.35, lean: 0.35 },
  },
  flustered: {
    label: '慌张',
    channels: { ...eyes(0.15), browY: 0.45, browAngle: 0.9, mouthForm: -0.3, mouthOpen: 0.35, headX: -0.25, headZ: -0.2, lean: -0.25 },
  },
  snooze: {
    label: '鼻涕泡',
    channels: { ...eyes(-1), browY: -0.1, browAngle: 0.3, mouthForm: 0.1, mouthOpen: 0.12, headY: -0.4, headZ: 0.45 },
  },
})

/** A track of one channel: points `[t, value]`, with `t` from 0 to 1. It starts and ends at 0. */
export type Track = ReadonlyArray<readonly [number, number]>

/** The tracks of the motion of the whole character. See `figure-motion.ts` for the units. */
export type BodyTracks = Partial<Record<BodyKey, Track>>

export interface ActionTracks {
  tracks: Partial<Record<Channel, Track>>
  body?: BodyTracks
}

/** Something that comes at a moment of an action and is no channel: a comic mark, or a word in the bubble. */
export interface ActionCue {
  mark?: SymbolName
  say?: string
  /** A sneeze comes out now: short lines go from her mouth. */
  burst?: boolean
  /** Impulse in radians as the fingers brush past the ear. */
  hairKick?: number
  /** The skirt is blown out and falls back, from 0 to 1. */
  swell?: number
}

export interface ActionDefinition extends ActionTracks {
  /** When each cue comes, as `[t, cue]` in the order of `t`. */
  cues?: ReadonlyArray<readonly [number, ActionCue]>
  /** It acts with its own faces and moves fast: it plays in full also by herself, and ends when she is picked up. */
  lively?: boolean
  label: string
  durationMs: number
  /** It may be played with left and right changed. */
  mirror?: boolean
  /** The chest and the knees start with the head, not after it, so she moves at once after a click. */
  bodyFirst?: boolean
  /** A quick action has stiffer springs, or they would swallow it. */
  stiffness?: number
  /** The turn of the body during the action, as steps `[t, degrees]`. 0 is the front. */
  yaw?: ReadonlyArray<readonly [number, number]>
  /** What the action does instead in a pose that has the front only, where she cannot turn. */
  front?: ActionTracks
  /** The face that she makes with it where no face was asked for. It is not part of `tracks`. */
  ownFace?: Partial<Record<Channel, Track>>
}

/** How far past its place a held part goes before it settles, and how long that takes. */
const OVERSHOOT = 1.1
const SETTLE = 0.1

/** Goes a little past `value`, settles on it, stays until `to`, and comes back. */
function hold(value: number, from = 0.25, to = 0.75): Track {
  const past = Math.max(-1, Math.min(1, value * OVERSHOOT))
  return [[0, 0], [from, past], [Math.min(from + SETTLE, to), value], [to, value], [1, 0]]
}

/** One peak at `at`. */
function peak(value: number, at = 0.5): Track {
  return [[0, 0], [at, value], [1, 0]]
}

/** Passes through the values at even times. */
function through(...values: number[]): Track {
  const step = 1 / (values.length + 1)
  return [[0, 0], ...values.map((value, index) => [(index + 1) * step, value] as const), [1, 0]]
}

/** Passes through the points, from 0 and back to 0. For a wind-up, an overshoot, and a bounce. */
function keys(...points: Array<readonly [number, number]>): Track {
  return [[0, 0], ...points, [1, 0]]
}

function both(channel: 'eyeOpen', track: Track): Partial<Record<Channel, Track>> {
  return { [`${channel}L`]: track, [`${channel}R`]: track }
}

type ActionExtra = Partial<Pick<ActionDefinition, 'yaw' | 'front' | 'mirror' | 'stiffness' | 'cues' | 'lively' | 'bodyFirst' | 'ownFace'>>

function action(
  name: ActionName,
  label: string,
  tracks: ActionDefinition['tracks'],
  body?: BodyTracks,
  extra: ActionExtra = {},
): ActionDefinition {
  return { label, durationMs: ACTION_MS[name], tracks, ...(body ? { body } : {}), ...extra }
}

/** A turn to one side: `side` is -1 for the left and 1 for the right. */
function turn(name: 'turnLeft' | 'turnRight', label: string, side: -1 | 1): ActionDefinition {
  return action(
    name,
    label,
    { headX: hold(0.5 * side, 0.1, 0.8), gazeX: hold(0.6 * side, 0.06, 0.8), bodyX: hold(0.3 * side, 0.15, 0.8) },
    {
      x: keys([0.06, -2 * side], [0.16, 5 * side], [0.8, 5 * side], [0.91, -1 * side]),
      bend: keys([0.06, -2 * side], [0.18, 5 * side], [0.8, 4 * side], [0.91, -1 * side]),
      // A bob around the change of direction, down and up.
      dip: keys([0.12, 0.024], [0.22, -0.004], [0.74, 0], [0.82, 0.024], [0.9, -0.004]),
    },
    {
      yaw: [[0.12, 45 * side], [0.82, 0]],
      front: {
        tracks: { headX: hold(side, 0.2, 0.75), bodyX: hold(side, 0.2, 0.75), headZ: hold(0.25 * side, 0.2, 0.75), gazeX: hold(0.9 * side, 0.15, 0.75) },
        body: { x: keys([0.06, -2 * side], [0.2, 10 * side], [0.75, 10 * side], [0.9, -1 * side]), bend: keys([0.06, -2 * side], [0.22, 6 * side], [0.75, 5.5 * side], [0.9, -1.2 * side]) },
      },
    },
  )
}

/** A track with its points at times in milliseconds of `name`. It starts and ends at 0. */
function timed(name: ActionName, ...points: Array<readonly [number, number]>): Track {
  return keys(...points.map(([ms, value]) => [ms / ACTION_MS[name], value] as const))
}

/** How long a face of an action takes to come in, and the last one to go. */
const ACT_IN_MS = 110
const ACT_OUT_MS = 260
/** The same for a smile, where there is the time: it does not pop up. */
const SMILE_IN_MS = 300
const SMILE_OUT_MS = 420

/** A face of an action: one of the table, or channels of its own. */
type Look = FaceName | ChannelValues

/**
 * The faces of an action as tracks: each one comes at its `t` and stays until the next one. The head and the
 * body of a face of the table are left out, because the action moves them itself. A smile comes in and goes
 * out more slowly than another face.
 */
function acting(name: ActionName, ...phases: Array<readonly [number, Look]>): Partial<Record<Channel, Track>> {
  const looks = phases.map(([at, look]) => [at, typeof look === 'string' ? FACES[look].channels : look] as const)
  const channels = new Set(looks.flatMap(([, look]) => Object.keys(look) as Channel[]).filter(channel => !CHANNEL_GROUPS[channel]))
  const share = (ms: number): number => ms / ACTION_MS[name]
  // A look of its own is a smile when it has smiling lids or the lifted corner of `smiling()`.
  const smiles = phases.map(([, look]) => typeof look === 'string' ? SMILE_TIERS[look] !== undefined : (look.eyeSmile ?? 0) > 0 || (look.cornerL ?? 0) > 0)
  // The last one goes slowly only where it has the time to come in slowly first.
  const [lastAt] = looks.at(-1)!
  const slowOut = smiles.at(-1) && 1 - share(SMILE_OUT_MS) - lastAt >= share(SMILE_IN_MS)
  const outAt = Math.max(lastAt + share(ACT_IN_MS), 1 - share(slowOut ? SMILE_OUT_MS : ACT_OUT_MS))
  /** How long each look takes to come in: never past the start of the next one. */
  const intos = looks.map(([at], index) => Math.max(share(ACT_IN_MS), Math.min(share(smiles[index] ? SMILE_IN_MS : ACT_IN_MS), (looks[index + 1]?.[0] ?? outAt) - at)))
  const tracks: Partial<Record<Channel, Track>> = {}
  for (const channel of channels) {
    const points: Array<readonly [number, number]> = [[0, 0]]
    let before = 0
    for (const [index, [at, look]] of looks.entries()) {
      const value = look[channel] ?? 0
      points.push([at, before], [at + intos[index]!, value])
      before = value
    }
    points.push([outAt, before], [1, 0])
    tracks[channel] = points
  }
  return tracks
}

/** Eyes that shine: wide, the irises large so that the light in them shows. Her mouth is shut: parted a little, it loses the smile. */
const STARRY: ChannelValues = { eyeOpenL: 0.45, eyeOpenR: 0.45, ballForm: 1, browY: 0.8, ...smiling(DELIGHTED.mouthForm), cheek: DELIGHTED.cheek }
/** Heavy lids that are not closed. */
const DROWSY: ChannelValues = { eyeOpenL: -0.55, eyeOpenR: -0.55, browY: -0.3, mouthForm: -0.1 }

type ActName = 'hop' | 'hopTwice' | 'spin' | 'stepDance' | 'fidget' | 'huffStomp' | 'sneeze' | 'hiccup' | 'popUp' | 'halfHide' | 'nodOff' | 'starryEyes' | 'puffChest' | 'squirm' | 'jumpBack'

/**
 * The cute ones (PRO-1247). Each winds up, goes past, bounces back, and often holds for a moment. Then comes
 * half a beat in which she acts as if nothing had happened.
 */
const ACTS: Readonly<Record<ActName, ActionDefinition>> = {
  hop: action('hop', '原地小跳', {
    ...acting('hop', [0, 'expectant'], [0.24, 'bliss'], [0.56, 'smile'], [0.74, 'awkward']),
    headY: keys([0.1, -0.5], [0.3, 0.55], [0.46, -0.45], [0.58, 0.15]),
    headZ: keys([0.3, 0.35], [0.5, -0.1], [0.72, 0], [0.82, -0.25], [0.92, -0.25]),
    armL: keys([0.1, -0.3], [0.3, 0.9], [0.46, -0.5], [0.6, 0.2]),
    armR: keys([0.1, -0.3], [0.3, 0.9], [0.46, -0.5], [0.6, 0.2]),
  }, {
    lift: keys([0.18, 0], [0.31, 0.11], [0.44, 0], [0.5, 0.02], [0.56, 0]),
    dip: keys([0.14, 0.058], [0.22, -0.013], [0.31, -0.005], [0.46, 0.055], [0.56, -0.009], [0.66, 0.007]),
  }, { stiffness: 2.2, lively: true, cues: [[0.24, { mark: 'sparkle' }]] }),
  hopTwice: action('hopTwice', '开心连跳两下', {
    ...acting('hopTwice', [0, 'smile'], [0.2, 'bliss'], [0.68, STARRY], [0.8, 'awkward']),
    headY: keys([0.08, -0.45], [0.22, 0.5], [0.34, -0.4], [0.48, 0.65], [0.63, -0.5], [0.72, 0.15]),
    headZ: keys([0.22, -0.4], [0.48, 0.45], [0.68, -0.15], [0.82, 0.2], [0.92, 0.2]),
    armL: keys([0.22, 0.9], [0.34, -0.4], [0.48, 1], [0.63, -0.5], [0.72, 0.2]),
    armR: keys([0.22, 0.9], [0.34, -0.4], [0.48, 1], [0.63, -0.5], [0.72, 0.2]),
  }, {
    lift: keys([0.13, 0], [0.22, 0.08], [0.31, 0], [0.38, 0], [0.48, 0.12], [0.59, 0], [0.65, 0.02], [0.7, 0]),
    dip: keys([0.09, 0.052], [0.16, -0.011], [0.33, 0.055], [0.41, -0.013], [0.48, -0.006], [0.62, 0.062], [0.71, -0.01], [0.8, 0.008]),
    bend: keys([0.22, -3], [0.48, 3.5], [0.66, -1.5]),
  }, { stiffness: 2.2, lively: true, cues: [[0.2, { mark: 'note' }]] }),
  spin: action('spin', '转一圈', {
    ...acting('spin', [0, 'expectant'], [0.3, 'bliss'], [0.7, 'startled'], [0.82, 'serious']),
    headZ: keys([0.08, 0.45], [0.2, -0.55], [0.5, -0.4], [0.68, -0.5], [0.77, 0.55], [0.86, -0.15]),
    bodyZ: keys([0.08, 0.3], [0.22, -0.45], [0.6, -0.3], [0.76, 0.5], [0.87, -0.15]),
    armL: keys([0.08, -0.4], [0.24, 0.9], [0.68, 0.9], [0.8, -0.3]),
    armR: keys([0.08, -0.4], [0.24, 0.9], [0.68, 0.9], [0.8, -0.3]),
  }, {
    bend: keys([0.08, 4], [0.22, -3], [0.66, -3], [0.76, 6], [0.86, -2.5], [0.93, 1]),
    lift: keys([0.14, 0], [0.28, 0.05], [0.5, 0.02], [0.64, 0.045], [0.72, 0]),
    dip: keys([0.1, 0.036], [0.26, -0.01], [0.66, -0.006], [0.75, 0.036], [0.85, -0.005]),
  }, {
    stiffness: 1.8,
    lively: true,
    cues: [[0.3, { mark: 'note' }], [0.71, { mark: 'sweat' }]],
    yaw: [[0.15, 45], [0.23, 90], [0.33, 180], [0.46, -90], [0.56, -45], [0.66, 0]],
    front: {
      tracks: {
        ...acting('spin', [0, 'expectant'], [0.3, 'bliss'], [0.7, 'startled'], [0.82, 'serious']),
        headZ: keys([0.2, -0.8], [0.4, 0.8], [0.6, -0.6], [0.76, 0.4]),
        bodyZ: keys([0.22, -0.5], [0.42, 0.5], [0.62, -0.4], [0.78, 0.25]),
      },
      body: { bend: keys([0.2, -6], [0.4, 6], [0.6, -5], [0.76, 3]) },
    },
  }),
  stepDance: action('stepDance', '左右小碎步', {
    ...acting('stepDance', [0, 'smile'], [0.24, 'bliss'], [0.62, 'wink'], [0.82, 'serious']),
    headZ: keys([0.23, 0.1], [0.35, -0.1], [0.47, 0.1], [0.59, -0.1], [0.71, 0.12], [0.83, 0]),
    bodyX: keys([0.19, -0.48], [0.31, 0.48], [0.43, -0.48], [0.55, 0.48], [0.67, -0.55], [0.79, 0.1]),
    armL: keys([0.19, 0.7], [0.31, -0.5], [0.43, 0.7], [0.55, -0.5], [0.67, 0.9]),
    armR: keys([0.19, -0.5], [0.31, 0.7], [0.43, -0.5], [0.55, 0.7], [0.67, -0.3]),
  }, {
    sway: keys([0.08, 2], [0.19, -15], [0.31, 15], [0.43, -15], [0.55, 15], [0.67, -17], [0.78, 1]),
    dip: keys([0.13, -0.006], [0.19, 0.043], [0.25, -0.006], [0.31, 0.043], [0.37, -0.006], [0.43, 0.043], [0.49, -0.006], [0.55, 0.043], [0.61, -0.007], [0.67, 0.051], [0.77, -0.003]),
  }, { mirror: true, bodyFirst: true, stiffness: 2, lively: true, cues: [[0.2, { mark: 'note' }]] }),
  fidget: action('fidget', '踮脚小跺步', {
    ...acting('fidget', [0, 'worried'], [0.3, 'aggrieved'], [0.62, 'puffed'], [0.78, 'awkward']),
    headY: keys([0.12, 0.45], [0.6, 0.35], [0.7, -0.3], [0.8, 0]),
    headZ: keys([0.2, -0.35], [0.34, 0.35], [0.48, -0.35], [0.6, 0.3], [0.82, -0.2], [0.92, -0.2]),
    armL: through(0.6, -0.6, 0.7, -0.7, 0.6, -0.4, 0.2),
    armR: through(-0.6, 0.6, -0.7, 0.7, -0.6, 0.4, -0.2),
  }, {
    lift: keys([0.1, 0], [0.17, 0.035], [0.22, 0.008], [0.28, 0.035], [0.33, 0.008], [0.39, 0.04], [0.44, 0.008], [0.5, 0.04], [0.55, 0.008], [0.61, 0.045], [0.67, 0]),
    dip: keys([0.08, 0.026], [0.17, -0.011], [0.22, 0.013], [0.28, -0.011], [0.33, 0.013], [0.39, -0.013], [0.44, 0.013], [0.5, -0.013], [0.55, 0.013], [0.61, -0.014], [0.69, 0.036], [0.8, -0.003]),
    x: keys([0.17, -4], [0.28, 4], [0.39, -4], [0.5, 4], [0.61, -3]),
  }, { mirror: true, stiffness: 2.4, lively: true, cues: [[0.14, { mark: 'sweat' }]] }),
  huffStomp: action('huffStomp', '鼓腮跺一下脚', {
    ...acting('huffStomp', [0, 'pout'], [0.18, 'puffed'], [0.64, 'speechless'], [0.8, 'serious']),
    headY: keys([0.24, 0.55], [0.34, 0.6], [0.41, -0.55], [0.5, -0.15], [0.62, -0.2], [0.72, 0]),
    headX: keys([0.44, 0], [0.54, -0.8], [0.66, -0.75], [0.8, 0]),
    headZ: keys([0.24, -0.3], [0.41, 0.25], [0.54, -0.2], [0.7, 0]),
    armL: keys([0.3, 0.8], [0.41, -0.8], [0.52, 0.2]),
    armR: keys([0.3, 0.8], [0.41, -0.8], [0.52, 0.2]),
  }, {
    lift: keys([0.18, 0], [0.31, 0.07], [0.35, 0.065], [0.4, 0]),
    dip: keys([0.14, 0.023], [0.3, -0.013], [0.42, 0.062], [0.51, -0.007], [0.6, 0.01]),
    x: keys([0.4, 0], [0.43, -3], [0.46, 3], [0.49, -2], [0.52, 0]),
  }, { mirror: true, stiffness: 2.4, lively: true, cues: [[0.41, { mark: 'vein' }], [0.54, { mark: 'dust' }]] }),
  sneeze: action('sneeze', '打喷嚏', {
    // The nose itches, she draws breath twice, holds it, and it comes.
    ...acting('sneeze', [0, 'puzzled'], [0.14, 'yawn'], [0.4, 'brace'], [0.52, { ...FACES.squeeze.channels, mouthOpen: 0.95, jaw: 0.7 }], [0.66, 'startled'], [0.8, 'blank']),
    headY: keys([0.16, 0.35], [0.22, 0.2], [0.34, 0.75], [0.42, 0.85], [0.5, 0.9], [0.55, -0.95], [0.63, -0.55], [0.7, 0.45], [0.8, 0]),
    headZ: keys([0.14, 0.25], [0.42, -0.1], [0.55, 0.2], [0.68, -0.3], [0.82, 0.15], [0.92, 0.15]),
    lean: keys([0.34, -0.45], [0.5, -0.6], [0.55, 0.9], [0.65, 0.4], [0.72, -0.3], [0.82, 0]),
    bust: keys([0.34, 0.7], [0.5, 0.9], [0.55, -0.6], [0.68, 0.2]),
    armL: keys([0.42, 0.4], [0.55, -0.7], [0.68, 0.9], [0.8, 0.2]),
    armR: keys([0.42, 0.4], [0.55, -0.7], [0.68, 0.9], [0.8, 0.2]),
  }, {
    dip: keys([0.18, -0.006], [0.24, -0.003], [0.36, -0.014], [0.5, -0.015], [0.55, 0.085], [0.63, 0.052], [0.7, -0.012], [0.8, 0.006]),
    lift: keys([0.62, 0], [0.69, 0.05], [0.76, 0]),
  }, { stiffness: 2.2, lively: true, cues: [[0.54, { say: '哈啾！', burst: true }], [0.66, { mark: 'exclaimDouble' }], [0.8, { mark: 'sweat' }]] }),
  hiccup: action('hiccup', '打嗝', {
    ...acting('hiccup', [0, 'blank'], [0.14, 'surprised'], [0.34, 'puzzled'], [0.64, 'aggrieved'], [0.82, 'serious']),
    headY: keys([0.1, -0.15], [0.15, 0.55], [0.24, -0.1], [0.38, -0.15], [0.43, 0.6], [0.52, -0.1], [0.66, -0.15], [0.71, 0.75], [0.8, -0.2]),
    headZ: keys([0.34, 0.3], [0.56, -0.35], [0.82, 0.2], [0.92, 0.2]),
    bust: keys([0.15, 0.9], [0.24, -0.2], [0.43, 0.9], [0.52, -0.2], [0.71, 1], [0.8, -0.3]),
    armL: keys([0.15, 0.5], [0.24, 0], [0.43, 0.6], [0.52, 0], [0.71, 0.8]),
    armR: keys([0.15, 0.5], [0.24, 0], [0.43, 0.6], [0.52, 0], [0.71, 0.8]),
  }, {
    lift: keys([0.11, 0], [0.15, 0.035], [0.2, 0], [0.39, 0], [0.43, 0.04], [0.48, 0], [0.67, 0], [0.71, 0.055], [0.77, 0]),
    dip: keys([0.11, 0.016], [0.15, -0.015], [0.21, 0.029], [0.27, 0], [0.39, 0.016], [0.43, -0.016], [0.49, 0.033], [0.55, 0], [0.67, 0.019], [0.71, -0.019], [0.78, 0.039], [0.86, -0.003]),
  }, { stiffness: 2.8, lively: true, cues: [[0.14, { say: '嗝' }], [0.42, { say: '嗝' }], [0.7, { say: '嗝！' }]] }),
  popUp: action('popUp', '沉下去再冒出头', {
    ...acting('popUp', [0, 'mischief'], [0.3, 'blank'], [0.44, STARRY], [0.62, 'bliss'], [0.8, 'serious']),
    headY: keys([0.1, 0.3], [0.2, -0.5], [0.4, 0.1], [0.5, 0.45], [0.66, -0.2], [0.76, 0.2]),
    headZ: keys([0.44, 0], [0.52, 0.65], [0.6, 0.6], [0.7, -0.35], [0.82, 0.1]),
    gazeX: keys([0.42, 0], [0.46, -0.9], [0.52, -0.9], [0.56, 0.9], [0.62, 0.9], [0.66, 0]),
    armL: keys([0.62, 0], [0.68, 0.9], [0.78, -0.3]),
    armR: keys([0.62, 0], [0.68, 0.9], [0.78, -0.3]),
  }, {
    // Down, a wait, her eyes over the edge, a look, and up with a hop.
    sink: keys([0.11, 0], [0.24, 0.78], [0.38, 0.78], [0.46, 0.6], [0.6, 0.6], [0.64, 0.68], [0.7, 0]),
    lift: keys([0.66, 0], [0.73, 0.09], [0.81, 0]),
    dip: keys([0.09, 0.039], [0.18, -0.011], [0.3, 0], [0.62, 0], [0.64, 0.033], [0.71, -0.013], [0.82, 0.055], [0.91, -0.006]),
  }, { mirror: true, stiffness: 2, lively: true, cues: [[0.45, { mark: 'sparkle' }]] }),
  halfHide: action('halfHide', '躲一半探头', {
    ...acting('halfHide', [0, 'shy'], [0.26, 'worried'], [0.42, 'expectant'], [0.66, 'startled'], [0.8, 'awkward']),
    headZ: keys([0.14, -0.2], [0.38, -0.1], [0.48, 0.85], [0.62, 0.75], [0.69, -0.2], [0.8, 0]),
    headX: keys([0.44, 0], [0.5, 0.5], [0.62, 0.45], [0.7, -0.2], [0.8, 0]),
    gazeX: keys([0.34, 0], [0.42, 0.9], [0.62, 0.8], [0.68, -0.5], [0.78, 0]),
    armL: keys([0.2, 0.7], [0.62, 0.6], [0.72, -0.3]),
    armR: keys([0.2, 0.7], [0.62, 0.6], [0.72, -0.3]),
  }, {
    sink: keys([0.1, 0], [0.22, 0.56], [0.36, 0.52], [0.46, 0.4], [0.62, 0.4], [0.68, 0.66], [0.73, 0.64], [0.84, 0]),
    bend: keys([0.34, -2], [0.48, 6], [0.62, 5.5], [0.7, -1.5], [0.84, 0]),
    x: keys([0.38, -3], [0.48, 14], [0.62, 12], [0.7, -2]),
    dip: keys([0.08, -0.006], [0.22, 0.036], [0.34, -0.003], [0.84, -0.011], [0.93, 0.019]),
  }, { mirror: true, stiffness: 1.8, lively: true, cues: [[0.66, { mark: 'exclaim' }]] }),
  nodOff: action('nodOff', '困得打晃再站直', {
    ...acting('nodOff', [0, DROWSY], [0.3, 'sleepy'], [0.66, 'startled'], [0.78, 'serious']),
    headY: keys([0.16, -0.35], [0.26, -0.15], [0.42, -0.65], [0.5, -0.4], [0.62, -0.9], [0.68, 0.6], [0.76, 0]),
    headZ: keys([0.24, 0.06], [0.46, 0.12], [0.62, 0.18], [0.71, -0.04], [0.8, 0]),
    lean: keys([0.12, 0.3], [0.22, 0.1], [0.38, 0.6], [0.47, 0.28], [0.59, 0.85], [0.67, -0.46], [0.76, 0]),
    armL: keys([0.62, 0], [0.69, 0.9], [0.78, -0.2]),
    armR: keys([0.62, 0], [0.69, 0.9], [0.78, -0.2]),
  }, {
    dip: keys([0.13, 0.021], [0.22, 0.003], [0.39, 0.046], [0.47, 0.014], [0.55, 0.031], [0.62, 0.084], [0.67, -0.016], [0.77, 0.012], [0.86, 0]),
  }, { mirror: true, bodyFirst: true, lively: true, cues: [[0.12, { mark: 'zzz' }], [0.66, { mark: 'exclaim' }]] }),
  starryEyes: action('starryEyes', '眼睛发亮往前探', {
    ...acting('starryEyes', [0, 'surprised'], [0.22, STARRY], [0.72, 'awkward'], [0.86, 'serious']),
    lean: keys([0.12, -0.5], [0.3, 1], [0.4, 0.85], [0.66, 0.9], [0.78, -0.35], [0.88, 0]),
    headY: keys([0.12, 0.25], [0.3, -0.1], [0.4, 0.3], [0.66, 0.3], [0.78, -0.15]),
    headZ: keys([0.32, 0.45], [0.48, -0.35], [0.62, 0.4], [0.76, -0.2], [0.9, -0.15]),
    armL: keys([0.32, 0.8], [0.48, 0.4], [0.58, 0.8], [0.76, 0]),
    armR: keys([0.32, 0.8], [0.48, 0.4], [0.58, 0.8], [0.76, 0]),
  }, {
    dip: keys([0.14, 0.03], [0.3, -0.018], [0.4, -0.012], [0.48, -0.017], [0.66, -0.014], [0.78, 0.022], [0.88, -0.003]),
    lift: keys([0.2, 0], [0.3, 0.035], [0.38, 0.015], [0.46, 0.03], [0.54, 0]),
  }, { stiffness: 1.6, lively: true, cues: [[0.24, { mark: 'sparkle' }], [0.46, { mark: 'heart' }]] }),
  puffChest: action('puffChest', '得意挺胸晃两下', {
    ...acting('puffChest', [0, 'smile'], [0.18, 'smug'], [0.44, 'bliss'], [0.74, 'awkward']),
    lean: keys([0.09, 0.4], [0.23, -0.95], [0.65, -0.75], [0.78, 0.25], [0.88, 0]),
    headY: keys([0.14, -0.25], [0.3, 0.8], [0.47, 0.57], [0.61, 0.75], [0.69, 0.7], [0.84, -0.2]),
    headZ: keys([0.33, 0.12], [0.64, 0.08], [0.8, -0.04]),
    bust: keys([0.1, -0.3], [0.24, 1], [0.43, 0.65], [0.55, 0.95], [0.66, 0.8], [0.78, -0.2]),
    bodyX: keys([0.28, 0.55], [0.54, -0.48], [0.73, -0.3], [0.9, 0]),
  }, {
    dip: keys([0.1, 0.035], [0.24, -0.02], [0.43, -0.006], [0.55, -0.019], [0.66, -0.014], [0.78, 0.025], [0.91, 0]),
  }, { mirror: true, bodyFirst: true, stiffness: 1.4, lively: true, cues: [[0.24, { mark: 'sparkle' }], [0.74, { mark: 'sweat' }]] }),
  squirm: action('squirm', '害羞扭来扭去', {
    ...acting('squirm', [0, 'surprised'], [0.14, 'shy'], [0.48, 'bliss'], [0.68, 'pout'], [0.84, 'serious']),
    headY: keys([0.16, -0.6], [0.66, -0.5], [0.8, 0.2], [0.9, 0]),
    headZ: keys([0.18, 0.12], [0.34, 0.18], [0.58, 0.1], [0.77, -0.06]),
    headX: keys([0.23, -0.45], [0.45, -0.32], [0.57, 0.52], [0.71, 0.4], [0.87, 0]),
    bodyX: keys([0.26, 0.8], [0.4, -0.8], [0.54, 0.8], [0.68, -0.7], [0.8, 0.15]),
    armL: keys([0.26, 0.6], [0.4, -0.4], [0.54, 0.6], [0.68, -0.4]),
    armR: keys([0.26, -0.4], [0.4, 0.6], [0.54, -0.4], [0.68, 0.6]),
    gazeX: keys([0.2, -0.7], [0.44, -0.6], [0.5, 0.2], [0.68, 0.8], [0.82, 0]),
  }, {
    sway: keys([0.12, 1], [0.26, -13], [0.4, 12], [0.54, -12], [0.68, 10], [0.84, 0]),
    dip: keys([0.13, 0.037], [0.36, 0.023], [0.55, 0.04], [0.7, 0.029], [0.82, -0.007], [0.91, 0.005]),
  }, { mirror: true, bodyFirst: true, stiffness: 1.4, lively: true, cues: [[0.3, { mark: 'blush' }]] }),
  jumpBack: action('jumpBack', '吃惊往后蹦半步', {
    ...acting('jumpBack', [0, 'startled'], [0.42, 'surprised'], [0.62, 'relieved'], [0.8, 'serious']),
    lean: keys([0.06, 0.3], [0.2, -0.9], [0.4, -0.6], [0.6, -0.25], [0.74, 0.25], [0.86, 0]),
    headY: keys([0.06, -0.2], [0.2, 0.65], [0.4, 0.3], [0.64, -0.3], [0.78, 0]),
    headZ: keys([0.22, -0.4], [0.46, 0.2], [0.82, -0.25], [0.92, -0.2]),
    armL: keys([0.2, 1], [0.38, 0.6], [0.56, -0.2]),
    armR: keys([0.2, 1], [0.38, 0.6], [0.56, -0.2]),
  }, {
    x: keys([0.06, -2], [0.24, 12], [0.6, 11], [0.76, -2], [0.86, 0]),
    lift: keys([0.07, 0], [0.19, 0.08], [0.31, 0]),
    bend: keys([0.06, -1.5], [0.22, 5.5], [0.4, 3.5], [0.6, 3], [0.76, -1.5], [0.88, 0]),
    dip: keys([0.06, 0.033], [0.17, -0.014], [0.34, 0.055], [0.46, -0.009], [0.56, 0.007]),
  }, { mirror: true, stiffness: 2.2, lively: true, cues: [[0.34, { mark: 'dust' }]] }),
}

/** Laughing behind the hand: the eyes shut in a smile, and red cheeks. */
const GIGGLING: ChannelValues = { eyeOpenL: -0.9, eyeOpenR: -0.9, eyeSmile: HAPPY.eyeSmile, browY: 0.3, ...smiling(HAPPY.mouthForm), cheek: HAPPY.cheek }
/** Hush: she means it. A wink or a serious face of the trigger comes on top. */
const HUSHING: ChannelValues = { browY: -0.15, browAngle: -0.1, mouthForm: 0.35 }
/** Eyes on the page, gently: the gaze goes down and not the lids, the brows are a little up, and the mouth turns up. */
const READING: ChannelValues = { eyeOpenL: -0.06, eyeOpenR: -0.06, browY: 0.25, browAngle: 0.2, mouthForm: 0.3 }
/** At ease with the cup, then a breath over it, then a sip with half-closed eyes. */
const AT_EASE: ChannelValues = { eyeOpenL: -0.2, eyeOpenR: -0.2, eyeSmile: DAILY.eyeSmile * 0.9, browY: 0.1, mouthForm: DAILY.mouthForm * 0.8, cheek: DAILY.cheek }
const BLOWING: ChannelValues = { eyeOpenL: -0.5, eyeOpenR: -0.5, eyeSmile: HAPPY.eyeSmile, browY: 0.3, browAngle: 0.25, mouthO: 0.18, mouthOpen: 0.055, pucker: -0.3, cheek: HAPPY.cheek }
const SAVOURING: ChannelValues = { eyeOpenL: -0.5, eyeOpenR: -0.5, eyeSmile: HAPPY.eyeSmile, press: -0.3, cheek: HAPPY.cheek }
/** A stretch with shut eyes, and the breath out at its top. */
const STRETCHING: ChannelValues = { eyeOpenL: -1, eyeOpenR: -1, eyeSmile: HAPPY.eyeSmile, mouthForm: DAILY.mouthForm * 0.8 }
const SIGHING: ChannelValues = { eyeOpenL: -1, eyeOpenR: -1, eyeSmile: HAPPY.eyeSmile, mouthForm: DAILY.mouthForm, mouthOpen: HAPPY.mouthOpen, mouthO: 0.2 }

/** Shy over her own hands on her cheeks. */
const BASHFUL: ChannelValues = { eyeOpenL: -DAILY.eyeShut, eyeOpenR: -DAILY.eyeShut, eyeSmile: DAILY.eyeSmile, browY: 0.25, browAngle: 0.25, ...smiling(HAPPY.mouthForm), cheek: HAPPY.cheek }
/** Heavy with sleep: brows up, mouth small and a little open. Her eyes are those of the art. */
const BLEARY: ChannelValues = { browY: 0.25, browAngle: 0.35, mouthForm: -0.15, mouthOpen: 0.1, mouthO: 0.25 }
/** Looking at you from below: nothing but a small smile and lifted brows. */
const LOOKING_UP: ChannelValues = { browY: 0.3, browAngle: 0.15, ...smiling(DAILY.mouthForm), eyeSmile: DAILY.eyeSmile * 0.6 }
/** Glad with her mouth shut: the smile of the art is shut too. */
const CHEERING: ChannelValues = { eyeSmile: HAPPY.eyeSmile, browY: 0.4, browAngle: 0.1, ...smiling(HAPPY.mouthForm), cheek: HAPPY.cheek }

type HandName = 'wave' | 'chin' | 'hips' | 'giggle' | 'shush' | 'readPaper' | 'holdTea' | 'bigStretch' | 'cheeks' | 'rubEye' | 'crouchWatch' | 'cheer'

/**
 * The gestures of the hands, each with a move of its own. The hand is in the art of its pose and in the curves
 * of `GESTURES`, and the head stays inside its `limits`, where 0.2 is 6 degrees.
 *
 * `wave`, `chin`, and `hips` (PRO-1285) have a face of their own in `ownFace`, which plays only where no
 * face was asked for, so that the face of a trigger goes with them. Her eyes go first, her head comes, her
 * body and her weight follow, and she changes a little once or twice before she comes back softly. Her body
 * goes far enough to be seen at the size of the desktop, and her soles stay: she goes aside by `sway`.
 */
const HANDS: Readonly<Record<HandName, ActionDefinition>> = {
  wave: action('wave', GESTURES.wave.label, {
    gazeX: timed('wave', [75, 0.12], [440, 0]),
    headZ: timed('wave', [560, 0.26], [1150, 0.21], [1750, 0.25], [2450, 0.13]),
    headY: timed('wave', [180, -0.05], [520, 0.1], [1400, 0.02], [1900, 0.08], [2600, 0]),
    bodyZ: timed('wave', [420, -0.09], [1200, -0.05], [1900, -0.08], [2600, -0.02]),
  }, {
    // She presses down, springs up into the wave, and sways with its beats, each less than the one before.
    dip: timed('wave', [60, 0.03], [100, 0.03], [300, -0.012], [430, -0.01], [720, 0.004], [1050, -0.004], [1400, 0.005], [1800, -0.002], [2600, 0], [2760, 0.009], [2890, -0.002]),
    sway: timed('wave', [160, -1.1], [480, 5.6], [800, -4.8], [1130, 4], [1470, -3.2], [1800, 2.3], [2190, -1.5], [2550, 0.8], [2810, -0.3]),
  }, {
    // Happy, with her eyes shut in a smile for a moment in the middle.
    ownFace: {
      eyeSmile: timed('wave', [320, DAILY.eyeSmile], [1150, DAILY.eyeSmile], [1320, HAPPY.eyeSmile], [1580, HAPPY.eyeSmile], [1800, DAILY.eyeSmile], [2600, DAILY.eyeSmile]),
      ...both('eyeOpen', timed('wave', [1150, 0], [1230, -1], [1580, -1], [1700, 0])),
      mouthForm: timed('wave', [360, HAPPY.mouthForm], [2600, DAILY.mouthForm]),
      mouthOpen: timed('wave', [360, HAPPY.mouthOpen * 0.7], [1150, HAPPY.mouthOpen / 2], [1320, HAPPY.mouthOpen], [1560, HAPPY.mouthOpen], [1800, HAPPY.mouthOpen / 2], [2600, HAPPY.mouthOpen * 0.4]),
      browY: timed('wave', [200, 0.35], [2600, 0.25]),
      cheek: timed('wave', [360, HAPPY.cheek], [2600, HAPPY.cheek * 0.75]),
    },
    bodyFirst: true,
  }),
  chin: action('chin', GESTURES.chin.label, {
    // Her eyes wander first, and she thinks, and only then does her head lean on her hand.
    gazeX: timed('chin', [80, -0.17], [2600, -0.17], [2800, 0.1], [5450, 0.1], [5650, -0.05], [7400, -0.05]),
    headZ: timed('chin', [120, 0.035], [520, -0.26], [980, -0.22], [3550, -0.245], [5950, -0.19], [7540, -0.08]),
    headY: timed('chin', [600, -0.1], [1100, -0.07], [2900, -0.07], [3400, 0.07], [4500, 0.04], [5200, -0.1], [7000, -0.06]),
    bodyZ: timed('chin', [700, 0.08], [1300, 0.06], [5600, 0.075], [7400, 0.02]),
  }, {
    // Her weight sinks into the arm, and rocks once while she rests on it.
    dip: timed('chin', [200, -0.002], [700, 0.03], [1300, 0.027], [3700, 0.027], [4150, 0.014], [4650, 0.031], [5300, 0.026], [7400, 0.026], [7650, -0.004], [7850, 0.002]),
    bend: timed('chin', [150, 0.5], [700, -5.1], [1300, -4.7], [3700, -4.7], [4150, -2.2], [4650, -5.3], [5300, -4.6], [7400, -4.6], [7650, 0.9], [7850, -0.3]),
  }, {
    // She thinks, with her eyes up to a side and her mouth pressed; then she has it; then she smiles.
    ownFace: {
      gazeX: timed('chin', [250, -0.45], [2800, -0.45], [3050, 0.05], [3300, 0]),
      gazeY: timed('chin', [250, 0.65], [2800, 0.65], [3050, 0]),
      press: timed('chin', [300, -0.8], [2850, -0.8], [3000, 0]),
      mouthX: timed('chin', [300, 0.45], [2850, 0.45], [3000, 0]),
      mouthForm: timed('chin', [300, -0.2], [2850, -0.2], [3150, 0.35], [5500, 0.25], [5900, HAPPY.mouthForm * 0.9], [7400, DAILY.mouthForm]),
      mouthOpen: timed('chin', [3050, 0], [3200, 0.35], [3700, 0.3], [4000, 0]),
      browYL: timed('chin', [300, 0.4], [2850, 0.4], [3000, 0]),
      browYR: timed('chin', [300, -0.2], [2850, -0.2], [3000, 0]),
      browY: timed('chin', [2900, 0], [3120, 0.9], [3600, 0.8], [4000, 0.2], [7400, 0.15]),
      ...both('eyeOpen', timed('chin', [2900, 0], [3120, 0.35], [3600, 0.3], [3900, 0], [5600, 0], [5900, -0.35], [7400, -0.3])),
      eyeSmile: timed('chin', [5500, 0], [5900, HAPPY.eyeSmile * 0.75], [7400, DAILY.eyeSmile]),
      cheek: timed('chin', [5500, 0], [5900, DAILY.cheek], [7400, DAILY.cheek]),
    },
  }),
  hips: action('hips', GESTURES.hips.label, {
    gazeX: timed('hips', [80, 0.14], [500, 0.05], [1750, 0.05], [1950, -0.09], [2850, -0.06], [3650, 0]),
    headZ: timed('hips', [130, -0.04], [510, 0.3], [830, 0.23], [1700, 0.23], [1980, 0.29], [2300, 0.22], [2900, 0.18], [3720, -0.025]),
    // Her chin goes up once: a huff.
    headY: timed('hips', [600, 0.1], [1350, 0.08], [1550, 0.42], [1800, 0.38], [2050, 0.08], [3000, 0.07]),
    bodyZ: timed('hips', [560, -0.1], [2600, -0.065], [3600, 0]),
  }, {
    // She presses down and draws up, pushes her hips to one side, and then puts her weight on the other.
    dip: timed('hips', [100, 0.031], [160, 0.031], [420, -0.012], [900, -0.008], [1800, -0.008], [2000, 0.011], [2250, -0.009], [3300, -0.007], [3620, 0.009], [3820, -0.002]),
    bend: timed('hips', [150, 0.9], [520, -4.9], [1700, -4.6], [2150, 4.7], [3200, 4.4], [3620, -1.1], [3820, 0.35]),
    sway: timed('hips', [150, -0.6], [520, 4.4], [1700, 4.1], [2150, -4.3], [3200, -4], [3620, 0.7], [3820, -0.2]),
  }, {
    // Proud of herself: one brow high, a corner of her mouth up, and her eyes shut for the huff.
    ownFace: {
      browYL: timed('hips', [250, 0.6], [3500, 0.5]),
      browYR: timed('hips', [250, -0.15], [3500, -0.1]),
      browAngleL: timed('hips', [300, -0.3], [3500, -0.3]),
      browAngleR: timed('hips', [300, 0.3], [3500, 0.3]),
      ...both('eyeOpen', timed('hips', [300, -0.3], [1360, -0.3], [1470, -1], [1850, -1], [2000, -0.3], [3500, -0.25])),
      eyeSmile: timed('hips', [300, DAILY.eyeSmile], [1360, DAILY.eyeSmile], [1470, HAPPY.eyeSmile], [1850, HAPPY.eyeSmile], [2000, DAILY.eyeSmile], [3500, DAILY.eyeSmile * 0.8]),
      mouthForm: timed('hips', [300, HAPPY.mouthForm * 0.7], [1400, HAPPY.mouthForm * 0.7], [1500, 0.15], [1850, 0.15], [2050, HAPPY.mouthForm * 0.7], [3500, HAPPY.mouthForm * 0.6]),
      press: timed('hips', [1400, 0], [1500, -0.7], [1850, -0.7], [2000, 0]),
      cornerL: timed('hips', [300, HAPPY.mouthForm * 0.6], [3500, HAPPY.mouthForm * 0.5]),
    },
    bodyFirst: true,
  }),
  giggle: action('giggle', GESTURES.giggle.label, {
    ...acting('giggle', [0.06, GIGGLING], [0.84, 'smile']),
    headZ: keys([0.2, 0.18], [0.45, -0.15], [0.7, 0.12]),
    headY: keys([0.16, -0.18], [0.75, -0.14]),
    bust: through(0.9, -0.7, 0.9, -0.6, 0.7),
    bodyY: through(0.45, -0.25, 0.4, -0.2, 0.3),
  }, {
    // Her shoulders hop, and her body goes down and up with each breath of the laugh. It reads without the hand.
    dip: keys([0.16, 0.036], [0.28, -0.007], [0.4, 0.033], [0.52, -0.006], [0.64, 0.027], [0.76, -0.004]),
  }),
  shush: action('shush', GESTURES.shush.label, {
    ...acting('shush', [0.06, HUSHING], [0.82, 'smile']),
    gazeX: timed('shush', [90, 0.08], [310, 0]),
    // Her lids come down a little with the hush, and then with the smile at the end.
    ...both('eyeOpen', timed('shush', [520, -0.14], [880, -0.05], [2350, 0], [2788, 0], [2898, -0.25], [3140, -0.25])),
    headZ: hold(-0.16, 0.18, 0.8),
    headY: hold(-0.1, 0.18, 0.8),
    lean: hold(0.3, 0.2, 0.75),
  }),
  readPaper: action('readPaper', GESTURES.readPaper.label, {
    ...acting('readPaper', [0.04, READING]),
    headY: keys([0.12, -0.38], [0.3, -0.42], [0.5, -0.33], [0.72, -0.4], [0.88, -0.36]),
    headZ: hold(0.1, 0.15, 0.85),
    gazeY: hold(-0.65, 0.1, 0.9),
    // The eyes go along the lines.
    gazeX: keys([0.12, -0.15], [0.3, 0.2], [0.45, -0.15], [0.6, 0.2], [0.75, -0.1], [0.88, 0.1]),
  }),
  holdTea: action('holdTea', GESTURES.holdTea.label, {
    ...acting('holdTea', [0.04, AT_EASE], [0.3, BLOWING], [0.4, SAVOURING], [0.78, AT_EASE]),
    // Her eyes go to the cup.
    gazeY: timed('holdTea', [260, -0.18], [1120, -0.32], [1750, -0.12], [2360, 0]),
    headY: timed('holdTea', [930, 0], [1872, -0.16], [2410, -0.13], [3040, -0.13], [3980, 0.05]),
    headZ: hold(0.14, 0.2, 0.82),
  }),
  bigStretch: action('bigStretch', GESTURES.bigStretch.label, {
    ...acting('bigStretch', [0.06, STRETCHING], [0.52, SIGHING], [0.72, STRETCHING], [0.86, 'relieved']),
    headY: keys([0.4, 0.28], [0.62, 0.25], [0.88, -0.1]),
    headZ: hold(0.08, 0.3, 0.7),
    lean: keys([0.4, -0.3], [0.62, -0.25], [0.88, 0.06]),
  }, {
    // Gather under the raised hands, reach, then let the shoulders sink before the pose changes.
    dip: keys([0.12, 0.045], [0.44, -0.02], [0.58, -0.019], [0.94, 0.042]),
  }, { bodyFirst: true }),
  // The cute poses of PRO-1351. Their heads and bodies are in the curves of `GESTURES`, so these have faces
  // only: a track of the head or the body here would move her a second time.
  cheeks: action('cheeks', GESTURES.cheeks.label, acting('cheeks', [0.08, BASHFUL], [0.78, 'smile'])),
  rubEye: action('rubEye', GESTURES.rubEye.label, acting('rubEye', [0.08, BLEARY], [0.78, 'sleepy'])),
  crouchWatch: action('crouchWatch', GESTURES.crouchWatch.label, acting('crouchWatch', [0.05, LOOKING_UP], [0.9, 'smile'])),
  cheer: action('cheer', GESTURES.cheer.label, acting('cheer', [0.1, CHEERING], [0.75, 'smile'])),
}

/**
 * A curtsy (PRO-1262), made of the motion of her body until she has the art of one (PRO-1263): her knees
 * give, she leans in, her head goes down with her eyes shut in a smile, her hands go out to the hem, the skirt
 * is blown out, and she comes up with a smile. Down in 0.45 s, held 0.25 s, up in 0.5 s. `depth` is 1 for
 * the whole one, and less for the quiet one. `knee` is the share of her height that her upper body goes down
 * by the motion of her body; the art dips her further (`CURTSY_REACH`). On the seat (`front`) it goes down only a little.
 * Her knees and her head start at once, so it shows while the model with the art is still fading in.
 */
function curtsy(name: 'curtsy' | 'curtsyLight', label: string, depth: number, knee: number, extra: ActionExtra = {}): ActionDefinition {
  const dip = (value: number): Track => keys([0.333, value * depth], [0.52, value * depth], [0.89, 0])
  // At the bottom her eyes are shut in a smile. Half open, with level brows, she looked cross.
  const shut: ChannelValues = { eyeOpenL: -1, eyeOpenR: -1, eyeSmile: HAPPY.eyeSmile, browY: 0.25, browAngle: 0.2, mouthForm: DAILY.mouthForm }
  const face = acting(name, [0.08, shut], [0.6, 'smile'])
  return action(name, label, {
    ...face,
    headY: dip(-0.75),
    headZ: dip(0.3),
    lean: dip(0.35),
    bodyY: dip(-0.5),
    gazeY: dip(-0.4),
    armL: dip(0.55),
    armR: dip(0.55),
  }, {
    dip: keys([0.333, knee], [0.52, knee], [0.89, -0.004 * depth]),
  }, {
    stiffness: 1.4,
    bodyFirst: true,
    front: {
      tracks: { ...face, headY: dip(-0.65), headZ: dip(0.25), gazeY: dip(-0.4), armL: dip(0.45), armR: dip(0.45) },
      body: { dip: dip(0.014) },
    },
    ...extra,
  })
}

export const ACTIONS: Readonly<Record<ActionName, ActionDefinition>> = Object.freeze({
  ...HANDS,
  curtsy: curtsy('curtsy', '提裙礼', 1, 0.085, { cues: [[0.3, { swell: 0.5 }]] }),
  curtsyLight: curtsy('curtsyLight', '轻提裙礼', 0.55, 0.05),
  nod: action('nod', '点头', { headY: keys([0.22, -0.9], [0.42, 0.2], [0.66, -0.55]), bodyY: peak(-0.25, 0.25) }, {
    dip: keys([0.26, 0.02], [0.45, 0], [0.68, 0.01]),
  }),
  nodTwice: action('nodTwice', '连点头', { headY: through(-0.9, 0.15, -0.9, 0.15, -0.5), bodyY: through(-0.2, 0, -0.2, 0) }, {
    dip: keys([0.17, 0.02], [0.34, 0], [0.5, 0.02], [0.67, 0]),
  }, { stiffness: 1.3 }),
  shake: action('shake', '摇头', { headX: through(-0.9, 0.8, -0.65, 0.4), headZ: through(0.15, -0.15, 0.1), bodyX: through(-0.2, 0.18, -0.12) }, {
    bend: keys([0.25, -2], [0.45, 2], [0.65, -1.4], [0.82, 0.8]),
  }, { mirror: true, stiffness: 1.3 }),
  // The times of the tilts, the looks up and down, and the breath are those of PRO-1285. They go as far as before.
  tiltLeft: action('tiltLeft', '歪头（左）', {
    gazeX: timed('tiltLeft', [65, -0.2], [400, -0.09]),
    headZ: timed('tiltLeft', [105, 0.07], [390, -0.9], [630, -0.8], [1110, -0.72], [1390, 0.04]),
    bodyZ: timed('tiltLeft', [520, -0.26], [1050, -0.19]),
    headX: hold(-0.15),
  }, {
    bend: keys([0.1, 1], [0.3, -5.5], [0.42, -4.5], [0.75, -4.5], [0.9, 0.8]),
  }),
  // A little later and lighter than the left one.
  tiltRight: action('tiltRight', '歪头（右）', {
    gazeX: timed('tiltRight', [90, 0.2], [560, 0]),
    headZ: timed('tiltRight', [120, -0.06], [425, 0.9], [700, 0.8], [1050, 0.72], [1400, -0.035]),
    bodyZ: timed('tiltRight', [560, 0.26], [1080, 0.19]),
    headX: hold(0.15),
    browYR: timed('tiltRight', [380, 0.13], [850, 0]),
  }, {
    bend: keys([0.1, -1], [0.3, 5.5], [0.42, 4.5], [0.75, 4.5], [0.9, -0.8]),
  }),
  // Her eyes find what is up there before her head goes, and it does not stop dead at the top.
  lookUp: action('lookUp', '仰头', {
    gazeY: timed('lookUp', [80, 0.77], [260, 0.68], [1080, 0.55], [1320, 0]),
    headY: timed('lookUp', [110, -0.05], [420, 0.95], [650, 0.9], [1050, 0.88], [1470, -0.05]),
    browY: timed('lookUp', [230, 0.4], [1100, 0.3], [1420, 0]),
    ...both('eyeOpen', timed('lookUp', [220, 0.4], [1100, 0.35], [1420, 0])),
    mouthOpen: timed('lookUp', [380, 0.3], [1100, 0.25], [1420, 0]),
    lean: hold(-0.2),
    headZ: hold(0.1),
  }, {
    dip: timed('lookUp', [90, 0.01], [440, -0.016], [1080, -0.014], [1360, 0.008], [1490, -0.001]),
    lift: timed('lookUp', [90, 0], [440, 0.016], [1080, 0.014], [1360, 0]),
  }),
  lookDown: action('lookDown', '低头', {
    gazeY: timed('lookDown', [90, -0.75], [280, -0.66], [1250, -0.56], [1510, 0]),
    headY: timed('lookDown', [130, 0.045], [470, -0.95], [760, -0.85], [1320, -0.77], [1690, 0.03]),
    bodyY: timed('lookDown', [550, -0.22], [1220, -0.16]),
    lean: hold(0.2),
  }, {
    dip: hold(0.038),
  }),
  flinch: action('flinch', '缩一下', { headY: peak(-0.55, 0.2), bodyY: peak(-0.6, 0.2), armL: peak(0.7, 0.2), armR: peak(0.7, 0.2), ...both('eyeOpen', peak(-0.7, 0.2)) }, {
    dip: keys([0.08, -0.004], [0.25, 0.068], [0.45, 0.05], [0.7, -0.006]),
    bend: keys([0.25, 2], [0.6, 1]),
  }, { stiffness: 1.4 }),
  recoil: action('recoil', '往后躲', {
    lean: keys([0.08, 0.2], [0.24, -1], [0.56, -0.85], [0.88, 0.08]),
    headX: keys([0.12, 0], [0.32, -0.7], [0.6, -0.55]),
    headY: keys([0.12, -0.1], [0.3, 0.55], [0.62, 0.28], [0.88, -0.08]),
    gazeX: hold(-0.65, 0.13, 0.58),
    ...both('eyeOpen', peak(0.35, 0.29)),
  }, {
    sway: keys([0.08, -1.5], [0.24, 13], [0.36, 11], [0.56, 10], [0.9, -0.5]),
    dip: keys([0.08, -0.005], [0.25, 0.055], [0.39, 0.041], [0.57, 0.04], [0.9, -0.004]),
  }, { bodyFirst: true, stiffness: 1.5 }),
  leanIn: action('leanIn', '往前凑', { lean: hold(0.9, 0.3, 0.7), headY: hold(-0.2, 0.3, 0.7), bodyY: hold(0.35, 0.3, 0.7), headZ: hold(0.2, 0.3, 0.7) }, {
    dip: keys([0.12, -0.004], [0.32, 0.03], [0.44, 0.024], [0.7, 0.024], [0.86, -0.003]),
  }),
  lookAround: action('lookAround', '左右张望', {
    gazeX: keys([0.09, -1], [0.36, -0.85], [0.49, 1], [0.78, 0.85], [0.9, 0]),
    bodyX: keys([0.19, -0.8], [0.36, -0.75], [0.59, 0.8], [0.78, 0.75]),
    headX: keys([0.06, 0], [0.24, -1], [0.39, -0.95], [0.64, 1], [0.8, 0.95]),
    headY: keys([0.24, 0.24], [0.49, -0.18], [0.65, 0.28], [0.8, 0.22]),
  }, {
    sway: keys([0.19, -14], [0.36, -13], [0.59, 14], [0.78, 13]),
    dip: keys([0.07, 0.016], [0.22, -0.01], [0.48, 0.018], [0.62, -0.01], [0.9, 0.005]),
  }, { mirror: true, bodyFirst: true }),
  peek: action('peek', '偷看', { headX: hold(0.4, 0.3, 0.75), gazeX: hold(0.95, 0.2, 0.75), headZ: hold(0.55, 0.3, 0.75), bodyZ: hold(0.2, 0.3, 0.75), ...both('eyeOpen', hold(-0.2, 0.2, 0.75)) }, {
    x: keys([0.1, -2], [0.3, 4], [0.75, 4], [0.88, -1]),
    bend: keys([0.1, -1.5], [0.32, 6], [0.44, 5.5], [0.75, 5.5], [0.88, -1]),
  }, { mirror: true }),
  hairFlick: action('hairFlick', '甩头', {
    // One tilt, then leave the locks time to catch up before she straightens.
    bodyX: keys([0.12, -0.18], [0.3, 0.55], [0.52, 0.38]),
    headX: keys([0.16, -0.14], [0.36, 0.64], [0.58, 0.5]),
    headZ: keys([0.17, 0.05], [0.36, -0.29], [0.56, -0.24], [0.9, 0.015]),
    headY: keys([0.18, -0.26], [0.38, 0.24], [0.6, 0.1]),
  }, {
    sway: keys([0.12, -2], [0.29, 7], [0.5, 4], [0.86, 0]),
    dip: keys([0.13, 0.018], [0.32, -0.008], [0.56, 0]),
  }, { mirror: true, bodyFirst: true, cues: [[0.45, { hairKick: -0.13 }]] }),
  shiver: action('shiver', '抖一下', {
    bodyZ: keys([0.17, -0.4], [0.27, 0.4], [0.37, -0.35], [0.47, 0.33], [0.57, -0.28], [0.67, 0.18], [0.77, -0.08]),
    headY: keys([0.09, 0.1], [0.24, -0.55], [0.68, -0.42], [0.88, 0.06]),
    ...both('eyeOpen', keys([0.1, 0], [0.2, -1], [0.49, -0.95], [0.76, -0.2])),
  }, {
    sway: keys([0.09, 1], [0.17, -6], [0.27, 6], [0.37, -5.5], [0.47, 5], [0.57, -4], [0.67, 3], [0.77, -1.5]),
    dip: keys([0.09, -0.008], [0.18, 0.042], [0.34, 0.03], [0.46, 0.044], [0.63, 0.033], [0.73, 0.035], [0.94, 0]),
  }, { mirror: true, bodyFirst: true, stiffness: 2.6 }),
  doze: action('doze', '打瞌睡，猛醒', {
    headY: [[0, 0], [0.25, -0.25], [0.6, -0.9], [0.68, 0.45], [0.8, 0], [1, 0]],
    headZ: [[0, 0], [0.6, 0.55], [0.68, -0.1], [0.8, 0], [1, 0]],
    bodyZ: [[0, 0], [0.6, 0.25], [0.68, -0.05], [1, 0]],
    ...both('eyeOpen', [[0, 0], [0.2, -0.5], [0.45, -1], [0.62, -1], [0.7, 0.35], [0.85, 0], [1, 0]]),
  }, {
    bend: keys([0.25, 1.5], [0.6, 5], [0.69, -2], [0.8, 0]),
    dip: keys([0.25, 0.004], [0.6, 0.045], [0.69, -0.012], [0.78, 0.008]),
  }, { mirror: true }),
  yawning: action('yawning', '伸懒腰打哈欠', {
    mouthOpen: hold(0.85, 0.32, 0.68),
    jaw: hold(0.75, 0.32, 0.68),
    mouthO: hold(0.8, 0.32, 0.68),
    headY: keys([0.12, -0.15], [0.34, 0.75], [0.66, 0.65], [0.82, -0.2]),
    lean: hold(-0.35, 0.3, 0.65),
    bust: keys([0.32, 0.9], [0.62, 0.6], [0.8, -0.3]),
    armL: hold(0.85, 0.32, 0.65),
    armR: hold(0.85, 0.32, 0.65),
    ...both('eyeOpen', hold(-0.95, 0.3, 0.7)),
  }, {
    // She draws a breath and grows, and then she lets go and sinks a little.
    dip: keys([0.1, 0.016], [0.36, -0.02], [0.62, -0.018], [0.8, 0.026], [0.9, -0.003]),
    lift: keys([0.18, 0], [0.36, 0.02], [0.62, 0.016], [0.76, 0]),
  }),
  // The chest draws in first, and the shoulders come down after it.
  deepBreath: action('deepBreath', '深呼吸', {
    // Her chest and shoulders rise first, and she puffs her cheeks as she lets the breath go.
    bust: timed('deepBreath', [900, 0.9], [1530, 0.82], [2320, -0.09]),
    bodyY: timed('deepBreath', [900, 0.53], [2220, -0.25]),
    headY: timed('deepBreath', [1420, 0.38], [2430, -0.23], [2810, 0.03]),
    lean: peak(-0.3, 0.4),
    ...both('eyeOpen', timed('deepBreath', [850, -0.28], [1950, -0.2], [2560, 0])),
    puff: timed('deepBreath', [1650, 0], [1900, 0.75], [2250, 0.65], [2550, 0]),
    cheek: timed('deepBreath', [1650, 0], [1900, 0.35], [2550, 0]),
  }, {
    dip: timed('deepBreath', [1250, -0.02], [1650, -0.019], [2300, 0.034], [2580, 0.024], [2830, -0.004]),
  }),
  sway: action('sway', '轻轻左右晃', {
    bodyZ: keys([0.16, 0.62], [0.39, -0.62], [0.61, 0.52], [0.82, -0.36]),
    headZ: keys([0.2, -0.17], [0.43, 0.17], [0.65, -0.14], [0.86, 0.1]),
  }, {
    sway: keys([0.15, 11], [0.38, -11], [0.6, 9], [0.81, -6]),
    dip: keys([0.05, 0.012], [0.16, -0.006], [0.27, 0.014], [0.39, -0.006], [0.5, 0.012], [0.61, -0.005], [0.72, 0.009], [0.82, -0.004]),
  }, { mirror: true, bodyFirst: true }),
  tiptoe: action('tiptoe', '踮一下', { bodyY: [[0, 0], [0.35, 0.95], [0.55, 0.8], [0.8, -0.2], [1, 0]], headY: peak(0.35, 0.4), armL: peak(0.6, 0.4), armR: peak(0.6, 0.4) }, {
    dip: keys([0.14, 0.03], [0.38, -0.02], [0.55, -0.018], [0.72, 0.023], [0.86, -0.003]),
    lift: keys([0.16, 0], [0.38, 0.035], [0.55, 0.03], [0.72, 0]),
  }),
  turnLeft: turn('turnLeft', '转身看左边', -1),
  turnRight: turn('turnRight', '转身看右边', 1),
  dizzySway: action('dizzySway', '眩晕摇晃', { bodyZ: through(0.7, -0.7, 0.55, -0.4, 0.2), headZ: through(-0.65, 0.7, -0.55, 0.4, -0.2), headX: through(0.4, -0.4, 0.3, -0.25) }, {
    // The bend and the height run a quarter apart, so the head draws circles.
    bend: keys([0.12, 6], [0.37, -6], [0.62, 5], [0.85, -3.5]),
    dip: keys([0.25, 0.023], [0.5, -0.007], [0.75, 0.016]),
  }, { mirror: true }),
  stretch: action('stretch', '伸展身子', {
    // The standing art has no separate heels. Rise out of a knee dip with the toes still on the floor.
    bodyY: keys([0.13, -0.55], [0.4, 1], [0.65, 0.95], [0.85, -0.32]),
    lean: keys([0.13, 0.3], [0.38, -0.85], [0.65, -0.78], [0.86, 0.22]),
    bust: hold(0.85, 0.4, 0.66),
    armL: keys([0.15, 0], [0.46, 0.9], [0.68, 0.84]),
    armR: keys([0.15, 0], [0.46, 0.9], [0.68, 0.84]),
    headY: keys([0.17, -0.4], [0.46, 0.9], [0.68, 0.8], [0.89, -0.24]),
    ...both('eyeOpen', hold(-1, 0.34, 0.69)),
  }, {
    dip: keys([0.13, 0.052], [0.4, -0.02], [0.65, -0.019], [0.85, 0.03], [0.96, -0.002]),
  }, { bodyFirst: true }),
  crouch: action('crouch', '小蹲', { bodyY: peak(-0.7, 0.4), lean: peak(0.25, 0.4), bust: through(-0.5, 0.25), headY: peak(-0.25, 0.4) }, {
    dip: keys([0.35, 0.08], [0.7, -0.008]),
  }, { stiffness: 1.6 }),
  deepCrouch: action('deepCrouch', '深蹲再站直', {
    bodyY: [[0, 0], [0.18, -1], [0.55, -0.9], [0.82, 0.2], [1, 0]],
    lean: hold(0.7, 0.18, 0.55),
    headY: hold(-0.6, 0.18, 0.55),
    armL: hold(0.8, 0.18, 0.55),
    armR: hold(0.8, 0.18, 0.55),
  }, {
    // As far down as the skirt can take up. The lowest point is only a moment.
    dip: keys([0.18, 0.09], [0.3, 0.078], [0.55, 0.073], [0.82, -0.012], [0.92, 0.004]),
  }, { stiffness: 1.3 }),
  bow: action('bow', '鞠躬', {
    // Hinge forward at the hips first. The chin follows the chest in both directions.
    lean: keys([0.09, -0.12], [0.34, 1], [0.6, 1], [0.88, -0.04]),
    bodyY: keys([0.09, 0.14], [0.36, -0.85], [0.62, -0.85], [0.9, 0.06]),
    headY: keys([0.14, 0], [0.43, -0.95], [0.68, -0.95], [0.97, 0]),
    ...both('eyeOpen', keys([0.18, 0], [0.32, -1], [0.73, -1], [0.89, 0])),
  }, {
    dip: keys([0.09, -0.008], [0.39, 0.074], [0.62, 0.074], [0.9, -0.003]),
  }, { bodyFirst: true }),
  glanceLeft: action('glanceLeft', '眼睛跟一下（左）', { gazeX: hold(-1, 0.25, 0.7), headX: hold(-0.3, 0.3, 0.7) }),
  glanceRight: action('glanceRight', '眼睛跟一下（右）', { gazeX: hold(1, 0.25, 0.7), headX: hold(0.3, 0.3, 0.7) }),
  ...ACTS,
  blink: action('blink', '眨眼', both('eyeOpen', peak(-1))),
  blinkSlow: action('blinkSlow', '慢眨眼', both('eyeOpen', hold(-1, 0.35, 0.6))),
  blinkDouble: action('blinkDouble', '连眨两下', both('eyeOpen', [[0, 0], [0.2, -1], [0.45, 0], [0.7, -1], [1, 0]])),
})
