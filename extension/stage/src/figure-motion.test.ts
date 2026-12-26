import type { ActionName, GestureDefinition, GestureName } from '../../shared/performances'
import type { FigureTransform, Support } from './figure-motion'
import type { Rect } from './geometry'
import type { PoseGeometry } from './pose-anchors'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, ACTION_NAMES, BLINK_ACTIONS, GESTURE_NAMES, GESTURES, isCute } from '../../shared/performances'
import { frameIn, windowSizeFor } from '../../shared/stage-frame'
import {
  BELT,
  createDeform,
  deformSpecOf,
  DESIGN_SIZE,
  FOOT_HALF_WIDTH,
  HEM,
  figureTransform,
  isStill,
  keepInWindow,
  limitBody,
  MAX_BEND,
  MAX_DIP,
  MAX_RISE,
  partDeform,
  pivotOf,
  transformedBounds,
  transformPoint,
} from './figure-motion'
import { ACTIONS } from './performance-data'
import { sampleAction, sampleBody } from './performer'

/** The drawn body in her window of 216 by 312 points, from the figure that the stage reports. */
const BODY: Rect = { x: 43.2, y: 49, width: 129.6, height: 261 }
/** The seat line, the soles, and the grip point in that window. */
const POSES: PoseGeometry = { sit: { seatY: 247, bottom: 306 }, grip: { x: 108, y: 163 } }
/** The blinks and the two glances move the eyes only. */
const EYES_ONLY: readonly ActionName[] = [...BLINK_ACTIONS, 'glanceLeft', 'glanceRight']
const MOVING = ACTION_NAMES.filter(name => !EYES_ONLY.includes(name))
/**
 * These gestures show in the hand and in what it holds, and the cute poses in the curves of their art. Where
 * their pose cannot show, an older action plays, so that action is what has to show in the head or the height.
 */
const SHOWN_BY_HAND: readonly string[] = ['shush', 'readPaper', 'holdTea', ...GESTURE_NAMES.filter(isCute)]
const shownAs = (name: ActionName): ActionName => {
  return SHOWN_BY_HAND.includes(name) ? (GESTURES[name as GestureName] as GestureDefinition).fallback! : name
}
/** The time between two samples of an action, in milliseconds. */
const SAMPLE_MS = 4

function rectOf(support: Support): Rect {
  return support === 'seat' ? { ...BODY, height: POSES.sit.bottom - BODY.y } : BODY
}

/** Every transform of an action, at `support`, before the window keeps it in. */
function transforms(name: ActionName, support: Support, front = false): FigureTransform[] {
  const list: FigureTransform[] = []
  for (let at = 0; at <= ACTION_MS[name]; at += SAMPLE_MS)
    list.push(figureTransform(sampleBody(name, at, front), DESIGN_SIZE.height, support, rectOf(support).width))
  return list
}

describe('what an action shows at 216 by 312', () => {
  const pivot = pivotOf('feet', BODY, POSES)
  const spec = deformSpecOf('feet', BODY, POSES)
  const head = { x: pivot.x, y: BODY.y }

  it.each(MOVING)('%s: the head goes over or down, or it turns far', (action) => {
    const name = shownAs(action)
    let moved = 0
    for (const transform of transforms(name, 'feet')) {
      const deform = createDeform(spec, transform.bend, transform.dip, transform.sway, transform.shift)
      const now = transformPoint(transform, pivot, deform ? deform(head) : head)
      moved = Math.max(moved, Math.hypot(now.x - head.x, now.y - head.y))
    }
    let turned = 0
    for (let at = 0; at <= ACTION_MS[name]; at += SAMPLE_MS) {
      const values = sampleAction(name, at)
      turned = Math.max(turned, Math.abs(values.headX ?? 0), Math.abs(values.headY ?? 0), Math.abs(values.headZ ?? 0), Math.abs(values.bodyX ?? 0))
    }
    expect(moved >= 6 || turned >= 0.6, `${name}: ${moved.toFixed(1)} points, ${turned}`).toBe(true)
  })

  it('bends instead of tilting the whole of her', () => {
    for (const name of MOVING) {
      for (const transform of transforms(name, 'feet'))
        expect(Math.abs(transform.angle), name).toBeLessThanOrEqual(2 * Math.PI / 180)
    }
    expect(Math.max(...transforms('tiltRight', 'feet').map(item => item.bend))).toBeGreaterThan(4 * Math.PI / 180)
  })

  it('takes her upper body down for a bow', () => {
    expect(Math.max(...transforms('bow', 'feet').map(item => item.dip))).toBeGreaterThan(18)
  })
})

describe('the sway (PRO-1285)', () => {
  const spec = deformSpecOf('feet', BODY, POSES)
  const deform = createDeform(spec, 0, 0, 5)!
  const feet = BODY.y + BODY.height

  it('takes her middle and what is over it to the side, over soles that stay', () => {
    expect(deform({ x: 100, y: feet })).toEqual({ x: 100, y: feet })
    expect(deform({ x: 100, y: BODY.y }).x).toBeCloseTo(105, 6)
    expect(deform({ x: 100, y: BODY.y }).y).toBeCloseTo(BODY.y, 6)
    expect(createDeform(spec, 0, 0, 0)).toBeUndefined()
  })

  it('is no offset of the whole of her, and is not still', () => {
    const transform = figureTransform({ sway: 4 }, DESIGN_SIZE.height, 'feet', BODY.width)
    expect(transform).toMatchObject({ x: 0, sway: 4 })
    expect(isStill(transform)).toBe(false)
  })
})

describe('the turn at the belt (PRO-1235, PRO-1345)', () => {
  const spec = deformSpecOf('feet', BODY, POSES)
  const deform = createDeform(spec, 0.2)!
  const feet = BODY.y + BODY.height

  it('is nothing without a bend or a dip', () => {
    expect(createDeform(spec, 0, 0)).toBeUndefined()
  })

  it('does not move the shoes, turns at the belt, and takes the head over', () => {
    for (const point of [{ x: 60, y: feet }, { x: 150, y: feet - 20 }, { x: 108, y: feet + 2 }]) {
      expect(deform(point).x).toBeCloseTo(point.x, 9)
      expect(deform(point).y).toBeCloseTo(point.y, 9)
    }
    const shift = (y: number) => deform({ x: 108, y }).x - 108
    expect(shift(BODY.y)).toBeGreaterThan(20)
    expect(shift(BODY.y)).toBeGreaterThan(shift(BODY.y + 80))
    // Just under the belt nothing goes far.
    expect(Math.abs(shift(BODY.y + 160))).toBeLessThan(3)
    expect(createDeform(spec, -0.2)!({ x: 108, y: BODY.y }).x - 108).toBeCloseTo(-shift(BODY.y), 6)
  })

  it('keeps the shape of the head', () => {
    const a = { x: 70, y: BODY.y + 10 }
    const b = { x: 140, y: BODY.y + 80 }
    const before = Math.hypot(a.x - b.x, a.y - b.y)
    expect(Math.abs(Math.hypot(deform(a).x - deform(b).x, deform(a).y - deform(b).y) - before)).toBeLessThan(0.5)
  })

  it('holds a carried body at the grip, and swings what hangs below', () => {
    const hang = createDeform(deformSpecOf('grip', BODY, POSES), 0.2)!
    expect(hang({ x: 100, y: POSES.grip.y - 30 })).toEqual({ x: 100, y: POSES.grip.y - 30 })
    expect(hang({ x: 108, y: feet }).x).toBeGreaterThan(115)
  })

  it('takes the entire skirt with the hips over planted legs and shoes (PRO-1493)', () => {
    const dip = createDeform(spec, 0, 20)!
    for (const height of [1, BELT, 0.3, HEM, 0.1]) {
      const point = { x: 90, y: feet - BODY.height * height }
      expect(dip(point)).toEqual({ x: point.x, y: point.y + 20 })
    }
    expect(partDeform(dip, 'leg')).toBeUndefined()
    expect(partDeform(dip, 'shoe')).toBeUndefined()
    expect(dip({ x: 108, y: feet }).y).toBe(feet)
  })

  it('keeps the same dip at the hem during a turn without moving the seat (PRO-1493)', () => {
    const hem = { x: 140, y: feet - BODY.height * HEM }
    const turn = createDeform(spec, 0.08, 0, 4, 0.03)!(hem)
    for (const depth of [-4, 16])
      expect(createDeform(spec, 0.08, depth, 4, 0.03)!(hem)).toEqual({ x: turn.x, y: turn.y + depth })
    const seated = createDeform(deformSpecOf('seat', BODY, POSES), 0, 4)!
    const seat = { x: 108, y: POSES.sit.seatY }
    expect(seated(seat)).toEqual(seat)
    expect(seated({ x: 108, y: BODY.y }).y).toBe(BODY.y + 4)
  })

  it('gives way at the edge of the window before she slides off her place', () => {
    // A wide body, with little room at its sides.
    const wide = { x: 8, y: 49, width: 200, height: 261 }
    const pivot = pivotOf('feet', wide, POSES)
    const wideSpec = deformSpecOf('feet', wide, POSES)
    const transform = figureTransform({ bend: 40 }, DESIGN_SIZE.height, 'feet', wide.width)
    const kept = keepInWindow(transform, pivot, wide, DESIGN_SIZE, { spec: wideSpec })
    expect(kept.bend).toBeLessThan(transform.bend)
    const bounds = transformedBounds(kept, pivot, wide, createDeform(wideSpec, kept.bend, kept.dip))
    expect(bounds.x).toBeGreaterThanOrEqual(-1e-6)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(DESIGN_SIZE.width + 1e-6)
  })

  it('keeps a body that tumbles in the air inside the window', () => {
    const pivot = pivotOf('air', BODY, POSES)
    expect(pivot).toEqual({ x: 108, y: 179.5 })
    for (const values of [{ tilt: 16, bend: 12, dip: -0.02 }, { tilt: -16, bend: -12 }]) {
      const kept = keepInWindow(figureTransform(values, DESIGN_SIZE.height, 'air', BODY.width), pivot, BODY, DESIGN_SIZE, { spec, free: true })
      const bounds = transformedBounds(kept, pivot, BODY, createDeform(spec, kept.bend, kept.dip))
      expect(bounds.x).toBeGreaterThanOrEqual(-1e-6)
      expect(bounds.y).toBeGreaterThanOrEqual(-1e-6)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(DESIGN_SIZE.width + 1e-6)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(DESIGN_SIZE.height + 1e-6)
      expect(Math.abs(kept.angle)).toBeGreaterThan(8 * Math.PI / 180)
    }
  })

  it('keeps the whole of a swing of 25 degrees in a window with room at its sides (PRO-1245)', () => {
    const window = windowSizeFor(0.6)
    const side = frameIn(window).x
    const body = { ...BODY, x: BODY.x + side }
    for (const tilt of [-25, 25]) {
      const transform = figureTransform({ tilt }, window.height, 'grip', body.width)
      const kept = keepInWindow(transform, { x: POSES.grip.x + side, y: POSES.grip.y }, body, window, { pinned: true })
      expect(kept.angle).toBeCloseTo(transform.angle, 9)
      expect(kept.x).toBeCloseTo(0, 9)
      // A window with no such room makes the swing smaller.
      const narrow = keepInWindow(transform, POSES.grip, BODY, DESIGN_SIZE, { pinned: true })
      expect(Math.abs(narrow.angle)).toBeLessThan(Math.abs(transform.angle))
    }
  })

  it('holds the turn and the dip to their limits', () => {
    expect(limitBody({ bend: 20, dip: 0.3 })).toEqual({ bend: MAX_BEND, dip: MAX_DIP })
    expect(limitBody({ bend: -20, dip: -0.3 })).toEqual({ bend: -MAX_BEND, dip: -MAX_RISE })
    expect(limitBody({ x: 30 })).toEqual({ x: 30 })
  })
})

describe('the start, the end, and the feet', () => {
  it.each(ACTION_NAMES)('%s: starts and ends with no transform, in both kinds of pose', (name) => {
    for (const front of [false, true]) {
      for (const at of [0, ACTION_MS[name]])
        expect(isStill(figureTransform(sampleBody(name, at, front), DESIGN_SIZE.height, 'feet', BODY.width))).toBe(true)
    }
    for (const tracks of [ACTIONS[name].body, ACTIONS[name].front?.body]) {
      for (const [key, track] of Object.entries(tracks ?? {})) {
        expect(track[0], key).toEqual([0, 0])
        expect(track.at(-1), key).toEqual([1, 0])
        const times = track.map(point => point[0])
        expect(times, key).toEqual([...times].sort((a, b) => a - b))
      }
    }
  })

  /** Only these leave the ground: by a hop, up on her toes, or by going down behind the edge. */
  const OFF_GROUND: readonly ActionName[] = ['hop', 'hopTwice', 'spin', 'fidget', 'huffStomp', 'sneeze', 'hiccup', 'popUp', 'halfHide', 'starryEyes', 'jumpBack', 'lookUp', 'yawning', 'tiptoe']

  it('lets only the hops and the hiding leave the ground', () => {
    const leaving = ACTION_NAMES.filter(name => ACTIONS[name].body?.lift || ACTIONS[name].body?.sink)
    expect([...leaving].sort()).toEqual([...OFF_GROUND].sort())
  })

  it.each(ACTION_NAMES.filter(name => !OFF_GROUND.includes(name)))('%s: the lower shoe stays on the ground', (name) => {
    const pivot = pivotOf('feet', BODY, POSES)
    const half = BODY.width * FOOT_HALF_WIDTH
    for (const transform of transforms(name, 'feet')) {
      const lower = Math.max(
        transformPoint(transform, pivot, { x: pivot.x - half, y: pivot.y }).y,
        transformPoint(transform, pivot, { x: pivot.x + half, y: pivot.y }).y,
      )
      expect(lower).toBeCloseTo(pivot.y, 6)
    }
  })

  it('turns about the feet, the seat, or the grip point', () => {
    expect(pivotOf('feet', BODY, POSES)).toEqual({ x: 108, y: 310 })
    expect(pivotOf('seat', BODY, POSES)).toEqual({ x: 108, y: 247 })
    expect(pivotOf('grip', BODY, POSES)).toEqual({ x: 108, y: 163 })
    expect(pivotOf('seat', BODY, undefined)).toEqual({ x: 108, y: 310 })
    const pivot = pivotOf('grip', BODY, POSES)
    const moved = transformPoint(figureTransform({ tilt: 6, dip: 0.05 }, DESIGN_SIZE.height, 'grip', BODY.width), pivot, pivot)
    expect(moved.x).toBeCloseTo(pivot.x)
    expect(moved.y).toBeCloseTo(pivot.y)
  })

  it('slides as far as the window is high', () => {
    expect(figureTransform({ x: 10 }, 312, 'feet', 130).x).toBe(10)
    expect(figureTransform({ x: 10 }, 520, 'feet', 216).x).toBeCloseTo(16.67, 1)
  })
})

describe('the edges of the window', () => {
  const window = DESIGN_SIZE

  it.each(ACTION_NAMES)('%s: a standing body needs no correction, and stays inside', (name) => {
    const pivot = pivotOf('feet', BODY, POSES)
    const spec = deformSpecOf('feet', BODY, POSES)
    for (const transform of transforms(name, 'feet')) {
      expect(keepInWindow(transform, pivot, BODY, window, { spec })).toEqual(transform)
      const bounds = transformedBounds(transform, pivot, BODY, createDeform(spec, transform.bend, transform.dip))
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.y).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(window.width)
    }
  })

  it.each(ACTION_NAMES)('%s: a sitting body and a carried one are kept inside', (name) => {
    for (const support of ['seat', 'grip'] as const) {
      const body = rectOf(support)
      const pivot = pivotOf(support, body, POSES)
      const spec = deformSpecOf(support, body, POSES)
      for (const transform of transforms(name, support, true)) {
        const kept = keepInWindow(transform, pivot, body, window, { spec })
        const bounds = transformedBounds(kept, pivot, body, createDeform(spec, kept.bend, kept.dip))
        expect(bounds.x, support).toBeGreaterThanOrEqual(-1e-6)
        expect(bounds.y, support).toBeGreaterThanOrEqual(-1e-6)
        expect(bounds.x + bounds.width, support).toBeLessThanOrEqual(window.width + 1e-6)
        expect(transformPoint(kept, pivot, { x: pivot.x, y: body.y + body.height }).y, support).toBeLessThanOrEqual(window.height + 1e-6)
      }
    }
  })

  it('keeps a wide body inside too', () => {
    const wide = { x: 8, y: 49, width: 200, height: 261 }
    const pivot = pivotOf('feet', wide, POSES)
    for (const name of MOVING) {
      for (let at = 0; at <= ACTION_MS[name]; at += 16) {
        const transform = figureTransform(sampleBody(name, at), DESIGN_SIZE.height, 'feet', wide.width)
        const bounds = transformedBounds(keepInWindow(transform, pivot, wide, window), pivot, wide)
        expect(bounds.x, name).toBeGreaterThanOrEqual(-0.5)
        expect(bounds.x + bounds.width, name).toBeLessThanOrEqual(window.width + 0.5)
        expect(bounds.y, name).toBeGreaterThanOrEqual(-0.5)
      }
    }
  })
})
