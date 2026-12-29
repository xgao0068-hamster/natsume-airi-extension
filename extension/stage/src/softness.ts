/**
 * How soft her hair and her clothes are: how fast each part swings, how late each follows, and how much the air
 * and a touch move them. Every number that is meant to be tuned by eye is here, and nowhere else.
 *
 * Angles are in radians. Lengths are in points of the design window, unless a name says otherwise. `omega` is the
 * natural frequency of a spring in radians per second: a higher one follows faster. `damping` under 1 goes past
 * its target before it stops: a lower one stops later.
 */

import type { PoseId } from './pose'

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

/**
 * The springs of the skirt (see `cloth-swing.ts`). `puff` is how far it is blown out, from -1 to 1, and `sway` how
 * far the hem goes to a side. Only real movement kicks them: a hop, a slide, her upper body going down or aside,
 * a turn to another direction, and the speed of the window. A damping of 0.5 goes past once, and what swings
 * back after that is too small to see.
 */
export const SKIRT = Object.freeze({
  /** A lower omega is slower and lighter: it comes half a beat late. */
  puffOmega: 11,
  puffDamping: 0.5,
  swayOmega: 10,
  swayDamping: 0.5,
  /** The speed of puff that one point per second of change of her belt up or down gives. */
  puffKick: 0.06,
  /** The same for sway, to a side, in points of the design window. */
  swayKick: 0.3,
  /** A stop on the way down presses it with no more than this share of the hardest kick, so it covers her softly. */
  coverKick: 0.5,
  /** A kick comes in over about this long, so that no frame jumps. */
  kickMs: 60,
  /**
   * The springs go on in steps of this length, in milliseconds, and a frame shows the place between the last
   * two, so the skirt swings the same at every refresh rate.
   */
  stepMs: 2,
  /** A change of direction by this angle of the hair or more gives the whole of the two kicks below. */
  turnFull: 14 * DEGREE,
  /** How hard a change of direction blows it out, and swings the hem, as shares of the omega of each. */
  turnPuff: 0.7,
  turnSway: 2.6,
  /** A skirt that is blown out, as in a curtsy, gets this much of its share, for what the slow coming in takes. */
  swell: 1.35,
  /**
   * The upper body turns at the belt, so the belt stays and gives no kick. So the change of the turn kicks the
   * sway itself: this much speed for each radian, the other way. A larger number swings the hem further behind.
   */
  leanKick: 1150,
  /** A turn slower than this, in radians per second, does not keep the skirt drawn at the full rate. */
  leanSeen: 0.03,
  /**
   * How long the skirt takes to go from the springs of the stage to the physics of the model, and back, in
   * milliseconds: when a quiet time or a game begins, or the skirt is switched off, nothing jumps.
   */
  handoverMs: 400,
})

/**
 * Where the stage swings the skirt, this much of what the physics of the model writes to the skirt stays. The
 * physics of the art has little damping and rang on for seconds under the springs of the stage (PRO-1345).
 */
export const MODEL_SKIRT_SHARE = 0

/** The places along the hem, from left to right, that each have a spring of their own. */
export const HEM_COLUMNS = 5
/** Each column of the hem is this late after its neighbor, so that a wave runs along the edge. */
export const HEM_LINK = link(17, 0.7)
/** The frill follows the skirt a beat late, through two springs. */
export const FRILL_CHAIN: ReadonlyArray<Readonly<Link>> = Object.freeze([link(13, 0.7), link(11, 0.65)])
/** The small cloth. The lighter it is, the later it stops, but none of it shakes. */
export const APRON_LINK = link(12, 0.62)
export const BOW_LINK = link(12, 0.58)
export const CUFF_LINK = link(13, 0.55)
export const LACE_LINK = link(14, 0.55)

/**
 * A skirt that is off its rest by less than this moves by under half a point, which is not seen at the rate of
 * her breathing: it no longer asks for the frames of a motion. `puff` is from -1 to 1, and `sway` is in points
 * of the design window. A speed that counts is ten times as much in a second.
 */
export const CLOTH_SEEN = Object.freeze({ puff: 0.06, sway: 0.5 })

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
  seat: Object.freeze({ omega: 9, damping: 0.55, speed: 1.7 }),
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

// Relative RGB light on the hair alone, measured against the standing front. The back
// shows more dark hair and the sides catch more of the warm light in the outer locks.
type HairLight = readonly [number, number, number]
const directionFill: Partial<Record<number, { day: HairLight, evening: HairLight, night: HairLight }>> = {
  45: { day: [0.002, 0.006, -0.013], evening: [0.017, 0.02, -0.004], night: [-0.016, -0.005, -0.02] },
  90: { day: [0.003, 0.012, 0.015], evening: [-0.032, -0.008, 0.002], night: [0.028, 0.03, 0.015] },
  180: { day: [0.060, 0.045, 0.017], evening: [0.073, 0.059, 0.03], night: [0.061, 0.052, 0.031] },
}

// The shorter or partly covered locks of these poses show more of the bright crown.
const poseFill: Partial<Record<PoseId, HairLight>> = {
  fall_flail: [-0.027, -0.025, -0.023],
  bigStretch: [-0.016, -0.024, -0.026],
  crouchWatch: [-0.093, -0.084, -0.085],
}

/**
 * The light on her hair and cloth (see `material-light.ts`). Every strength, width, and color of it is here.
 *
 * Places are in head units: one is half of the width of her face, from its middle, with `y` up. Colors are from
 * 0 to 1. A `gain` is the share of its own brightness that a dark texel gets at the middle of the light, so dark
 * lines stay dark next to it and nothing goes over white.
 */
export const SHEEN = Object.freeze({
  /** The soft band that slides over her hair. */
  hair: Object.freeze({
    gain: 0.95,
    fill: Object.freeze(directionFill),
    poseFill: Object.freeze(poseFill),
    color: Object.freeze([1, 0.86, 0.74]) as readonly [number, number, number],
    /** The middle of the band: its height at its brightest place, and how far to a side of the middle that is. */
    height: 1.02,
    lightX: -0.35,
    /** How fast the band comes down to the sides, as the ring of light on a round head does. */
    arc: 0.3,
    /** Half of the thickness of the band, and half of its length. */
    width: 0.3,
    span: 1.9,
    /** The light that is left between two strands, and how ragged the edge of the band is. */
    gap: 0.3,
    ragged: 0.07,
    /** How far the band slides when her head turns all the way, to a side and up or down. */
    slideX: 0.75,
    slideY: 0.3,
    /** How much of the tilt of her head the band does not follow. */
    level: 0.6,
  }),
  /** The satin of a gold bow: a soft glint that crosses it while she turns. */
  bow: Object.freeze({
    gain: 0.55,
    color: Object.freeze([1, 0.97, 0.86]) as readonly [number, number, number],
    width: 0.5,
    /**
     * A turn of this many degrees a second gives the whole glint, and one under the first of them none. It comes
     * fast and goes slowly.
     */
    stillSpeed: 8,
    fullSpeed: 60,
    riseMs: 90,
    fallMs: 450,
  }),
  /** The faint rim of the blue skirt, at its left and right sides. */
  skirt: Object.freeze({
    gain: 0.42,
    color: Object.freeze([0.78, 0.84, 1]) as readonly [number, number, number],
    /** The rim starts at this share of the way from the middle of the skirt to its side. */
    from: 0.55,
  }),
  /**
   * The light from behind, in the tips and the outer locks of her long hair. Its color and strength go with the
   * light of the hour (see `light.ts`): by day, in the evening, and late at night.
   */
  back: Object.freeze({
    day: 0.14,
    evening: 0.36,
    night: 0.08,
    warm: Object.freeze([1, 0.66, 0.4]) as readonly [number, number, number],
    cool: Object.freeze([0.72, 0.8, 1]) as readonly [number, number, number],
    /** The tips start this far under the middle of the face, and the outer locks this far to a side of it. */
    below: 1.2,
    outside: 1.5,
  }),
})

/**
 * Which colors of a texel a light may fall on. A mesh is picked by its name, and then each of its texels by its
 * color, so clothes that are painted into a hair mesh get no light of the hair. A new texture needs no mask: only
 * a new color of her hair, her bow, or her skirt is a change here. Each pair is where a gate starts and where it
 * is all open: `warmth` is red less blue, `hue` is green less blue as a share of the warmth, `blue` is blue less
 * red, `luma` is the brightness. The hair and the gold have the bounds of `hair-paint.ts`.
 */
export const SHEEN_COLORS = Object.freeze({
  hairWarmth: Object.freeze([10 / 255, 20 / 255]) as readonly [number, number],
  hairHue: Object.freeze([0.52, 0.62]) as readonly [number, number],
  goldWarmth: Object.freeze([50 / 255, 62 / 255]) as readonly [number, number],
  goldHue: Object.freeze([0.58, 0.66]) as readonly [number, number],
  skirtBlue: Object.freeze([8 / 255, 18 / 255]) as readonly [number, number],
  /** The skirt is dark: over these, a bluish texel is a shadow of a fold of the white apron, and gets none. */
  skirtLuma: Object.freeze([0.45, 0.6]) as readonly [number, number],
})
