import { describe, expect, it } from 'vitest'

import { createInertia, INERTIA_PARAMETERS, LOOSE_END, pushPhysics, SKIRT_OUTPUT, writeLift, writeSkirtShare } from './inertia'

const NONE = { x: 0, y: 0 }

describe('what the physics feels of the whole character (PRO-1235)', () => {
  it('is pushed while the head moves, against the move when it stops, and then not at all', () => {
    const inertia = createInertia()
    inertia.step({ nowMs: 0, head: NONE, flight: NONE })
    const sides: number[] = []
    for (let at = 16; at <= 1600; at += 16)
      sides.push(inertia.step({ nowMs: at, head: { x: Math.min(30, at / 10), y: 0 }, flight: NONE }).side)
    expect(Math.max(...sides)).toBeGreaterThan(0.4)
    expect(Math.min(...sides)).toBeLessThan(-0.05)
    expect(sides.at(-1)).toBe(0)
  })

  it('feels a fall as a move down', () => {
    const inertia = createInertia()
    inertia.step({ nowMs: 0, head: NONE, flight: NONE })
    let up = 0
    for (let at = 16; at <= 400; at += 16)
      up = inertia.step({ nowMs: at, head: NONE, flight: { x: 0, y: 2000 } }).up
    expect(up).toBeLessThan(-0.5)
  })

  it('adds to the angles for the physics only, and puts them back', () => {
    const ids = INERTIA_PARAMETERS.map(parameter => parameter.id)
    const values = new Map(ids.map(id => [id, 2]))
    const core = {
      getParameterIndex: (id: string) => ids.indexOf(id),
      getParameterCount: () => ids.length,
      getParameterMaximumValue: () => 30,
      getParameterValueById: (id: string) => values.get(id)!,
      setParameterValueById: (id: string, value: number) => void values.set(id, value),
    }
    const back = pushPhysics(core, { side: 0.5, up: -0.5 })
    expect(values.get('ParamAngleX')).toBeGreaterThan(2)
    expect(values.get('ParamBodyAngleY')).toBeLessThan(2)
    back()
    expect([...values.values()]).toEqual(ids.map(() => 2))
  })

  it('lifts the loose ends of the hair and the skirt, and nothing else', () => {
    for (const id of ['ParamFront_ae3250_Y', 'ParamBack_085b12_Y', 'm38_simulation_ParamSimpresetskirt_Y_2485c1ecda'])
      expect(LOOSE_END.test(id), id).toBe(true)
    for (const id of ['ParamAngleY', 'ParamBodyAngleY', 'ParamBack_085b12_1', 'ParamEyeBallY'])
      expect(LOOSE_END.test(id), id).toBe(false)
    const added: Array<[string, number]> = []
    const core = {
      getParameterIndex: () => 0,
      getParameterMaximumValue: () => 1,
      addParameterValueById: (id: string, value: number) => void added.push([id, value]),
    }
    writeLift(core, ['a', 'b'], 0)
    expect(added).toEqual([])
    writeLift(core, ['a', 'b'], -0.5)
    expect(added).toEqual([['a', -0.5], ['b', -0.5]])
  })

  it('leaves only a share of what the physics of the model wrote to the skirt (PRO-1345)', () => {
    expect(SKIRT_OUTPUT.test('m38_simulation_ParamSimpresetskirt_Y_2485c1ecda')).toBe(true)
    expect(SKIRT_OUTPUT.test('ParamFront_ae3250_Y')).toBe(false)
    const values = new Map([['a', 0.8], ['b', -0.4]])
    const core = {
      getParameterIndex: () => 0,
      getParameterDefaultValue: () => 0.2,
      getParameterValueById: (id: string) => values.get(id)!,
      setParameterValueById: (id: string, value: number) => void values.set(id, value),
    }
    writeSkirtShare(core, ['a', 'b'], 1)
    expect([...values.values()]).toEqual([0.8, -0.4])
    writeSkirtShare(core, ['a', 'b'], 0.5)
    expect(values.get('a')).toBeCloseTo(0.5)
    expect(values.get('b')).toBeCloseTo(-0.1)
    writeSkirtShare(core, ['a', 'b'], 0)
    expect([...values.values()]).toEqual([0.2, 0.2])
  })
})
