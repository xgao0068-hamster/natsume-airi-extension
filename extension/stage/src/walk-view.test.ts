import { describe, expect, it } from 'vitest'

import { createWalkView, WALK_VIEW, writeWalkStep } from './walk-view'

function core(ids: string[]) {
  const values = new Map<string, number>()
  return {
    values,
    getParameterIndex: (id: string) => (ids.includes(id) ? ids.indexOf(id) : ids.length),
    getParameterCount: () => ids.length,
    setParameterValueById: (id: string, value: number) => values.set(id, value),
    addParameterValueById: (id: string, value: number) => values.set(id, (values.get(id) ?? 0) + value),
  }
}

describe('the look of a walk', () => {
  it('turns to the side that she goes to, and moves her weight before the first step', () => {
    const view = createWalkView()
    view.set(-1, 0, 0, 1000)
    expect(view.step(1000)).toMatchObject({ yawDeg: -90, walking: true, weight: 0 })
    expect(view.step(1000 + WALK_VIEW.shiftAfterMs + WALK_VIEW.shiftMs / 2).weight).toBeCloseTo(-1, 6)
    expect(view.step(1000 + WALK_VIEW.shiftAfterMs + WALK_VIEW.shiftMs).weight).toBe(0)
  })

  it('shows the frame of the step that the body says, and does not go on by itself', () => {
    const view = createWalkView()
    view.set(1, 0.125, 45, 0)
    expect(view.step(5000)).toMatchObject({ yawDeg: 90, phase: 0.125, speed: 45 })
    expect(view.step(9000).phase).toBe(0.125)
    expect(view.step(9000).bodyY).toBeCloseTo(-WALK_VIEW.bounce, 6)
  })

  it('turns back to the front and wobbles a little after a walk that she ended, and not after one that was cut', () => {
    const view = createWalkView()
    view.set(1, 0.5, 45, 0)
    view.stop(1000, true)
    const look = view.step(1000 + WALK_VIEW.wobblePeriodMs / 4)
    expect(look).toMatchObject({ yawDeg: undefined, walking: false, speed: 0 })
    expect(Math.abs(look.tilt)).toBeGreaterThan(0.5)
    expect(view.step(1000 + WALK_VIEW.wobbleMs).tilt).toBe(0)
    view.set(1, 0, 0, 3000)
    view.stop(3500, false)
    expect(view.step(3600).tilt).toBe(0)
  })

  it('writes the step only to a model that has it, and sets it back when she stands', () => {
    const view = createWalkView()
    view.set(1, 0.25, 45, 0)
    const side = core(['ParamWalkPhase', 'ParamWeightShift'])
    writeWalkStep(side, view.step(100), false)
    expect(side.values.get('ParamWalkPhase')).toBe(0.25)
    const front = core(['ParamAngleX'])
    writeWalkStep(front, view.step(100), false)
    expect(front.values.size).toBe(0)
    view.stop(200, true)
    // While the side model fades out, its legs stay where they were.
    writeWalkStep(side, view.step(210), true)
    expect(side.values.get('ParamWalkPhase')).toBe(0.25)
    writeWalkStep(side, view.step(400), false)
    expect(side.values.get('ParamWalkPhase')).toBe(0)
  })
})
