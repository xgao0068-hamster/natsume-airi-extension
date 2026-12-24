/**
 * Lets the hair hang: a move of the points of the hair meshes, on top of the pose that the model is in.
 *
 * The models turn their hair with the head as one piece. Here a lock follows the head at its root, and on the way
 * down it gives the turn back, until from the ears on it goes straight down (or the way the pendulum of
 * `hair-swing.ts` says). The fringe and the locks in front of the face give back only a little, so they do not
 * cross the face.
 *
 * The move depends on one number only: how deep a point is under the line of the roots, along the turned head.
 * So meshes that lie on each other move as one and no seam opens between them. Each lock hangs from its own
 * root, because the move keeps the distance between two points of the same depth. And no triangle can turn over:
 * the map keeps a positive area as long as a turn is given back by less than a right angle.
 *
 * A soft lock (PRO-1261) does not hang as one rod: each piece of it, from the root down, swings on its own and a
 * little later than the one above. Its left, middle, and right do not swing in step, and the air moves the tips.
 * The move then depends on how far a point is to a side of the head too, by a smooth blend of the three.
 *
 * All places are in the window, where `y` goes down, and an angle above 0 is clockwise. It does not touch Pixi or
 * Live2D, so a test can run it.
 */

import { BEND_FROM, BEND_TO } from './figure-motion'
import type { Deform, DeformSpec, Point } from './figure-motion'
import type { HairSwing } from './hair-swing'
import { LANES, SEGMENT_DEPTHS } from './softness'

export type HairKind = 'back' | 'front'

/** How the meshes of one model are told apart, by the drawable ids of the model. */
export interface HairRule {
  /** The hair behind the head and the body. It hangs free. */
  back: RegExp
  /** The fringe and the locks beside the face. */
  front: RegExp
  /** The rigid part of the head that says how far the head is turned. The first one that the model has counts. */
  head: readonly RegExp[]
}

/** The names of the art. The headband, the ears, and the ribbons match none, so they stay with the head. */
export const NATSUME_HAIR: HairRule = Object.freeze({
  back: /^ArtMeshBackHair/,
  front: /^ArtMeshFrontHair/,
  head: Object.freeze([/^ArtMeshFace$/, /^ArtMeshHeadwear$/]),
})

/** The poses of the air have the long hair behind her cut into tiles with names of their own (PRO-1293). */
export const TILED_HAIR: HairRule = Object.freeze({ ...NATSUME_HAIR, back: /^ArtMesh_hair_/ })

/** The rule of each pose. A new pose with the same names needs no line, and one with other names adds one. */
export const HAIR_RULES: Readonly<Record<string, HairRule>> = Object.freeze({
  standing: NATSUME_HAIR,
  carry: NATSUME_HAIR,
  sit: NATSUME_HAIR,
  toss_up: TILED_HAIR,
  fall_flail: TILED_HAIR,
  land_cushion: TILED_HAIR,
})

export function hairRuleOf(pose: string): HairRule {
  return HAIR_RULES[pose] ?? NATSUME_HAIR
}

export function hairKindOf(rule: HairRule, id: string): HairKind | undefined {
  if (rule.back.test(id))
    return 'back'
  return rule.front.test(id) ? 'front' : undefined
}

/** The turn and the two middles that lay one set of points best on another, as a rigid body. */
export function turnOf(from: readonly Point[], to: readonly Point[]): { angle: number, from: Point, to: Point } {
  const count = Math.min(from.length, to.length)
  const a = { x: 0, y: 0 }
  const b = { x: 0, y: 0 }
  for (let i = 0; i < count; i += 1) {
    a.x += from[i]!.x / count
    a.y += from[i]!.y / count
    b.x += to[i]!.x / count
    b.y += to[i]!.y / count
  }
  let along = 0
  let across = 0
  for (let i = 0; i < count; i += 1) {
    const x = from[i]!.x - a.x
    const y = from[i]!.y - a.y
    const u = to[i]!.x - b.x
    const v = to[i]!.y - b.y
    along += x * u + y * v
    across += x * v - y * u
  }
  return { angle: Math.atan2(across, along), from: a, to: b }
}

/** Where the roots and the ears are in the window, on a head at rest. */
export interface HairLines {
  /** The height of the line of the roots. */
  root: number
  /** The depth under it at which a lock hangs free. It is at the ears. */
  free: number
}

export function hairLines(head: { top: number, eye: number, chin: number }): HairLines {
  const height = head.chin - head.top
  return { root: head.eye - height * 0.45, free: height * 0.52 }
}

/** The share of the turn that a front lock gives back at the ears, and again as much on its way below them. */
const FRONT_SHARE = 0.2

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

/** How much of the turn a point gives back, from 0 at its root to 1, by its depth in `free` depths. */
export function hairWeight(kind: HairKind, depth: number, free: number): number {
  if (kind === 'back')
    return smooth(depth / free)
  return FRONT_SHARE * (smooth(depth / free) + smooth(depth / free - 1))
}

/** A turn under this is none, so that a head at rest moves no point. */
export const DEAD_TURN = 0.5 * Math.PI / 180
/** No lock gives back more than this, so that no triangle turns over even while she spins. */
export const MAX_GIVE = 45 * Math.PI / 180
/**
 * Giving back never takes a lock farther than this from straight down her body. A turn of the model and a
 * wind that add up to more would squeeze the triangles of a mesh flat, or turn them over, and the hair would tear.
 */
export const MAX_LEAN = 45 * Math.PI / 180
/** In a fall the tips rise by this share of their depth, and spread to the sides by this share of their distance. */
const LIFT_RAISE = 0.1
const LIFT_SPREAD = 0.08
/** The steps of a lock down to the free line, and how many such depths the steps reach. */
const STEPS_PER_FREE = 16
const REACH = 5

export interface HairHead {
  /** The middle of the rigid part of the head now, and at rest. */
  now: Point
  rest: Point
  /** How far the model turned it. */
  turn: number
}

/** The angles of the pieces of a lock from its root down, for the left, the middle, and the right of the head. */
export type Strands = readonly [readonly number[], readonly number[], readonly number[]]

/**
 * The turn that the air gives to a lock of one side, at a depth in the depths at which a lock hangs free.
 * The sides are numbered from the left: 0, 1, and 2.
 */
export type Breeze = (side: number, depth: number) => number

export interface HairPose {
  head: HairHead
  lines: HairLines
  swing: Readonly<HairSwing>
  /** How far the model itself turned its hair at a depth. */
  own: (depth: number) => number
  /** The turn that the figure and the bend add at a height of the window. */
  outer: (y: number) => number
  /** The pieces of a soft lock. Without them a lock hangs by the two angles of `swing`. */
  strands?: Strands
  breeze?: Breeze
  /**
   * The hair is left as the model has it when no point of it would move farther than this, in window points.
   * Without it, any move counts.
   */
  still?: number
}

/** The turn of a soft lock at a depth, from the pieces above and below it. */
export function strandAt(pieces: readonly number[], depth: number): number {
  const last = Math.min(pieces.length, SEGMENT_DEPTHS.length) - 1
  if (depth <= SEGMENT_DEPTHS[0]!)
    return pieces[0]!
  for (let at = 1; at <= last; at += 1) {
    const to = SEGMENT_DEPTHS[at]!
    if (depth <= to) {
      const from = SEGMENT_DEPTHS[at - 1]!
      return pieces[at - 1]! + (pieces[at]! - pieces[at - 1]!) * smooth((depth - from) / (to - from))
    }
  }
  return pieces[last]!
}

/** The air does nothing at the roots, and all of its turn from here on down, in the same depths. */
const BREEZE_FROM = 0.6
const BREEZE_OVER = 2

/**
 * The move of the points of one kind of hair, or `undefined` when no point moves: then the meshes are drawn as
 * the model has them.
 */
export function createHairDeform(kind: HairKind, { head, lines, swing, own, outer, strands, breeze, still = 0 }: HairPose): Deform | undefined {
  const step = lines.free / STEPS_PER_FREE
  if (!(step > 0))
    return undefined
  const count = STEPS_PER_FREE * REACH
  let moves = swing.lift !== 0
  /** The farthest that a step of any lock goes, to a side or down. */
  let farthest = 0

  /** The way of one lock: how far each depth of it goes to a side and down from where the model has it. */
  const trace = (side: number): { x: Float64Array, y: Float64Array } => {
    const x = new Float64Array(count + 1)
    const y = new Float64Array(count + 1)
    for (let i = 0; i < count; i += 1) {
      const depth = (i + 0.5) * step
      const free = depth / lines.free
      const model = own(depth)
      // Short locks swing as the short pendulum, and what is three free depths long as the long one.
      const hang = strands
        ? strandAt(strands[side]!, free)
        : kind === 'front' ? swing.short : swing.short + (swing.long - swing.short) * smooth((free - 1) / 2)
      const off = model + outer(lines.root + depth) - hang
      const wanted = Math.sign(off) * Math.min(MAX_GIVE, Math.max(0, Math.abs(off) - DEAD_TURN))
      // The lock goes down at `model - give`.
      const beyond = wanted < 0
        ? Math.max(wanted, Math.min(0, model - MAX_LEAN))
        : Math.min(wanted, Math.max(0, model + MAX_LEAN))
      let give = hairWeight(kind, depth, lines.free) * beyond
      // The air moves a lock that would not move by itself, so it goes past the dead band.
      if (breeze)
        give -= breeze(side, free) * smooth((free - BREEZE_FROM) / BREEZE_OVER)
      moves ||= give !== 0
      // A step of the lock went down at the turn of the model, and now goes down at that turn less what it gives back.
      x[i + 1] = x[i]! + (Math.sin(model) - Math.sin(model - give)) * step
      y[i + 1] = y[i]! + (Math.cos(model - give) - Math.cos(model)) * step
      farthest = Math.max(farthest, Math.abs(x[i + 1]!), Math.abs(y[i + 1]!))
    }
    return { x, y }
  }
  // Without pieces and without air the whole head hangs one way.
  const middle = trace(1)
  const sides = strands || breeze ? [trace(0), trace(2)] as const : undefined
  if (!moves || (swing.lift === 0 && farthest < still))
    return undefined
  const sin = Math.sin(head.turn)
  const cos = Math.cos(head.turn)

  return (point) => {
    const dx = point.x - head.now.x
    const dy = point.y - head.now.y
    const depth = cos * dy - sin * dx + head.rest.y - lines.root
    if (depth <= 0)
      return point
    const at = Math.min(count - 1, Math.floor(depth / step))
    // Past the last step the lock goes on as the last step went.
    const part = depth / step - at
    let movedX = point.x + middle.x[at]! + (middle.x[at + 1]! - middle.x[at]!) * part
    let movedY = point.y + middle.y[at]! + (middle.y[at + 1]! - middle.y[at]!) * part
    const across = cos * dx + sin * dy
    if (sides) {
      const way = sides[across < 0 ? 0 : 1]
      const share = smooth(Math.abs(across) / (lines.free * LANES.span))
      movedX += (way.x[at]! + (way.x[at + 1]! - way.x[at]!) * part + point.x - movedX) * share
      movedY += (way.y[at]! + (way.y[at + 1]! - way.y[at]!) * part + point.y - movedY) * share
    }
    if (swing.lift !== 0) {
      const weight = hairWeight(kind, depth, lines.free)
      movedX += across * swing.lift * LIFT_SPREAD * weight
      movedY -= swing.lift * LIFT_RAISE * weight * depth
    }
    return { x: movedX, y: movedY }
  }
}

/**
 * The turn that the bend of the figure gives to what is at a height of the window. It is the angle of
 * `createDeform`: a body that hangs from the grip turns the other way than one that stands on the pivot.
 */
export function bendTurnAt(spec: DeformSpec, bend: number, y: number): number {
  const along = (y - spec.y) * (spec.down ? 1 : -1)
  if (bend === 0 || along <= 0 || !(spec.length > 0))
    return 0
  const angle = bend * smooth((along / spec.length - BEND_FROM) / (BEND_TO - BEND_FROM))
  return spec.down ? -angle : angle
}
