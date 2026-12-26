/**
 * Which drawn features a face has, and how one gives way to the next. The performer blends the channels of
 * two faces, but two mouths cannot be blended: so there is one mouth and one pair of eyes at a time. The one
 * that is on shrinks or shuts, the next one takes its place and grows, with a small swing past its size.
 *
 * A face of this table is also a face of `performance-data.ts`: its channels make the old face that is
 * nearest to it. Where the drawn features cannot show, she has that face.
 *
 * It does not touch the page or Live2D, so a test can run it. `drawn-face-layer.ts` puts the result on a model.
 */

import type { ActionName, FaceName } from '../../shared/performances'
import type { ExtraPart, EyePart, MouthPart } from './drawn-face-art'

import { POP_MS } from './drawn-face-art'

export interface DrawnFaceDefinition {
  mouth?: MouthPart
  eyes?: EyePart
  extras?: ReadonlyArray<Exclude<ExtraPart, 'pop'>>
}

export const DRAWN_FACES: Readonly<Partial<Record<FaceName, DrawnFaceDefinition>>> = Object.freeze({
  catSmile: { mouth: 'cat', eyes: 'slit', extras: ['blush'] },
  catSmug: { mouth: 'cat' },
  catPlead: { mouth: 'cat', eyes: 'teary' },
  catGiggle: { mouth: 'catFang' },
  tongueOut: { mouth: 'tongue' },
  starEyes: { eyes: 'star' },
  heartEyes: { eyes: 'heart', extras: ['blush'] },
  scrunch: { eyes: 'scrunch' },
  dizzy: { eyes: 'spiral' },
  beanStare: { mouth: 'triangle', eyes: 'bean' },
  teary: { eyes: 'teary' },
  drool: { mouth: 'drool' },
  flustered: { mouth: 'wavy', eyes: 'bean', extras: ['gloom'] },
  snooze: { extras: ['bubble'] },
})

/** What of the eyes of the art a drawn eye takes the place of. */
export type EyeCover = 'none' | 'irises' | 'all'
export const EYE_COVER: Readonly<Record<EyePart, EyeCover>> = Object.freeze({
  star: 'none',
  slit: 'none',
  heart: 'irises',
  teary: 'none',
  scrunch: 'all',
  spiral: 'all',
  bean: 'all',
})

/**
 * The drawn eyes that shut with a blink of hers. The others have no lids to shut, or lie under the lids of
 * the art, as the star and the cat pupil in the iris do.
 */
export const BLINKING_EYES: ReadonlySet<EyePart> = new Set<EyePart>(['heart', 'teary', 'bean'])

/**
 * A drawn eye that is flatter than this gives way to the shut eye of the art, so that there is no frame
 * without eyes: in a change the eyes shut, the others take their place, and those open.
 */
export const CLOSE_AT = 0.3
/** A mouth that changes shrinks to this share of its size and no further, so that there is no frame without one. */
export const MOUTH_FLOOR = 0.5

/** Whether a drawn eye is drawn in a frame. `lids` is how far that eye of hers is open, from 0 to 1. */
export function eyeShows(part: EyePart, size: number, lids: number): boolean {
  return part === 'star' || part === 'slit' ? size > 0 : size * (BLINKING_EYES.has(part) ? lids : 1) >= CLOSE_AT
}

/** The share of its size that a mouth is drawn at, from the size of its slot. */
export function mouthScale(size: number): number {
  return size >= 1 ? size : MOUTH_FLOOR + (1 - MOUTH_FLOOR) * Math.max(0, size)
}

/** The one that is on goes in this time, and the next one comes in the second. Together it is 170 ms. */
export const SWAP_OUT_MS = 70
export const SWAP_IN_MS = 100
/** A face that is weaker than this has no drawn features. */
export const DRAWN_FROM = 0.5
/**
 * The actions that bring a face of their own: the curtsy, the five with her hands, and the cute poses. While one plays that
 * began after a face was asked for, the drawn features of that face are taken back, so hers shows.
 */
export const OWN_FACE_ACTIONS: ReadonlySet<ActionName> = new Set<ActionName>(['curtsy', 'curtsyLight', 'giggle', 'shush', 'readPaper', 'holdTea', 'bigStretch', 'cheeks', 'rubEye', 'crouchWatch', 'cheer'])
/** The time that the moving pictures are drawn at when nothing may move. */
const STILL_MS = 2000
/** The faces that a sleeping one goes to without waking: the bubble only shrinks. */
const ASLEEP: ReadonlySet<FaceName> = new Set<FaceName>(['sleepy', 'snooze', 'yawn'])

/** The pupil of a cat eye narrows from round to a slit in this time, once her eyes are open. */
export const PUPIL_NARROW_MS = 200
/** While the face lasts it widens a little now and then: first after this, then this often, for this long. */
export const PUPIL_WIDEN_FIRST_MS = 2600
export const PUPIL_WIDEN_EVERY_MS = 3400
export const PUPIL_WIDEN_MS = 700
const PUPIL_WIDEN_MOST = 0.7

/** How round the pupil is, `ms` after the cat eyes took their place: 1 is round, 0 is the slit. */
export function pupilRound(ms: number): number {
  const u = Math.max(0, Math.min(1, (ms - SWAP_IN_MS) / PUPIL_NARROW_MS))
  if (u < 1)
    return 1 - u * u * (3 - 2 * u)
  const at = (ms - PUPIL_WIDEN_FIRST_MS) % PUPIL_WIDEN_EVERY_MS
  return ms >= PUPIL_WIDEN_FIRST_MS && at < PUPIL_WIDEN_MS ? PUPIL_WIDEN_MOST * Math.sin(Math.PI * at / PUPIL_WIDEN_MS) : 0
}

/** A mouth or a pair of eyes now. Without `part` it is the one of the art. */
export interface SlotFrame<P> {
  part?: P
  /** The share of its size, from 0 to a little over 1. */
  size: number
}

export interface DrawnFrame {
  mouth: SlotFrame<MouthPart>
  eyes: SlotFrame<EyePart>
  extras: Array<{ part: ExtraPart, size: number, ms: number }>
  /** The clock of the moving pictures of the mouth and the eyes. */
  ms: number
  /** How round the pupil of the cat eyes is, while they are on. */
  pupil?: number
}

export interface DrawnFaceInput {
  nowMs: number
  /** The face that she has now, if it is strong enough. */
  face: FaceName | undefined
  /** The direction that shows can have drawn features. */
  canShow: boolean
  /** The mouth belongs to the speech. */
  speaking: boolean
}

/** Grows past its size and settles. */
function swingIn(u: number): number {
  const t = u - 1
  return 1 + 2.4 * t * t * t + 1.4 * t * t
}

function createSlot<P>() {
  let shown: P | undefined
  let amount = 1
  let leaving = false
  return {
    step(wanted: P | undefined, dt: number): void {
      leaving = wanted !== shown
      if (!leaving) {
        amount = Math.min(1, amount + dt / SWAP_IN_MS)
        return
      }
      amount -= dt / SWAP_OUT_MS
      if (amount <= 0) {
        shown = wanted
        amount = 0
        leaving = false
      }
    },
    frame(swing: boolean): SlotFrame<P> {
      const size = shown !== undefined && !leaving && swing && amount < 1 ? swingIn(amount) : amount
      return shown === undefined ? { size } : { part: shown, size }
    },
    /** The one of the art, at its full size. */
    get atRest(): boolean {
      return shown === undefined && amount >= 1 && !leaving
    },
    get moving(): boolean {
      return leaving || amount < 1
    },
    get shown(): P | undefined {
      return shown
    },
  }
}

export function createDrawnFace(options: { reducedMotion?: boolean } = {}) {
  const mouth = createSlot<MouthPart>()
  const eyes = createSlot<EyePart>()
  const extras = new Map<ExtraPart, { amount: number, startedAt: number, wanted: boolean }>()
  let lastAt: number | undefined
  /** When the cat eyes took their place, and whether their pupil moves now. */
  let slitAt: number | undefined
  let widening = false

  return {
    /** The features of this frame, or `undefined` while she has her own face. */
    step({ nowMs, face, canShow, speaking }: DrawnFaceInput): DrawnFrame | undefined {
      const dt = lastAt === undefined ? 16 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      const definition = canShow && face !== undefined ? DRAWN_FACES[face] : undefined
      // A poke or a start wakes her: the bubble bursts.
      const bubble = extras.get('bubble')
      if (bubble && face !== undefined && !ASLEEP.has(face) && canShow) {
        extras.delete('bubble')
        if (!options.reducedMotion)
          extras.set('pop', { amount: 1, startedAt: nowMs, wanted: true })
      }
      mouth.step(speaking ? undefined : definition?.mouth, dt)
      eyes.step(definition?.eyes, dt)

      const wanted = new Set<ExtraPart>(definition?.extras)
      for (const part of wanted) {
        if (!extras.has(part))
          extras.set(part, { amount: 0, startedAt: nowMs, wanted: true })
      }
      for (const [part, extra] of extras) {
        if (part === 'pop') {
          if (nowMs - extra.startedAt >= POP_MS)
            extras.delete(part)
          continue
        }
        extra.wanted = wanted.has(part)
        extra.amount = extra.wanted ? Math.min(1, extra.amount + dt / SWAP_IN_MS) : extra.amount - dt / SWAP_OUT_MS
        if (extra.amount <= 0 && !extra.wanted)
          extras.delete(part)
      }

      const still = options.reducedMotion === true
      slitAt = eyes.shown === 'slit' ? slitAt ?? nowMs : undefined
      const pupil = slitAt === undefined ? undefined : still ? 0 : pupilRound(nowMs - slitAt)
      widening = pupil !== undefined && !still && (pupil > 0 || nowMs - slitAt! < SWAP_IN_MS + PUPIL_NARROW_MS)
      if (mouth.atRest && eyes.atRest && extras.size === 0)
        return undefined
      return {
        ...(pupil === undefined ? {} : { pupil }),
        mouth: mouth.frame(!still),
        eyes: eyes.frame(!still),
        extras: [...extras].map(([part, extra]) => ({
          part,
          size: Math.max(0, extra.amount),
          ms: still && part !== 'pop' ? STILL_MS : nowMs - extra.startedAt,
        })),
        ms: still ? STILL_MS : nowMs,
      }
    },
    /** Something of it moves fast, and needs the full frame rate. A breath of the bubble does not. */
    get moving(): boolean {
      return mouth.moving || eyes.moving || widening || (eyes.shown === 'spiral' && options.reducedMotion !== true)
        || [...extras].some(([part, extra]) => part === 'pop' || !extra.wanted || extra.amount < 1)
    },
  }
}

export type DrawnFace = ReturnType<typeof createDrawnFace>
