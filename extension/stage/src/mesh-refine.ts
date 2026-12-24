/**
 * Puts points inside the large triangles of some meshes, once, when a model loads.
 *
 * The art of a lock or of a skirt may be many points along its outline with a few large triangles in the middle.
 * A move that is a smooth function of the place bends a mesh only at its points, so such a piece folds flat where
 * the dense pieces over it bend, and a seam shows. Here every edge between two triangles that is too long is cut
 * in its middle, and both triangles with it. A new point lies on the edge in the picture and in the texture, and
 * is worked out again from the two ends each time the model updates, so every parameter moves it with them and
 * a mesh at rest looks as before. The outline of a mesh is not cut.
 *
 * The renderer reads the points and the triangles through the methods of the core model for each draw, so the
 * refined meshes are given out by those methods. The old points keep their numbers, and the new ones follow.
 *
 * It does not touch Pixi or the Cubism Core, so a test can run it with a plain object.
 */

/** The methods of the core model that the renderer and the stage read a mesh with. */
export interface RefineCore {
  getDrawableCount: () => number
  getDrawableId: (drawable: number) => unknown
  getDrawableVertexCount: (drawable: number) => number
  getDrawableVertexIndexCount: (drawable: number) => number
  getDrawableVertices: (drawable: number) => Float32Array
  getDrawableVertexPositions: (drawable: number) => Float32Array
  getDrawableVertexUvs: (drawable: number) => Float32Array
  getDrawableVertexIndices: (drawable: number) => Uint16Array
  update: () => void
}

export interface Refinement {
  /** The triangles, three point numbers each, in the order of the old ones that they were cut from. */
  indices: Uint16Array
  uvs: Float32Array
  /** The two points that each new point is between, in the order of the new points. */
  parents: Uint16Array
}

/** The most points that one mesh can have: its indices are 16 bits wide. */
const MOST_POINTS = 0xFFFF
/** A cut can make another edge too long, so the mesh is gone over again, this many times at the most. */
const PASSES = 24

function keyOf(a: number, b: number): number {
  return a < b ? a * 65536 + b : b * 65536 + a
}

/**
 * The cuts of one mesh, the longest edges first, or `undefined` when no edge is too long.
 *
 * @param rest - The places of the points while every parameter is at its default, in model units.
 * @param uvs - The places of the points in the texture.
 * @param held - Points whose edges are not cut.
 * @param budget - The most points to add.
 */
export function refineMesh(
  rest: Float32Array,
  uvs: Float32Array,
  indices: Uint16Array,
  options: { maxEdge: number, budget: number, held?: ReadonlySet<number> },
): Refinement | undefined {
  const place = Array.from(rest)
  const painted = Array.from(uvs)
  const parents: number[] = []
  const triangles: number[][] = []
  for (let at = 0; at + 2 < indices.length; at += 3)
    triangles.push([indices[at]!, indices[at + 1]!, indices[at + 2]!])
  /** The triangles that each old one was cut into. */
  const pieces = triangles.map((_, at) => [at])
  const origin = triangles.map((_, at) => at)

  const length = (a: number, b: number): number =>
    Math.hypot(place[a * 2]! - place[b * 2]!, place[a * 2 + 1]! - place[b * 2 + 1]!)

  for (let pass = 0; pass < PASSES && parents.length / 2 < options.budget; pass += 1) {
    const edges = new Map<number, { a: number, b: number, at: number[] }>()
    for (const [at, triangle] of triangles.entries()) {
      // A triangle whose corners are one shows nothing.
      if (new Set(triangle).size < 3)
        continue
      for (let corner = 0; corner < 3; corner += 1) {
        const a = triangle[corner]!
        const b = triangle[(corner + 1) % 3]!
        const edge = edges.get(keyOf(a, b))
        if (edge)
          edge.at.push(at)
        else
          edges.set(keyOf(a, b), { a, b, at: [at] })
      }
    }
    const long = [...edges.values()]
      .filter(({ a, b, at }) => at.length === 2 && !options.held?.has(a) && !options.held?.has(b) && length(a, b) > options.maxEdge)
      .sort((p, q) => length(q.a, q.b) - length(p.a, p.b))
    const cut = new Set<number>()
    let cuts = 0
    for (const { a, b, at } of long) {
      const middle = place.length / 2
      if (parents.length / 2 >= options.budget || middle >= MOST_POINTS)
        break
      // A triangle is cut once in a pass, or the edges of this list would not be its edges any more.
      if (at.some(triangle => cut.has(triangle)))
        continue
      for (const values of [place, painted])
        values.push((values[a * 2]! + values[b * 2]!) / 2, (values[a * 2 + 1]! + values[b * 2 + 1]!) / 2)
      parents.push(a, b)
      cuts += 1
      for (const index of at) {
        cut.add(index)
        const triangle = triangles[index]!
        const corner = [0, 1, 2].find(i => keyOf(triangle[i]!, triangle[(i + 1) % 3]!) === keyOf(a, b))!
        const [p, q, r] = [triangle[corner]!, triangle[(corner + 1) % 3]!, triangle[(corner + 2) % 3]!]
        // Both halves turn the same way as the whole.
        triangles[index] = [p, middle, r]
        const added = triangles.push([middle, q, r]) - 1
        cut.add(added)
        origin.push(origin[index]!)
        pieces[origin[index]!]!.push(added)
      }
    }
    if (cuts === 0)
      break
  }
  if (parents.length === 0)
    return undefined
  return {
    // The pieces stand where their triangle stood, so the mesh is drawn in the same order.
    indices: Uint16Array.from(pieces.flatMap(group => group.flatMap(at => triangles[at]!))),
    uvs: Float32Array.from(painted),
    parents: Uint16Array.from(parents),
  }
}

/**
 * Refines the meshes of a model whose ids match, and makes its core model give them out. It is to be called
 * once, while every parameter is at its default, after the measures that number the points, and before the
 * first draw.
 *
 * @returns How many points were added.
 */
export function refineCore(core: RefineCore, options: {
  names: RegExp
  maxEdge: number
  /** The most points to add, as a share of all the points of the model. */
  share: number
  held?: ReadonlyMap<number, ReadonlySet<number>>
}): number {
  const count = core.getDrawableCount()
  let total = 0
  for (let drawable = 0; drawable < count; drawable += 1)
    total += core.getDrawableVertexCount(drawable)

  const positions = core.getDrawableVertexPositions.bind(core)
  const refined = new Map<number, Refinement & { points: Float32Array }>()
  let added = 0
  for (let drawable = 0; drawable < count; drawable += 1) {
    if (!options.names.test(String(core.getDrawableId(drawable))))
      continue
    const mesh = refineMesh(positions(drawable), core.getDrawableVertexUvs(drawable), core.getDrawableVertexIndices(drawable), {
      maxEdge: options.maxEdge,
      budget: Math.floor(total * options.share) - added,
      held: options.held?.get(drawable),
    })
    if (!mesh)
      continue
    added += mesh.parents.length / 2
    refined.set(drawable, { ...mesh, points: new Float32Array(mesh.uvs.length) })
  }
  if (added === 0)
    return 0

  const refresh = (): void => {
    for (const [drawable, { points, parents }] of refined) {
      const source = positions(drawable)
      points.set(source)
      for (let at = 0, to = source.length; at < parents.length; at += 2, to += 2) {
        const a = parents[at]! * 2
        const b = parents[at + 1]! * 2
        points[to] = (points[a]! + points[b]!) / 2
        points[to + 1] = (points[a + 1]! + points[b + 1]!) / 2
      }
    }
  }

  const uvs = core.getDrawableVertexUvs.bind(core)
  const indices = core.getDrawableVertexIndices.bind(core)
  const vertexCount = core.getDrawableVertexCount.bind(core)
  const indexCount = core.getDrawableVertexIndexCount.bind(core)
  const update = core.update.bind(core)
  core.getDrawableVertices = drawable => refined.get(drawable)?.points ?? positions(drawable)
  core.getDrawableVertexPositions = core.getDrawableVertices
  core.getDrawableVertexUvs = drawable => refined.get(drawable)?.uvs ?? uvs(drawable)
  core.getDrawableVertexIndices = drawable => refined.get(drawable)?.indices ?? indices(drawable)
  core.getDrawableVertexCount = drawable => refined.has(drawable) ? refined.get(drawable)!.uvs.length / 2 : vertexCount(drawable)
  core.getDrawableVertexIndexCount = drawable => refined.get(drawable)?.indices.length ?? indexCount(drawable)
  core.update = () => {
    update()
    refresh()
  }
  refresh()
  return added
}
