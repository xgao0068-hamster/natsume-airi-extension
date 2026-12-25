import { describe, expect, it } from 'vitest'

import { createDeform } from './figure-motion'
import type { Point } from './figure-motion'
import { bendTurnAt, createHairDeform, hairKindOf, hairLines, hairRuleOf, hairWeight, turnOf } from './hair-field'
import type { HairKind, HairPose } from './hair-field'
import { STILL_HAIR } from './hair-swing'

const DEGREE = Math.PI / 180

/** A head of 100 points: the roots at 55, and the hair hangs free 52 points under them. */
const LINES = hairLines({ top: 20, eye: 100, chin: 120 })
const NECK = { x: 108, y: 120 }
const MIDDLE = { x: 108, y: 90 }

function turned(point: Point, angle: number, about: Point = NECK): Point {
  const dx = point.x - about.x
  const dy = point.y - about.y
  return {
    x: about.x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: about.y + dx * Math.sin(angle) + dy * Math.cos(angle),
  }
}

/** A model that turns all of its hair with its head, by `tilt` about the neck. */
function pose(tilt: number, more: Partial<HairPose> = {}): HairPose {
  return {
    head: { now: turned(MIDDLE, tilt), rest: MIDDLE, turn: tilt },
    lines: LINES,
    swing: STILL_HAIR,
    own: () => tilt,
    outer: () => 0,
    ...more,
  }
}

/** A point of a lock of the upright head: `side` from the middle, `depth` under the line of the roots. */
function lock(side: number, depth: number): Point {
  return { x: MIDDLE.x + side, y: LINES.root + depth }
}

/** Where a point of a lock is drawn: turned by the model, and then moved by the field. */
function drawn(kind: HairKind, side: number, depth: number, tilt: number, more: Partial<HairPose> = {}): Point {
  const point = turned(lock(side, depth), tilt)
  return createHairDeform(kind, pose(tilt, more))?.(point) ?? point
}

/** The turn of the piece of a lock at a depth, on the screen, from straight down. */
function direction(kind: HairKind, side: number, depth: number, tilt: number, more: Partial<HairPose> = {}): number {
  const above = drawn(kind, side, depth - 1, tilt, more)
  const below = drawn(kind, side, depth + 1, tilt, more)
  return Math.atan2(above.x - below.x, below.y - above.y)
}

describe('the hair meshes (PRO-1245)', () => {
  it('are told apart by name, and the rest stays with the head', () => {
    const rule = hairRuleOf('standing')
    expect(hairKindOf(rule, 'ArtMeshBackHair3')).toBe('back')
    expect(hairKindOf(rule, 'ArtMeshFrontHairL5')).toBe('front')
    for (const id of ['ArtMeshFace', 'ArtMeshHeadwear', 'ArtMeshEarsL', 'ArtMeshNeckwear', 'ArtMeshBottomwear'])
      expect(hairKindOf(rule, id)).toBeUndefined()
    // A pose with no line of its own uses the names of the others.
    expect(hairRuleOf('wave')).toBe(rule)
  })
})

describe('the fit of a turn (PRO-1245)', () => {
  it('finds the angle and the two middles of points that turned and moved', () => {
    const rest = [lock(-20, 0), lock(20, 0), lock(5, 30), lock(-8, 12)]
    const now = rest.map(point => turned(point, 17 * DEGREE))
    const fit = turnOf(rest, now)
    expect(fit.angle).toBeCloseTo(17 * DEGREE)
    expect(turned(fit.from, 17 * DEGREE).x).toBeCloseTo(fit.to.x)
    expect(turned(fit.from, 17 * DEGREE).y).toBeCloseTo(fit.to.y)
  })
})

describe('the hair that hangs (PRO-1245)', () => {
  const tilt = 30 * DEGREE

  it('moves no point of a head that is upright, or nearly so', () => {
    for (const kind of ['back', 'front'] as const) {
      expect(createHairDeform(kind, pose(0))).toBeUndefined()
      expect(createHairDeform(kind, pose(0.4 * DEGREE))).toBeUndefined()
    }
  })

  it('leaves the hair as it is when no point would move as far as can be seen (PRO-1275)', () => {
    const little = 0.6 * DEGREE
    for (const kind of ['back', 'front'] as const) {
      expect(createHairDeform(kind, pose(little))).toBeDefined()
      expect(createHairDeform(kind, pose(little, { still: 1 }))).toBeUndefined()
      expect(createHairDeform(kind, pose(tilt, { still: 1 }))).toBeDefined()
    }
  })

  it('leaves the roots on the head, and what is above them', () => {
    for (const depth of [-30, -1, 0]) {
      for (const side of [-40, 0, 40]) {
        const point = turned(lock(side, depth), tilt)
        expect(drawn('back', side, depth, tilt).x).toBeCloseTo(point.x)
        expect(drawn('back', side, depth, tilt).y).toBeCloseTo(point.y)
      }
    }
    // Just under its root a lock still goes the way of the head.
    expect(direction('back', 30, 2, tilt)).toBeCloseTo(tilt, 1)
  })

  it('goes straight down from the ears on, to within a degree', () => {
    for (const angle of [-30, -12, 12, 30]) {
      for (const side of [-40, 0, 40]) {
        for (const depth of [LINES.free + 2, LINES.free * 2, LINES.free * 3]) {
          // The dead band of a head at rest is the half degree that is left.
          expect(Math.abs(direction('back', side, depth, angle * DEGREE))).toBeLessThan(1 * DEGREE)
        }
      }
    }
  })

  it('hangs each lock from its own root', () => {
    const depth = LINES.free * 2
    for (const side of [-40, 40]) {
      const root = drawn('back', side, 0, tilt)
      const low = drawn('back', side, depth, tilt)
      const further = drawn('back', side, depth + 10, tilt)
      expect(further.x).toBeCloseTo(low.x, 0)
      // The lock is drawn down from the root of its own side, which the tilt moved.
      expect(low.y).toBeGreaterThan(root.y + depth * 0.9)
    }
    expect(drawn('back', 40, depth, tilt).x - drawn('back', -40, depth, tilt).x).toBeCloseTo(80 * Math.cos(tilt))
  })

  it('gives back only a little in front of the face', () => {
    expect(hairWeight('front', LINES.free * 0.7, LINES.free)).toBeLessThan(0.2)
    expect(hairWeight('front', LINES.free * 3, LINES.free)).toBeCloseTo(0.4)
    expect(hairWeight('back', LINES.free, LINES.free)).toBe(1)
    expect(direction('front', 25, LINES.free * 0.8, tilt)).toBeGreaterThan(tilt * 0.75)
  })

  it('allows for hair that the model turned less than the head', () => {
    // The model turned its tips by 10 degrees under a head that it turned by 30.
    const own = (depth: number) => depth > LINES.free * 2 ? 10 * DEGREE : tilt
    const move = createHairDeform('back', pose(tilt, { own }))!
    const at = lock(0, LINES.free * 3)
    const lower = lock(0, LINES.free * 3 + 2)
    // Two points of the drawn lock that the model left at 10 degrees.
    const a = turned(at, tilt)
    const b = { x: a.x - Math.sin(10 * DEGREE) * (lower.y - at.y), y: a.y + Math.cos(10 * DEGREE) * (lower.y - at.y) }
    expect(Math.abs(Math.atan2(move(a).x - move(b).x, move(b).y - move(a).y))).toBeLessThan(2 * DEGREE)
  })

  it('swings with the pendulum, the long hair on its own', () => {
    const swing = { short: 10 * DEGREE, long: -8 * DEGREE, lift: 0 }
    expect(direction('back', 0, LINES.free, 0, { swing })).toBeCloseTo(swing.short, 1)
    expect(direction('back', 0, LINES.free * 4, 0, { swing })).toBeCloseTo(swing.long, 1)
    expect(direction('front', 0, LINES.free * 4, 0, { swing })).toBeCloseTo(swing.short * 0.4, 1)
  })

  it('floats up and apart in a fall', () => {
    const swing = { short: 0, long: 0, lift: 1 }
    const low = drawn('back', 30, LINES.free * 3, 0, { swing })
    expect(low.y).toBeLessThan(LINES.root + LINES.free * 3 - 10)
    expect(low.x).toBeGreaterThan(MIDDLE.x + 30)
    expect(drawn('back', 30, 0, 0, { swing })).toEqual(lock(30, 0))
  })

  it('never moves two near points far apart, and turns no triangle over', () => {
    const states: Array<[number, Partial<HairPose>]> = [
      [30 * DEGREE, {}],
      [-30 * DEGREE, { swing: { short: 35 * DEGREE, long: 35 * DEGREE, lift: 1 } }],
      // She spins in the air.
      [160 * DEGREE, { swing: { short: -35 * DEGREE, long: -35 * DEGREE, lift: -0.6 } }],
    ]
    const step = 3
    for (const [angle, more] of states) {
      for (const kind of ['back', 'front'] as const) {
        const move = createHairDeform(kind, pose(angle, more))!
        const at = (column: number, row: number) => turned(lock(column * step, row * step), angle)
        for (let column = -20; column < 20; column += 1) {
          for (let row = -3; row < 70; row += 1) {
            const [p, q, r] = [at(column, row), at(column + 1, row), at(column, row + 1)]
            const [a, b, c] = [move(p), move(q), move(r)]
            // The area of the triangle keeps its sign.
            expect((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)).toBeGreaterThan(0)
            for (const [from, to] of [[a, b], [a, c]] as const) {
              const length = Math.hypot(to.x - from.x, to.y - from.y)
              expect(length).toBeLessThan(step * 2.2)
              expect(length).toBeGreaterThan(step * 0.25)
            }
          }
        }
      }
    }
  })
})

describe('the turn of the bend (PRO-1245)', () => {
  it('is the angle of the bend of the figure, at its height', () => {
    for (const down of [false, true]) {
      const spec = { x: 108, y: 160, length: 100, down, turn: [0.33, 0.47], drop: [0.12, 0.47] } as const
      const bend = 20 * DEGREE
      const deform = createDeform(spec, bend)!
      const sign = down ? 1 : -1
      const y = spec.y + sign * 80
      const [left, right] = [deform({ x: 98, y }), deform({ x: 118, y })]
      expect(bendTurnAt(spec, bend, y)).toBeCloseTo(Math.atan2(right.y - left.y, right.x - left.x))
      expect(bendTurnAt(spec, bend, spec.y - sign * 10)).toBe(0)
    }
  })

  it('lets the hair of a bent body hang', () => {
    const bend = 20 * DEGREE
    const move = createHairDeform('back', pose(0, { outer: () => bend }))!
    // Before the bend the lock leans against it, so that the bend brings it straight.
    const a = move(lock(0, LINES.free * 2))
    const b = move(lock(0, LINES.free * 2 + 2))
    expect(Math.atan2(a.x - b.x, b.y - a.y)).toBeCloseTo(-bend, 1)
  })
})
