import { describe, expect, it } from 'vitest'

import { createOutlineGate, OUTLINE_REFRESH_MS, OUTLINE_SLACK } from './outline-gate'

const points = (...values: number[]): Float32Array => new Float32Array(values)

describe('when the hit mask is filled again (PRO-1275)', () => {
  it('is filled once, and not again while nothing moves by more than a press can tell', () => {
    const gate = createOutlineGate()
    expect(gate.due(points(10, 20, 30, 40), 4, 0)).toBe(true)
    expect(gate.due(points(10, 20, 30, 40), 4, 400)).toBe(false)
    expect(gate.due(points(10, 20 + OUTLINE_SLACK, 30, 40), 4, 800)).toBe(false)
  })

  it('adds up a slow drift against the last fill, not against the last look', () => {
    const gate = createOutlineGate()
    expect(gate.due(points(0, 0), 2, 0)).toBe(true)
    expect(gate.due(points(1, 0), 2, 400)).toBe(false)
    expect(gate.due(points(2, 0), 2, 800)).toBe(true)
    expect(gate.due(points(3, 0), 2, 1200)).toBe(false)
  })

  it('is filled again for other meshes, when it is forced, and now and then in any case', () => {
    const gate = createOutlineGate()
    expect(gate.due(points(1, 2, 3, 4), 4, 0)).toBe(true)
    expect(gate.due(points(1, 2, 3, 4), 2, 100)).toBe(true)
    expect(gate.due(points(1, 2, 3, 4), 4, 200)).toBe(true)
    expect(gate.due(points(1, 2, 3, 4), 4, 300, true)).toBe(true)
    expect(gate.due(points(1, 2, 3, 4), 4, 300 + OUTLINE_REFRESH_MS - 1)).toBe(false)
    expect(gate.due(points(1, 2, 3, 4), 4, 300 + OUTLINE_REFRESH_MS)).toBe(true)
  })

  it('does not take a value that is not a number for one that stayed', () => {
    const gate = createOutlineGate()
    gate.due(points(1, 2), 2, 0)
    expect(gate.due(points(Number.NaN, 2), 2, 100)).toBe(true)
  })
})
