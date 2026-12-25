/**
 * Walking: how far, how fast, and in which frame of the step.
 *
 * In the art the foot on the ground goes back by the same way in each cycle of the step. The window goes
 * forward by as much, so the foot stays where it is on the screen. The place of the window and the frame of
 * the step come from one number here, and go to the stage in one frame: the place is a whole point, and the
 * frame of the step is read back from that place.
 *
 * Both feet are together at the start and the end of a cycle only, so a walk is a whole number of cycles. It
 * ends within half a cycle of where it was asked to, and never past the end of the edge.
 *
 * The art has two ways of the step (PRO-1325): one that starts and ends with both feet together, and a loop
 * with two equal steps. They are the same about the middle of a cycle only (from 0.375 to 0.625), so the walk
 * goes into the loop in the middle of its first cycle and out of it in the middle of its last.
 *
 * It does not touch the operating system, so a test can run it.
 */

export const WALK = Object.freeze({
  /** A way along one edge from this long to the next one is walked. A shorter one is a hop, a longer one a jump. */
  near: 60,
  far: 700,
  /** She turns to the side and moves her weight before the first step, in seconds. */
  lead: 0.45,
  /** The first cycle, two steps, goes from this share of the rhythm up to all of it. */
  rampUp: 1,
  startShare: 0.45,
  /** The last half of a cycle, one step, goes down to this share. */
  rampDown: 0.5,
  stopShare: 0.35,
  /** She stops this long on the way to look round, in seconds. */
  pause: 2.4,
  /** She looks down at the end of a window this long, in seconds. */
  peek: 1.8,
  /** How far she goes back from the end of a window, in cycles. */
  back: 3,
  /** The frame of the step at which she goes into the loop and out of it: the two ways are the same there. */
  loopAt: 0.5,
})

export type Gait = 'usual' | 'hurry' | 'sleepy'

/** Cycles in a second. */
export const CADENCE: Readonly<Record<Gait, number>> = Object.freeze({ usual: 1, hurry: 1.35, sleepy: 0.7 })

/** The longest step of the integration, in seconds, so that the way does not depend on the rate of the loop. */
const SLICE = 1 / 240

export interface Walk {
  /** Where the box was when she started, as a whole point. */
  x0: number
  dir: -1 | 1
  cycles: number
  /** How far one cycle goes, in points: the size that she is shown at. */
  stride: number
  cadence: number
  gait: Gait
  /** What is left of the time before the first step, in seconds. */
  lead: number
  /** How many cycles she has gone. */
  gone: number
}

export interface WalkStep {
  /** The left edge of the box, a whole point. */
  x: number
  /** The frame of the step, from 0 to below 1. 0 is with both feet together. */
  phase: number
  /** The step is that of the loop, and not the one with both feet together at 0. */
  loop: boolean
  /** Points per second, with the sign of the direction. */
  speed: number
  done: boolean
}

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

/**
 * The whole number of cycles for a way of `distance` with `room` to the end of the edge. It is 0 when not even
 * one cycle fits.
 */
export function cyclesFor(distance: number, stride: number, room: number): number {
  if (!(stride > 0 && distance > 0 && room > 0))
    return 0
  return Math.max(0, Math.min(Math.max(1, Math.round(distance / stride)), Math.floor((room + 0.5) / stride)))
}

export function createWalk(x: number, dir: -1 | 1, cycles: number, stride: number, gait: Gait = 'usual'): Walk {
  return { x0: Math.round(x), dir, cycles, stride, cadence: CADENCE[gait], gait, lead: WALK.lead, gone: 0 }
}

/**
 * Whether she is in the loop when she has gone `cycle` cycles of a walk of `cycles`: from the middle of the
 * first cycle to the middle of the last one. A walk of one cycle never is.
 */
export function loopAt(cycle: number, cycles: number): boolean {
  return cycle >= WALK.loopAt && cycle < cycles - WALK.loopAt
}

/** Where the walk ends. */
export function walkEnd(walk: Pick<Walk, 'x0' | 'dir' | 'cycles' | 'stride'>): number {
  return walk.x0 + walk.dir * Math.round(walk.cycles * walk.stride)
}

/** The longest that a walk of this many cycles takes, in seconds. */
export function walkSeconds(cycles: number, gait: Gait = 'usual'): number {
  return WALK.lead + cycles / (CADENCE[gait] * Math.min(WALK.startShare, WALK.stopShare))
}

function rateOf(walk: Walk): number {
  const up = WALK.startShare + (1 - WALK.startShare) * smooth(walk.gone / WALK.rampUp)
  const down = WALK.stopShare + (1 - WALK.stopShare) * smooth((walk.cycles - walk.gone) / WALK.rampDown)
  return walk.cadence * Math.min(up, down)
}

/** Takes her `seconds` further. */
export function walkStep(walk: Walk, seconds: number): WalkStep {
  let left = Math.max(0, seconds)
  while (left > 1e-9 && walk.gone < walk.cycles) {
    const slice = Math.min(SLICE, left)
    left -= slice
    if (walk.lead > 0)
      walk.lead -= slice
    else
      walk.gone = Math.min(walk.cycles, walk.gone + rateOf(walk) * slice)
  }
  const done = walk.gone >= walk.cycles
  const way = Math.round(walk.gone * walk.stride)
  return {
    x: walk.x0 + walk.dir * way,
    phase: done ? 0 : (way / walk.stride) % 1,
    // From the same way as the phase, so that the two never disagree.
    loop: !done && loopAt(way / walk.stride, walk.cycles),
    speed: done || walk.lead > 0 ? 0 : walk.dir * rateOf(walk) * walk.stride,
    done,
  }
}

/** The edge that she stands on: where the box may be on it. */
export interface WalkEdge {
  lo: number
  hi: number
  /** It is the top edge of a window, and not the Dock edge. */
  window: boolean
}

export interface WalkPlan {
  dir: -1 | 1
  cycles: number
  /** Where she stops. */
  to: number
}

/** A walk from `from` toward `x` on the edge, or `undefined` when no whole cycle fits. */
export function walkToward(from: number, x: number, edge: WalkEdge, stride: number): WalkPlan | undefined {
  const x0 = Math.round(from)
  const distance = x - x0
  if (distance === 0)
    return undefined
  const dir = distance > 0 ? 1 : -1
  const cycles = cyclesFor(Math.abs(distance), stride, dir > 0 ? edge.hi - x0 : x0 - edge.lo)
  if (cycles === 0)
    return undefined
  return { dir, cycles, to: walkEnd({ x0, dir, cycles, stride }) }
}

export interface RouteWalkInput {
  from: { x: number, y: number }
  goal: { x: number, y: number }
  edge: WalkEdge
  /** The goal is on the edge that she stands on. */
  sameEdge: boolean
  /** One jump reaches the goal from this place of the edge. */
  jumps: (x: number) => boolean
  stride: number
}

/**
 * Whether she walks, and where to. On the edge of the goal a way from `WALK.near` to `WALK.far` is walked. For
 * another edge she walks to where she jumps from: to the end of a window before she goes down, and toward the
 * goal when no jump reaches it from where she is. `jump` says that the way goes on with a jump.
 */
export function routeWalk(input: RouteWalkInput): (WalkPlan & { jump: boolean }) | undefined {
  const { from, goal, edge, stride, jumps } = input
  const inReach = (way: number): boolean => way >= WALK.near && way <= WALK.far
  const toward = (x: number, jump: boolean): (WalkPlan & { jump: boolean }) | undefined => {
    if (!inReach(Math.abs(x - from.x)))
      return undefined
    const plan = walkToward(from.x, x, edge, stride)
    return plan && (!jump || jumps(plan.to)) ? { ...plan, jump } : undefined
  }

  if (input.sameEdge)
    return toward(goal.x, false)
  const end = goal.x >= from.x ? edge.hi : edge.lo
  // Down from a window: she goes to its end first.
  const down = edge.window && goal.y > from.y + 1 ? toward(end, true) : undefined
  if (down || jumps(from.x))
    return down
  return toward(Math.max(edge.lo, Math.min(edge.hi, goal.x)), true) ?? toward(end, true)
}

/** Whether a walk that ends here has come to the end of the window that it goes toward. */
export function atEnd(plan: Pick<WalkPlan, 'dir' | 'to'>, edge: WalkEdge, stride: number): boolean {
  return edge.window && (plan.dir > 0 ? edge.hi - plan.to : plan.to - edge.lo) < stride
}
