import type { MarkContext } from './symbol-art'

import { describe, expect, it } from 'vitest'

import { SYMBOL_NAMES } from '../../shared/performances'
import { drawSymbol, RIM } from './symbol-art'

interface Paint {
  kind: 'fill' | 'stroke'
  color: string
  width: number
}

/** A context that keeps the points of the paths and the paints, and draws nothing. */
function recorder() {
  const paints: Paint[] = []
  const points: number[] = []
  const state = { fillStyle: '', strokeStyle: '', lineWidth: 1 }
  const at = (...values: number[]) => void points.push(...values)
  const context = Object.assign(state, {
    lineCap: 'butt',
    lineJoin: 'miter',
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    moveTo: at,
    lineTo: at,
    quadraticCurveTo: at,
    bezierCurveTo: at,
    arc: (x: number, y: number, radius: number) => at(x - radius, y - radius, x + radius, y + radius),
    ellipse: (x: number, y: number, rx: number, ry: number) => at(x - rx, y - ry, x + rx, y + ry),
    fill: () => void paints.push({ kind: 'fill', color: state.fillStyle, width: 0 }),
    stroke: () => void paints.push({ kind: 'stroke', color: state.strokeStyle, width: state.lineWidth }),
  })
  return { context: context as unknown as MarkContext, paints, points }
}

describe('the drawings of the marks', () => {
  it.each(SYMBOL_NAMES)('%s: a white rim under a color, thick lines, inside its box', (name) => {
    for (const ms of [0, 250, 1000, 2200]) {
      const { context, paints, points } = recorder()
      drawSymbol(context, name, 32, ms)
      const rim = paints.findIndex(paint => paint.kind === 'stroke' && paint.color === RIM)
      expect(rim).toBeGreaterThanOrEqual(0)
      expect(paints.slice(rim + 1).some(paint => paint.color !== RIM && paint.color !== '')).toBe(true)
      for (const paint of paints) {
        if (paint.kind === 'stroke')
          expect(paint.width).toBeGreaterThanOrEqual(5)
      }
      for (const value of points)
        expect(Math.abs(value)).toBeLessThanOrEqual(50)
    }
  })
})
