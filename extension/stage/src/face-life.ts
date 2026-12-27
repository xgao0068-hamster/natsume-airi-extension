/**
 * What makes a face move like a face. The brows go first, the eyes after them, and the mouth last, and each
 * goes a little past its place and settles. A blush comes up slowly and goes slowly. From one face to another
 * she passes through a face in between. The eyes jump to what she looks at and then adjust, they shut fast and
 * open slowly, and the irises tremble for a moment when something moves her much. It does not touch Live2D,
 * so a test can run it. The performer lays it over the frame.
 */

import type { FaceName } from '../../shared/performances'
import type { Channel, ChannelValues } from './performance-data'
import type { Spring } from './spring'

import { hasSettled, restingSpring, stepSpring } from './spring'

export type FacePart = 'brow' | 'eye' | 'mouth' | 'blush' | 'rest'

/** The part of the face, or `rest` for the head and the body, that a channel belongs to. */
export function facePartOf(channel: Channel): FacePart {
  if (channel === 'cheek')
    return 'blush'
  if (channel.startsWith('brow'))
    return 'brow'
  if (channel.startsWith('eye') || channel.startsWith('gaze') || channel === 'ballForm')
    return 'eye'
  if (/^(?:mouth|jaw|puff|pucker|shrug|press|funnel|corner)/.test(channel))
    return 'mouth'
  return 'rest'
}

/** When each part starts after the face is asked for, and how stiff its spring is. */
export const FACE_TIMING = Object.freeze({
  brow: { delayMs: 0, omega: 19 },
  rest: { delayMs: 0, omega: 18 },
  eye: { delayMs: 60, omega: 19 },
  mouth: { delayMs: 130, omega: 17 },
})
type SprungPart = keyof typeof FACE_TIMING
const SPRUNG: readonly SprungPart[] = Object.freeze(['brow', 'rest', 'eye', 'mouth'])
/** One small overshoot, of about a twentieth. */
const FACE_DAMPING = 0.7
/**
 * A smile comes and goes slower than the other faces, and goes past nothing that can be seen. The damping
 * stays under 1, where the solution of `spring.ts` divides by zero.
 */
export const SOFT_SMILE = Object.freeze({ pace: 0.6, damping: 0.95 })
export const BLUSH_IN_MS = 900
export const BLUSH_OUT_MS = 1200
const SETTLED = 0.002

function smooth(u: number): number {
  const t = Math.max(0, Math.min(1, u))
  return t * t * (3 - 2 * t)
}

/**
 * How much of one face is on, for each part of it.
 *
 * @param holdMs - A further wait before all parts, while the face in between shows.
 * @param soft - The face is a smile: see `SOFT_SMILE`.
 */
export function createFaceWeights(holdMs = 0, soft = false) {
  const { pace, damping } = soft ? SOFT_SMILE : { pace: 1, damping: FACE_DAMPING }
  const springs = Object.fromEntries(SPRUNG.map(part => [part, restingSpring()])) as Record<SprungPart, Spring>
  /** The changes of the target, oldest first. A part reads the newest one that is old enough for it. */
  let changes: Array<{ at: number, target: number }> = []
  const reached = Object.fromEntries(SPRUNG.map(part => [part, 0])) as Record<SprungPart, number>
  /** The blush goes from one strength to the next, softly, in a time of its own. */
  const blush = { from: 0, to: 0, value: 0, progress: 1 }
  let asked = 0
  let startAt: number | undefined

  return {
    step(target: number, nowMs: number, dtMs: number): void {
      startAt ??= nowMs + holdMs
      if (target !== asked) {
        asked = target
        changes.push({ at: Math.max(nowMs, startAt), target })
      }
      for (const part of SPRUNG) {
        const { delayMs, omega } = FACE_TIMING[part]
        const change = changes.findLast(item => item.at + delayMs <= nowMs)
        reached[part] = change?.target ?? reached[part]
        stepSpring(springs[part], reached[part], dtMs, omega * pace, damping)
      }
      // Older changes than the one that the slowest part reads are done with.
      const oldest = changes.findLastIndex(item => item.at + FACE_TIMING.mouth.delayMs <= nowMs)
      if (oldest > 0)
        changes = changes.slice(oldest)
      if (nowMs < startAt)
        return
      if (blush.to !== asked) {
        blush.from = blush.value
        blush.to = asked
        blush.progress = 0
      }
      blush.progress = Math.min(1, blush.progress + dtMs / (blush.to > blush.from ? BLUSH_IN_MS : BLUSH_OUT_MS))
      blush.value = blush.from + (blush.to - blush.from) * smooth(blush.progress)
    },
    weight(part: FacePart): number {
      if (part === 'blush')
        return blush.value
      return Math.max(0, springs[part].value)
    },
    /** Every part arrived at the target. */
    settled(): boolean {
      if (blush.to !== asked || blush.progress < 1)
        return false
      return SPRUNG.every(part => reached[part] === asked && hasSettled(springs[part], asked, SETTLED))
    },
  }
}

export type FaceWeights = ReturnType<typeof createFaceWeights>

// ---------------------------------------------------------------------------
// From one face to another
// ---------------------------------------------------------------------------

type Mood = 'bright' | 'dark' | 'wide' | 'quiet'

const MOOD: Readonly<Record<FaceName, Mood>> = Object.freeze({
  smile: 'bright',
  sad: 'dark',
  angry: 'dark',
  surprised: 'wide',
  shy: 'quiet',
  sleepy: 'quiet',
  smug: 'bright',
  speechless: 'quiet',
  disgust: 'dark',
  aggrieved: 'dark',
  worried: 'dark',
  puzzled: 'quiet',
  serious: 'quiet',
  thinking: 'quiet',
  expectant: 'bright',
  startled: 'wide',
  awkward: 'quiet',
  relieved: 'bright',
  puffed: 'dark',
  pout: 'dark',
  mischief: 'bright',
  wink: 'bright',
  bliss: 'bright',
  blank: 'quiet',
  yawn: 'quiet',
  dizzy: 'wide',
  squeeze: 'wide',
  brace: 'dark',
  catSmile: 'bright',
  catSmug: 'bright',
  catPlead: 'quiet',
  catGiggle: 'bright',
  tongueOut: 'bright',
  starEyes: 'bright',
  heartEyes: 'bright',
  scrunch: 'wide',
  beanStare: 'quiet',
  teary: 'dark',
  drool: 'quiet',
  flustered: 'wide',
  snooze: 'quiet',
})

/** How long the face in between shows, and how long the new face waits for it. */
export const BRIDGE_MS = 280
export const BRIDGE_LEAD_MS = 90

/** The face in between: a half blink, with the brows on their way. */
export function bridgeLook(from: FaceName, to: FaceName): ChannelValues {
  const [before, after] = [MOOD[from], MOOD[to]]
  const eyes = (value: number): ChannelValues => ({ eyeOpenL: value, eyeOpenR: value })
  if (after === 'wide')
    return { ...eyes(-0.2), browY: -0.12 }
  if (before === 'bright' && after === 'dark')
    return { ...eyes(-0.2), browY: 0.18, mouthOpen: 0.08 }
  if (before === 'dark' && after === 'bright')
    return { ...eyes(-0.2), browY: 0.15, browAngle: 0.1, mouthOpen: 0.1 }
  return { ...eyes(-0.18), browY: 0.08 }
}

/** How much of the face in between shows, from 0 to 1 and back. */
export function bridgeWeight(ageMs: number): number {
  return ageMs <= 0 || ageMs >= BRIDGE_MS ? 0 : Math.sin(Math.PI * ageMs / BRIDGE_MS) ** 2
}

// ---------------------------------------------------------------------------
// The eyes
// ---------------------------------------------------------------------------

/** The faces that move her so much that the light in her eyes trembles. */
const MOVING_FACES: ReadonlySet<FaceName> = new Set<FaceName>(['surprised', 'startled', 'expectant', 'aggrieved', 'worried'])
export const SHIMMER_MS = 1400
const SHIMMER_PERIOD_MS = 110
const SHIMMER_AMPLITUDE = 0.09

/**
 * A tremble of the irises for a moment after a strong face appears. The art has no parameter of its own for the
 * light in the eyes, so the shape of the iris trembles, and the light with it.
 */
export function shimmerAt(face: FaceName, ageMs: number): number {
  if (!MOVING_FACES.has(face) || ageMs < 0 || ageMs >= SHIMMER_MS)
    return 0
  return SHIMMER_AMPLITUDE * (1 - ageMs / SHIMMER_MS) * Math.sin(2 * Math.PI * ageMs / SHIMMER_PERIOD_MS)
}

/** The faces of a surprise. She shakes a little as one of them comes. */
const STARTLING: ReadonlySet<FaceName> = new Set<FaceName>(['surprised', 'startled'])
export const STARTLE_MS = 220
const STARTLE_PERIOD_MS = 74
/** In points of the design window, to each side at the start. */
const STARTLE_REACH = 3.2

/** A short, hard shake to the sides as a surprise comes: how far she is off now, in points of the design window. */
export function startleShake(faces: ReadonlyArray<{ name: FaceName, shownAt: number, idle: boolean, target: number }>, nowMs: number): number {
  for (const face of faces) {
    const age = nowMs - face.shownAt
    if (face.idle || !(face.target > 0) || !STARTLING.has(face.name) || age < 0 || age >= STARTLE_MS)
      continue
    return STARTLE_REACH * face.target * (1 - age / STARTLE_MS) * Math.sin(2 * Math.PI * age / STARTLE_PERIOD_MS)
  }
  return 0
}

/** The share of the way that the eyes jump at once. The rest is a slower adjustment. */
const JUMP_SHARE = 0.84
const JUMP_TAU_MS = 28
const ADJUST_TAU_MS = 230

export function createGazeJump() {
  let jump = { x: 0, y: 0 }
  let adjust = { x: 0, y: 0 }
  return {
    step(to: { x: number, y: number }, dtMs: number): { x: number, y: number } {
      const near = (from: { x: number, y: number }, tau: number) => {
        const share = 1 - Math.exp(-dtMs / tau)
        return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share }
      }
      jump = near(jump, JUMP_TAU_MS)
      adjust = near(adjust, ADJUST_TAU_MS)
      return {
        x: jump.x * JUMP_SHARE + adjust.x * (1 - JUMP_SHARE),
        y: jump.y * JUMP_SHARE + adjust.y * (1 - JUMP_SHARE),
      }
    },
  }
}

/** The time that an eye takes to open all the way. It shuts at once. */
export const EYE_OPEN_MS = 140

/**
 * On the three-quarter and side models the shut lash fades out by 0.06, but the lash painted on the
 * opening eye is still too thin until about 0.12. Reopen a little later to keep small changes around
 * that point from switching the two pictures back and forth. The front has separate moving lashes.
 */
const TURNED_SHUT = 0.12
const TURNED_REOPEN = 0.14

/**
 * Lets an eye shut as fast as it is asked to, and open slowly. It takes the opening that the motions, the face,
 * and the actions gave, so the blink of the idle motion opens slowly too.
 */
export function createEyelid(yawDeg = 0) {
  const turned = Math.abs(yawDeg) === 45 || Math.abs(yawDeg) === 90
  let shut = false
  let shown: number | undefined
  let lastAt = 0
  return {
    step(value: number, nowMs: number): number {
      const dt = Math.max(0, nowMs - lastAt)
      lastAt = nowMs
      shown = shown === undefined || value <= shown ? value : Math.min(value, shown + dt / EYE_OPEN_MS)
      // Only change the picture. The opening must keep advancing even on short frames.
      shut = turned && shown < (shut ? TURNED_REOPEN : TURNED_SHUT)
      return shut ? 0 : shown
    },
  }
}

export type Eyelid = ReturnType<typeof createEyelid>
