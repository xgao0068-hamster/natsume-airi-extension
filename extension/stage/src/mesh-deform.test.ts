import type { Affine, MeshCore } from './mesh-deform'

import { describe, expect, it } from 'vitest'

import { apply, compose, createMeshBender, invert } from './mesh-deform'

/** Model units to the window: a unit is 100 points, up is up, and the middle is at (108, 160). */
const TO_WINDOW: Affine = { a: 100, b: 0, c: 0, d: -100, tx: 108, ty: 160 }

function fakeCore() {
  const meshes = [new Float32Array([0, 0, 0.3, 0.7, -0.2, 1.1]), new Float32Array([0.5, -1.4])]
  const core: MeshCore = { getDrawableCount: () => meshes.length, getDrawableVertices: index => meshes[index]! }
  return { core, meshes, copy: () => meshes.map(mesh => [...mesh]) }
}

describe('the matrices (PRO-1235)', () => {
  it('composes and inverts', () => {
    const model: Affine = { a: 0.5, b: 0, c: 0, d: 0.5, tx: 10, ty: -20 }
    const both = compose(TO_WINDOW, model)
    const first = apply(TO_WINDOW, 0.3, 0.7)
    expect(apply(both, 0.3, 0.7).x).toBeCloseTo(apply(model, first.x, first.y).x)
    expect(apply(both, 0.3, 0.7).y).toBeCloseTo(apply(model, first.x, first.y).y)
    const back = invert(both)!
    const point = apply(back, apply(both, 0.3, 0.7).x, apply(both, 0.3, 0.7).y)
    expect(point.x).toBeCloseTo(0.3)
    expect(point.y).toBeCloseTo(0.7)
    expect(invert({ a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 })).toBeUndefined()
  })
})

describe('bending the meshes while they are drawn (PRO-1235)', () => {
  const deform = ({ x, y }: { x: number, y: number }) => ({ x: x + 10, y })

  it('draws the points moved in the window, and puts them back exactly', () => {
    const { core, meshes, copy } = fakeCore()
    const before = copy()
    const bend = createMeshBender()
    for (let frame = 0; frame < 3; frame += 1) {
      let drawn: number[][] = []
      bend(core, TO_WINDOW, deform, () => {
        drawn = copy()
      })
      // 10 points of the window are a tenth of a unit, and it does not add up from frame to frame.
      expect(drawn[0]![0]).toBeCloseTo(0.1)
      expect(drawn[1]![0]).toBeCloseTo(0.6)
      expect(drawn[0]![1]).toBeCloseTo(0)
      expect(meshes.map(mesh => [...mesh])).toEqual(before)
    }
  })

  it('puts them back when the draw fails', () => {
    const { core, copy } = fakeCore()
    const before = copy()
    expect(() => createMeshBender()(core, TO_WINDOW, deform, () => {
      throw new Error('lost')
    })).toThrow('lost')
    expect(copy()).toEqual(before)
  })
})
