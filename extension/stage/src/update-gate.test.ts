import type { GateModel } from './update-gate'

import { describe, expect, it } from 'vitest'

import { createUpdateGate, JUMP_SHARE, LID_JUMP } from './update-gate'

function fakeModel() {
  const model: GateModel = {
    parameters: {
      ids: ['ParamAngleX', 'ParamBreath', 'ParamEyeLOpen', 'ParamEyeBallX'],
      values: new Float32Array([0, 0, 1, 0]),
      minimumValues: new Float32Array([-30, 0, 0, -1]),
      maximumValues: new Float32Array([30, 1, 1, 1]),
    },
    parts: { ids: ['PartBody', 'PartArm'], opacities: new Float32Array([1, 0]) },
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
    model.parameters.values[2] = 1 - LID_JUMP * 2
    expect(gate.due(true)).toBe(true)
    model.parameters.values[0] = 60 * JUMP_SHARE * 1.5
    expect(gate.due(true)).toBe(true)
    model.parts.opacities[1] = 0.1
    expect(gate.due(true)).toBe(true)
    expect(gate.due(true)).toBe(false)
  })
})

describe('what keeps the core from being left out (PRO-1275)', () => {
  it('lets her eyes wander and her breath go on at 20 frames a second', () => {
    const model = fakeModel()
    const gate = createUpdateGate(model)
    gate.due(true)
    // A step of the idle motion of the eyes, and of a breath in.
    model.parameters.values[3] = 0.115
    model.parameters.values[1] = 0.052
    expect(gate.due(true)).toBe(false)
  })

  it('names every parameter and part that jumped, and only when it would have left the update out', () => {
    const model = fakeModel()
    const gate = createUpdateGate(model)
    const named: string[] = []
    const blame = (name: string) => named.push(name)
    gate.due(true, blame)
    model.parameters.values[0] = 30
    model.parts.opacities[1] = 1
    expect(gate.due(true, blame)).toBe(true)
    expect(named).toEqual(['ParamAngleX', 'PartArm'])
    // Not quiet: nothing would be left out, so nothing is to blame.
    model.parameters.values[0] = 0
    gate.due(false, blame)
    expect(named).toHaveLength(2)
  })
})
