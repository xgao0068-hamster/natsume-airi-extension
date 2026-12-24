/**
 * How soft her hair and her clothes are: how fast each part swings, how late each follows, and how much the air
 * and a touch move them. Every number that is meant to be tuned by eye is here, and nowhere else.
 *
 * Angles are in radians. Lengths are in points of the design window, unless a name says otherwise. `omega` is the
 * natural frequency of a spring in radians per second: a higher one follows faster. `damping` under 1 goes past
 * its target before it stops: a lower one stops later.
 */

const DEGREE = Math.PI / 180

/** The pendulum of the hair (see `hair-swing.ts`). */
export interface PendulumFeel {
  shortOmega: number
  longOmega: number
  damping: number
  /** How fast the hair starts to swing, in radians per second, when the head gains one head height per second. */
  kick: number
}

/** `soft` swings once and dies away slowly. `plain` is the quicker swing that she had before PRO-1261. */
export const PENDULUM: Readonly<Record<'soft' | 'plain', Readonly<PendulumFeel>>> = Object.freeze({
  soft: Object.freeze({ shortOmega: 12, longOmega: 9, damping: 0.42, kick: 3.5 }),
  plain: Object.freeze({ shortOmega: 18, longOmega: 13, damping: 0.3, kick: 4.5 }),
})

/** One spring of a row, which follows the one before it (see `follow.ts`). */
export interface Link {
  omega: number
  damping: number
  /** The share of the value before it that it goes to. Above 1 it swings wider. */
  gain: number
}

function link(omega: number, damping: number, gain = 1): Readonly<Link> {
  return Object.freeze({ omega, damping, gain })
}

/** A lock of hair from its root to its tip. Each piece is later than the one above it, and swings wider. */
export const HAIR_CHAIN: Readonly<Record<'back' | 'front', ReadonlyArray<Readonly<Link>>>> = Object.freeze({
  // The long hair behind is slow and heavy.
  back: Object.freeze([link(14, 0.6), link(11, 0.55, 1.15), link(9, 0.5, 1.15), link(8, 0.46, 1.12)]),
  // The fine locks in front are light and quick.
  front: Object.freeze([link(19, 0.6), link(16, 0.55, 1.12), link(14, 0.5, 1.12), link(12.5, 0.46, 1.1)]),
})

/** The depth of each piece of a lock, in the depths at which a lock hangs free (at the ears). */
export const SEGMENT_DEPTHS: readonly number[] = Object.freeze([0.6, 1.3, 2.1, 3])

/** The locks on the left, in the middle, and on the right do not swing in step. */
export const LANES = Object.freeze({
  /** The share of the speed of the chain for the left, the middle, and the right. */
  speed: Object.freeze([0.88, 1, 1.14]) as readonly [number, number, number],
  /** How far to a side of the middle of the head a lane is all of its own, in the same depths as above. */
  span: 1.4,
  /** No lane is farther from the middle one than this, or the triangles between them would tear. */
  apart: 5 * DEGREE,
})

/** The air of the room. It comes in gusts, and between two of them nothing moves at all. */
export const BREEZE = Object.freeze({
  /** A gust and the calm after it, in milliseconds. */
  cycleMs: 11_000,
  gustMs: 7500,
  /** The time of one wave of the hair. */
  waveMs: 2900,
  /** How far the tips of the long hair turn. */
  hair: 1.6 * DEGREE,
  /** The share of that for the locks in front, which are near her face. */
  front: 0.45,
  /** How far the hem of the skirt goes to a side. */
  hem: 0.8,
})

/** The places along the hem, from left to right, that each have a spring of their own. */
export const HEM_COLUMNS = 5
/** Each column of the hem is this late after its neighbor, so that a wave runs along the edge. */
export const HEM_LINK = link(17, 0.6)
/** The frill follows the skirt a beat late, through two springs. */
export const FRILL_CHAIN: ReadonlyArray<Readonly<Link>> = Object.freeze([link(11, 0.5), link(9, 0.42)])
/** The small cloth. The lighter it is, the later it stops. */
export const APRON_LINK = link(12, 0.46)
export const BOW_LINK = link(12, 0.32)
export const CUFF_LINK = link(13, 0.26)
export const LACE_LINK = link(14, 0.21)

/** How far the small cloth goes, at the full swing of the skirt. */
export const SMALL_CLOTH = Object.freeze({
  /** The ripple of the frill. */
  ripple: 2,
  /** The most that the frill and the apron are off the skirt, as a share of the full puff. */
  behind: 0.5,
  /** The share of the lag of the apron that shows. */
  apron: 0.6,
  cuff: 1,
  lace: 0.9,
})

/** The dent of a hand in her hair. */
export const PRESS = Object.freeze({
  depth: 3,
  radius: 34,
  /** It goes down in this time, and comes back in the rest of the whole. */
  downMs: 130,
  wholeMs: 900,
})

/** The kicks of a change of pose, as shares of the natural frequency of the spring that gets them. */
export const POSE_KICKS = Object.freeze({
  /** She sits down: the skirt falls in, and then spreads. */
  seat: Object.freeze({ omega: 9, damping: 0.45, speed: 1.5 }),
  /** She is picked up: the cloth and the hair are drawn down. */
  liftSkirt: 0.6,
  liftHair: 0.7,
})

/**
 * The meshes that get more points in their large triangles (see `mesh-refine.ts`). A wave of the moves above is
 * never shorter than about six times `maxEdge`, in model units.
 */
export const REFINE = Object.freeze({
  names: /^ArtMesh(?:BackHair|FrontHair|Bottomwear)/,
  maxEdge: 0.06,
  /** The most points to add, as a share of all the points of a model. */
  share: 0.1,
})
