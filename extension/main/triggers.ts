/**
 * The table of what happens -> what she does. Each trigger has some candidates, and the director picks one
 * of them at random, never the one of the time before. The names of the faces and actions are those of
 * `shared/performances.ts`.
 */

import type { ActionName, FaceName, SymbolName, TriggerName } from '../shared'

/** A higher one stops a lower one. What her body does comes first, then your hand, then the desktop, then herself. */
export const PRIORITY = Object.freeze({ idle: 0, desktop: 1, user: 2, body: 3 })
export type Priority = typeof PRIORITY[keyof typeof PRIORITY]

export interface Performance {
  face?: FaceName
  action?: ActionName
  /** How strong the face is, from 0.1 to 1. The default is 1. */
  intensity?: number
  /** How long the face stays. The default is the one of the stage. */
  holdMs?: number
  /** The face comes with no comic mark. */
  plain?: boolean
  /** A comic mark that comes with no face, or beside a plain one. */
  mark?: SymbolName
}

export interface Trigger {
  priority: Priority
  candidates: readonly [Performance, Performance, ...Performance[]]
}

function user(...candidates: Trigger['candidates']): Trigger {
  return { priority: PRIORITY.user, candidates }
}
function body(...candidates: Trigger['candidates']): Trigger {
  return { priority: PRIORITY.body, candidates }
}
function desktop(...candidates: Trigger['candidates']): Trigger {
  return { priority: PRIORITY.desktop, candidates }
}

/** A face of a held or thrown body stays until the body is down. The director ends it then. */
const WHILE_ALOFT_MS = 60_000
/** A rub keeps the face for this long after its last stroke, and then it fades. */
export const RUB_HOLD_MS = 2500

export const TRIGGERS: Readonly<Record<TriggerName, Trigger>> = Object.freeze({
  // What you do to her.
  tapHead: user({ face: 'shy' }, { face: 'bliss', action: 'tiltLeft' }, { face: 'shy', action: 'tiltRight' }),
  tapStreak3: user({ face: 'speechless' }, { face: 'speechless', action: 'lookUp' }),
  tapStreak5: user({ face: 'disgust', action: 'recoil' }, { face: 'disgust', action: 'shake' }, { face: 'puffed', action: 'hips' }),
  tapBody: user({ face: 'smile' }, { face: 'puzzled', action: 'tiltLeft' }, { face: 'smile', action: 'leanIn' }),
  rub: user({ face: 'bliss', holdMs: RUB_HOLD_MS }, { face: 'shy', action: 'sway', holdMs: RUB_HOLD_MS }),

  // What her body does.
  lifted: body({ face: 'startled', holdMs: WHILE_ALOFT_MS }, { face: 'surprised', holdMs: WHILE_ALOFT_MS }),
  liftedAgain: body({ face: 'puffed', holdMs: WHILE_ALOFT_MS }, { face: 'speechless', holdMs: WHILE_ALOFT_MS }),
  shaken: body({ face: 'dizzy', action: 'dizzySway', holdMs: WHILE_ALOFT_MS }, { face: 'dizzy', action: 'sway', holdMs: WHILE_ALOFT_MS }),
  stillDizzy: body({ face: 'dizzy', action: 'dizzySway', holdMs: 4000 }, { face: 'dizzy', action: 'sway', holdMs: 4000 }),
  // The body in the air and at a landing is moved by the stage (`stage/src/flight.ts`). Here are its face and
  // its marks: the face brings no mark of its own, so that the marks stay few.
  airRise: body({ face: 'surprised', holdMs: WHILE_ALOFT_MS, plain: true }, { face: 'startled', holdMs: WHILE_ALOFT_MS, plain: true }),
  airFall: body({ face: 'worried', holdMs: WHILE_ALOFT_MS, plain: true, mark: 'speedLines' }, { face: 'brace', holdMs: WHILE_ALOFT_MS, plain: true, mark: 'sweat' }),
  // A hit on a side or on the top of the screen while she flies. Her eyes screw up.
  bump: body({ face: 'brace', holdMs: 700, plain: true, mark: 'stars' }, { face: 'squeeze', holdMs: 700, plain: true, mark: 'stars' }),
  // At first she does not know what happened.
  landLight: body({ face: 'surprised', holdMs: 600, plain: true, mark: 'dust' }, { face: 'blank', holdMs: 600, mark: 'dust' }),
  landHeavy: body({ face: 'blank', holdMs: 1400, mark: 'dust' }, { face: 'dizzy', holdMs: 1400, mark: 'dust' }),
  thrownLight: body({ face: 'smug', holdMs: 2500 }, { face: 'relieved', holdMs: 2500 }),
  thrownHeavy: body({ face: 'puffed', holdMs: 3000 }, { face: 'angry', holdMs: 3000 }, { face: 'angry', action: 'hips' }),
  thrownAgain: body({ face: 'dizzy', action: 'dizzySway', holdMs: 3500 }, { face: 'puffed', action: 'shake', holdMs: 3000 }),
  sitDown: body({ face: 'relieved', holdMs: 2500 }, { face: 'relieved', action: 'deepBreath', holdMs: 3000 }),
  windowClosed: body({ face: 'surprised', action: 'flinch' }, { face: 'startled', action: 'recoil' }),
  shakenOff: body({ face: 'angry', action: 'shake' }, { face: 'puffed' }, { face: 'angry', action: 'hips' }),

  // What happens on the desktop.
  success: desktop({ face: 'smile', action: 'nod' }, { face: 'smug' }, { face: 'smile' }),
  failure: desktop({ face: 'aggrieved', action: 'lookDown' }, { face: 'sad', action: 'lookDown' }, { face: 'aggrieved', action: 'hips' }),
  unclear: desktop({ face: 'puzzled', action: 'tiltLeft' }, { face: 'puzzled', action: 'tiltRight' }),
  praise: desktop({ face: 'shy' }, { face: 'smug', action: 'tiltRight' }, { face: 'smile', action: 'tiptoe' }),
  listen: desktop({ face: 'serious', action: 'leanIn' }, { face: 'expectant', action: 'leanIn' }),
  think: desktop({ face: 'thinking', action: 'lookUp' }, { face: 'thinking', action: 'tiltRight' }, { face: 'thinking', action: 'chin' }),
  waiting: desktop({ face: 'thinking', holdMs: 20_000 }, { face: 'thinking', action: 'tiltLeft', holdMs: 20_000 }, { face: 'thinking', action: 'chin', holdMs: 20_000 }),
  copied: desktop({ action: 'glanceLeft' }, { action: 'glanceRight' }, { action: 'nod' }),
  pasted: desktop({ action: 'nod' }, { action: 'glanceRight' }, { action: 'glanceLeft' }),
  saved: desktop({ face: 'relieved', holdMs: 2500 }, { action: 'nod' }),
  undo: desktop({ face: 'awkward', holdMs: 3000 }, { face: 'mischief', action: 'peek', holdMs: 3000 }),
  greet: desktop({ face: 'expectant', action: 'leanIn' }, { face: 'smile', action: 'tiptoe' }, { face: 'wink', action: 'tiltRight' }, { face: 'smile', action: 'wave' }),
  schedule: desktop({ face: 'serious', action: 'lookUp' }, { face: 'serious', action: 'nod' }),
  meeting: desktop({ face: 'serious', action: 'bow' }, { face: 'smile', action: 'bow' }),
  meal: desktop({ face: 'expectant', action: 'sway' }, { face: 'smile', action: 'leanIn' }),
  bedtime: desktop({ face: 'sleepy', action: 'yawning' }, { face: 'yawn', action: 'doze' }),
  sit: desktop({ face: 'worried', action: 'stretch' }, { face: 'serious', action: 'deepBreath' }),
  tea: desktop({ face: 'relieved', action: 'deepBreath' }, { face: 'smile', action: 'tiltLeft' }),
  focus: desktop({ face: 'serious', action: 'nod' }, { face: 'serious', action: 'leanIn' }),
  chargingLow: desktop({ face: 'relieved', action: 'deepBreath' }, { face: 'worried', action: 'nod' }),
  charging: desktop({ face: 'smile', action: 'nod' }, { face: 'relieved' }),
  netDown: desktop({ face: 'worried', action: 'lookAround' }, { face: 'puzzled', action: 'tiltLeft' }),
  netUp: desktop({ face: 'relieved' }, { face: 'smile', action: 'nod' }),
  download: desktop({ face: 'expectant', action: 'peek' }, { face: 'smile', action: 'nod' }),
  screenshot: desktop({ face: 'wink', action: 'tiltRight' }, { face: 'surprised', action: 'flinch', holdMs: 2000 }),
  readPaper: desktop({ face: 'serious', action: 'lookDown' }, { face: 'thinking', action: 'lookDown' }),
  commandSucceeded: desktop({ face: 'smug' }, { face: 'smile', action: 'nodTwice' }),
  commandFailed: desktop({ face: 'disgust' }, { face: 'speechless', action: 'shake' }, { face: 'puffed' }, { face: 'puffed', action: 'hips' }),
  volume: desktop({ action: 'nod' }, { action: 'tiltRight' }),
  unmute: desktop({ face: 'smile' }, { face: 'expectant', action: 'leanIn' }),
  music: desktop({ face: 'bliss', action: 'sway' }, { face: 'smile', action: 'nodTwice' }),
  screenDim: desktop({ face: 'puzzled', action: 'leanIn' }, { face: 'sleepy' }),
  screenBright: desktop({ face: 'squeeze', action: 'flinch', holdMs: 1200 }, { face: 'surprised', action: 'recoil', holdMs: 2000 }),

  // What she does with herself.
  appeared: user({ face: 'smile', action: 'tiptoe' }, { face: 'expectant', action: 'peek' }, { face: 'smile', action: 'wave' }),
  resized: user({ face: 'surprised', action: 'tiptoe', holdMs: 2000 }, { face: 'puzzled', action: 'lookDown', holdMs: 2500 }),
  moved: user({ action: 'nod' }, { face: 'smile', action: 'sway' }),
  // The goodbye before a quiet time. No mark is drawn while she is quiet.
  hushed: user({ face: 'pout', action: 'nod', holdMs: 2000, plain: true }, { face: 'awkward', action: 'tiltLeft', holdMs: 2000, plain: true }),
  unhushed: user({ face: 'smile', action: 'tiptoe' }, { face: 'expectant', action: 'leanIn' }),
})

/** The small actions of an idle time. The sit pose has the front only, so she does not turn there. */
export const IDLE_STANDING: readonly Performance[] = Object.freeze([
  { action: 'tiltLeft' },
  { action: 'tiltRight' },
  { action: 'lookAround' },
  { action: 'peek' },
  { action: 'sway' },
  { action: 'deepBreath' },
  { action: 'tiptoe' },
  { action: 'hairFlick' },
  { action: 'stretch' },
  { action: 'turnLeft' },
  { action: 'turnRight' },
  { face: 'pout', holdMs: 3000 },
  { face: 'smile', holdMs: 3000, intensity: 0.6 },
])
export const IDLE_SITTING: readonly Performance[] = Object.freeze([
  { action: 'sway' },
  { action: 'lookAround' },
  { action: 'tiltLeft' },
  { action: 'tiltRight' },
  { action: 'deepBreath' },
  { action: 'peek' },
  { face: 'relieved', holdMs: 3000 },
])
/** When nothing happened for a while, she is also lost in thought. */
export const IDLE_BORED: readonly Performance[] = Object.freeze([
  { face: 'blank', holdMs: 7000 },
  { face: 'blank', action: 'tiltLeft', holdMs: 6000 },
  { face: 'yawn', action: 'yawning', holdMs: 2600 },
  { face: 'blank', action: 'chin', holdMs: 8000 },
])
/** Late at night she is sleepy. */
export const IDLE_NIGHT: readonly Performance[] = Object.freeze([
  { face: 'sleepy', holdMs: 6000 },
  { face: 'yawn', action: 'yawning', holdMs: 2600 },
  { face: 'sleepy', action: 'doze', holdMs: 4000 },
])
export const IDLE_BLINKS: readonly ActionName[] = Object.freeze(['blink', 'blink', 'blink', 'blinkSlow', 'blinkDouble'])
