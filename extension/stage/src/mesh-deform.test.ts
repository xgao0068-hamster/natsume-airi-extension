import type { Affine, MeshCore } from './mesh-deform'

import { describe, expect, it } from 'vitest'

import { apply, compose, createBendMemory, createMeshBender, createMeshCapture, invert } from './mesh-deform'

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
      bend({
        core,
        toWindow: TO_WINDOW,
        deform,
        draw: () => {
          drawn = copy()
        },
      })
      // 10 points of the window are a tenth of a unit, and it does not add up from frame to frame.
      expect(drawn[0]![0]).toBeCloseTo(0.1)
      expect(drawn[1]![0]).toBeCloseTo(0.6)
      expect(drawn[0]![1]).toBeCloseTo(0)
      expect(meshes.map(mesh => [...mesh])).toEqual(before)
    }
  })

  it('moves the meshes of a layer before the bend, and leaves the others (PRO-1245)', () => {
    const { core, meshes, copy } = fakeCore()
    const before = copy()
    const layer = (drawable: number) => drawable === 1 ? ({ x, y }: { x: number, y: number }) => ({ x: x * 2, y }) : undefined
    const bend = createMeshBender()
    let drawn: number[][] = []
    const draw = () => {
      drawn = copy()
    }
    // Without a bend only the mesh of the layer moves: 158 points of the window go to 316.
    bend({ core, toWindow: TO_WINDOW, draw, layer })
    expect(drawn[0]).toEqual(before[0])
    expect(drawn[1]![0]).toBeCloseTo(2.08)
    expect(meshes.map(mesh => [...mesh])).toEqual(before)
    // With one, the bend comes after the layer.
    bend({ core, toWindow: TO_WINDOW, deform, draw, layer })
    expect(drawn[0]![0]).toBeCloseTo(0.1)
    expect(drawn[1]![0]).toBeCloseTo(2.18)
    expect(meshes.map(mesh => [...mesh])).toEqual(before)
  })

  it('tells the layer the number of each point of its mesh (PRO-1245)', () => {
    const { core, meshes } = fakeCore()
    const seen: number[] = []
    createMeshBender()({
      core,
      toWindow: TO_WINDOW,
      draw: () => {},
      layer: drawable => drawable === 1
        ? (point, vertex) => {
            seen.push(vertex)
            return point
          }
        : undefined,
    })
    expect(seen).toEqual(Array.from({ length: meshes[1]!.length / 2 }, (_, vertex) => vertex))
  })

  it('leaves every point as it is when nothing moves (PRO-1245)', () => {
    const { core, copy } = fakeCore()
    const before = copy()
    let drawn: number[][] = []
    createMeshBender()({
      core,
      toWindow: TO_WINDOW,
      draw: () => {
        drawn = copy()
      },
      layer: () => undefined,
    })
    expect(drawn).toEqual(before)
    expect(copy()).toEqual(before)
  })

  it('does no work on a mesh that lies above all that the move reaches (PRO-1261)', () => {
    const { core } = fakeCore()
    const seen: number[] = []
    // The first mesh ends at 160 of the window, at its lowest, and the second is at 300.
    const low = Object.assign((point: { x: number, y: number }) => {
      seen.push(point.y)
      return point
    }, { top: 200 })
    createMeshBender()({ core, toWindow: TO_WINDOW, deform: low, draw: () => {} })
    expect(seen).toEqual([expect.closeTo(300)])
  })

  it('asks a move of her body which one each mesh takes (PRO-1345)', () => {
    const { core, copy } = fakeCore()
    const before = copy()
    // The first mesh is a leg, which does not move, and the second goes its own way.
    const body = Object.assign((point: { x: number, y: number }) => ({ x: point.x + 10, y: point.y }), {
      forMesh: (drawable: number) => drawable === 0 ? undefined : ({ x, y }: { x: number, y: number }) => ({ x: x + 20, y }),
    })
    let drawn: number[][] = []
    createMeshBender()({
      core,
      toWindow: TO_WINDOW,
      deform: body,
      draw: () => {
        drawn = copy()
      },
    })
    expect(drawn[0]).toEqual(before[0])
    expect(drawn[1]![0]).toBeCloseTo(0.7)
    expect(copy()).toEqual(before)
  })

  it('puts them back when the draw fails', () => {
    const { core, copy } = fakeCore()
    const before = copy()
    expect(() => createMeshBender()({
      core,
      toWindow: TO_WINDOW,
      deform,
      draw: () => {
        throw new Error('lost')
      },
    })).toThrow('lost')
    expect(copy()).toEqual(before)
  })
})

describe('the points as they were drawn, for the hit mask (PRO-1275)', () => {
  const deform = ({ x, y }: { x: number, y: number }) => ({ x: x + 10, y })

  it('keeps the moved points after they are put back, and none for a mesh that was not moved', () => {
    const { core, meshes, copy } = fakeCore()
    const before = copy()
    const capture = createMeshCapture()
    const bend = createMeshBender()
    let drawn: number[] = []
    bend({
      core,
      toWindow: TO_WINDOW,
      draw: () => {
        drawn = [...meshes[0]!]
      },
      layer: drawable => drawable === 0 ? deform : undefined,
      capture,
    })

    expect([...capture.get(0)!]).toEqual(drawn)
    expect([...meshes[0]!]).toEqual(before[0])
    expect(capture.get(1)).toBeUndefined()

    // A later draw that moves nothing leaves nothing behind.
    bend({ core, toWindow: TO_WINDOW, draw: () => {}, layer: () => undefined, capture })
    expect(capture.get(0)).toBeUndefined()
  })
})

describe('adding the moves of the last bend to new points (PRO-1275)', () => {
  const deform = ({ x, y }: { x: number, y: number }) => ({ x: x + 10, y })

  it('moves the points as they are now by as much as the last bend moved them, without working it out', () => {
    const { core, meshes, copy } = fakeCore()
    const bend = createMeshBender()
    const memory = createBendMemory()
    const capture = createMeshCapture()
    expect(memory.holds(TO_WINDOW)).toBe(false)
    bend({ core, toWindow: TO_WINDOW, deform, draw: () => {}, capture, memory })
    expect(memory.holds(TO_WINDOW)).toBe(true)
    // She breathed: the core wrote new places.
    meshes[0]![0] = 0.2
    const before = copy()
    let drawn: number[][] = []
    bend({
      core,
      toWindow: TO_WINDOW,
      draw: () => {
        drawn = copy()
      },
      capture,
      memory,
      again: true,
    })
    expect(drawn[0]![0]).toBeCloseTo(0.3)
    expect(drawn[1]![0]).toBeCloseTo(0.6)
    expect(capture.get(0)![0]).toBeCloseTo(0.3)
    expect(copy()).toEqual(before)
  })

  it('keeps only the meshes of the last bend', () => {
    const { core, copy } = fakeCore()
    const bend = createMeshBender()
    const memory = createBendMemory()
    bend({ core, toWindow: TO_WINDOW, deform, draw: () => {}, memory })
    bend({
      core,
      toWindow: TO_WINDOW,
      draw: () => {},
      layer: drawable => drawable === 1 ? ({ x, y }) => ({ x: x * 2, y }) : undefined,
      memory,
    })
    const before = copy()
    let drawn: number[][] = []
    bend({
      core,
      toWindow: TO_WINDOW,
      draw: () => {
        drawn = copy()
      },
      memory,
      again: true,
    })
    expect(drawn[0]).toEqual(before[0])
    expect(drawn[1]![0]).toBeCloseTo(2.08)
  })

  it('does not hold for a model that stands elsewhere now', () => {
    const { core } = fakeCore()
    const memory = createBendMemory()
    createMeshBender()({ core, toWindow: TO_WINDOW, deform, draw: () => {}, memory })
    expect(memory.holds({ ...TO_WINDOW, tx: TO_WINDOW.tx + 1 })).toBe(false)
  })
})

describe('a mesh that the move leaves as it is (PRO-1275)', () => {
  it('is neither kept for the hit mask nor for the next frame', () => {
    const { core, copy } = fakeCore()
    const before = copy()
    const capture = createMeshCapture()
    const memory = createBendMemory()
    let drawn: number[][] = []
    // Only the second mesh is low enough in the window to be moved.
    createMeshBender()({
      core,
      toWindow: TO_WINDOW,
      deform: point => point.y > 200 ? { x: point.x + 10, y: point.y } : point,
      draw: () => {
        drawn = copy()
      },
      capture,
      memory,
    })
    expect(capture.get(0)).toBeUndefined()
    expect(memory.get(0)).toBeUndefined()
    expect(capture.get(1)).toBeDefined()
    expect(memory.get(1)).toBeDefined()
    expect(drawn[0]).toEqual(before[0])
    expect(copy()).toEqual(before)
  })
})
