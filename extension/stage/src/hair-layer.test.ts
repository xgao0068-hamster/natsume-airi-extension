import { describe, expect, it } from 'vitest'

import { measureHair, shapeHair } from './hair-layer'
import type { HairCore, HairFrame } from './hair-layer'
import { STILL_HAIR } from './hair-swing'
import type { Affine } from './mesh-deform'

const DEGREE = Math.PI / 180
/** Model units to the window: a unit is 100 points, up is up. */
const TO_WINDOW: Affine = { a: 100, b: 0, c: 0, d: -100, tx: 108, ty: 160 }
/** The head at rest in the window. */
const HEAD = { top: 20, eye: 100, chin: 120 }
/** The neck in model units. */
const NECK = { x: 0, y: 0.4 }

/** A column of points, a unit of the model high for each 100 points of the window. */
function column(x: number, from: number, to: number): number[] {
  return Array.from({ length: 21 }, (_, index) => [x, from + (to - from) * index / 20]).flat()
}

/**
 * A model with a face, a lock behind, a lock in front, and a ribbon. It turns the face and the front lock by the
 * parameter, and the lock behind by `follow` of it under the neck.
 */
function fakeModel(ids = ['ArtMeshFace', 'ArtMeshBackHair', 'ArtMeshFrontHair', 'ArtMeshNeckwear'], follow = 0.5) {
  const rest = [[...column(-0.3, 0.4, 0.8), ...column(0.3, 0.4, 0.8)], column(0.4, -0.8, 1.2), column(-0.35, 0.3, 1), column(0, -0.2, 0.2)]
  const meshes = rest.map(mesh => new Float32Array(mesh))
  let tilt = 0
  const core: HairCore = {
    getDrawableCount: () => ids.length,
    getDrawableId: drawable => ids[drawable],
    getDrawableVertices: drawable => meshes[drawable]!,
    getParameterIndex: id => id === 'ParamAngleZ' ? 0 : 1,
    getParameterCount: () => 1,
    getParameterMaximumValue: () => 30,
    getParameterValueById: () => tilt,
    setParameterValueById: (_, value) => {
      tilt = value
    },
    update: () => {
      rest.forEach((mesh, drawable) => {
        for (let i = 0; i < mesh.length; i += 2) {
          const share = drawable === 3 ? 0 : drawable === 1 && mesh[i + 1]! < NECK.y ? follow : 1
          // Above 0 is clockwise on the screen, and `y` of the model goes up.
          const angle = -tilt * share * DEGREE
          const dx = mesh[i]! - NECK.x
          const dy = mesh[i + 1]! - NECK.y
          meshes[drawable]![i] = NECK.x + dx * Math.cos(angle) - dy * Math.sin(angle)
          meshes[drawable]![i + 1] = NECK.y + dx * Math.sin(angle) + dy * Math.cos(angle)
        }
      })
    },
  }
  const set = (value: number) => {
    tilt = value
    core.update()
  }
  return { core, meshes, set }
}

const frame = (tilt: number, more: Partial<HairFrame> = {}): HairFrame =>
  ({ toWindow: TO_WINDOW, head: HEAD, tilt, swing: STILL_HAIR, outer: () => 0, ...more })

describe('the held points of the hair (PRO-1245)', () => {
  it('go to their place, and do not hang, also in the wind', () => {
    const { core, meshes } = fakeModel()
    const model = measureHair(core, 'standing')!
    const at = { x: meshes[1]![0]!, y: meshes[1]![1]! }
    model.pins = {
      held: new Map([[1, new Set([0])]]),
      move: () => ({ points: new Map([[1, new Map([[0, at]])]]), off: new Set<number>() }),
    }
    const wind = { short: 20 * DEGREE, long: 20 * DEGREE, lift: 0 }
    const move = shapeHair(core, model, frame(0, { swing: wind })).layer!(1)!
    const inWindow = { x: TO_WINDOW.a * at.x + TO_WINDOW.tx, y: TO_WINDOW.d * at.y + TO_WINDOW.ty }
    // The held point stays, and the one above it on the same mesh goes with the wind.
    expect(move(inWindow, 0)).toEqual(inWindow)
    expect(move(inWindow, 1)).not.toEqual(inWindow)
  })
})

describe('the measure of the hair of a model (PRO-1245)', () => {
  it('finds the hair by name, the degrees of the head, and what the hair follows of them', () => {
    const { core, meshes, set } = fakeModel()
    set(0)
    const before = meshes.map(mesh => [...mesh])
    const model = measureHair(core, 'standing')!
    expect(model.kinds).toEqual([undefined, 'back', 'front', undefined])
    expect(model.perUnit).toBeCloseTo(DEGREE, 5)
    expect(model.profile.at(0)!.share).toBeCloseTo(1)
    expect(model.profile.at(-1)!.share).toBeCloseTo(0.5)
    // The parameter and the meshes are as they were.
    expect(core.getParameterValueById('ParamAngleZ')).toBe(0)
    expect(meshes.map(mesh => [...mesh])).toEqual(before)
  })

  it('leaves alone a model with no hair or no head that it knows', () => {
    expect(measureHair(fakeModel(['ArtMeshFace', 'a', 'b', 'c']).core, 'standing')).toBeUndefined()
    expect(measureHair(fakeModel(['a', 'ArtMeshBackHair', 'b', 'c']).core, 'standing')).toBeUndefined()
  })
})

describe('the hair of a frame (PRO-1245)', () => {
  it('moves nothing while the head is upright', () => {
    const { core } = fakeModel()
    const model = measureHair(core, 'standing')!
    expect(shapeHair(core, model, frame(0)).layer).toBeUndefined()
  })

  it('moves only the hair of a tilted head, and both parts of the lock behind come down', () => {
    const { core, meshes, set } = fakeModel()
    const model = measureHair(core, 'standing')!
    set(30)
    const { layer, now, rest } = shapeHair(core, model, frame(30))
    expect(layer!(0)).toBeUndefined()
    expect(layer!(3)).toBeUndefined()
    expect(layer!(2)).toBeDefined()
    // The head went to the right with the tilt.
    expect(now.x).toBeGreaterThan(rest.x)

    const hang = layer!(1)!
    const move = (point: { x: number, y: number }) => hang(point, 0)
    const drawn = Array.from({ length: 21 }, (_, index) => move({
      x: TO_WINDOW.a * meshes[1]![index * 2]! + TO_WINDOW.tx,
      y: TO_WINDOW.d * meshes[1]![index * 2 + 1]! + TO_WINDOW.ty,
    }))
    // The points go from the tip of the lock up. Its tips are under the line where it hangs free.
    const turn = Math.atan2(drawn[1]!.x - drawn[0]!.x, drawn[0]!.y - drawn[1]!.y)
    expect(Math.abs(turn)).toBeLessThan(2 * DEGREE)
  })
})
