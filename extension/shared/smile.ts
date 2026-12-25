/**
 * How far she smiles (PRO-1347). Every face that smiles has one of three tiers, and every smile is made
 * from the most of its tier below: change a number here and the look follows. The values are those of the
 * channels of `stage/src/performance-data.ts`, where 1 is the most that a parameter of the art can do.
 *
 * - `daily`: the everyday smile. Her mouth is shut and turns up a little.
 * - `happy`: a little more, and her mouth may open a little.
 * - `delighted`: the faces with the cat mouth, the star eyes, and the like. Small, and they go soon.
 */

import type { FaceName } from './performances'

export type SmileTier = 'daily' | 'happy' | 'delighted'

export interface SmileCap {
  /** How far the corners of the mouth turn up. */
  mouthForm: number
  mouthOpen: number
  /** How far the lower lids come up in a smile. */
  eyeSmile: number
  /** How far the more open of her two eyes may shut. A wink shuts the other one. */
  eyeShut: number
  cheek: number
  /** The tilt of her head, either way. */
  headZ: number
}

export const SMILE_CAPS: Readonly<Record<SmileTier, Readonly<SmileCap>>> = Object.freeze({
  daily: Object.freeze({ mouthForm: 0.5, mouthOpen: 0, eyeSmile: 0.33, eyeShut: 0.08, cheek: 0.08, headZ: 0.1 }),
  happy: Object.freeze({ mouthForm: 0.65, mouthOpen: 0.12, eyeSmile: 0.55, eyeShut: 0.45, cheek: 0.2, headZ: 0.15 }),
  delighted: Object.freeze({ mouthForm: 0.75, mouthOpen: 0.2, eyeSmile: 0.65, eyeShut: 0.45, cheek: 0.3, headZ: 0.2 }),
})

/** How much higher her left corner goes than her right one in a smile. So one side comes to half of this over the cap. */
export const LOPSIDED = 0.08

/**
 * Her smirk (smug, mischief, and the hand on her hip) is one-sided on purpose: the most that one side of her
 * mouth comes to in it, the shape of the mouth and that corner together. Both sides taken together stay
 * within the tier.
 */
export const SMIRK_SIDE_CAP = 0.85

/**
 * The faces that smile. Shy, awkward, pleading, and drooling turn the mouth up too, but they say something
 * else, and are as they were.
 */
export const SMILE_TIERS: Readonly<Partial<Record<FaceName, SmileTier>>> = Object.freeze({
  smile: 'daily',
  bliss: 'happy',
  smug: 'happy',
  mischief: 'happy',
  wink: 'happy',
  expectant: 'happy',
  relieved: 'happy',
  catSmile: 'delighted',
  catSmug: 'delighted',
  catGiggle: 'delighted',
  tongueOut: 'delighted',
  starEyes: 'delighted',
  heartEyes: 'delighted',
})

/** How long a delighted face stays at most where the main layer picks it for something that happened. */
export const DELIGHTED_HOLD_MS = 4000
