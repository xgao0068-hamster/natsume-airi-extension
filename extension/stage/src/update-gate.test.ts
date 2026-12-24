import type { GateModel } from './update-gate'

import { describe, expect, it } from 'vitest'

import { createUpdateGate, JUMP_SHARE } from './update-gate'

function fakeModel() {
  const model: GateModel = {
    parameters: {
      ids: ['ParamAngleX', 'ParamBreath', 'ParamEyeLOpen'],
      values: new Float32Array([0, 0, 1]),
      minimumValues: new Float32Array([-30, 0, 0]),
      maximumValues: new Float32Array([30, 1, 1]),
    },
    parts: { opacities: new Float32Array([1, 0]) },
  }
  return model
}

describe('leaving out updates of the core while she only breathes (PRO-1275)', () => {
  it('runs every update unless it is quiet', () => {
    const gate = createUpdateGate(fakeModel())
    expect([1, 2, 3].map(() => gate.due(false))).toEqual([true, true, true])
  })

  it('leaves out every second one in a quiet time, after the first', () => {
    const model = fakeModel()
    const gate = createUpdateGate(model)
    const runs = [0, 1, 2, 3, 4].map((frame) => {
      model.parameters.values[1] = frame * JUMP_SHARE / 4
      return gate.due(true)
    })
    expect(runs).toEqual([true, false, true, false, true])
  })

  it('never leaves out a blink, a jump of a parameter, or a change of a part', () => {
    const model = fakeModel()
    const gate = createUpdateGate(model)
    gate.due(true)
    model.parameters.values[2] = 0.95
    expect(gate.due(true)).toBe(true)
    model.parameters.values[0] = 60 * JUMP_SHARE * 1.5
    expect(gate.due(true)).toBe(true)
    model.parts.opacities[1] = 0.1
    expect(gate.due(true)).toBe(true)
    expect(gate.due(true)).toBe(false)
  })
})
