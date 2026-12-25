import type { Shape } from './seat-hint'

import { describe, expect, it } from 'vitest'

import { boardBox, motionAnimation, SWING } from './seat-hint'
import { seatHintShapes, seatShapes } from './seat-hint-drawing'
import { SeatChoice, seatKindAt } from './seat-hint-time'

const at = (hour: number, minute = 0): Date => new Date(2026, 0, 1, hour, minute)

/** Her figure and the seat line in the stage window at three sizes. */
const places = [
  { window: { width: 216, height: 312 }, figure: { x: 16, y: 50, width: 184, height: 260 }, seatY: 245 },
  { window: { width: 360, height: 520 }, figure: { x: 27, y: 83, width: 307, height: 433 }, seatY: 408 },
  // A figure that is as wide as the window.
  { window: { width: 216, height: 312 }, figure: { x: 0, y: 50, width: 216, height: 260 }, seatY: 245 },
]

function flat(shapes: readonly Shape[]): Shape[] {
  return shapes.flatMap(shape => [shape, ...flat(shape.children ?? [])])
}

/** The points that a shape names. A path of these drawings uses M, L, H, V, Q, A, and Z, and a short `l` in a knot. */
function points(shape: Shape): Array<{ x?: number, y?: number }> {
  const { attrs } = shape
  if (shape.tag === 'circle' || shape.tag === 'ellipse') {
    if (attrs.cx === undefined)
      return []
    const rx = Number(attrs.rx ?? attrs.r)
    const ry = Number(attrs.ry ?? attrs.r)
    return [{ x: Number(attrs.cx) - rx, y: Number(attrs.cy) - ry }, { x: Number(attrs.cx) + rx, y: Number(attrs.cy) + ry }]
  }
  if (shape.tag === 'rect')
    return [{ x: Number(attrs.x), y: Number(attrs.y) }, { x: Number(attrs.x) + Number(attrs.width), y: Number(attrs.y) + Number(attrs.height) }]
  if (shape.tag !== 'path')
    return []
  return [...String(attrs.d).matchAll(/([MLHVQAZ])([^A-Za-z]*)/g)].flatMap(([, command, rest]): Array<{ x?: number, y?: number }> => {
    const values = rest!.trim().split(/\s+/).map(Number)
    if (command === 'H')
      return [{ x: values[0]! }]
    if (command === 'V')
      return [{ y: values[0]! }]
    if (command === 'A')
      return [{ x: values[5]!, y: values[6]! }]
    return Array.from({ length: Math.floor(values.length / 2) }, (_, i) => ({ x: values[i * 2]!, y: values[i * 2 + 1]! }))
  })
}

const moonOf = (shapes: readonly Shape[]): string =>
  String(flat(shapes).find(shape => shape.tag === 'path' && String(shape.attrs.fill).endsWith('-moon)'))?.attrs.d)

describe('the time of the seat', () => {
  it('is the day seat from 6:00, and the night seat from 18:00', () => {
    expect(seatKindAt(at(5, 59))).toBe('night')
    expect(seatKindAt(at(6))).toBe('day')
    expect(seatKindAt(at(17, 59))).toBe('day')
    expect(seatKindAt(at(18))).toBe('night')
    expect(seatKindAt(at(0))).toBe('night')
  })

  it('does not change under her, and changes the next time that she sits', () => {
    const choice = new SeatChoice()
    expect(choice.sit(at(17, 59))).toBe('day')
    expect(choice.sit(at(18, 1))).toBe('day')
    choice.leave()
    expect(choice.sit(at(18, 1))).toBe('night')
  })

  it('takes the kind of the hint that was shown', () => {
    expect(new SeatChoice().sit(at(18), 'day')).toBe('day')
  })
})

describe('the seat drawings', () => {
  it('stay inside the stage window, at every size', () => {
    for (const { window, figure, seatY } of places) {
      const box = boardBox(window, figure, seatY)
      for (const kind of ['day', 'night'] as const) {
        for (const point of flat(seatShapes(kind, box, window, 'a')).flatMap(points)) {
          if (point.x !== undefined) {
            expect(box.left + point.x).toBeGreaterThanOrEqual(-0.5)
            expect(box.left + point.x).toBeLessThanOrEqual(window.width + 0.5)
          }
          if (point.y !== undefined) {
            // The ropes and the threads begin above the window.
            expect(point.y).toBeGreaterThanOrEqual(-SWING.ropeAbove - 2)
            expect(point.y).toBeLessThanOrEqual(window.height)
          }
        }
      }
    }
  })

  it('hang the moon by a thread that ends on its upper horn', () => {
    for (const { window, figure, seatY } of places) {
      const shapes = seatShapes('night', boardBox(window, figure, seatY), window, 'a')
      const [x, y] = moonOf(shapes).split(' ').slice(1, 3)
      expect(flat(shapes).map(shape => shape.attrs.d)).toContain(`M ${x} ${-SWING.ropeAbove} V ${y}`)
    }
  })

  it('give the hint of the same time: the board by day, and the moon at night', () => {
    const { window, figure, seatY } = places[0]!
    const box = boardBox(window, figure, seatY)
    const day = flat(seatHintShapes('day', box, window, 'a'))
    expect(day.filter(shape => shape.tag === 'rect').map(shape => shape.attrs.fill)).toEqual([SWING.woodFront, SWING.woodTop])
    expect(moonOf(day)).toBe('undefined')
  })

  it('show the whole moon alone as the night hint, where the moon will be', () => {
    for (const { window, figure, seatY } of places) {
      const box = boardBox(window, figure, seatY)
      const hint = flat(seatHintShapes('night', box, window, 'a'))
      expect(hint.filter(shape => shape.tag === 'path')).toHaveLength(1)
      expect(hint.some(shape => shape.tag === 'rect' || shape.tag === 'circle')).toBe(false)
      expect(hint.find(shape => shape.tag === 'path')!.attrs).not.toHaveProperty('stroke')
      // The same outline: the hint counts from the seat line, and the seat from the top of the window.
      const seated = moonOf(seatShapes('night', box, window, 'a')).split(' ')
      const shown = moonOf(hint).split(' ')
      expect(shown).toHaveLength(seated.length)
      // The places of the values that are heights: of the start, and of the ends of the two arcs.
      const heights = [2, 10, 18]
      seated.forEach((value, i) => {
        if (Number.isNaN(Number(value)))
          expect(shown[i]).toBe(value)
        else
          expect(Number(shown[i])).toBeCloseTo(Number(value) - (heights.includes(i) ? box.top : 0), 1)
      })
    }
  })

  it('sway the leaves and the stars by 1 to 2 degrees, and keep the seat still', () => {
    const { window, figure, seatY } = places[0]!
    const box = boardBox(window, figure, seatY)
    for (const kind of ['day', 'night'] as const) {
      const moving = flat(seatShapes(kind, box, window, 'a')).filter(shape => shape.motion?.kind === 'sway')
      expect(moving.length).toBeGreaterThanOrEqual(3)
      for (const shape of moving) {
        expect(shape.motion!.degrees).toBeGreaterThanOrEqual(1)
        expect(shape.motion!.degrees).toBeLessThanOrEqual(2)
        expect(flat([shape]).some(part => part.tag === 'rect')).toBe(false)
      }
    }
  })

  it('are the same every time', () => {
    const { window, figure, seatY } = places[0]!
    const box = boardBox(window, figure, seatY)
    expect(seatShapes('day', box, window, 'a')).toEqual(seatShapes('day', box, window, 'a'))
  })

  it('go to and fro, each about its point and in its own time', () => {
    const motion = { kind: 'sway' as const, x: 1, y: 2, degrees: 1.5, seconds: 5, delay: -1 }
    const timing = { duration: 5000, delay: -1000, iterations: Number.POSITIVE_INFINITY, direction: 'alternate', easing: 'ease-in-out' }
    expect(motionAnimation(motion)).toEqual({
      transformOrigin: '1px 2px',
      keyframes: [{ transform: 'rotate(-1.5deg)' }, { transform: 'rotate(1.5deg)' }],
      timing,
    })
    // The glow starts faint, and its way ends at the full strength of the element.
    expect(motionAnimation({ ...motion, kind: 'glow' })).toMatchObject({ keyframes: [{ opacity: 0.6, offset: 0 }], timing })
  })
})
