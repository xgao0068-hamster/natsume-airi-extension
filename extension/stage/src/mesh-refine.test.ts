import type { RefineCore } from './mesh-refine'

import { describe, expect, it } from 'vitest'

import { refineCore, refineMesh } from './mesh-refine'

/** A square of side 1 with points every 0.1 along its outline, and large triangles from its middle. */
function square(): { points: Float32Array, indices: Uint16Array } {
  const side = Array.from({ length: 10 }, (_, i) => i / 10)
  const outline = [
    ...side.map(t => [t, 0]),
    ...side.map(t => [1, t]),
    ...side.map(t => [1 - t, 1]),
    ...side.map(t => [0, 1 - t]),
  ]
  const points = Float32Array.from([...outline.flat(), 0.5, 0.5])
  const indices = Uint16Array.from(outline.flatMap((_, i) => [40, i, (i + 1) % 40]))
  return { points, indices }
}

function triangles(indices: Uint16Array): Array<[number, number, number]> {
  return Array.from({ length: indices.length / 3 }, (_, at) => [indices[at * 3]!, indices[at * 3 + 1]!, indices[at * 3 + 2]!])
}

function areaOf(points: ArrayLike<number>, [a, b, c]: readonly number[]): number {
  return ((points[b! * 2]! - points[a! * 2]!) * (points[c! * 2 + 1]! - points[a! * 2 + 1]!)
    - (points[c! * 2]! - points[a! * 2]!) * (points[b! * 2 + 1]! - points[a! * 2 + 1]!)) / 2
}

/** The length of each edge, and how many triangles have it. */
function edges(points: ArrayLike<number>, indices: Uint16Array): Array<{ length: number, uses: number }> {
  const found = new Map<string, { length: number, uses: number }>()
  for (const triangle of triangles(indices)) {
    for (let i = 0; i < 3; i += 1) {
      const [a, b] = [triangle[i]!, triangle[(i + 1) % 3]!]
      const key = `${Math.min(a, b)}-${Math.max(a, b)}`
      const edge = found.get(key) ?? { length: Math.hypot(points[a * 2]! - points[b * 2]!, points[a * 2 + 1]! - points[b * 2 + 1]!), uses: 0 }
      edge.uses += 1
      found.set(key, edge)
    }
  }
  return [...found.values()]
}

function fakeCore(mesh = square()) {
  const other = square()
  const meshes = [mesh, other]
  const source = meshes.map(({ points }) => Float32Array.from(points))
  let shift = 0
  const core: RefineCore = {
    getDrawableCount: () => 2,
    getDrawableId: drawable => ['ArtMeshBackHair3', 'ArtMeshFace'][drawable],
    getDrawableVertexCount: drawable => source[drawable]!.length / 2,
    getDrawableVertexIndexCount: drawable => meshes[drawable]!.indices.length,
    getDrawableVertices: drawable => source[drawable]!,
    getDrawableVertexPositions: drawable => source[drawable]!,
    getDrawableVertexUvs: drawable => meshes[drawable]!.points,
    getDrawableVertexIndices: drawable => meshes[drawable]!.indices,
    // A model that moves every point to the right, and widens itself.
    update: () => {
      shift += 1
      source[0]!.set(meshes[0]!.points.map((value, i) => i % 2 === 0 ? value * 2 + shift : value))
    },
  }
  return { core, mesh, other, source }
}

describe('the points that large triangles get (PRO-1261)', () => {
  it('cut every long edge between two triangles, and none of the outline', () => {
    const { points, indices } = square()
    const found = refineMesh(points, points, indices, { maxEdge: 0.25, budget: 1000 })!
    const after = edges(found.uvs, found.indices)
    expect(Math.max(...after.filter(edge => edge.uses === 2).map(edge => edge.length))).toBeLessThanOrEqual(0.25)
    // The outline is the same: its 40 edges, each of one triangle.
    expect(after.filter(edge => edge.uses === 1)).toHaveLength(40)
    expect(after.every(edge => edge.uses <= 2)).toBe(true)
    // Every triangle turns the same way as before, and together they cover what was covered.
    const areas = triangles(found.indices).map(triangle => areaOf(found.uvs, triangle))
    expect(areas.every(area => area > 0)).toBe(true)
    expect(areas.reduce((sum, area) => sum + area, 0)).toBeCloseTo(1, 5)
    expect([...found.uvs.slice(0, points.length)]).toEqual([...points])
  })

  it('stop at the budget, and leave the edges of held points', () => {
    const { points, indices } = square()
    expect(refineMesh(points, points, indices, { maxEdge: 0.25, budget: 5 })!.parents).toHaveLength(10)
    expect(refineMesh(points, points, indices, { maxEdge: 0.25, budget: 1000, held: new Set([40]) })).toBeUndefined()
    expect(refineMesh(points, points, indices, { maxEdge: 2, budget: 1000 })).toBeUndefined()
  })

  it('are given out by the core model, and move with their two ends when it updates', () => {
    const { core, other, source } = fakeCore()
    const added = refineCore(core, { names: /Hair/, maxEdge: 0.25, share: 1 })
    expect(added).toBeGreaterThan(0)
    expect(core.getDrawableVertexCount(0)).toBe(41 + added)
    expect(core.getDrawableVertices(0)).toHaveLength((41 + added) * 2)
    expect(core.getDrawableVertexUvs(0)).toHaveLength((41 + added) * 2)
    expect(core.getDrawableVertexIndexCount(0)).toBe(core.getDrawableVertexIndices(0).length)
    // A mesh that does not match is as it was.
    expect(core.getDrawableVertexIndices(1)).toBe(other.indices)
    expect(core.getDrawableVertexCount(1)).toBe(41)

    core.update()
    const points = core.getDrawableVertices(0)
    const uvs = core.getDrawableVertexUvs(0)
    expect([...points.slice(0, 82)]).toEqual([...source[0]!])
    // The model moves points in a straight line, so each new point is where its place in the picture says.
    for (let i = 0; i < points.length; i += 2) {
      expect(points[i]!).toBeCloseTo(uvs[i]! * 2 + 1, 5)
      expect(points[i + 1]!).toBeCloseTo(uvs[i + 1]!, 5)
    }
  })

  it('are no more than their share of the points of the model', () => {
    const { core } = fakeCore()
    expect(refineCore(core, { names: /Hair/, maxEdge: 0.01, share: 0.1 })).toBeLessThanOrEqual(8)
  })
})
