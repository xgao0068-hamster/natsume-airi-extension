/**
 * The clothes that are painted into the meshes of the hair.
 *
 * The art of a pose may put a piece of the clothes into the texture of a lock: the corner of a ruffle, the end of
 * the headband, the fill behind a cuff. The mesh is named as hair, so no list of names finds it, and a lock that
 * hangs would carry the piece away: a white scrap beside the skirt, or a second headband.
 *
 * So each pose is read once when it loads. A point of a hair mesh whose triangles show a solid patch of cloth is
 * held: the hair does not move it. A patch on the head stays where the model puts it, for the model turns it
 * with the head. A patch below the chin goes with the nearest mesh that is not hair, for the model would turn it
 * with the head too, away from the skirt. The rule knows the colors of her: the hair is warm brown, and her
 * clothes are pale, blue, or yellow.
 *
 * The side directions have no hair that hangs, but their art paints a strip of the skirt and the apron along the
 * outline into the hair behind (PRO-1272). The model moves that hair by other amounts than the skirt, so the strip
 * came out as a ragged edge beside her. There each such point goes by as much as the nearest point of her clothes.
 *
 * It does not touch the DOM, Pixi, or the Cubism Core, so a test can run it with plain objects.
 */

import type { Point } from './figure-motion'
import { turnOf } from './hair-field'
import type { HairKind } from './hair-field'
import { apply } from './mesh-deform'
import type { Affine, MeshCore, MeshLayer } from './mesh-deform'

/** The texture of a model as plain pixels, four bytes for each, from the top row down. */
export interface Pixels {
  width: number
  height: number
  data: ArrayLike<number>
}

/** What the search needs of the core model. */
export interface PaintCore {
  getDrawableCount: () => number
  getDrawableVertices: (drawable: number) => Float32Array
  /** From the bottom left corner of the texture, as the core gives them. */
  getDrawableVertexUvs: (drawable: number) => Float32Array
  getDrawableVertexIndices: (drawable: number) => Uint16Array
  getDrawableTextureIndices: (drawable: number) => number
  getDrawableOpacity: (drawable: number) => number
  getDrawableDynamicFlagIsVisible: (drawable: number) => boolean
}

export type TexelKind = 'hair' | 'cloth' | 'other'

export function texelKind(r: number, g: number, b: number, a: number): TexelKind {
  // Paint that hardly shows says nothing. Faint hair is still hair, and faint white still shows as a scrap
  // beside the skirt, but the dim rim of anything does not.
  if (a < 24)
    return 'other'
  const warmth = r - b
  if (warmth >= 16 && r >= g && g - b <= 0.58 * warmth)
    return 'hair'
  if (a < 64)
    return 'other'
  const pale = warmth < 10 && r + g + b > 450
  const blue = b - r >= 14
  const yellow = warmth >= 60 && g - b > 0.62 * warmth && r >= 150
  return pale || blue || yellow ? 'cloth' : 'other'
}

/** Where a triangle is looked at: its corners, the middles of its sides, and its middle. */
const SAMPLES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [1 / 3, 1 / 3, 1 / 3]] as const
/** A thin light rim of a strand has the colors of cloth. So a patch of cloth is this wide, in texels of a 1024 texture. */
const PATCH = 2
/** A patch of fewer points than this is a fleck of light on a strand, not a piece of the clothes. */
const LEAST_PATCH = 12
/** With less of the paint of the hair meshes in the colors of hair, the texture was not read right. */
const LEAST_HAIR = 0.5
/** With more of the points of the hair held than this, the rule does not fit the art. */
const MOST_HELD = 0.25
/** The fewest points of a mesh that a held patch follows, so that it turns with the mesh. */
const ANCHORS = 8
/**
 * Where the painted clothes follow, a point of a hair mesh this near to a point of the clothes, in model units,
 * belongs to the rim even if the shading there has the colors of hair.
 */
const RIM = 0.02
/** Fade from the held rim to free hair over the same distance for both pose and swing. */
const REACH = RIM * 5
/** A held point this near to its place is left where the model put it, in model units. */
const STILL = 1e-4

/** A patch of held points, and the points of another mesh that they go with. */
interface Patch {
  anchor: number
  offsets: readonly number[]
  rest: readonly Point[]
  held: ReadonlyArray<{ drawable: number, vertex: number, rest: Point }>
}

export interface HairPins {
  /** The held points of each hair drawable, by the number of the point. */
  held: ReadonlyMap<number, ReadonlySet<number>>
  /**
   * Where each held point belongs now, in model units, and the meshes where one of them is not there as the
   * model has it.
   */
  move: (core: Pick<PaintCore, 'getDrawableVertices'>) => { points: Map<number, Map<number, Point>>, off: Set<number> }
}

function pointAt(vertices: Float32Array, vertex: number): Point {
  return { x: vertices[vertex * 2]!, y: vertices[vertex * 2 + 1]! }
}

/**
 * How much each point of the long hair can swing, measured once after refinement.
 * Fade out across the lock towards both the held paint and the cut edge of the
 * clothes. Use rest positions across mesh boundaries: adjacent tiles get the
 * same weight, even on the back where there is no bodice to follow.
 */
export function tipWeights(
  core: MeshCore & { getDrawableId: (i: number) => unknown },
  back: RegExp,
  held?: HairPins['held'],
): Map<number, Float32Array> {
  // A cell is as wide as the fade. Only the eight neighboring cells
  // can contribute besides the one containing the vertex.
  const rows = new Map<number, Map<number, Point[]>>()
  const locks = new Map<number, Float32Array>()
  for (let i = 0; i < core.getDrawableCount(); i++) {
    const id = String(core.getDrawableId(i))
    const lock = back.test(id)
    if (!lock && !/^ArtMesh(?:Topwear|Bottomwear|Neckwear|Handwear)/.test(id))
      continue
    const vertices = core.getDrawableVertices(i)
    if (lock)
      locks.set(i, vertices)
    const pins = held?.get(i)
    for (let v = 0; v < vertices.length / 2; v++) {
      if (lock && !pins?.has(v))
        continue
      const point = pointAt(vertices, v)
      const row = Math.floor(point.y / REACH)
      const col = Math.floor(point.x / REACH)
      let cells = rows.get(row)
      if (!cells)
        rows.set(row, cells = new Map())
      const cell = cells.get(col)
      if (cell)
        cell.push(point)
      else
        cells.set(col, [point])
    }
  }
  const weights = new Map<number, Float32Array>()
  for (const [i, vertices] of locks) {
    const free = new Float32Array(vertices.length / 2)
    for (let v = 0; v < free.length; v++) {
      const { x, y } = pointAt(vertices, v)
      const row = Math.floor(y / REACH)
      const col = Math.floor(x / REACH)
      let d2 = REACH * REACH
      for (let r = row - 1; r <= row + 1 && d2 > RIM * RIM; r++) {
        const cells = rows.get(r)
        if (!cells)
          continue
        for (let c = col - 1; c <= col + 1 && d2 > RIM * RIM; c++) {
          for (const p of cells.get(c) ?? [])
            d2 = Math.min(d2, (p.x - x) ** 2 + (p.y - y) ** 2)
        }
      }
      const t = Math.max(0, (Math.sqrt(d2) - RIM) / (REACH - RIM))
      free[v] = t * t * (3 - 2 * t)
    }
    weights.set(i, free)
  }
  return weights
}

function kindAt(image: Pixels, x: number, y: number): TexelKind {
  const column = Math.max(0, Math.min(image.width - 1, x))
  const row = Math.max(0, Math.min(image.height - 1, y))
  const at = (row * image.width + column) * 4
  return texelKind(image.data[at]!, image.data[at + 1]!, image.data[at + 2]!, image.data[at + 3]!)
}

/** Cloth counts only when most of its neighbors are cloth too. */
function sampleKind(image: Pixels, x: number, y: number): TexelKind {
  const kind = kindAt(image, x, y)
  if (kind !== 'cloth')
    return kind
  const reach = Math.max(1, Math.round(image.width / 512))
  const around = [[reach, 0], [-reach, 0], [0, reach], [0, -reach]] as const
  return around.filter(([dx, dy]) => kindAt(image, x + dx, y + dy) === 'cloth').length >= 2 ? 'cloth' : 'other'
}

/** The painted clothes of one mesh. */
interface Cloth {
  /** The points of the triangles that show cloth, in patches that hang together. */
  patches: number[][]
  /** How many points that is. */
  solid: number
  /** The triangles with no hair in them that join a held point to a free one, by their place in the indices. */
  seams: number[]
}

/** The patches that the points make where the triangles join them. */
function patchesOf(triangles: ReadonlyArray<readonly number[]>, points: ReadonlySet<number>): number[][] {
  const parent = new Map<number, number>([...points].map(vertex => [vertex, vertex]))
  const root = (vertex: number): number => {
    let at = vertex
    while (parent.get(at) !== at) {
      parent.set(at, parent.get(parent.get(at)!)!)
      at = parent.get(at)!
    }
    return at
  }
  for (const triangle of triangles) {
    const inside = triangle.filter(vertex => points.has(vertex))
    for (let i = 1; i < inside.length; i += 1)
      parent.set(root(inside[i]!), root(inside[0]!))
  }
  const patches = new Map<number, number[]>()
  for (const vertex of points) {
    const at = root(vertex)
    const patch = patches.get(at)
    if (patch)
      patch.push(vertex)
    else
      patches.set(at, [vertex])
  }
  return [...patches.values()]
}

/**
 * Finds the cloth in one mesh. A point reached from a patch that has no hair in any of its triangles is the
 * faint fringe of the patch, and goes with it: it moves nothing of a lock.
 */
function clothOf(core: PaintCore, drawable: number, image: Pixels, count: { hair: number, cloth: number }): Cloth {
  const uvs = core.getDrawableVertexUvs(drawable)
  const indices = core.getDrawableVertexIndices(drawable)
  const triangles = Array.from({ length: Math.floor(indices.length / 3) }, (_, at) => [indices[at * 3]!, indices[at * 3 + 1]!, indices[at * 3 + 2]!] as const)
  const found = new Set<number>()
  const hairy = new Set<number>()
  const locks = new Set<number>()
  for (const [at, triangle] of triangles.entries()) {
    for (const weights of SAMPLES) {
      let u = 0
      let v = 0
      for (let corner = 0; corner < 3; corner += 1) {
        u += weights[corner]! * uvs[triangle[corner]! * 2]!
        v += weights[corner]! * uvs[triangle[corner]! * 2 + 1]!
      }
      const kind = sampleKind(image, Math.floor(u * image.width), Math.floor((1 - v) * image.height))
      if (kind === 'other')
        continue
      count[kind] += 1
      if (kind === 'hair')
        locks.add(at)
      for (const vertex of triangle)
        (kind === 'cloth' ? found : hairy).add(vertex)
    }
  }

  const patches = patchesOf(triangles, found).filter(patch => patch.length >= LEAST_PATCH)
  const patchAt = new Map(patches.flatMap((patch, at) => patch.map(vertex => [vertex, at] as const)))
  for (let size = -1; size < patchAt.size;) {
    size = patchAt.size
    for (const triangle of triangles) {
      const from = triangle.find(vertex => patchAt.has(vertex))
      if (from === undefined)
        continue
      for (const vertex of triangle) {
        if (!hairy.has(vertex) && !patchAt.has(vertex)) {
          patchAt.set(vertex, patchAt.get(from)!)
          patches[patchAt.get(from)!]!.push(vertex)
        }
      }
    }
  }
  const seams = triangles.flatMap((triangle, at) => {
    const inside = triangle.filter(vertex => patchAt.has(vertex)).length
    return inside > 0 && inside < 3 && !locks.has(at) ? [at * 3] : []
  })
  return { patches, solid: patches.length > 0 ? found.size : 0, seams }
}

interface Candidate { drawable: number, vertex: number, point: Point }

function nearest(candidates: readonly Candidate[], to: Point): Candidate {
  let best = candidates[0]!
  let distance = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    const d = (candidate.point.x - to.x) ** 2 + (candidate.point.y - to.y) ** 2
    if (d < distance) {
      distance = d
      best = candidate
    }
  }
  return best
}

/**
 * Whether the painted clothes of a direction of the body follow the clothes: the 3/4 and side ones. The front
 * hangs its hair and holds them by patches. The back has no body under the hair to follow.
 */
export function paintFollowsAt(yawDeg: number): boolean {
  return yawDeg !== 0 && Math.abs(yawDeg) < 135
}

/** The move of the meshes that puts the held points in their places, or `undefined` when all are there. */
export function paintLayer(core: Pick<PaintCore, 'getDrawableVertices'>, pins: HairPins, toWindow: Affine): MeshLayer | undefined {
  const { points, off } = pins.move(core)
  if (off.size === 0)
    return undefined
  return (drawable) => {
    const held = off.has(drawable) ? points.get(drawable) : undefined
    return held && ((point, vertex) => {
      const to = held.get(vertex)
      return to ? apply(toWindow, to.x, to.y) : point
    })
  }
}

/** Holds each point of the patches under the chin where it rests by the nearest point of the other meshes. */
function followPins(core: PaintCore, cloths: ReadonlyMap<number, Cloth>, others: readonly Candidate[], chin: number): HairPins {
  const held = new Map<number, Set<number>>()
  const links: Array<{ drawable: number, vertex: number, rest: Point, by: Candidate, share: number }> = []
  for (const [drawable, cloth] of cloths) {
    const vertices = core.getDrawableVertices(drawable)
    const points = new Set<number>()
    const painted = new Set(cloth.patches.flat())
    for (let vertex = 0; vertex < vertices.length / 2; vertex += 1) {
      const rest = pointAt(vertices, vertex)
      if (rest.y > chin || others.length === 0)
        continue
      const by = nearest(others, rest)
      // Brown shading also runs along the cut edge of the bow and frill.
      // Pin the entire rim and ease the correction into the adjacent hair
      // so no single triangle stretches out into a spike during a bow.
      const distance = Math.hypot(by.point.x - rest.x, by.point.y - rest.y)
      const share = painted.has(vertex) ? 1 : Math.min(1, (REACH - distance) / (REACH - RIM))
      if (share <= 0)
        continue
      if (share === 1)
        points.add(vertex)
      links.push({ drawable, vertex, rest, by, share })
    }
    if (points.size > 0)
      held.set(drawable, points)
  }
  const move: HairPins['move'] = (now) => {
    const points = new Map<number, Map<number, Point>>()
    const off = new Set<number>()
    for (const { drawable, vertex, rest, by, share } of links) {
      const at = pointAt(now.getDrawableVertices(by.drawable), by.vertex)
      const to = { x: rest.x + at.x - by.point.x, y: rest.y + at.y - by.point.y }
      const vertices = now.getDrawableVertices(drawable)
      if (share < 1) {
        to.x += (vertices[vertex * 2] - to.x) * (1 - share)
        to.y += (vertices[vertex * 2 + 1] - to.y) * (1 - share)
      }
      if (Math.abs(to.x - vertices[vertex * 2]!) > STILL || Math.abs(to.y - vertices[vertex * 2 + 1]!) > STILL)
        off.add(drawable)
      const mesh = points.get(drawable)
      if (mesh)
        mesh.set(vertex, to)
      else
        points.set(drawable, new Map([[vertex, to]]))
    }
    return { points, off }
  }
  return { held, move }
}

/**
 * Finds the painted clothes of the hair meshes, and what each patch goes with. It is to be called while every
 * parameter is at its default.
 *
 * @param kinds - The kind of hair of each drawable, or `undefined` for a mesh that is not hair.
 * @param images - The textures of the model, in the order of the model.
 * @param chin - The height of the chin, in model units. A patch above it is on the head.
 * @returns A fault when the textures do not look like what the rule knows. Then nothing is held.
 */
export function findPins(
  core: PaintCore,
  kinds: ReadonlyArray<HairKind | undefined>,
  images: ReadonlyArray<Pixels>,
  chin: number,
  options: { follow?: boolean } = {},
): { pins: HairPins } | { fault: 'hair-paint-unread' | 'hair-paint-unfit' } {
  const count = { hair: 0, cloth: 0 }
  const cloths = new Map<number, Cloth>()
  let points = 0
  let solid = 0
  const others: Candidate[] = []
  for (let drawable = 0; drawable < core.getDrawableCount(); drawable += 1) {
    const vertices = core.getDrawableVertices(drawable)
    if (kinds[drawable] === undefined) {
      if (core.getDrawableDynamicFlagIsVisible(drawable) && core.getDrawableOpacity(drawable) >= 0.5) {
        for (let vertex = 0; vertex < vertices.length / 2; vertex += 1)
          others.push({ drawable, vertex, point: pointAt(vertices, vertex) })
      }
      continue
    }
    const image = images[core.getDrawableTextureIndices(drawable)]
    if (!image)
      return { fault: 'hair-paint-unread' }
    const cloth = clothOf(core, drawable, image, count)
    points += vertices.length / 2
    solid += cloth.solid
    // A mesh with no patch of cloth may still have the rim of one.
    if (cloth.solid > 0 || options.follow)
      cloths.set(drawable, cloth)
  }
  if (!(count.hair > (count.hair + count.cloth) * LEAST_HAIR))
    return { fault: 'hair-paint-unread' }
  if (solid > points * MOST_HELD)
    return { fault: 'hair-paint-unfit' }
  // No hair hangs there, so no seam has to go, and a mesh at rest is drawn as before.
  if (options.follow)
    return { pins: followPins(core, cloths, others, chin) }

  const patches: Patch[] = []
  /** The points of the patches on the head. */
  const staying: Array<{ drawable: number, vertex: number }> = []
  const held = new Map<number, Set<number>>()
  for (const [drawable, cloth] of cloths) {
    const vertices = core.getDrawableVertices(drawable)
    for (const patch of cloth.patches) {
      const rest = patch.map(vertex => ({ drawable, vertex, rest: pointAt(vertices, vertex) }))
      const middle = {
        x: rest.reduce((sum, point) => sum + point.rest.x, 0) / rest.length,
        y: rest.reduce((sum, point) => sum + point.rest.y, 0) / rest.length,
      }
      const onHead = middle.y > chin
      if (!onHead && others.length === 0)
        continue
      const points = held.get(drawable) ?? new Set<number>()
      for (const vertex of patch)
        points.add(vertex)
      held.set(drawable, points)
      if (onHead) {
        staying.push(...rest)
        continue
      }
      // The whole patch goes with one mesh, or its points would pull apart.
      const votes = new Map<number, number>()
      for (const point of rest) {
        const { drawable: mesh } = nearest(others, point.rest)
        votes.set(mesh, (votes.get(mesh) ?? 0) + 1)
      }
      const anchor = [...votes].reduce((best, vote) => vote[1] > best[1] ? vote : best)[0]
      const mesh = others.filter(candidate => candidate.drawable === anchor)
      const byDistance = (candidate: Candidate): number => (candidate.point.x - middle.x) ** 2 + (candidate.point.y - middle.y) ** 2
      const offsets = new Set([...mesh].sort((a, b) => byDistance(a) - byDistance(b)).slice(0, ANCHORS).map(candidate => candidate.vertex))
      for (const point of rest)
        offsets.add(nearest(mesh, point.rest).vertex)
      patches.push({
        anchor,
        offsets: [...offsets],
        rest: [...offsets].map(vertex => pointAt(core.getDrawableVertices(anchor), vertex)),
        held: rest,
      })
    }
  }

  // A seam would be drawn out from the patch to the lock that moves away. It shows no hair, so it is drawn no
  // more: its three corners become one. The renderer reads the indices of the core for each draw.
  for (const [drawable, cloth] of cloths) {
    const indices = core.getDrawableVertexIndices(drawable)
    for (const first of held.has(drawable) ? cloth.seams : [])
      indices.fill(indices[first]!, first + 1, first + 3)
  }

  const move: HairPins['move'] = (now) => {
    const points = new Map<number, Map<number, Point>>()
    const off = new Set<number>()
    const place = (drawable: number, vertex: number, to: Point): void => {
      const mesh = points.get(drawable)
      if (mesh)
        mesh.set(vertex, to)
      else
        points.set(drawable, new Map([[vertex, to]]))
    }
    for (const { drawable, vertex } of staying)
      place(drawable, vertex, pointAt(now.getDrawableVertices(drawable), vertex))
    for (const patch of patches) {
      const anchor = now.getDrawableVertices(patch.anchor)
      const fit = turnOf(patch.rest, patch.offsets.map(vertex => pointAt(anchor, vertex)))
      const cos = Math.cos(fit.angle)
      const sin = Math.sin(fit.angle)
      for (const { drawable, vertex, rest } of patch.held) {
        const x = rest.x - fit.from.x
        const y = rest.y - fit.from.y
        const to = { x: fit.to.x + x * cos - y * sin, y: fit.to.y + x * sin + y * cos }
        const vertices = now.getDrawableVertices(drawable)
        if (Math.abs(to.x - vertices[vertex * 2]!) > STILL || Math.abs(to.y - vertices[vertex * 2 + 1]!) > STILL)
          off.add(drawable)
        place(drawable, vertex, to)
      }
    }
    return { points, off }
  }
  return { pins: { held, move } }
}
