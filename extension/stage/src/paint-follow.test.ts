/**
 * The clothes painted into the hair of the 3/4 and side models (PRO-1272). `fixtures/paint/` holds the points of
 * every mesh of those four models at rest and in two poses (her head and her body turned to each side), and the
 * triangles of their hair. The pictures are the textures of the models themselves.
 */
import type { PaintCore, Pixels } from './hair-paint'

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { describe, expect, it } from 'vitest'

import { readTexture } from './fixtures/read-png'
import { hairKindOf, hairRuleOf } from './hair-field'
import { findPins, paintFollowsAt, paintLayer, texelKind, tipWeights } from './hair-paint'

const MODELS = new URL('../models/natsume/', import.meta.url)
/** Window points for one unit of the model. */
const SCALE = 235
const TO_WINDOW = { a: SCALE, b: 0, c: 0, d: -SCALE, tx: 108, ty: 138 }
/** The mesh whose lowest point is the chin. */
const FACE = 'ArtMeshFace'

interface Fixture {
  textures: string[]
  meshes: Array<{ id: string, points: number, indices: number, texture: number, opacity: number }>
}

function load(direction: string) {
  const blob = gunzipSync(readFileSync(new URL(`fixtures/paint/${direction}.bin.gz`, import.meta.url)))
  const length = blob.readUInt32LE(0)
  const { textures, meshes } = JSON.parse(blob.toString('utf8', 4, 4 + length)) as Fixture
  let at = 4 + length
  /** Numbers that are stored as the step from the one `back` places before. */
  const read = (count: number, back: number): number[] => {
    const out: number[] = []
    for (let i = 0; i < count; i += 1)
      out.push(((i >= back ? out[i - back]! : 0) + blob.readUInt16LE(at + i * 2)) << 16 >> 16)
    at += count * 2
    return out
  }
  const all = meshes.reduce((sum, mesh) => sum + mesh.points, 0) * 2
  const rest = read(all, 2)
  // A pose is stored as how far it is from rest.
  const poses = [read(all, 2), read(all, 2)].map(moved => moved.map((value, i) => value + rest[i]!))
  const uvs = read(meshes.reduce((sum, mesh) => sum + (mesh.indices > 0 ? mesh.points : 0), 0) * 2, 2)
  const indices = read(meshes.reduce((sum, mesh) => sum + mesh.indices, 0), 1)

  // Both positions and normalized UVs use 12 fractional bits, independent of atlas size.
  const split = (values: number[]) => {
    let from = 0
    return meshes.map(mesh => Float32Array.from(values.slice(from, from += mesh.points * 2), value => value / 4096))
  }
  let uv = 0
  let index = 0
  const uvsOf = meshes.map(mesh => Float32Array.from(mesh.indices > 0 ? uvs.slice(uv, uv += mesh.points * 2) : [], value => value / 4096))
  const indicesOf = meshes.map(mesh => Uint16Array.from(indices.slice(index, index += mesh.indices)))
  let now = split(rest)
  const core: PaintCore = {
    getDrawableCount: () => meshes.length,
    getDrawableVertices: drawable => now[drawable]!,
    getDrawableVertexUvs: drawable => uvsOf[drawable]!,
    getDrawableVertexIndices: drawable => indicesOf[drawable]!,
    getDrawableTextureIndices: drawable => meshes[drawable]!.texture,
    getDrawableOpacity: drawable => meshes[drawable]!.opacity,
    getDrawableDynamicFlagIsVisible: drawable => meshes[drawable]!.opacity > 0,
  }
  const kinds = meshes.map(mesh => hairKindOf(hairRuleOf('standing'), mesh.id))
  const face = split(rest)[meshes.findIndex(mesh => mesh.id === FACE)]!
  const chin = Math.min(...face.filter((_, i) => i % 2 === 1))
  return {
    core,
    getDrawableId: (i: number) => meshes[i].id,
    kinds,
    chin,
    images: textures.map(path => readTexture(new URL(path, MODELS))),
    rest: split(rest),
    poses: poses.map(split),
    uvs: uvsOf,
    indices: indicesOf,
    put: (to: typeof now) => {
      now = to
    },
  }
}

type Model = ReturnType<typeof load>

const inWindow = (values: Float32Array, vertex: number) =>
  ({ x: TO_WINDOW.a * values[vertex * 2]! + TO_WINDOW.tx, y: TO_WINDOW.d * values[vertex * 2 + 1]! + TO_WINDOW.ty })

/** Whether a point is painted as solid cloth: it and two of the four places around it. A thin light rim is none. */
function onCloth(model: Model, image: Pixels, drawable: number, vertex: number): boolean {
  const x = Math.floor(model.uvs[drawable]![vertex * 2]! * image.width)
  const y = Math.floor((1 - model.uvs[drawable]![vertex * 2 + 1]!) * image.height)
  const cloth = (column: number, row: number): boolean => {
    const at = (Math.max(0, Math.min(image.height - 1, row)) * image.width + Math.max(0, Math.min(image.width - 1, column))) * 4
    return texelKind(image.data[at]!, image.data[at + 1]!, image.data[at + 2]!, image.data[at + 3]!) === 'cloth'
  }
  const reach = Math.max(1, Math.round(image.width / 512))
  return cloth(x, y) && [[reach, 0], [-reach, 0], [0, reach], [0, -reach]].filter(([dx, dy]) => cloth(x + dx!, y + dy!)).length >= 2
}

/**
 * The points of the hair under the chin that are painted as cloth, each with the point of the clothes that is at
 * the same place at rest. It does not ask the search what it holds.
 */
function scraps(model: Model) {
  const found: Array<{ drawable: number, vertex: number, under: [number, number] }> = []
  for (const [drawable, kind] of model.kinds.entries()) {
    if (kind !== 'back')
      continue
    const image = model.images[model.core.getDrawableTextureIndices(drawable)]!
    for (let vertex = 0; vertex < model.rest[drawable]!.length / 2; vertex += 1) {
      if (model.rest[drawable]![vertex * 2 + 1]! > model.chin || !onCloth(model, image, drawable, vertex))
        continue
      const point = inWindow(model.rest[drawable]!, vertex)
      let near = 1.5
      let under: [number, number] | undefined
      for (const [other, values] of model.rest.entries()) {
        if (model.kinds[other] !== undefined || model.core.getDrawableOpacity(other) < 0.5)
          continue
        for (let i = 0; i < values.length / 2; i += 1) {
          const to = inWindow(values, i)
          const distance = Math.hypot(to.x - point.x, to.y - point.y)
          if (distance < near) {
            near = distance
            under = [other, i]
          }
        }
      }
      if (under)
        found.push({ drawable, vertex, under })
    }
  }
  return found
}

describe('the clothes painted into the hair of a turned direction (PRO-1272)', () => {
  it('follow the clothes in the 3/4 and side directions only: the front holds them, and the back stays', () => {
    // Front, back, and the sit pose (which has the front only) are drawn as before.
    expect([0, 180, -180].map(paintFollowsAt)).toEqual([false, false, false])
    expect([-45, -90, 90, 45].map(paintFollowsAt)).toEqual([true, true, true, true])
  })

  for (const direction of ['l34', 'lside', 'rside', 'r34']) {
    it(`keeps the shaded frill edge with the skirt in a forward lean (PRO-1497): ${direction}`, () => {
      const model = load(direction)
      const found = findPins(model.core, model.kinds, model.images, model.chin, { follow: true })
      if (!('pins' in found))
        throw new Error(found.fault)
      // In a bow the hair falls while the hem lifts. Include the brown outline
      // between pale patches, even where no solid white texel is sampled.
      const pose = model.rest.map((values, i) => values.map((v, j) => j % 2 ? v + (model.kinds[i] ? -0.05 : 0.025) : v))
      model.put(pose)
      const layer = paintLayer(model.core, found.pins, TO_WINDOW)!
      const frill = model.rest.filter((_, i) => model.getDrawableId(i).startsWith('ArtMeshBottomwear'))
      let excess = 0
      let checked = 0
      let worst = 0
      for (const [i, values] of model.rest.entries()) {
        if (model.kinds[i] !== 'back')
          continue
        const draw = layer(i)
        const offset = (vertex: number) => {
          const p = inWindow(pose[i], vertex)
          return (draw?.(p, vertex) ?? p).y - inWindow(values, vertex).y
        }
        // A hard boundary between held and free points would still pull
        // thin triangles out of the bow and the sides of the skirt.
        const triangles = model.indices[i]
        for (let k = 0; k < triangles.length; k++) {
          const a = triangles[k]
          const b = triangles[k % 3 === 2 ? k - 2 : k + 1]
          if (Math.min(values[a * 2 + 1], values[b * 2 + 1]) < -0.28) {
            const length = Math.hypot(values[a * 2] - values[b * 2], values[a * 2 + 1] - values[b * 2 + 1]) * SCALE
            excess = Math.max(excess, Math.abs(offset(a) - offset(b)) - length)
          }
        }
        for (let j = 0; j < values.length; j += 2) {
          const x = values[j]
          const y = values[j + 1]
          if (y > -0.35 || !frill.some(edge => edge.some((u, k) => k % 2 === 0 && (u - x) ** 2 + (edge[k + 1] - y) ** 2 < 0.01 ** 2)))
            continue
          worst = Math.max(worst, Math.abs(offset(j / 2) + 0.025 * SCALE))
          checked++
        }
      }
      expect(checked).toBeGreaterThan(0)
      expect(worst).toBeLessThan(0.3)
      expect(excess).toBeLessThan(0.3)
    })

    it(`stay on the clothes while her head and body turn: ${direction}`, { timeout: 60_000 }, () => {
      const model = load(direction)
      const before = model.indices.map(values => [...values])
      const found = findPins(model.core, model.kinds, model.images, model.chin, { follow: true })
      if (!('pins' in found))
        throw new Error(found.fault)
      // At rest no point moves and no triangle is gone, so she looks as before.
      expect(paintLayer(model.core, found.pins, TO_WINDOW)).toBeUndefined()
      expect(model.indices.map(values => [...values])).toEqual(before)

      const points = scraps(model)
      expect(points.length).toBeGreaterThan(30)
      const weights = tipWeights({ ...model.core, getDrawableId: model.getDrawableId }, hairRuleOf('standing').back, found.pins.held)
      expect(points.every(({ drawable, vertex }) => weights.get(drawable)![vertex] === 0)).toBe(true)
      // The exposed tips beside the skirt still swing, even on a mixed tile.
      expect([...weights].some(([i, free]) => free.some((w, v) => w > 0.9 && model.rest[i][2 * v + 1] < -0.2))).toBe(true)
      for (const pose of model.poses) {
        model.put(pose)
        const layer = paintLayer(model.core, found.pins, TO_WINDOW)!
        const drawn = (drawable: number, vertex: number) =>
          layer(drawable)?.(inWindow(pose[drawable]!, vertex), vertex) ?? inWindow(pose[drawable]!, vertex)
        /** How far a painted point gets from the clothes under it, with a move of the hair. */
        const off = (where: typeof drawn) => Math.max(...points.map(({ drawable, vertex, under }) => {
          const own = where(drawable, vertex)
          const was = inWindow(model.rest[drawable]!, vertex)
          const cloth = inWindow(pose[under[0]]!, under[1])
          const stood = inWindow(model.rest[under[0]]!, under[1])
          return Math.hypot(own.x - was.x - (cloth.x - stood.x), own.y - was.y - (cloth.y - stood.y))
        }))
        expect(off((drawable, vertex) => inWindow(pose[drawable]!, vertex))).toBeGreaterThan(2)
        expect(off(drawn)).toBeLessThan(1)

        // The triangles of the hair beside them keep their shape: none turns over, and no side grows far.
        let turned = 0
        let longest = 0
        for (const [drawable, kind] of model.kinds.entries()) {
          if (kind === undefined)
            continue
          const indices = model.indices[drawable]!
          for (let first = 0; first < indices.length; first += 3) {
            const corners = [indices[first]!, indices[first + 1]!, indices[first + 2]!]
            const [was, is] = [corners.map(vertex => inWindow(pose[drawable]!, vertex)), corners.map(vertex => drawn(drawable, vertex))]
            const area = (p: typeof was) => (p[1]!.x - p[0]!.x) * (p[2]!.y - p[0]!.y) - (p[2]!.x - p[0]!.x) * (p[1]!.y - p[0]!.y)
            if (Math.abs(area(was)) > 16 && area(is) / area(was) <= 0)
              turned += 1
            for (let k = 0; k < 3; k += 1) {
              const side = (p: typeof was) => Math.hypot(p[k]!.x - p[(k + 1) % 3]!.x, p[k]!.y - p[(k + 1) % 3]!.y)
              longest = Math.max(longest, side(is) - side(was))
            }
          }
        }
        expect(turned).toBe(0)
        expect(longest).toBeLessThan(12)
      }
    })
  }
})
