/**
 * The jumps that she makes by herself: how fast to leave the ground so that she comes down at a place, and
 * whether one jump or two get her there.
 *
 * Nothing here has a flight of its own. An arc is found by running `step` of `physics.ts`, the same steps that
 * fly her afterwards, and the slide after the landing is taken off the aim. Positions are those of the box:
 * `x` is its left edge and `y` its bottom.
 */
import type { BodyState, Segment, World } from './physics'

import { K, step } from './physics'
import { SLIDE, slideDistance } from './slide'

export const HOP = {
  /** The most that one jump goes to a side, in points. */
  across: 500,
  /** The most that one jump goes up, in points. */
  up: 350,
  /** A move this short on the same edge is one small hop, and twice this is two. */
  walk: 200,
  /** She stays this far from the end of an edge. */
  margin: 20,
  /**
   * In a jump of her own the head may go this far above the top of the screen. A seat near the top is as high as
   * her head can be, so an arc that stays below the top never comes down on it.
   */
  headroom: 16,
  /** She looks and crouches this long before she leaves the ground, in seconds. */
  crouch: 0.5,
  /** After a landing on the way she stands this long before the next jump, in seconds. */
  rest: 0.25,
} as const

/** A jump goes this far above the higher of its two ends. The first that works is taken. */
const CLEARANCE = { jump: [60, 30, 12], walk: [28, 12] } as const
const MAX_SIDEWAYS = 1500
const SEARCH_ROUNDS = 28
/** The slide begins at a least speed, so there is a gap of about 3 points that no speed ends in. */
const AIM_TOLERANCE = 4
const MAX_STEPS = 300
const FAR = 1e9

export interface Place {
  x: number
  y: number
}

/** A place to come down on: a top edge, a seat, or the floor. `lo` to `hi` is where the box may be on it. */
export interface Target extends Place {
  lo: number
  hi: number
  floor?: boolean
  /** She stops where she comes down, with no slide: a seat. */
  still?: boolean
  /** The window of the edge. */
  id?: number
}

export interface Arc {
  vx: number
  vy: number
}

export interface Leg {
  to: Target
  arc: Arc
  /** A small hop along one edge. It takes the place of a walk. */
  walk: boolean
}

/** The world of a jump of her own: the same, with the room above that `HOP.headroom` gives. */
export function ownWorld(world: World): World {
  const raise = (one: World): World => ({ ...one, top: one.top - HOP.headroom })
  const at = world.at
  return { ...raise(world), ...(at ? { at: (x: number, base: number) => raise(at(x, base)) } : {}) }
}

/** A seat may be at the very end of its range, so an arc that ends there may miss by the gap of the aim. */
function slack(to: Target): number {
  return to.still ? AIM_TOLERANCE : 0
}

/** The segments that a jump to `to` can land on. The floor needs none. */
export function targetSegments(to: Target): Segment[] {
  return to.floor ? [] : [{ lo: to.lo - slack(to), hi: to.hi + slack(to), y: to.y, id: to.id }]
}

/** Where a jump comes down with this speed, and where the slide after it ends. A hit on the way is no landing. */
function fly(from: Place, to: Target, world: World, vx: number, vy: number): { land: number, rest: number } | undefined {
  const body: BodyState = { x: from.x, y: from.y, vx, vy }
  // The aim is looked for on an edge without ends. The real ends are checked afterwards.
  const segments = to.floor ? [] : [{ lo: -FAR, hi: FAR, y: to.y }]
  for (let count = 0; count < MAX_STEPS; count++) {
    const landing = step(body, K.dt, world, segments)
    const hit = body.hit
    if (hit && hit.kind !== 'land')
      return undefined
    if (!landing)
      continue
    // The floor came before the edge, or the floor of another display is not at the height that was asked for.
    if (Math.abs(landing.y - to.y) > 0.5)
      return undefined
    const speed = Math.abs(hit?.vx ?? 0)
    const slide = !to.still && speed >= SLIDE.minSpeed ? Math.sign(hit!.vx) * slideDistance(speed) : 0
    return { land: body.x, rest: body.x + slide }
  }
  return undefined
}

/** The speed of a jump from `from` that ends at `to`, or `undefined` when one jump does not do it. */
export function solveArc(from: Place, to: Target, world: World, walk = false): Arc | undefined {
  const rise = from.y - to.y
  if (rise > HOP.up || Math.abs(to.x - from.x) > HOP.across)
    return undefined
  for (const clearance of CLEARANCE[walk ? 'walk' : 'jump']) {
    const vy = -Math.sqrt(2 * K.g * (Math.max(0, rise) + clearance))
    let low = -MAX_SIDEWAYS
    let high = MAX_SIDEWAYS
    let best: { vx: number, land: number, rest: number } | undefined
    for (let round = 0; round < SEARCH_ROUNDS; round++) {
      // The first try is straight up, which is exact when the target is above her.
      const vx = (low + high) / 2
      const found = fly(from, to, world, vx, vy)
      // A hit on a side of the desktop: less speed to that side.
      if (!found) {
        if (vx === 0)
          break
        if (vx > 0)
          high = vx
        else
          low = vx
        continue
      }
      if (!best || Math.abs(found.rest - to.x) < Math.abs(best.rest - to.x))
        best = { vx, ...found }
      if (Math.abs(found.rest - to.x) < 0.5)
        break
      if (found.rest > to.x)
        high = vx
      else
        low = vx
    }
    const on = (x: number) => x >= to.lo - slack(to) && x <= to.hi + slack(to)
    if (best && Math.abs(best.rest - to.x) <= AIM_TOLERANCE && on(best.land) && on(best.rest))
      return { vx: best.vx, vy }
  }
  return undefined
}

function length(a: Place, b: Place): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export interface RouteInput {
  from: Place
  goal: Target
  /** The places where she may come down on the way. */
  rests: readonly Target[]
  world: World
  /** The goal is on the edge that she stands on: a short way is made of small hops. */
  sameEdge: boolean
  /** How many jumps are left of the trip. Absent means two. */
  jumps?: 1 | 2
}

/**
 * How she gets to the goal: one jump, or two with a landing between them, or nothing. On the same edge a short
 * way is one or two small hops, which stand in for a walk until there is art for it. She never glides there.
 */
export function planRoute(input: RouteInput): Leg[] | undefined {
  const { from, goal, world } = input
  const dx = goal.x - from.x
  const jumps = input.jumps ?? 2
  // A hop ends a few points off, and what is left after it is still one hop.
  if (input.sameEdge && Math.abs(dx) <= jumps * HOP.walk + AIM_TOLERANCE) {
    const stops = Math.abs(dx) <= HOP.walk + AIM_TOLERANCE ? [goal] : [{ ...goal, x: from.x + dx / 2 }, goal]
    const legs: Leg[] = []
    let at: Place = from
    for (const stop of stops) {
      const arc = solveArc(at, stop, world, true)
      if (!arc)
        break
      legs.push({ to: stop, arc, walk: true })
      at = stop
    }
    if (legs.length === stops.length)
      return legs
  }
  const direct = solveArc(from, goal, world)
  if (direct)
    return [{ to: goal, arc: direct, walk: false }]
  if (jumps === 1)
    return undefined

  // Two jumps: the shortest way first, so that the first pair that works is the answer.
  const rests = [...input.rests].sort((a, b) => length(from, a) + length(a, goal) - length(from, b) - length(b, goal))
  for (const rest of rests) {
    const first = solveArc(from, rest, world)
    const second = first && solveArc(rest, goal, world)
    if (first && second)
      return [{ to: rest, arc: first, walk: false }, { to: goal, arc: second, walk: false }]
  }
  return undefined
}
