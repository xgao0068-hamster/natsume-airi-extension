import { describe, expect, it } from 'vitest'

import { findPins, texelKind } from './hair-paint'
import type { PaintCore, Pixels } from './hair-paint'

const HAIR = [120, 70, 55] as const
const WHITE = [240, 238, 245] as const

/** A texture of two halves: hair on the left, white cloth on the right. */
function texture(left: readonly number[] = HAIR, right: readonly number[] = WHITE): Pixels {
  const size = 64
  const data = new Uint8ClampedArray(size * size * 4)
  for (let at = 0; at < size * size; at += 1)
    data.set([...(at % size < size / 2 ? left : right), 255], at * 4)
  return { width: size, height: size, data }
}

/** A grid of points of one unit a side, textured from `from` to `to` across the picture. */
function grid(x: number, from: number, to: number, side = 6) {
  const points: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let row = 0; row < side; row += 1) {
    for (let column = 0; column < side; column += 1) {
      points.push(x + column / (side - 1), row / (side - 1))
      uvs.push(from + (to - from) * column / (side - 1), 0.1 + 0.8 * row / (side - 1))
      if (row < side - 1 && column < side - 1) {
        const at = row * side + column
        indices.push(at, at + 1, at + side, at + 1, at + side + 1, at + side)
      }
    }
  }
  return { points: new Float32Array(points), uvs: new Float32Array(uvs), indices: new Uint16Array(indices) }
}

/** A lock of hair, a lock mesh that is all painted cloth, and a skirt beside the cloth. */
function fake(clothSide = 6) {
  // The lock is the most of the hair, as in the art.
  const meshes = [grid(0, 0.1, 0.4, 12), grid(3, 0.6, 0.9, clothSide), grid(4.5, 0.6, 0.9)]
  const core: PaintCore = {
    getDrawableCount: () => meshes.length,
    getDrawableVertices: drawable => meshes[drawable]!.points,
    getDrawableVertexUvs: drawable => meshes[drawable]!.uvs,
    getDrawableVertexIndices: drawable => meshes[drawable]!.indices,
    getDrawableTextureIndices: () => 0,
    getDrawableOpacity: () => 1,
    getDrawableDynamicFlagIsVisible: () => true,
  }
  return { core, meshes, kinds: ['back', 'back', undefined] as const }
}

/** The grids are a unit high, so a chin above them leaves every patch on the body. */
const CHIN = 2

describe('the colors of the paint (PRO-1245)', () => {
  it('are hair when warm and brown, and cloth when pale, blue, or yellow', () => {
    expect(texelKind(...HAIR, 255)).toBe('hair')
    expect(texelKind(230, 160, 120, 255)).toBe('hair')
    expect(texelKind(...WHITE, 255)).toBe('cloth')
    expect(texelKind(60, 70, 100, 255)).toBe('cloth')
    expect(texelKind(215, 170, 90, 255)).toBe('cloth')
    // What hardly shows, and the dim rim of anything, says nothing.
    expect(texelKind(...WHITE, 10)).toBe('other')
    expect(texelKind(60, 55, 58, 255)).toBe('other')
    expect(texelKind(...HAIR, 60)).toBe('hair')
  })
})

describe('the clothes that are painted into the hair (PRO-1245)', () => {
  it('holds the cloth of a hair mesh below the chin, and moves it with the mesh beside it', () => {
    const { core, meshes, kinds } = fake()
    const found = findPins(core, kinds, [texture()], CHIN)
    if (!('pins' in found))
      throw new Error(found.fault)
    expect([...found.pins.held.keys()]).toEqual([1])
    expect(found.pins.held.get(1)!.size).toBe(36)
    // Nothing has moved, so no mesh needs writing for it.
    expect(found.pins.move(core).off.size).toBe(0)

    // The skirt goes to the right, and the model moves the painted piece by itself.
    for (let i = 0; i < meshes[2]!.points.length; i += 2)
      meshes[2]!.points[i]! += 0.5
    meshes[1]!.points[1] = -3
    const { points, off } = found.pins.move(core)
    expect([...off]).toEqual([1])
    expect(points.get(1)!.get(0)!.x).toBeCloseTo(3.5)
    expect(points.get(1)!.get(0)!.y).toBeCloseTo(0)
  })

  it('leaves a patch on the head where the model puts it', () => {
    const { core, meshes, kinds } = fake()
    const found = findPins(core, kinds, [texture()], -1)
    if (!('pins' in found))
      throw new Error(found.fault)
    meshes[1]!.points[1] = -3
    for (let i = 0; i < meshes[2]!.points.length; i += 2)
      meshes[2]!.points[i]! += 0.5
    const { points, off } = found.pins.move(core)
    expect(off.size).toBe(0)
    expect(points.get(1)!.get(0)).toEqual({ x: 3, y: -3 })
  })

  it('takes a fleck of light on a strand for hair', () => {
    const { core, kinds } = fake(3)
    const found = findPins(core, kinds, [texture()], CHIN)
    if (!('pins' in found))
      throw new Error(found.fault)
    expect(found.pins.held.size).toBe(0)
  })

  it('holds nothing when the texture does not look like hair', () => {
    const { core, kinds } = fake()
    expect(findPins(core, kinds, [texture(WHITE)], CHIN)).toEqual({ fault: 'hair-paint-unread' })
    expect(findPins(core, kinds, [], CHIN)).toEqual({ fault: 'hair-paint-unread' })
  })
})
