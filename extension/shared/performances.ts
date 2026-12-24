/**
 * The names of what she can do, shared by the main layer (which picks) and the stage (which plays).
 *
 * A face stays for a while. An action runs once and ends where it began. A trigger is something that
 * happened: the main layer picks a face or an action for it, or both (see `main/triggers.ts`). The
 * channel data of each face and action is in `stage/src/performance-data.ts`.
 */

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
] as const
export type FaceName = typeof FACE_NAMES[number]

/** What a hand gesture of the art needs. */
export interface GestureDefinition {
  /** The name that the preview shows. */
  label: string
  /** How long it stays, in milliseconds. */
  ms: number
  /** The tilt of the head that goes with it, from -1 to 1. It is also all she does where the pose cannot show. */
  tilt: number
  /** The most that the head turns in this pose, in degrees either way. Beyond it the art opens at the collar. */
  limits?: Readonly<Record<string, number>>
  /** A parameter of the art that the gesture moves, as points `[t, value]` of one period. */
  swing?: { parameter: string, periodMs: number, keys: ReadonlyArray<readonly [number, number]> }
}

/**
 * The gestures. A gesture is an action and also a pose of the stage with the same name, whose suite is in
 * `stage/models/natsume/<name>/`. A new one is one row here and that folder.
 */
export const GESTURES = Object.freeze({
  // The curve is the one of `wave.motion3.json` of the art, with the time as a share of its period.
  wave: { label: '挥手', ms: 3000, tilt: 0.65, swing: { parameter: 'ParamWave', periodMs: 1500, keys: [[0, 0], [0.147, 1], [0.347, -1], [0.547, 1], [0.747, -0.9], [0.9, 0.45], [1, 0]] } },
  chin: { label: '托腮', ms: 8000, tilt: -0.65, limits: { ParamAngleX: 15, ParamAngleY: 12, ParamAngleZ: 10 } },
  hips: { label: '叉腰', ms: 4000, tilt: 0.65 },
} satisfies Record<string, GestureDefinition>)
export type GestureName = keyof typeof GESTURES
export const GESTURE_NAMES = Object.keys(GESTURES) as GestureName[]

export function isGesture(name: string): name is GestureName {
  return Object.hasOwn(GESTURES, name)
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
  hairFlick: 900,
  shiver: 900,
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
  bow: 1800,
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
  blink: 220,
  blinkSlow: 700,
  blinkDouble: 520,
})
export type ActionName = keyof typeof ACTION_MS
export const ACTION_NAMES = Object.keys(ACTION_MS) as [ActionName, ...ActionName[]]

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
export const GROOVE_MOVES = ['nod', 'sway', 'tap', 'shoulder', 'seat'] as const
export type GrooveMove = typeof GROOVE_MOVES[number]

/** What she does with a song and with osu! (`main/life/accompany.ts`), each one by itself, for a look at it. */
export const ACCOMPANY_ACTS = [
  'music.start',
  'music.change',
  'music.pause',
  'music.big',
  'music.stop',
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
  return FACE_NAMES.find(name => name === key)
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
  smile: ['flower'],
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
})

/** An action that says something by itself. */
export const ACTION_SYMBOLS: Readonly<Partial<Record<ActionName, SymbolName>>> = Object.freeze({
  doze: 'zzz',
})
