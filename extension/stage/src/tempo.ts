/**
 * How fast an action goes between two points of a track: the speed curves, as data.
 *
 * The points of `performance-data.ts` say where a part is and when. The curves here say how it gets
 * there, so a change of the rhythm moves no point, and the cues and the turns of an action stay in time.
 * A step of a track is one of three kinds:
 *
 * - `windUp`: the small move the other way before the real one. Slow at both ends.
 * - `strike`: a move away from where it is. It starts slowly, goes fast, arrives, and holds a beat.
 * - `settle`: the way back to the rest. It leaves at once and ends softly.
 *
 * The `lead` tempo is for an action that must show at once after a click: its strike leaves at once too,
 * and holds no beat.
 *
 * No step runs at a constant speed, and no track uses one curve for all of its steps, apart from the
 * actions of the `even` tempo: a breath, a sway, and a tremor are even by nature.
 */

import type { ActionName } from '../../shared/performances'
import type { Track } from './performance-data'

/** From 0 at the start of a step to 1 at its end. It never goes back. */
export type Curve = (u: number) => number

/** Slow at both ends, as each step was before. */
export const smooth: Curve = u => u * u * (3 - 2 * u)

function smoother(u: number): number {
  return u * u * u * (u * (u * 6 - 15) + 10)
}

/** A power below 1 puts the fast part early, and one above 1 puts it late. Both ends stay at rest. */
function skewed(power: number): Curve {
  return u => smoother(u ** power)
}

/** A thing that leaves the ground is fastest at once, and one that comes down is fastest at the end. */
export const rising: Curve = u => 1 - (1 - u) * (1 - u)
export const falling: Curve = u => u * u

export interface Tempo {
  windUp: Curve
  strike: Curve
  settle: Curve
  /** The share of a strike that she holds still after she arrived. */
  beat: number
}

export type TempoName = 'even' | 'soft' | 'snap' | 'lead'

export const TEMPOS: Readonly<Record<TempoName, Tempo>> = Object.freeze({
  even: { windUp: smooth, strike: smooth, settle: smooth, beat: 0 },
  soft: { windUp: smoother, strike: skewed(1.25), settle: skewed(0.75), beat: 0.14 },
  snap: { windUp: smooth, strike: skewed(1.6), settle: skewed(0.7), beat: 0.22 },
  lead: { windUp: smoother, strike: skewed(0.65), settle: skewed(0.75), beat: 0 },
})

/** The tempo of each action. */
export const ACTION_TEMPO: Readonly<Record<ActionName, TempoName>> = Object.freeze({
  wave: 'soft',
  chin: 'soft',
  hips: 'soft',
  giggle: 'soft',
  shush: 'soft',
  readPaper: 'even',
  holdTea: 'even',
  bigStretch: 'soft',
  cheeks: 'even',
  rubEye: 'even',
  crouchWatch: 'even',
  cheer: 'even',
  nod: 'soft',
  nodTwice: 'soft',
  shake: 'soft',
  tiltLeft: 'soft',
  tiltRight: 'soft',
  lookUp: 'soft',
  lookDown: 'soft',
  flinch: 'snap',
  recoil: 'snap',
  leanIn: 'soft',
  lookAround: 'even',
  peek: 'soft',
  hairFlick: 'snap',
  shiver: 'even',
  doze: 'soft',
  yawning: 'soft',
  deepBreath: 'even',
  sway: 'even',
  tiptoe: 'soft',
  turnLeft: 'soft',
  turnRight: 'soft',
  dizzySway: 'even',
  stretch: 'soft',
  crouch: 'snap',
  deepCrouch: 'soft',
  bow: 'soft',
  glanceLeft: 'even',
  glanceRight: 'even',
  hop: 'snap',
  hopTwice: 'snap',
  spin: 'snap',
  stepDance: 'snap',
  fidget: 'snap',
  huffStomp: 'snap',
  sneeze: 'snap',
  hiccup: 'snap',
  popUp: 'snap',
  halfHide: 'soft',
  nodOff: 'soft',
  starryEyes: 'snap',
  puffChest: 'soft',
  squirm: 'soft',
  jumpBack: 'snap',
  curtsy: 'lead',
  curtsyLight: 'lead',
  blink: 'even',
  blinkSlow: 'even',
  blinkDouble: 'even',
})

/** What a step of a track is: the step that ends at the point `index`. */
export function stepKind(track: Track, index: number): 'windUp' | 'strike' | 'settle' {
  const from = track[index - 1]![1]
  const to = track[index]![1]
  if (Math.abs(to) < Math.abs(from) && to * from >= 0)
    return 'settle'
  const next = track[index + 1]?.[1] ?? 0
  return from === 0 && to * next < 0 && Math.abs(next) > Math.abs(to) ? 'windUp' : 'strike'
}

/** How far the step that ends at `index` has come at `u`, from 0 to 1. */
export function stepProgress(tempo: Tempo, track: Track, index: number, u: number): number {
  const kind = stepKind(track, index)
  if (kind !== 'strike')
    return tempo[kind](u)
  return tempo.strike(Math.min(1, u / (1 - tempo.beat)))
}

/** The curve of the step of a lift: she goes up as a thing that was thrown, and comes down as one that falls. */
export function liftProgress(tempo: Tempo, track: Track, index: number, u: number): number {
  if (tempo === TEMPOS.even)
    return smooth(u)
  return track[index]![1] > track[index - 1]![1] ? rising(u) : falling(u)
}
