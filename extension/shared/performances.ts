/**
 * The names of what she can do, shared by the main layer (which picks) and the stage (which plays).
 *
 * A face stays for a while. An action runs once and ends where it began. A trigger is something that
 * happened: the main layer picks a face or an action for it, or both (see `main/triggers.ts`). The
 * channel data of each face and action is in `stage/src/performance-data.ts`.
 */

import waveMotion from '../stage/models/natsume/wave/00_front/wave.motion3.json'

export const FACE_NAMES = [
  // The six faces that the art exports.
  'smile',
  'sad',
  'angry',
  'surprised',
  'shy',
  'sleepy',
  // The faces that only this table has.
  'smug',
  'speechless',
  'disgust',
  'aggrieved',
  'worried',
  'puzzled',
  'serious',
  'thinking',
  'expectant',
  'startled',
  'awkward',
  'relieved',
  'puffed',
  'pout',
  'mischief',
  'wink',
  'bliss',
  'blank',
  'yawn',
  'dizzy',
  'squeeze',
  'brace',
  // The faces with drawn features (PRO-1260). `stage/src/drawn-face.ts` says which each one has.
  'catSmile',
  'catSmug',
  'catPlead',
  'catGiggle',
  'tongueOut',
  'starEyes',
  'heartEyes',
  'scrunch',
  'beanStare',
  'teary',
  'drool',
  'flustered',
  'snooze',
] as const
export type FaceName = typeof FACE_NAMES[number]

/** A parameter of the art that moves once in the time of its gesture, as points `[share of that time, value]`. */
export interface GestureCurve {
  parameter: string
  keys: ReadonlyArray<readonly [number, number]>
  /** The art has already sampled the motion. Keep the straight segments between samples. */
  linear?: boolean
  /** A part of the picture and no move, such as the steam of a cup: reduced motion leaves it as it is. */
  still?: boolean
  /** A lift that must reach the mouth even in a randomly smaller play. */
  contact?: boolean
  /** The value while the pose is on the screen and the gesture does not play, when the model starts with another. */
  rest?: number
}

/** Sides are the character's own. Each hand has a wrist, five fingers, spread and a turn of the palm. */
function handParameters(side: 'L' | 'R') {
  return (['Wrist', 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky', 'Spread', 'Shape'] as const)
    .map(part => `ParamHand${side}${part}` as const)
}

export const HAND_PARAMETERS = { L: handParameters('L'), R: handParameters('R') } as const

/** The wave is sampled at 60 Hz. Cubism stores [time, value] followed by [0, time, value] per line. */
function waveCurve(parameter: string): GestureCurve {
  const { Segments: points } = waveMotion.Curves.find(track => track.Id === parameter)!
  const keys: Array<[number, number]> = []
  for (let i = 0; i < points.length; i += 3)
    keys.push([points[i]! / waveMotion.Meta.Duration, points[i + 1]!])
  return { parameter, keys, linear: true }
}

/**
 * How far each curtsy takes the hands of the art up with the corners of her skirt: `ParamCurtsy`, from 0 to 1,
 * at the bottom. The art dips her body by itself (56 px of its canvas at 1, her legs stay), so the knees that
 * her body gives in these two actions (`stage/src/performance-data.ts`) go with these values.
 */
export const CURTSY_REACH = Object.freeze({ curtsy: 0.85, curtsyLight: 0.3 })

/** A curve whose points are in milliseconds of a gesture that stays `ms`. */
function curve(ms: number, parameter: string, ...points: Array<readonly [number, number]>): GestureCurve {
  return { parameter, keys: points.map(([at, value]) => [at / ms, value] as const) }
}

/** What a hand gesture of the art needs. */
export interface GestureDefinition {
  /** The name that the preview shows. */
  label: string
  /** How long it stays, in milliseconds. */
  ms: number
  /** The most of a parameter that the art of the pose can show, either way: degrees of the head, or a share. */
  limits?: Readonly<Record<string, number>>
  /** The parameters of the art that the gesture moves once, with a start, a stop, and a way back. */
  curves?: readonly GestureCurve[]
  /** The older action that plays in its place where the pose cannot show: while she sits or faces aside. */
  fallback?: 'stretch' | 'nod' | 'lookDown' | 'deepBreath' | 'tiltLeft' | 'tiltRight' | 'yawning' | 'hop'
  /** The folder of its models under `stage/models/natsume/`, where that is not its name. */
  suite?: string
  /** How far her upper body goes down to hide the change into and out of the pose. The default is `SWAP_SINK`. */
  sink?: number
  /**
   * One of the cute poses (PRO-1351). It is an extra over its `fallback`, which also plays with reduced motion
   * and where the model did not load. It plays by its own clock, the same each time, and `main/life/cute.ts`
   * says how often she does it by herself.
   */
  cute?: boolean
  /**
   * For a pose that goes on an action with a body of its own. The action starts at once, and the pose shows
   * only if its model is ready at that moment: she does not wait for it. The model loads with the stage and
   * stays. `parameter` goes with how far her knees give, and `reach` has the actions that show the pose,
   * each with the value of the parameter at the bottom.
   */
  knees?: { parameter: string, reach: Readonly<Record<string, number>> }
}

/**
 * The gestures. A gesture is an action and also a pose of the stage with the same name, whose suite is in
 * `stage/models/natsume/<name>/`. A new one is one row here, its move in `stage/src/performance-data.ts`, and
 * that folder.
 */
export const GESTURES = Object.freeze({
  // The elbow follows the art once, together with the lift, wrist and fingers (PRO-1451).
  wave: {
    label: '挥手',
    ms: waveMotion.Meta.Duration * 1000,
    // Beyond these her back hair comes out from under the headband. The chin and the hips have the same.
    limits: { ParamAngleX: 15, ParamAngleY: 12, ParamAngleZ: 10 },
    curves: ['ParamWaveRaise', 'ParamWave', ...HAND_PARAMETERS.L].map(waveCurve),
  },
  chin: { label: '托腮', ms: 8000, limits: { ParamAngleX: 15, ParamAngleY: 12, ParamAngleZ: 10 } },
  hips: { label: '叉腰', ms: 4000, limits: { ParamAngleX: 15, ParamAngleY: 12, ParamAngleZ: 10 } },
  // The hands of PRO-1249. Their curves follow the motion files of the art, but once and with a rest at the
  // ends, and the limits keep out of the picture what breaks in the art beyond them.
  giggle: {
    label: '捂嘴笑',
    ms: 3200,
    limits: { ParamAngleX: 6, ParamAngleY: 6, ParamAngleZ: 6 },
    curves: [
      { ...curve(3200, 'ParamGiggleRaise', [0, 0], [240, 0], [800, 1], [2320, 1], [2920, 0], [3200, 0]), contact: true },
      curve(3200, 'ParamGiggleHand', [0, 0], [800, 0], [980, 0.65], [1250, -0.55], [1600, 0.8], [1980, -0.45], [2180, 0.35], [2320, 0], [3200, 0]),
    ],
  },
  shush: {
    label: '手指放唇前',
    ms: 3400,
    limits: { ParamAngleX: 6, ParamAngleY: 6, ParamAngleZ: 6 },
    curves: [{ parameter: 'ParamShushFinger', keys: ([[0, 0], [480, 0.9], [820, -0.3], [1250, 0.85], [2100, 0.8], [2550, -0.25], [2880, 0], [3400, 0]] as const).map(([ms, value]) => [ms / 3400, value] as const) }],
    fallback: 'nod',
  },
  readPaper: {
    label: '看纸',
    ms: 6400,
    limits: { ParamAngleX: 12, ParamAngleZ: 12 },
    // A page now and then, and not one after another.
    curves: [{ parameter: 'ParamPaperFlip', keys: [[0, 0], [0.22, 0], [0.31, 0.85], [0.42, 0], [0.66, 0], [0.75, -0.8], [0.86, 0], [1, 0]] }],
    fallback: 'lookDown',
  },
  holdTea: {
    label: '捧茶',
    ms: 5200,
    limits: { ParamAngleX: 6, ParamAngleY: 8, ParamAngleZ: 6 },
    curves: [
      { ...curve(5200, 'ParamTeaSip', [0, 0], [930, 0], [1872, 0.87], [2410, 1], [3040, 1], [3980, 0], [5200, 0]), contact: true },
      { ...curve(5200, 'ParamTeaSteam', [0, 0], [832, 1], [1872, 0.35], [2410, 0.08], [3040, 0.05], [3980, 1], [4472, 1], [5200, 0]), still: true, rest: 0 },
    ],
    fallback: 'deepBreath',
  },
  bigStretch: {
    label: '伸懒腰',
    ms: 4200,
    limits: { ParamAngleX: 10, ParamAngleY: 10, ParamAngleZ: 8 },
    curves: [
      { parameter: 'ParamStretch', keys: [[0, 0], [0.12, 0], [0.48, 1], [0.56, 1], [0.98, 0], [1, 0]] },
      // A breath in as the arms go up, and out before they come down.
      { parameter: 'ParamBreath', keys: [[0, 0], [0.42, 1], [0.56, 1], [0.8, 0], [1, 0]], still: true },
    ],
    fallback: 'stretch',
  },
  // The curtsy of PRO-1263, for the actions `curtsy` and `curtsyLight`. Her knees, her lean, and her bow are
  // theirs (`stage/src/performance-data.ts`). The art has her two hands at the corners of her skirt.
  curtsy: {
    label: '提裙礼',
    ms: 1350,
    limits: { ParamAngleX: 8, ParamAngleY: 8, ParamAngleZ: 8 },
    knees: { parameter: 'ParamCurtsy', reach: CURTSY_REACH },
  },
  // The four cute poses of PRO-1351. The curves are the moves that the wiring note of the art describes, as
  // the stage does not play the motion files. The parameters are those of the models: `Cheeks*`, `RubEye*`,
  // `Crouch*`, and `Cheer*`. Where a curve turns her head, the limit holds the turn of the model itself at 0.
  cheeks: {
    label: '双手捧脸',
    ms: 2400,
    cute: true,
    fallback: 'tiltLeft',
    // Her palms are on her cheeks: a turn of the head would take them off.
    limits: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 },
    curves: [
      // To the right of the screen, through the middle to the left, and back.
      curve(2400, 'ParamCheeksTilt', [0, 0], [150, 0], [700, -1], [1600, 0.8], [2200, 0], [2400, 0]),
      curve(2400, 'ParamCheeksGaze', [0, 0], [200, 0], [700, 1], [1900, 1], [2250, 0], [2400, 0]),
      curve(2400, 'ParamCheeksL', [0, 0], [200, 0], [700, 0.5], [1600, -0.4], [2200, 0], [2400, 0]),
      curve(2400, 'ParamCheeksR', [0, 0], [200, 0], [700, -0.4], [1600, 0.5], [2200, 0], [2400, 0]),
    ],
  },
  rubEye: {
    label: '揉眼睛',
    ms: 2600,
    cute: true,
    fallback: 'yawning',
    // Her fist is on her eye.
    limits: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 },
    curves: [
      curve(2600, 'ParamRubEyeTilt', [0, 0], [100, 0], [500, 1], [2100, 1], [2450, 0], [2600, 0]),
      curve(2600, 'ParamRubEyeStroke', [0, 0], [400, 0], [640, 0.9], [920, -0.9], [1200, 0.75], [1480, -0.7], [1760, 0.35], [2000, 0], [2600, 0]),
      curve(2600, 'ParamRubEyeWrist', [0, 0], [400, 0], [640, 0.6], [920, -0.6], [1200, 0.5], [1480, -0.5], [1760, 0.2], [2000, 0], [2600, 0]),
      // The other eye opens slowly, and eases back.
      curve(2600, 'ParamRubEyeOpen', [0, 0], [700, 0], [1600, 1], [1900, 1], [2400, 0], [2600, 0]),
    ],
  },
  // She squats and looks at you (the pose of `crouch`; the action of that name is the dip of a trip). It stays
  // while you are still, and the move of the art is in it once. `pose-anchors.json` says where her head is.
  crouchWatch: {
    label: '蹲着看你',
    ms: 12_000,
    cute: true,
    fallback: 'tiltRight',
    suite: 'crouch',
    // Her upper body goes farther down than for a hand, on the way to and from the squat.
    sink: 0.07,
    // Her chin is on her knees, and the sway and the tilt are those of the art.
    limits: { ParamAngleX: 4, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleZ: 0 },
    curves: [
      curve(12_000, 'ParamCrouchGaze', [0, 0], [300, 0], [900, 1], [11_300, 1], [11_700, 0], [12_000, 0]),
      // One sway, with one tilt of the head in its middle.
      curve(12_000, 'ParamCrouchSway', [0, 0], [2400, 0], [3100, 0.9], [4300, -0.9], [5200, 0], [12_000, 0]),
      curve(12_000, 'ParamCrouchTilt', [0, 0], [3300, 0], [3900, 1], [4700, 1], [5400, 0], [12_000, 0]),
      curve(12_000, 'ParamCrouchGrip', [0, 0], [2400, 0], [3200, 0.6], [4800, 0.6], [5600, 0], [12_000, 0]),
    ],
  },
  cheer: {
    label: '举手欢呼',
    ms: 1800,
    cute: true,
    fallback: 'hop',
    // Her mouth stays shut: the art has a closed smile, and `ParamMouthOpenY` stays 0 with it.
    limits: { ParamAngleX: 6, ParamAngleY: 6, ParamAngleZ: 6, ParamMouthOpenY: 0 },
    curves: [
      // Her arms go up, she comes up on her toes once, smiles, comes down, and lets her arms go.
      curve(1800, 'ParamCheerRaise', [0, 0], [130, 0], [480, 1], [1350, 1], [1650, 0], [1800, 0]),
      curve(1800, 'ParamCheerToe', [0, 0], [450, 0], [750, 1], [950, 1], [1250, 0], [1800, 0]),
      curve(1800, 'ParamCheerSmile', [0, 0], [300, 0], [700, 1], [1400, 1], [1650, 0], [1800, 0]),
      curve(1800, 'ParamCheerWrist', [0, 0], [350, 0], [650, 0.7], [950, -0.5], [1250, 0.3], [1600, 0], [1800, 0]),
    ],
  },
} satisfies Record<string, GestureDefinition>)
export type GestureName = keyof typeof GESTURES
export const GESTURE_NAMES = Object.keys(GESTURES) as GestureName[]

export function isGesture(name: string): name is GestureName {
  return Object.hasOwn(GESTURES, name)
}

/** The folder of the models of a gesture, under `stage/models/natsume/`. */
export function folderOf(name: GestureName): string {
  return (GESTURES[name] as GestureDefinition).suite ?? name
}

export function isCute(name: string): boolean {
  return isGesture(name) && (GESTURES[name] as GestureDefinition).cute === true
}

export function kneesOf(name: GestureName): GestureDefinition['knees'] {
  return (GESTURES[name] as GestureDefinition).knees
}

/** The pose that an action shows, if it has one: a gesture shows its own, and a light form that of the whole one. */
export function gestureOf(action: string): GestureName | undefined {
  return isGesture(action) ? action : GESTURE_NAMES.find(name => Object.hasOwn(kneesOf(name)?.reach ?? {}, action))
}

/** Each action and how long it runs, in milliseconds. */
export const ACTION_MS = Object.freeze({
  ...Object.fromEntries(GESTURE_NAMES.map(name => [name, GESTURES[name].ms])) as Record<GestureName, number>,
  nod: 900,
  nodTwice: 1400,
  shake: 1400,
  tiltLeft: 1500,
  tiltRight: 1500,
  lookUp: 1600,
  lookDown: 1800,
  flinch: 700,
  recoil: 1400,
  leanIn: 1600,
  lookAround: 2800,
  peek: 2200,
  hairFlick: 1800,
  shiver: 1300,
  doze: 3800,
  yawning: 2800,
  deepBreath: 3000,
  sway: 4000,
  tiptoe: 1200,
  turnLeft: 2800,
  turnRight: 2800,
  dizzySway: 3200,
  stretch: 3000,
  crouch: 500,
  deepCrouch: 1500,
  bow: 2300,
  glanceLeft: 900,
  glanceRight: 900,
  // The cute ones (PRO-1247). Each has its own faces in its tracks.
  hop: 1800,
  hopTwice: 2200,
  spin: 2400,
  stepDance: 3400,
  fidget: 2600,
  huffStomp: 2600,
  sneeze: 3800,
  hiccup: 3200,
  popUp: 4000,
  halfHide: 4000,
  nodOff: 4400,
  starryEyes: 3200,
  puffChest: 2800,
  squirm: 3400,
  jumpBack: 2400,
  // The light form of `curtsy`, her answer when you call Raycast (PRO-1262): down, a moment, and up.
  curtsyLight: 1350,
  blink: 220,
  blinkSlow: 700,
  blinkDouble: 520,
})
export type ActionName = keyof typeof ACTION_MS
export const ACTION_NAMES = Object.keys(ACTION_MS) as [ActionName, ...ActionName[]]

/** How fast the preview of the settings can play one thing. */
export const PREVIEW_SPEEDS = [0.25, 0.5, 1] as const
export type PreviewSpeed = typeof PREVIEW_SPEEDS[number]

/**
 * How one play of an action differs from those of her own. With `preview` you asked for it in the settings: it
 * says no word, and it waits for its model however long that takes. `rate` is how fast its time goes.
 */
export interface ActionPlayAs {
  rate?: PreviewSpeed
  preview?: boolean
}

/** A release that is faster than this, in points per second, is a throw. */
export const THROW_SPEED = 400
/** A fall that was faster than this, in points per second, lands hard. */
export const HEAVY_FALL_SPEED = 1600

/** The blinks run beside the other actions, so a blink never stops a nod. */
export const BLINK_ACTIONS: readonly ActionName[] = Object.freeze(['blink', 'blinkSlow', 'blinkDouble'])

export const TRIGGER_NAMES = [
  // What you do to her.
  'tapHead',
  'tapStreak3',
  'tapStreak5',
  'tapBody',
  'rub',
  // What her body does.
  'lifted',
  'liftedAgain',
  'shaken',
  'stillDizzy',
  'airRise',
  'airFall',
  'bump',
  'landLight',
  'landHeavy',
  // What she does after a landing from the air.
  'thrownLight',
  'thrownHeavy',
  'thrownAgain',
  'sitDown',
  'windowClosed',
  'shakenOff',
  // What happens on the desktop.
  'success',
  'failure',
  'unclear',
  'praise',
  'listen',
  'think',
  'waiting',
  'copied',
  'pasted',
  'saved',
  'undo',
  'greet',
  'schedule',
  'meeting',
  'meal',
  'bedtime',
  'sit',
  'tea',
  'focus',
  'focusDone',
  'chargingLow',
  'charging',
  'netDown',
  'netUp',
  'download',
  'screenshot',
  'readPaper',
  'commandSucceeded',
  'commandFailed',
  'volume',
  'unmute',
  'music',
  'screenDim',
  'screenBright',
  // What she does with herself.
  'appeared',
  'resized',
  'moved',
  'hushed',
  'unhushed',
] as const
export type TriggerName = typeof TRIGGER_NAMES[number]

/**
 * The ways in which she moves to a song or during a play, for as long as it lasts. The stage draws them
 * (`stage/src/groove.ts`). `seat` is the one of her seat: her body and legs swing.
 */
export const GROOVE_MOVES = ['nod', 'sway', 'tap', 'shoulder', 'seat', 'step'] as const
export type GrooveMove = typeof GROOVE_MOVES[number]

/** What she does with a song and with osu! (`main/life/accompany.ts`), each one by itself, for a look at it. */
export const ACCOMPANY_ACTS = [
  'music.start',
  'music.change',
  'music.pause',
  'music.big',
  'music.stop',
  /** Whether she keeps the beat of the sound, for a comparison: it starts on. */
  'beats.on',
  'beats.off',
  'osu.select',
  'osu.play',
  'osu.pass',
  'osu.passLong',
  'osu.comeback',
  'osu.fail',
  'osu.failQuiet',
  'osu.failCare',
  'osu.peek',
  'osu.wait',
  'osu.stop',
] as const
export type AccompanyAct = typeof ACCOMPANY_ACTS[number]

/** The names that the `act` command takes: a trigger, `face.<face>`, `action.<action>`, or one of `ACCOMPANY_ACTS`. */
export const ACT_NAMES: readonly string[] = Object.freeze([
  ...TRIGGER_NAMES,
  ...FACE_NAMES.map(name => `face.${name}`),
  ...ACTION_NAMES.map(name => `action.${name}`),
  ...ACCOMPANY_ACTS,
])

/** Names that other parts of the desktop use for the same face. */
export const FACE_ALIASES: Readonly<Record<string, FaceName>> = Object.freeze({
  happy: 'smile',
  surprise: 'surprised',
  tired: 'sleepy',
  sleep: 'sleepy',
  mad: 'angry',
  blush: 'shy',
})

const neutralNames = new Set(['neutral', 'default', 'none', 'normal', 'reset', ''])

/** The face of a name, `neutral` for the plain face, or `undefined` for a name that is no face. */
export function resolveFaceName(requested: string): FaceName | 'neutral' | undefined {
  const wanted = requested.trim().toLowerCase()
  if (neutralNames.has(wanted))
    return 'neutral'
  const key = Object.hasOwn(FACE_ALIASES, wanted) ? FACE_ALIASES[wanted]! : wanted
  // Some names have capital letters, and a caller may write any of them.
  return FACE_NAMES.find(name => name.toLowerCase() === key.toLowerCase())
}

/** How long a face stays when nothing says otherwise, in milliseconds. */
export const FACE_HOLD_DEFAULT_MS = 8000

/** The comic marks that the stage draws beside her head. `stage/src/symbol-art.ts` draws them. */
export const SYMBOL_NAMES = [
  'vein',
  'sweat',
  'sweatBig',
  'question',
  'exclaim',
  'exclaimDouble',
  'heart',
  'flower',
  'sparkle',
  'swirl',
  'zzz',
  'gloom',
  'tear',
  'blush',
  'ellipsis',
  'note',
  'bulb',
  'sigh',
  'crack',
  'focus',
  'scribble',
  // The marks of a flight.
  'stars',
  'speedLines',
  'dust',
] as const
export type SymbolName = typeof SYMBOL_NAMES[number]

/** The marks of a face, at most two, or why the face has none. */
export type FaceSymbols = readonly [SymbolName] | readonly [SymbolName, SymbolName] | { readonly none: string }

export const FACE_SYMBOLS: Readonly<Record<FaceName, FaceSymbols>> = Object.freeze({
  smile: { none: '浅浅的微笑不画记号，小花留给特别开心的时候' },
  sad: ['tear'],
  angry: ['vein'],
  surprised: ['exclaim'],
  shy: ['blush'],
  sleepy: ['zzz'],
  smug: ['sparkle'],
  speechless: ['sweatBig'],
  disgust: ['gloom'],
  aggrieved: ['tear'],
  worried: ['sweat'],
  puzzled: ['question'],
  serious: ['focus'],
  thinking: ['ellipsis'],
  expectant: ['sparkle'],
  startled: ['exclaimDouble', 'crack'],
  awkward: ['sweat'],
  relieved: ['sigh'],
  puffed: ['vein', 'sigh'],
  pout: ['scribble'],
  mischief: ['note'],
  wink: ['heart'],
  bliss: ['note', 'heart'],
  blank: { none: '发呆是待机时的出神，没有要强调的情绪' },
  yawn: ['zzz'],
  dizzy: ['swirl'],
  squeeze: ['crack'],
  brace: ['sweat'],
  catSmile: ['flower'],
  catSmug: ['sparkle'],
  catPlead: { none: '泪汪汪的大眼已经说明了' },
  catGiggle: ['note'],
  tongueOut: { none: '吐舌头本身就是记号' },
  starEyes: ['sparkle'],
  heartEyes: ['heart'],
  scrunch: ['crack'],
  beanStare: ['ellipsis'],
  teary: { none: '眼泪画在脸上了' },
  drool: { none: '口水画在嘴角了' },
  flustered: ['sweat'],
  snooze: ['zzz'],
})

/** An action that says something by itself. */
export const ACTION_SYMBOLS: Readonly<Partial<Record<ActionName, SymbolName>>> = Object.freeze({
  doze: 'zzz',
})
