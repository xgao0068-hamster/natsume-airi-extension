/**
 * The channel data of every face and action. The performer (`performer.ts`) lays it over the model.
 * The art files of the model are not changed.
 *
 * A channel is one thing that she can move, with one or two Live2D parameters behind it. Its value is
 * normalized: 0 is the default of the parameter, 1 is its maximum, and -1 its minimum. The eye openings
 * are the one exception: there the value scales what the motions wrote already, so a blink of the idle
 * motion stays. -1 is a closed eye, 0 is no change, and a value above 0 opens the eye wider.
 *
 * The parameters move her only a little, so an action also has `body` tracks: a slide, a tilt, and a
 * squash or stretch of the whole character (see `figure-motion.ts`).
 *
 * The signs (which way a head turns, which mouth value puckers) are read from the parameter names and
 * from the expression files of the art. The black-box test judges the look, and a wrong sign is changed here.
 */

import type { ActionName, FaceName } from '../../shared/performances'
import type { BodyKey } from './figure-motion'

import { ACTION_MS } from '../../shared/performances'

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

export const FACES: Readonly<Record<FaceName, FaceDefinition>> = Object.freeze({
  smile: { label: '笑', channels: { ...eyes(-0.25), mouthForm: 1, browY: 0.3, eyeSmile: 1, browAngle: 0.2, cheek: 0.4, headZ: 0.15 } },
  sad: { label: '难过', channels: { ...eyes(-0.15), mouthForm: -0.8, browY: -0.5, eyeForm: -0.8, browAngle: 0.9, browForm: 0.4, headY: -0.35 } },
  angry: { label: '生气', channels: { ...eyes(-0.1), mouthForm: -0.5, browY: -0.8, eyeForm: 0.6, browAngle: -0.8, eyeSquint: 0.1, headY: -0.15, lean: 0.2 } },
  surprised: { label: '惊讶', channels: { ...eyes(0.15), mouthOpen: 0.6, mouthO: 0.5, browY: 0.8, browAngle: 0.3, headY: 0.2, lean: -0.2 } },
  shy: { label: '害羞', channels: { cheek: 1, mouthForm: 0.4, gazeY: -0.4, eyeSquint: 0.35, browAngle: 0.5, headY: -0.25, headZ: -0.2, bodyX: -0.15 } },
  sleepy: { label: '困', channels: { ...eyes(-0.7), browY: -0.3, eyeSquint: 0.2, browAngle: 0.3, headY: -0.3, headZ: 0.2 } },
  smug: {
    label: '得意',
    channels: { ...eyes(-0.3), eyeSmile: 0.3, browY: 0.4, browAngleL: -0.3, browAngleR: 0.3, browYL: 0.2, mouthForm: 0.8, cornerL: 0.8, headY: 0.35, headZ: 0.15, bodyY: 0.2 },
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
    channels: { ...eyes(0.3), ballForm: 0.9, browY: 0.6, mouthForm: 0.7, mouthOpen: 0.3, cheek: 0.4, lean: 0.45, headY: 0.15 },
  },
  startled: {
    label: '惊吓',
    channels: { ...eyes(0.5), ballForm: -0.8, browY: 1, browAngle: 0.4, mouthOpen: 0.9, mouthForm: -0.4, mouthO: 0.3, lean: -0.5, headY: 0.2, armL: 0.4, armR: 0.4 },
  },
  awkward: {
    label: '尴尬',
    channels: { ...eyes(-0.1), gazeX: -0.6, gazeY: -0.2, browY: 0.2, browAngle: 0.5, mouthForm: 0.3, cornerR: -0.6, mouthX: 0.5, cheek: 0.6, headX: 0.25, headZ: -0.15 },
  },
  relieved: {
    label: '松一口气',
    channels: { ...eyes(-1), eyeSmile: 0.8, browY: 0.25, browAngle: 0.5, mouthForm: 0.5, mouthOpen: 0.25, headY: -0.2, bodyY: -0.2 },
  },
  puffed: {
    label: '鼓腮生气',
    channels: { puff: 1, ...eyes(-0.1), eyeForm: 0.8, browY: -0.6, browAngle: -0.9, mouthForm: -0.4, press: -1, headX: 0.35, gazeX: -0.5, cheek: 0.4 },
  },
  pout: {
    label: '撅嘴',
    channels: { pucker: -1, mouthForm: -0.3, funnel: 0.2, browY: -0.2, browAngle: 0.3, gazeX: 0.6, gazeY: -0.3, ...eyes(-0.2), headX: -0.25, headY: -0.1, cheek: 0.25 },
  },
  mischief: {
    label: '坏笑',
    channels: { eyeSmile: 0.35, eyeSquint: 0.55, eyeForm: 0.6, browAngle: -0.55, browYL: 0.3, browYR: -0.4, mouthForm: 1, cornerL: 1, cornerR: 0.2, mouthOpen: 0.15, headY: -0.25, headZ: -0.3 },
  },
  wink: {
    label: '单眼眨',
    channels: { eyeOpenR: -1, eyeOpenL: 0.05, browYL: 0.4, browYR: -0.4, mouthForm: 0.9, cheek: 0.3, headZ: 0.4, bodyZ: 0.2 },
  },
  bliss: {
    label: '眯眼享受',
    channels: { ...eyes(-1), eyeSmile: 1, browY: 0.2, browAngle: 0.3, mouthForm: 0.7, cheek: 0.9, headY: 0.15, headZ: 0.3 },
  },
  blank: {
    label: '发呆',
    channels: { ...eyes(-0.2), gazeY: -0.15, ballForm: -0.4, mouthOpen: 0.2, headZ: 0.15, headY: -0.1 },
  },
  yawn: {
    label: '打哈欠',
    channels: { ...eyes(-0.9), eyeSquint: 0.5, browY: 0.4, browAngle: 0.3, mouthOpen: 1, jaw: 0.8, mouthO: 0.8, headY: 0.3, lean: -0.2 },
  },
  dizzy: {
    label: '晕',
    channels: { ...eyes(-0.45), ballForm: -1, mouthForm: -0.3, mouthOpen: 0.35, browY: 0.2, browAngle: 0.6, headY: -0.15 },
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
})

/** A track of one channel: points `[t, value]`, with `t` from 0 to 1. It starts and ends at 0. */
export type Track = ReadonlyArray<readonly [number, number]>

/** The tracks of the motion of the whole character. See `figure-motion.ts` for the units. */
export type BodyTracks = Partial<Record<BodyKey, Track>>

export interface ActionTracks {
  tracks: Partial<Record<Channel, Track>>
  body?: BodyTracks
}

export interface ActionDefinition extends ActionTracks {
  label: string
  durationMs: number
  /** The turn of the body during the action, as steps `[t, degrees]`. 0 is the front. */
  yaw?: ReadonlyArray<readonly [number, number]>
  /** What the action does instead in a pose that has the front only, where she cannot turn. */
  front?: ActionTracks
}

/** Goes to `value`, stays from `from` to `to`, and comes back. */
function hold(value: number, from = 0.25, to = 0.75): Track {
  return [[0, 0], [from, value], [to, value], [1, 0]]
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

function action(
  name: ActionName,
  label: string,
  tracks: ActionDefinition['tracks'],
  body?: BodyTracks,
  extra: Pick<ActionDefinition, 'yaw' | 'front'> = {},
): ActionDefinition {
  return { label, durationMs: ACTION_MS[name], tracks, ...(body ? { body } : {}), ...extra }
}

/** A turn to one side: `side` is -1 for the left and 1 for the right. */
function turn(name: 'turnLeft' | 'turnRight', label: string, side: -1 | 1): ActionDefinition {
  return action(
    name,
    label,
    { headX: hold(0.3 * side), gazeX: hold(0.5 * side) },
    {
      x: keys([0.06, -3 * side], [0.16, 10 * side], [0.8, 10 * side], [0.91, -2 * side]),
      tilt: keys([0.16, 2 * side], [0.8, 2 * side]),
      // A squeeze around the change of direction, out and back.
      sx: keys([0.12, -0.07], [0.22, 0.015], [0.74, 0], [0.82, -0.07], [0.9, 0.015]),
    },
    {
      yaw: [[0.12, 45 * side], [0.82, 0]],
      front: {
        tracks: { headX: hold(side, 0.2, 0.75), bodyX: hold(side, 0.2, 0.75), gazeX: hold(0.9 * side, 0.15, 0.75) },
        body: { x: keys([0.06, -3 * side], [0.2, 16 * side], [0.75, 16 * side], [0.9, -2 * side]), tilt: hold(3 * side, 0.2, 0.75) },
      },
    },
  )
}

export const ACTIONS: Readonly<Record<ActionName, ActionDefinition>> = Object.freeze({
  nod: action('nod', '点头', { headY: [[0, 0], [0.25, -0.75], [0.45, 0.1], [0.7, -0.35], [1, 0]], bodyY: peak(-0.3, 0.25) }, {
    sy: keys([0.12, 0.02], [0.28, -0.07], [0.45, 0.025], [0.7, -0.035]),
    sx: keys([0.28, 0.035], [0.45, -0.01]),
  }),
  nodTwice: action('nodTwice', '连点头', { headY: through(-0.7, 0.05, -0.7, 0.05, -0.4), bodyY: through(-0.25, 0, -0.25, 0) }, {
    sy: keys([0.14, -0.07], [0.3, 0.02], [0.47, -0.07], [0.64, 0.02], [0.8, -0.035]),
    sx: keys([0.14, 0.035], [0.3, -0.01], [0.47, 0.035], [0.64, -0.01], [0.8, 0.02]),
  }),
  shake: action('shake', '摇头', { headX: through(-0.5, 0.45, -0.35, 0.2), bodyX: through(-0.2, 0.18, -0.12) }, {
    x: keys([0.1, 3], [0.25, -10], [0.45, 10], [0.65, -7], [0.82, 4]),
    tilt: keys([0.25, -1], [0.45, 1], [0.65, -0.7]),
  }),
  tiltLeft: action('tiltLeft', '歪头（左）', { headZ: hold(-0.6), bodyZ: hold(-0.2) }, {
    tilt: keys([0.1, 1], [0.28, -5.5], [0.4, -4.5], [0.75, -4.5], [0.9, 0.8]),
    sy: keys([0.1, -0.02], [0.28, 0.015]),
  }),
  tiltRight: action('tiltRight', '歪头（右）', { headZ: hold(0.6), bodyZ: hold(0.2) }, {
    tilt: keys([0.1, -1], [0.28, 5.5], [0.4, 4.5], [0.75, 4.5], [0.9, -0.8]),
    sy: keys([0.1, -0.02], [0.28, 0.015]),
  }),
  lookUp: action('lookUp', '仰头', { headY: hold(0.8), gazeY: hold(0.6), lean: hold(-0.2) }, {
    sy: keys([0.1, -0.03], [0.28, 0.075], [0.4, 0.06], [0.75, 0.06], [0.9, -0.015]),
    sx: keys([0.1, 0.015], [0.28, -0.03], [0.75, -0.025]),
  }),
  lookDown: action('lookDown', '低头', { headY: hold(-0.8), gazeY: hold(-0.6), bodyY: hold(-0.2) }, {
    sy: keys([0.1, 0.02], [0.28, -0.08], [0.4, -0.065], [0.75, -0.065], [0.9, 0.015]),
    sx: keys([0.28, 0.035], [0.75, 0.03]),
  }),
  flinch: action('flinch', '缩一下', { headY: peak(-0.45, 0.2), bodyY: peak(-0.6, 0.2), armL: peak(0.35, 0.2), armR: peak(0.35, 0.2), ...both('eyeOpen', peak(-0.7, 0.2)) }, {
    sy: keys([0.08, 0.02], [0.25, -0.13], [0.45, -0.1], [0.7, 0.03]),
    sx: keys([0.25, -0.08], [0.45, -0.06], [0.7, 0.02]),
  }),
  recoil: action('recoil', '往后躲', { lean: hold(-0.75, 0.2, 0.65), headX: hold(0.3, 0.2, 0.65), headY: hold(0.15, 0.2, 0.65), armL: hold(0.3, 0.2, 0.65) }, {
    x: keys([0.08, -2], [0.22, 11], [0.32, 9], [0.65, 9], [0.85, -1.5]),
    tilt: keys([0.08, -1.5], [0.22, 6], [0.32, 4.5], [0.65, 4.5], [0.85, -1]),
    sy: keys([0.22, -0.07], [0.65, -0.06], [0.85, 0.015]),
    sx: keys([0.22, -0.07], [0.65, -0.06], [0.85, 0.015]),
  }),
  leanIn: action('leanIn', '往前凑', { lean: hold(0.8, 0.3, 0.7), headY: hold(-0.12, 0.3, 0.7), bodyY: hold(0.2, 0.3, 0.7) }, {
    sy: keys([0.12, -0.025], [0.32, 0.09], [0.44, 0.07], [0.7, 0.07], [0.86, -0.012]),
    sx: keys([0.12, -0.025], [0.32, 0.09], [0.44, 0.07], [0.7, 0.07], [0.86, -0.012]),
    tilt: keys([0.32, -1.5], [0.7, -1.5]),
  }),
  lookAround: action('lookAround', '左右张望', {
    headX: [[0, 0], [0.18, -0.6], [0.38, -0.6], [0.58, 0.6], [0.8, 0.6], [1, 0]],
    gazeX: [[0, 0], [0.14, -0.9], [0.38, -0.7], [0.54, 0.9], [0.8, 0.7], [1, 0]],
    bodyX: [[0, 0], [0.25, -0.25], [0.65, 0.25], [1, 0]],
  }, {
    x: keys([0.06, 3], [0.2, -10], [0.38, -10], [0.6, 10], [0.8, 10], [0.92, -2]),
    tilt: keys([0.2, -2], [0.38, -2], [0.6, 2], [0.8, 2]),
  }),
  peek: action('peek', '偷看', { headX: hold(0.3, 0.3, 0.75), gazeX: hold(0.95, 0.2, 0.75), headZ: hold(0.25, 0.3, 0.75), ...both('eyeOpen', hold(-0.2, 0.2, 0.75)) }, {
    x: keys([0.1, -3], [0.3, 11], [0.75, 11], [0.88, -2]),
    tilt: keys([0.3, 4], [0.75, 4]),
    sy: keys([0.3, -0.025], [0.75, -0.025]),
  }),
  hairFlick: action('hairFlick', '甩头', { headX: through(0.6, -0.65, 0.3), headZ: through(0.4, -0.45, 0.15), bodyX: through(0.3, -0.3) }, {
    tilt: keys([0.14, 3], [0.34, -5], [0.58, 4], [0.8, -1.5]),
    x: keys([0.14, 3], [0.34, -5], [0.58, 4], [0.8, -1.5]),
    sy: keys([0.14, -0.03], [0.34, 0.04], [0.58, -0.02]),
  }),
  shiver: action('shiver', '抖一下', {
    bodyX: through(0.35, -0.35, 0.35, -0.35, 0.25, -0.2),
    headZ: through(-0.15, 0.15, -0.15, 0.15, -0.1, 0.1),
    bust: through(0.4, -0.4, 0.4, -0.3),
  }, {
    x: keys([0.1, -9], [0.22, 9], [0.34, -9], [0.46, 9], [0.58, -8], [0.7, 7], [0.82, -5], [0.91, 3]),
    sy: hold(-0.03, 0.1, 0.8),
  }),
  doze: action('doze', '打瞌睡，猛醒', {
    headY: [[0, 0], [0.25, -0.2], [0.6, -0.85], [0.68, 0.3], [0.8, 0], [1, 0]],
    headZ: [[0, 0], [0.6, 0.35], [0.68, 0], [1, 0]],
    ...both('eyeOpen', [[0, 0], [0.2, -0.5], [0.45, -1], [0.62, -1], [0.7, 0.35], [0.85, 0], [1, 0]]),
  }, {
    sy: keys([0.25, -0.025], [0.6, -0.09], [0.68, 0.08], [0.76, -0.025], [0.86, 0.015]),
    sx: keys([0.6, 0.045], [0.68, -0.035], [0.76, 0.01]),
    tilt: keys([0.25, 1.5], [0.6, 5], [0.68, -1], [0.8, 0]),
  }),
  yawning: action('yawning', '伸懒腰打哈欠', {
    mouthOpen: hold(1, 0.3, 0.65),
    jaw: hold(0.8, 0.3, 0.65),
    headY: hold(0.45, 0.3, 0.65),
    lean: hold(-0.3, 0.3, 0.65),
    armL: hold(0.6, 0.3, 0.65),
    armR: hold(0.6, 0.3, 0.65),
    ...both('eyeOpen', hold(-0.9, 0.3, 0.7)),
  }, {
    sy: keys([0.14, -0.045], [0.34, 0.09], [0.65, 0.1], [0.8, -0.035], [0.9, 0.012]),
    sx: keys([0.14, 0.025], [0.34, -0.04], [0.65, -0.045], [0.8, 0.02]),
  }),
  deepBreath: action('deepBreath', '深呼吸', { bodyY: [[0, 0], [0.4, 0.45], [0.75, -0.2], [1, 0]], lean: peak(-0.3, 0.4), bust: peak(0.8, 0.4), headY: [[0, 0], [0.4, 0.3], [0.75, -0.2], [1, 0]] }, {
    sy: keys([0.4, 0.07], [0.75, -0.035]),
    sx: keys([0.4, 0.03], [0.75, -0.01]),
  }),
  sway: action('sway', '轻轻左右晃', { bodyZ: through(0.45, -0.45, 0.4, -0.35), headZ: through(-0.25, 0.25, -0.2, 0.2), armL: through(0.2, -0.2, 0.2), armR: through(-0.2, 0.2, -0.2) }, {
    x: keys([0.12, 9], [0.36, -9], [0.6, 9], [0.82, -7]),
    tilt: keys([0.12, 3], [0.36, -3], [0.6, 3], [0.82, -2.5]),
  }),
  tiptoe: action('tiptoe', '踮一下', { bodyY: [[0, 0], [0.35, 0.95], [0.55, 0.8], [0.8, -0.2], [1, 0]], headY: peak(0.25, 0.4), armL: peak(0.3, 0.4), armR: peak(0.3, 0.4) }, {
    sy: keys([0.14, -0.07], [0.38, 0.12], [0.55, 0.1], [0.72, -0.05], [0.86, 0.02]),
    sx: keys([0.14, 0.05], [0.38, -0.06], [0.55, -0.05], [0.72, 0.03]),
  }),
  turnLeft: turn('turnLeft', '转身看左边', -1),
  turnRight: turn('turnRight', '转身看右边', 1),
  dizzySway: action('dizzySway', '眩晕摇晃', { bodyZ: through(0.7, -0.7, 0.55, -0.4, 0.2), headZ: through(-0.45, 0.5, -0.4, 0.3, -0.15), headX: through(0.3, -0.3, 0.25, -0.2) }, {
    // The side and the height run a quarter apart, so the head draws circles.
    x: keys([0.12, 10], [0.37, -10], [0.62, 10], [0.85, -7]),
    tilt: keys([0.12, 4], [0.37, -4], [0.62, 4], [0.85, -2.5]),
    sy: keys([0.25, -0.06], [0.5, 0.05], [0.75, -0.04]),
    sx: keys([0.25, 0.04], [0.5, -0.03], [0.75, 0.025]),
  }),
  stretch: action('stretch', '伸展身子', {
    armL: hold(1, 0.3, 0.7),
    armR: hold(1, 0.3, 0.7),
    lean: hold(-0.6, 0.3, 0.7),
    headY: hold(0.5, 0.3, 0.7),
    bodyY: hold(0.55, 0.3, 0.7),
    ...both('eyeOpen', hold(-1, 0.3, 0.7)),
  }, {
    sy: keys([0.14, -0.05], [0.36, 0.13], [0.45, 0.12], [0.7, 0.12], [0.84, -0.045], [0.93, 0.015]),
    sx: keys([0.14, 0.035], [0.36, -0.07], [0.7, -0.07], [0.84, 0.03]),
  }),
  crouch: action('crouch', '小蹲', { bodyY: peak(-0.7, 0.4), lean: peak(0.25, 0.4), bust: through(-0.5, 0.25) }, {
    sy: keys([0.35, -0.13], [0.7, 0.035]),
    sx: keys([0.35, 0.09], [0.7, -0.02]),
  }),
  deepCrouch: action('deepCrouch', '深蹲再站直', {
    bodyY: [[0, 0], [0.18, -1], [0.55, -0.95], [0.82, 0.2], [1, 0]],
    lean: hold(0.7, 0.18, 0.55),
    headY: hold(-0.6, 0.18, 0.55),
    armL: hold(0.5, 0.18, 0.55),
    armR: hold(0.5, 0.18, 0.55),
  }, {
    sy: keys([0.18, -0.24], [0.35, -0.2], [0.55, -0.22], [0.82, 0.07], [0.92, -0.02]),
    sx: keys([0.18, 0.16], [0.35, 0.13], [0.55, 0.14], [0.82, -0.045]),
  }),
  bow: action('bow', '鞠躬', { lean: hold(1, 0.3, 0.65), bodyY: hold(-0.6, 0.3, 0.65), headY: hold(-0.7, 0.3, 0.65), ...both('eyeOpen', hold(-0.8, 0.3, 0.65)) }, {
    sy: keys([0.1, 0.025], [0.3, -0.14], [0.65, -0.14], [0.85, 0.025]),
    sx: keys([0.3, 0.045], [0.65, 0.045]),
  }),
  glanceLeft: action('glanceLeft', '眼睛跟一下（左）', { gazeX: hold(-1, 0.25, 0.7), headX: hold(-0.2, 0.3, 0.7) }),
  glanceRight: action('glanceRight', '眼睛跟一下（右）', { gazeX: hold(1, 0.25, 0.7), headX: hold(0.2, 0.3, 0.7) }),
  blink: action('blink', '眨眼', both('eyeOpen', peak(-1))),
  blinkSlow: action('blinkSlow', '慢眨眼', both('eyeOpen', hold(-1, 0.35, 0.6))),
  blinkDouble: action('blinkDouble', '连眨两下', both('eyeOpen', [[0, 0], [0.2, -1], [0.45, 0], [0.7, -1], [1, 0]])),
})
