import type { Target } from './hop'
import type { BodyState, World } from './physics'

import { describe, expect, it } from 'vitest'

import { HOP, ownWorld, planRoute, solveArc, targetSegments } from './hop'
import { K, step } from './physics'
import { createSlide, stateAt } from './slide'

// A wide desktop: the box is 240 high and stands on the floor at 902.
const WORLD: World = { left: -40, right: 2000, top: 85, bh: 240, floor: 902 }
const floor = (x: number): Target => ({ x, y: 902, lo: -40, hi: 2000, floor: true })
const edge = (x: number, y: number): Target => ({ x, y, lo: x - 200, hi: x + 200, id: 7 })

/** Flies an arc with the steps of the physics, slides, and tells where she ends up. */
function fly(from: { x: number, y: number }, to: Target, arc: { vx: number, vy: number }, world = ownWorld(WORLD)) {
  const body: BodyState = { x: from.x, y: from.y, ...arc }
  for (let count = 0; count < 600; count++) {
    const landing = step(body, K.dt, world, targetSegments(to))
    if (landing) {
      const slide = body.hit ? createSlide(body.hit.vx, body.hit.vy, K.g) : undefined
      const distance = slide ? slide.dir * stateAt(slide, slide.seconds).distance : 0
      return { x: body.x + distance, y: body.y, kind: body.hit?.kind, floor: landing.floor === true }
    }
  }
  return undefined
}

describe('one jump', () => {
  it('ends at the place that was asked for, after the slide, on the floor, up to an edge, and down from one', () => {
    for (const [from, to] of [
      [{ x: 900, y: 902 }, floor(500)],
      [{ x: 900, y: 902 }, edge(700, 600)],
      [{ x: 900, y: 500 }, floor(1300)],
      [{ x: 900, y: 902 }, edge(900, 600)],
    ] as const) {
      const arc = solveArc(from, to, ownWorld(WORLD))
      expect(arc, `${from.x},${from.y} to ${to.x},${to.y}`).toBeDefined()
      const end = fly(from, to, arc!)!
      expect(Math.abs(end.x - to.x)).toBeLessThanOrEqual(4)
      expect(end.y).toBe(to.y)
      expect(end.floor).toBe(to.floor === true)
      expect(end.kind).toBe('land')
    }
  })

  it('goes at most 500 points to a side and 350 points up', () => {
    expect(solveArc({ x: 0, y: 902 }, floor(HOP.across), ownWorld(WORLD))).toBeDefined()
    expect(solveArc({ x: 0, y: 902 }, floor(HOP.across + 1), ownWorld(WORLD))).toBeUndefined()
    expect(solveArc({ x: 900, y: 902 }, edge(900, 902 - HOP.up), ownWorld(WORLD))).toBeDefined()
    expect(solveArc({ x: 900, y: 902 }, edge(900, 901 - HOP.up), ownWorld(WORLD))).toBeUndefined()
    // Down has no limit.
    expect(solveArc({ x: 900, y: 340 }, floor(900), ownWorld(WORLD))).toBeDefined()
  })

  it('comes down on a place at the very top, with the little room that a jump of her own has above', () => {
    // As high as the head can be: the box bottom is the top plus its height.
    const top = edge(600, WORLD.top + WORLD.bh)
    const from = { x: 800, y: 642 }
    const arc = solveArc(from, top, ownWorld(WORLD))
    expect(arc).toBeDefined()
    expect(fly(from, top, arc!)!.y).toBe(top.y)
  })

  it('does not aim past the end of an edge', () => {
    expect(solveArc({ x: 900, y: 902 }, { x: 700, y: 700, lo: 720, hi: 900, id: 7 }, ownWorld(WORLD))).toBeUndefined()
  })
})

describe('the way', () => {
  const route = (from: number, to: number, rests: Target[] = [], sameEdge = true) =>
    planRoute({ from: { x: from, y: 902 }, goal: floor(to), rests, world: ownWorld(WORLD), sameEdge })

  it('is one small hop for a short move on the same edge, and two for a longer one, and no glide', () => {
    const short = route(1000, 1000 - HOP.walk)!
    expect(short.map(leg => [leg.to.x, leg.walk])).toEqual([[800, true]])
    const long = route(1000, 1000 - 2 * HOP.walk)!
    expect(long.map(leg => [leg.to.x, leg.walk])).toEqual([[800, true], [600, true]])
    for (const leg of [...short, ...long])
      expect(leg.arc.vy).toBeLessThan(0)
  })

  it('is one jump up to 500 points', () => {
    expect(route(1000, 500)!.map(leg => [leg.to.x, leg.walk])).toEqual([[500, false]])
  })

  it('is two jumps over a place to rest, and nothing when two do not do it', () => {
    const legs = route(1000, 200, [floor(600)])!
    expect(legs.map(leg => leg.to.x)).toEqual([600, 200])
    expect(route(1000, 200)).toBeUndefined()
    expect(route(1400, 200, [floor(800)])).toBeUndefined()
  })

  it('takes the shortest of the ways with a rest', () => {
    const up = planRoute({
      from: { x: 900, y: 902 },
      goal: edge(500, 402),
      rests: [edge(300, 652), edge(700, 652)],
      world: ownWorld(WORLD),
      sameEdge: false,
    })!
    expect(up.map(leg => leg.to.x)).toEqual([700, 500])
  })
})
