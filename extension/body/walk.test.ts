import type { WalkEdge } from './walk'

import { describe, expect, it } from 'vitest'

import { atEnd, createWalk, cyclesFor, routeWalk, WALK, walkEnd, walkSeconds, walkStep, walkToward } from './walk'

/** The foot that stands, in canvas pixels before the hip, in the art: it goes back by 400 in one cycle. */
function plantedFoot(phase: number): { stance: number, at: number } {
  if (phase < 0.25)
    return { stance: 0, at: -100 * (phase / 0.25) }
  if (phase < 0.75)
    return { stance: 1, at: 100 - 200 * ((phase - 0.25) / 0.5) }
  return { stance: 2, at: 100 - 100 * ((phase - 0.75) / 0.25) }
}

/**
 * The largest way, in points, that a planted foot moves on the screen while it is planted. `stride` is the way of
 * one cycle, so one canvas pixel is `stride / 400` points.
 */
function slip(stride: number, gait: 'usual' | 'hurry' | 'sleepy', dir: -1 | 1, seconds: number): number {
  const walk = createWalk(500, dir, 6, stride, gait)
  let worst = 0
  let key = ''
  let planted = 0
  let cycle = 0
  let before = 0
  for (let i = 0; i < 100_000; i++) {
    const step = walkStep(walk, seconds)
    if (step.done)
      break
    if (step.phase < before)
      cycle += 1
    before = step.phase
    const foot = plantedFoot(step.phase)
    const screen = step.x + dir * foot.at * stride / 400
    const now = `${cycle}:${foot.stance}`
    if (now !== key) {
      key = now
      planted = screen
    }
    worst = Math.max(worst, Math.abs(screen - planted))
  }
  return worst
}

describe('the planted foot', () => {
  it('stays on its place on the screen at every gait, size, and rate of the loop', () => {
    for (const stride of [20, 40.6, 44.6, 49.5, 135]) {
      for (const gait of ['usual', 'hurry', 'sleepy'] as const) {
        for (const seconds of [1 / 144, 1 / 60, 1 / 20, 0.1]) {
          expect(slip(stride, gait, 1, seconds)).toBeLessThan(1)
          expect(slip(stride, gait, -1, seconds)).toBeLessThan(1)
        }
      }
    }
  })
})

describe('the gait', () => {
  it('turns first, starts slowly, goes at about a cycle a second, and slows down to a stop', () => {
    const walk = createWalk(100.4, 1, 6, 45)
    const speeds: number[] = []
    let step = walkStep(walk, 0)
    let seconds = 0
    while (!step.done) {
      step = walkStep(walk, 1 / 60)
      seconds += 1 / 60
      speeds.push(step.speed)
    }
    // Nothing moves while she turns.
    expect(speeds.slice(0, Math.floor(WALK.lead * 60) - 1).every(speed => speed === 0)).toBe(true)
    const moving = speeds.filter(speed => speed !== 0)
    const fastest = Math.max(...moving)
    expect(fastest).toBeCloseTo(45, 0)
    expect(moving[0]!).toBeLessThan(fastest * 0.6)
    expect(moving[moving.length - 1]!).toBeLessThan(fastest * 0.6)
    // No jump of the speed from one frame to the next.
    for (let i = 1; i < moving.length; i++)
      expect(Math.abs(moving[i]! - moving[i - 1]!)).toBeLessThan(fastest * 0.1)
    expect(seconds).toBeGreaterThan(6)
    expect(seconds).toBeLessThanOrEqual(walkSeconds(6))
    // She ends on a whole point, with both feet together.
    expect(step).toMatchObject({ x: 370, phase: 0, speed: 0 })
    expect(step.x).toBe(walkEnd(walk))
  })

  it('is faster in a hurry and slower when sleepy', () => {
    const after = (gait: 'usual' | 'hurry' | 'sleepy') => walkStep(createWalk(0, 1, 20, 45, gait), 6).x
    expect(after('hurry')).toBeGreaterThan(after('usual'))
    expect(after('sleepy')).toBeLessThan(after('usual'))
  })
})

/** The steps of a walk of this many cycles to its end, at a tick of `seconds`. */
function stepsOf(cycles: number, seconds: number) {
  const walk = createWalk(0, 1, cycles, 45)
  const steps = [walkStep(walk, 0)]
  while (!steps[steps.length - 1]!.done)
    steps.push(walkStep(walk, seconds))
  return steps
}

describe('the loop of two equal steps', () => {
  it('is on from the middle of the first of three cycles to the middle of the last', () => {
    for (const seconds of [1 / 144, 1 / 60]) {
      for (const step of stepsOf(3, seconds)) {
        const cycle = step.x / 45
        expect(step.loop).toBe(!step.done && cycle >= 0.5 && cycle < 2.5)
      }
    }
  })

  it('changes twice, each time at a frame where the two ways of the step are the same', () => {
    for (const seconds of [1 / 144, 1 / 60]) {
      const steps = stepsOf(3, seconds)
      const changes = steps.filter((step, i) => i > 0 && step.loop !== steps[i - 1]!.loop)
      expect(changes.map(step => step.loop)).toEqual([true, false])
      for (const step of changes)
        // The art has the two ways the same from 0.375 to 0.625.
        expect(Math.abs(step.phase - WALK.loopAt)).toBeLessThan(0.125)
    }
  })

  it('is never on in a walk of one cycle', () => {
    for (const step of stepsOf(1, 1 / 60))
      expect(step.loop).toBe(false)
  })
})

const DOCK: WalkEdge = { lo: 0, hi: 1240, window: false }
const TOP: WalkEdge = { lo: 560, hi: 1060, window: true }

describe('how far she walks', () => {
  it('takes whole cycles, and never more than fit before the end of the edge', () => {
    expect(cyclesFor(300, 45, 1000)).toBe(7)
    expect(cyclesFor(20, 45, 1000)).toBe(1)
    expect(cyclesFor(300, 45, 200)).toBe(4)
    expect(cyclesFor(300, 45, 30)).toBe(0)
    expect(walkToward(1000, 2000, DOCK, 45)).toEqual({ dir: 1, cycles: 5, to: 1225 })
    expect(walkToward(10, -500, DOCK, 45)).toBeUndefined()
  })

  it('walks a way of 60 to 700 points on the same edge, and leaves a shorter and a longer one to jumps', () => {
    const route = (x: number) => routeWalk({ from: { x: 500, y: 902 }, goal: { x, y: 902 }, edge: DOCK, sameEdge: true, jumps: () => true, stride: 45 })
    expect(route(540)).toBeUndefined()
    expect(route(800)).toMatchObject({ dir: 1, jump: false })
    expect(route(100)).toMatchObject({ dir: -1, jump: false })
    expect(route(1201)).toBeUndefined()
  })

  it('walks to the end of a window before she jumps down, and toward a goal that no jump reaches yet', () => {
    const down = routeWalk({ from: { x: 700, y: 600 }, goal: { x: 1200, y: 902 }, edge: TOP, sameEdge: false, jumps: () => true, stride: 45 })
    expect(down).toMatchObject({ dir: 1, jump: true })
    expect(TOP.hi - down!.to).toBeLessThan(45)
    expect(atEnd(down!, TOP, 45)).toBe(true)

    const nearer = routeWalk({ from: { x: 200, y: 902 }, goal: { x: 800, y: 600 }, edge: DOCK, sameEdge: false, jumps: x => x > 500, stride: 45 })
    expect(nearer).toMatchObject({ dir: 1, jump: true })

    // A jump that reaches it from here is taken at once.
    expect(routeWalk({ from: { x: 700, y: 902 }, goal: { x: 800, y: 600 }, edge: DOCK, sameEdge: false, jumps: () => true, stride: 45 })).toBeUndefined()
    expect(atEnd({ dir: 1, to: 1239 }, DOCK, 45)).toBe(false)
  })
})
