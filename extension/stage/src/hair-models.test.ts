/**
 * The hair on the meshes of her own models. `fixtures/hair/` holds the points and triangles of the hair, and the
 * points of the meshes that painted clothes go with, taken from the model of each pose whose hair hangs. The
 * pictures are the textures of the models themselves.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gunzipSync, inflateSync } from 'node:zlib'

import { describe, expect, it } from 'vitest'

import { hairKindOf, hairRuleOf } from './hair-field'
import type { Strands } from './hair-field'
import { chinOf, hairHangsAt, measureHair, shapeHair } from './hair-layer'
import type { HairCore } from './hair-layer'
import { findPins, texelKind } from './hair-paint'
import type { PaintCore, Pixels } from './hair-paint'
import { refineCore } from './mesh-refine'
import type { RefineCore } from './mesh-refine'
import { LANES, REFINE } from './softness'

const DEGREE = Math.PI / 180
const MODELS = new URL('../models/natsume/', import.meta.url)

/** The poses whose hair hangs: the front of the standing one, and every pose with a manifest of its own. */
const HANGING = ['standing', ...readdirSync(MODELS, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name !== 'standing')
  .map(entry => entry.name)]

/** The description of the meshes of every model, by the name of its direction or pose. */
const DESCRIPTIONS: Record<string, string> = {
  standing: 'standing/00_front/natsume_front',
  l34: 'standing/01_left_34/natsume_l34',
  lside: 'standing/02_left_side/natsume_lside',
  back: 'standing/03_back/natsume_back',
  rside: 'standing/04_right_side/natsume_rside',
  r34: 'standing/05_right_34/natsume_r34',
  sit: 'sit/00_front/natsume_sit',
  carry: 'carry/00_front/natsume_carry',
  wave: 'wave/00_front/natsume_wave',
  chin: 'chin/00_front/natsume_chin',
  hips: 'hips/00_front/natsume_hips',
  giggle: 'giggle/00_front/natsume_giggle',
  shush: 'shush/00_front/natsume_shush',
  readPaper: 'readPaper/00_front/natsume_read_paper',
  holdTea: 'holdTea/00_front/natsume_hold_tea',
  bigStretch: 'bigStretch/00_front/natsume_stretch',
}

/** The poses whose hair meshes have no clothes painted into them: their art keeps the locks by themselves. */
const CLEAN_HAIR = ['standing', 'giggle', 'shush', 'readPaper', 'holdTea', 'bigStretch']

/** The pictures of a texture, a quarter as wide and as high: the size that the stage reads. */
function readTexture(url: URL): Pixels {
  const file = readFileSync(fileURLToPath(url))
  const width = file.readUInt32BE(16)
  const height = file.readUInt32BE(20)
  // 8 bits for each of red, green, blue, and alpha, and no interlace.
  expect([file[24], file[25], file[28]]).toEqual([8, 6, 0])
  const parts: Buffer[] = []
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at)
    if (file.toString('latin1', at + 4, at + 8) === 'IDAT')
      parts.push(file.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const raw = inflateSync(Buffer.concat(parts))
  const stride = width * 4
  const shrink = Math.max(1, Math.round(width / 1024))
  const small = { width: width / shrink, height: height / shrink }
  const sums = new Float64Array(small.width * small.height * 4)
  let above = new Uint8Array(stride)
  let line = new Uint8Array(stride)
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)]!
    for (let i = 0; i < stride; i += 1) {
      const left = i >= 4 ? line[i - 4]! : 0
      const up = above[i]!
      const corner = i >= 4 ? above[i - 4]! : 0
      let guess = 0
      if (filter === 1) {
        guess = left
      }
      else if (filter === 2) {
        guess = up
      }
      else if (filter === 3) {
        guess = (left + up) >> 1
      }
      else if (filter === 4) {
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)]
        guess = a <= b && a <= c ? left : b <= c ? up : corner
      }
      line[i] = raw[row * (stride + 1) + 1 + i]! + guess
    }
    for (let column = 0; column < width; column += 1) {
      const to = (Math.floor(row / shrink) * small.width + Math.floor(column / shrink)) * 4
      const alpha = line[column * 4 + 3]!
      for (let channel = 0; channel < 3; channel += 1)
        sums[to + channel]! += line[column * 4 + channel]! * alpha
      sums[to + 3]! += alpha
    }
    ;[above, line] = [line, above]
  }
  const data = new Uint8ClampedArray(sums.length)
  for (let at = 0; at < sums.length; at += 4) {
    const alpha = sums[at + 3]!
    for (let channel = 0; channel < 3; channel += 1)
      data[at + channel] = alpha > 0 ? sums[at + channel]! / alpha : 0
    data[at + 3] = alpha / (shrink * shrink)
  }
  return { ...small, data }
}

interface Fixture {
  textures: string[]
  meshes: Array<{ id: string, points: number, indices: number, texture: number, opacity: number }>
}

interface Model {
  ids: string[]
  core: HairCore & PaintCore
  images: Pixels[]
  /** The points as they rest. */
  rest: Float32Array[]
  /** Turns the whole head and hair about the neck, as a model does for its tilt parameter. */
  turn: (degrees: number) => void
  vertices: Float32Array[]
  indices: Uint16Array[]
  uvs: Float32Array[]
  head: { top: number, eye: number, chin: number }
}

/** Window points for one unit of the model. */
const SCALE = 350
const TO_WINDOW = { a: SCALE, b: 0, c: 0, d: -SCALE, tx: 180, ty: 260 }

function load(pose: string): Model {
  const blob = gunzipSync(readFileSync(new URL(`fixtures/hair/${pose}.bin.gz`, import.meta.url)))
  const length = blob.readUInt32LE(0)
  const { textures, meshes } = JSON.parse(blob.toString('utf8', 4, 4 + length)) as Fixture
  let at = 4 + length
  /** Numbers that are stored as the step from the one `back` places before. */
  const read = (count: number, back: number): number[] => {
    const out: number[] = []
    for (let i = 0; i < count; i += 1) {
      out.push(((i >= back ? out[i - back]! : 0) + blob.readUInt16LE(at + i * 2)) & 0xFFFF)
    }
    at += count * 2
    return out
  }
  const hairPoints = meshes.reduce((sum, mesh) => sum + (mesh.indices > 0 ? mesh.points : 0), 0)
  const positions = read(meshes.reduce((sum, mesh) => sum + mesh.points, 0) * 2, 2)
  const textureAt = read(hairPoints * 2, 2)
  const triangles = read(meshes.reduce((sum, mesh) => sum + mesh.indices, 0), 1)

  let point = 0
  let uv = 0
  let index = 0
  const rest = meshes.map((mesh) => {
    const values = positions.slice(point, point += mesh.points * 2)
    return Float32Array.from(values, value => (value > 0x7FFF ? value - 0x10000 : value) / 2048)
  })
  const uvs = meshes.map(mesh => Float32Array.from(mesh.indices > 0 ? textureAt.slice(uv, uv += mesh.points * 2) : [], value => value / 4096))
  const indices = meshes.map(mesh => Uint16Array.from(triangles.slice(index, index += mesh.indices)))
  const vertices = rest.map(values => Float32Array.from(values))
  const ids = meshes.map(mesh => mesh.id)

  const faceAt = ids.indexOf('ArtMeshFace')
  const face = rest[faceAt >= 0 ? faceAt : ids.findIndex(id => id.startsWith('ArtMeshHeadwear'))]!
  const xs = face.filter((_, i) => i % 2 === 0)
  const ys = face.filter((_, i) => i % 2 === 1)
  const neck = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ys) }
  const top = TO_WINDOW.ty - SCALE * Math.max(...ys)
  const chin = TO_WINDOW.ty - SCALE * Math.min(...ys)

  let tilt = 0
  let applied = 0
  const turn = (degrees: number): void => {
    const cos = Math.cos(-degrees * DEGREE)
    const sin = Math.sin(-degrees * DEGREE)
    rest.forEach((values, drawable) => {
      for (let i = 0; i < values.length; i += 2) {
        const x = values[i]! - neck.x
        const y = values[i + 1]! - neck.y
        vertices[drawable]![i] = neck.x + x * cos - y * sin
        vertices[drawable]![i + 1] = neck.y + x * sin + y * cos
      }
    })
    applied = degrees
  }
  const core: HairCore & PaintCore = {
    getDrawableCount: () => ids.length,
    getDrawableId: drawable => ids[drawable],
    getDrawableVertices: drawable => vertices[drawable]!,
    getDrawableVertexUvs: drawable => uvs[drawable]!,
    getDrawableVertexIndices: drawable => indices[drawable]!,
    getDrawableTextureIndices: drawable => meshes[drawable]!.texture,
    getDrawableOpacity: drawable => meshes[drawable]!.opacity,
    getDrawableDynamicFlagIsVisible: drawable => meshes[drawable]!.opacity > 0,
    getParameterIndex: () => 0,
    getParameterCount: () => 1,
    getParameterMaximumValue: () => 30,
    getParameterValueById: () => tilt,
    setParameterValueById: (_, value) => {
      tilt = value
    },
    update: () => {
      if (tilt !== applied)
        turn(tilt)
    },
  }
  return {
    ids,
    core,
    images: textures.map(path => readTexture(new URL(path, MODELS))),
    rest,
    turn,
    vertices,
    indices,
    uvs,
    head: { top: top - (chin - top) * 0.3, eye: top + (chin - top) * 0.6, chin },
  }
}

const SAMPLES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [1 / 3, 1 / 3, 1 / 3]] as const

/** Whether a triangle shows any paint of hair or of cloth. */
function shows(model: Model, drawable: number, first: number): boolean {
  const image = model.images[model.core.getDrawableTextureIndices(drawable)]!
  const corners = [0, 1, 2].map(i => model.indices[drawable]![first + i]!)
  return SAMPLES.some((weights) => {
    const u = corners.reduce((sum, corner, i) => sum + weights[i]! * model.uvs[drawable]![corner * 2]!, 0)
    const v = corners.reduce((sum, corner, i) => sum + weights[i]! * model.uvs[drawable]![corner * 2 + 1]!, 0)
    const at = (Math.floor((1 - v) * image.height) * image.width + Math.floor(u * image.width)) * 4
    return texelKind(image.data[at]!, image.data[at + 1]!, image.data[at + 2]!, image.data[at + 3]!) !== 'other'
  })
}

describe('the meshes that are taken for hair (PRO-1245)', () => {
  it('are hair by the name that the artist gave them, and no piece of her clothes or her ears is one', () => {
    // The side and back models name their locks by their place.
    const lock = /hair|fringe|temple|crown|cascade|tips|wave|loop|undercoat|glow/i
    for (const [pose, path] of Object.entries(DESCRIPTIONS)) {
      const file = new URL(`${path}.cdi3.json`, MODELS)
      const { Drawables } = JSON.parse(readFileSync(file, 'utf8')) as { Drawables: Array<{ Id: string, Name: string }> }
      const hair = Drawables.filter(drawable => hairKindOf(hairRuleOf(pose), drawable.Id))
      expect(hair.length, pose).toBeGreaterThan(0)
      for (const { Name } of hair)
        expect(Name, pose).toMatch(lock)
      const clothes = Drawables.filter(({ Name }) => /skirt|apron|bottomwear|topwear|bow|ribbon|neckwear|headwear|earwear|\bears?\b|cuff|sleeve|handwear|footwear|legwear/i.test(Name))
      expect(clothes.length, pose).toBeGreaterThan(0)
      for (const { Id, Name } of clothes)
        expect(hairKindOf(hairRuleOf(pose), Id), `${pose} ${Name}`).toBeUndefined()
    }
  })

  it('hang only from the front', () => {
    expect(hairHangsAt(0)).toBe(true)
    expect([-45, -90, 180, 90, 45].map(hairHangsAt)).toEqual([false, false, false, false, false])
  })
})

/** A soft lock in a wave: its root swings less than its tips, and its two sides are as far apart as they get. */
function wave(wind: number): Strands {
  const middle = [0.4, -0.4, 0.4, 1].map(share => share * wind * DEGREE)
  return [middle.map(angle => angle - LANES.apart), middle, middle.map(angle => angle + LANES.apart)]
}

describe('the hair of each model in the strongest wind (PRO-1245)', () => {
  for (const pose of HANGING) {
    it(`stays in one piece: ${pose}`, { timeout: 60_000 }, () => {
      const model = load(pose)
      const hair = measureHair(model.core, pose)!
      const found = findPins(model.core, hair.kinds, model.images, chinOf(hair))
      if (!('pins' in found))
        throw new Error(found.fault)
      hair.pins = found.pins
      // Painted clothes are in the hair of the older poses.
      expect(found.pins.held.size > 0).toBe(!CLEAN_HAIR.includes(pose))

      const drawn = model.ids.map((_, drawable) => {
        if (hair.kinds[drawable] === undefined)
          return []
        const starts = Array.from({ length: model.indices[drawable]!.length / 3 }, (_, i) => i * 3)
        return starts.filter(first => model.indices[drawable]![first] !== model.indices[drawable]![first + 1] && shows(model, drawable, first))
      })

      let flips = 0
      const torn: number[] = []
      for (const tilt of [-30, 30]) {
        model.turn(tilt)
        model.core.setParameterValueById('ParamAngleZ', tilt)
        for (const wind of [-35, 0, 35]) {
          for (const lift of [-1, 0, 1]) {
            for (const figure of [-25, 0, 25]) {
              const swing = { short: wind * DEGREE, long: wind * DEGREE, lift }
              const frame = { toWindow: TO_WINDOW, head: model.head, tilt, swing, outer: () => figure * DEGREE }
              // Hanging as one rod, and (PRO-1261) in soft pieces.
              const strands = lift === 0 ? { back: wave(wind), front: wave(-wind) } : undefined
              const layers = [shapeHair(model.core, hair, frame).layer, ...(strands ? [shapeHair(model.core, hair, { ...frame, strands }).layer] : [])]
              for (const layer of layers) model.vertices.forEach((values, drawable) => {
                if (drawn[drawable]!.length === 0)
                  return
                const own = layer?.(drawable)
                const before = Array.from({ length: values.length / 2 }, (_, i) =>
                  ({ x: TO_WINDOW.a * values[i * 2]! + TO_WINDOW.tx, y: TO_WINDOW.d * values[i * 2 + 1]! + TO_WINDOW.ty }))
                const after = own ? before.map(own) : before
                for (const first of drawn[drawable]!) {
                  const [a, b, c] = [0, 1, 2].map(i => model.indices[drawable]![first + i]!)
                  const area = (points: typeof before): number =>
                    ((points[b!]!.x - points[a!]!.x) * (points[c!]!.y - points[a!]!.y) - (points[c!]!.x - points[a!]!.x) * (points[b!]!.y - points[a!]!.y)) / 2
                  const was = area(before)
                  // A sliver of a few square points shows nothing.
                  if (Math.abs(was) < 16)
                    continue
                  const ratio = area(after) / was
                  if (ratio <= 0)
                    flips += 1
                  else if (ratio < 0.15 || ratio > 3)
                    torn.push(ratio)
                }
              })
            }
          }
        }
      }
      expect(flips).toBe(0)
      expect(torn).toEqual([])
    })
  }
})

describe('the large piece of hair behind her, under its dense neighbors (PRO-1261)', () => {
  /** The model with the methods that the refinement reads and replaces. */
  function refinable(model: Model): RefineCore {
    const core = model.core
    return Object.assign(core, {
      getDrawableVertexCount: (drawable: number) => model.vertices[drawable]!.length / 2,
      getDrawableVertexIndexCount: (drawable: number) => model.indices[drawable]!.length,
      getDrawableVertexPositions: (drawable: number) => model.vertices[drawable]!,
    }) as unknown as RefineCore
  }

  /**
   * How far apart, in points, a point of a neighbor and the place of the large piece under it move, at the most.
   * The large piece moves as its triangle does.
   */
  function apart(refined: boolean): number {
    const model = load('standing')
    const hair = measureHair(model.core, 'standing')!
    const core = refinable(model)
    if (refined)
      expect(refineCore(core, REFINE)).toBeGreaterThan(0)
    const large = model.ids.indexOf('ArtMeshBackHair3')
    model.turn(25)
    model.core.setParameterValueById('ParamAngleZ', 25)
    model.core.update()
    const swing = { short: 20 * DEGREE, long: 20 * DEGREE, lift: 0 }
    const strands = { back: wave(20), front: wave(20) }
    const { layer } = shapeHair(model.core, hair, { toWindow: TO_WINDOW, head: model.head, tilt: 25, swing, strands, outer: () => 0 })
    const windowOf = (values: Float32Array) => Array.from({ length: values.length / 2 }, (_, i) =>
      ({ x: TO_WINDOW.a * values[i * 2]! + TO_WINDOW.tx, y: TO_WINDOW.d * values[i * 2 + 1]! + TO_WINDOW.ty }))
    const move = layer!(large)!
    const under = windowOf(core.getDrawableVertices(large))
    const moved = under.map(point => move(point, 0))
    const indices = core.getDrawableVertexIndices(large)

    let most = 0
    let seen = 0
    for (const [drawable, kind] of hair.kinds.entries()) {
      if (kind !== 'back' || drawable === large)
        continue
      for (const point of windowOf(core.getDrawableVertices(drawable))) {
        for (let first = 0; first < indices.length; first += 3) {
          const [a, b, c] = [indices[first]!, indices[first + 1]!, indices[first + 2]!]
          const det = (under[b]!.y - under[c]!.y) * (under[a]!.x - under[c]!.x) + (under[c]!.x - under[b]!.x) * (under[a]!.y - under[c]!.y)
          if (Math.abs(det) < 1)
            continue
          const u = ((under[b]!.y - under[c]!.y) * (point.x - under[c]!.x) + (under[c]!.x - under[b]!.x) * (point.y - under[c]!.y)) / det
          const v = ((under[c]!.y - under[a]!.y) * (point.x - under[c]!.x) + (under[a]!.x - under[c]!.x) * (point.y - under[c]!.y)) / det
          const w = 1 - u - v
          if (u < 0 || v < 0 || w < 0)
            continue
          const own = move(point, 0)
          const x = u * (moved[a]!.x - under[a]!.x) + v * (moved[b]!.x - under[b]!.x) + w * (moved[c]!.x - under[c]!.x)
          const y = u * (moved[a]!.y - under[a]!.y) + v * (moved[b]!.y - under[b]!.y) + w * (moved[c]!.y - under[c]!.y)
          most = Math.max(most, Math.hypot(own.x - point.x - x, own.y - point.y - y))
          seen += 1
          break
        }
      }
    }
    expect(seen).toBeGreaterThan(100)
    return most
  }

  it('moves with them within a point and a half once it has its inner points, and not without', { timeout: 60_000 }, () => {
    const without = apart(false)
    const withPoints = apart(true)
    expect(withPoints).toBeLessThan(1.5)
    expect(withPoints).toBeLessThan(without / 2)
  })
})
