import type { ActionName } from '../../shared/performances'
import type { FigureTransform, Support } from './figure-motion'
import type { Rect } from './geometry'
import type { PoseGeometry } from './pose-anchors'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, ACTION_NAMES, BLINK_ACTIONS } from '../../shared/performances'
import {
  DESIGN_SIZE,
  FOOT_HALF_WIDTH,
  figureTransform,
  isStill,
  keepInWindow,
  pivotOf,
  transformedBounds,
  transformPoint,
} from './figure-motion'
import { ACTIONS } from './performance-data'
import { sampleBody } from './performer'

/** The drawn body in her window of 216 by 312 points, from the figure that the stage reports. */
const BODY: Rect = { x: 43.2, y: 49, width: 129.6, height: 261 }
/** The seat line, the soles, and the grip point in that window. */
const POSES: PoseGeometry = { sit: { seatY: 247, bottom: 306 }, grip: { x: 108, y: 163 } }
/** The blinks and the two glances move the eyes only. */
const EYES_ONLY: readonly ActionName[] = [...BLINK_ACTIONS, 'glanceLeft', 'glanceRight']
const MOVING = ACTION_NAMES.filter(name => !EYES_ONLY.includes(name))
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

describe('the least that an action moves her at 216 by 312', () => {
  const pivot = pivotOf('feet', BODY, POSES)
  const head = { x: pivot.x, y: BODY.y }
  const middle = { x: pivot.x, y: BODY.y + BODY.height / 2 }

  it.each(MOVING)('%s: moves the head or the body 8 points or more, or changes the height by 6 percent or more', (name) => {
    let moved = 0
    let height = 0
    for (const transform of transforms(name, 'feet')) {
      for (const point of [head, middle]) {
        const now = transformPoint(transform, pivot, point)
        moved = Math.max(moved, Math.hypot(now.x - point.x, now.y - point.y))
      }
      height = Math.max(height, Math.abs(transform.scaleY - 1))
    }
    expect(moved >= 8 || height >= 0.06, `${name}: ${moved.toFixed(1)} points, ${(height * 100).toFixed(1)} percent`).toBe(true)
  })

  it('makes a tiptoe taller, a crouch lower and wider, a flinch smaller, and a step closer bigger', () => {
    const extreme = (name: ActionName, key: 'scaleX' | 'scaleY', of: typeof Math.max) => of(...transforms(name, 'feet').map(item => item[key]))
    expect(extreme('tiptoe', 'scaleY', Math.max)).toBeGreaterThan(1.1)
    for (const name of ['crouch', 'deepCrouch'] as const) {
      expect(extreme(name, 'scaleY', Math.min), name).toBeLessThan(0.9)
      expect(extreme(name, 'scaleX', Math.max), name).toBeGreaterThan(1.08)
    }
    expect(extreme('flinch', 'scaleX', Math.min)).toBeLessThan(0.94)
    expect(extreme('flinch', 'scaleY', Math.min)).toBeLessThan(0.9)
    expect(extreme('leanIn', 'scaleX', Math.max)).toBeGreaterThan(1.07)
    expect(extreme('stretch', 'scaleY', Math.max)).toBeGreaterThan(1.1)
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

  it.each(ACTION_NAMES)('%s: the lower shoe stays on the ground', (name) => {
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
    const moved = transformPoint(figureTransform({ tilt: 6, sx: 0.1, sy: -0.1 }, DESIGN_SIZE.height, 'grip', BODY.width), pivot, pivot)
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
    for (const transform of transforms(name, 'feet')) {
      expect(keepInWindow(transform, pivot, BODY, window)).toEqual(transform)
      const bounds = transformedBounds(transform, pivot, BODY)
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.y).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(window.width)
    }
  })

  it.each(ACTION_NAMES)('%s: a sitting body and a carried one are kept inside', (name) => {
    for (const support of ['seat', 'grip'] as const) {
      const body = rectOf(support)
      const pivot = pivotOf(support, body, POSES)
      for (const transform of transforms(name, support, true)) {
        const kept = keepInWindow(transform, pivot, body, window)
        const bounds = transformedBounds(kept, pivot, body)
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
