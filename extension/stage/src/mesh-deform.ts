/**
 * Bends a model by moving the points of its meshes while they are drawn. Nothing is rendered to a picture
 * first, so she stays as sharp as before, and a figure that does not bend costs nothing.
 *
 * The points are in the units of the model. The bend is worked out in the window, where she stands, so each
 * point goes there, moves, and comes back. The points are put back as they were after the draw: the model
 * only writes a point again when a parameter moves it, and a point that stayed bent would bend again.
 *
 * It does not touch Pixi or the Cubism Core, so a test can run it with plain objects.
 */

import type { Deform, Point } from './figure-motion'

/** `x' = a x + c y + tx`, `y' = b x + d y + ty`, as the matrices of Pixi. */
export interface Affine {
  a: number
  b: number
  c: number
  d: number
  tx: number
  ty: number
}

/** `second` after `first`. */
export function compose(first: Affine, second: Affine): Affine {
  return {
    a: second.a * first.a + second.c * first.b,
    b: second.b * first.a + second.d * first.b,
    c: second.a * first.c + second.c * first.d,
    d: second.b * first.c + second.d * first.d,
    tx: second.a * first.tx + second.c * first.ty + second.tx,
    ty: second.b * first.tx + second.d * first.ty + second.ty,
  }
}

export function apply(matrix: Affine, x: number, y: number): Point {
  return { x: matrix.a * x + matrix.c * y + matrix.tx, y: matrix.b * x + matrix.d * y + matrix.ty }
}

export function invert(matrix: Affine): Affine | undefined {
  const det = matrix.a * matrix.d - matrix.b * matrix.c
  if (!det)
    return undefined
  return {
    a: matrix.d / det,
    b: -matrix.b / det,
    c: -matrix.c / det,
    d: matrix.a / det,
    tx: (matrix.c * matrix.ty - matrix.d * matrix.tx) / det,
    ty: (matrix.b * matrix.tx - matrix.a * matrix.ty) / det,
  }
}

/** What the bend needs of the core model: the points of each mesh, as the arrays that the renderer reads. */
export interface MeshCore {
  getDrawableCount: () => number
  getDrawableVertices: (drawable: number) => Float32Array
}

/** A move of its own for the points of some meshes, before the move of the whole figure. The hair uses it. */
export type MeshLayer = (drawable: number) => ((point: Point, vertex: number) => Point) | undefined

/**
 * The points of the meshes of one model as the last bend drew them, for the hit mask: it then does not bend
 * every point a second time. Only the meshes that were moved are here; the others are as the model has them.
 */
export function createMeshCapture() {
  const kept: Float32Array[] = []
  const moved: boolean[] = []
  const motion: Float32Array[] = []
  const finished: boolean[] = []
  return {
    /** A draw begins: nothing is moved in it yet. */
    clear(): void {
      moved.length = 0
      finished.length = 0
    },
    // A change of sleeve width is not body speed. Preserve the points that
    // would have set the pace and bend reuse for the rest of the picture.
    beforeFinish(drawable: number, vertices: Float32Array): void {
      let copy = motion[drawable]
      if (!copy || copy.length !== vertices.length)
        copy = motion[drawable] = new Float32Array(vertices.length)
      copy.set(vertices)
      finished[drawable] = true
    },
    forMotion(drawable: number): Float32Array | undefined {
      return finished[drawable] ? motion[drawable] : moved[drawable] ? kept[drawable] : undefined
    },
    keep(drawable: number, vertices: Float32Array): void {
      let copy = kept[drawable]
      if (!copy || copy.length !== vertices.length)
        copy = kept[drawable] = new Float32Array(vertices.length)
      copy.set(vertices)
      moved[drawable] = true
    },
    /** The moved points of a mesh, in the units of the model, or `undefined` when it was not moved. */
    get(drawable: number): Float32Array | undefined {
      return moved[drawable] ? kept[drawable] : undefined
    },
  }
}

export type MeshCapture = ReturnType<typeof createMeshCapture>

/**
 * How far the last bend of one model moved each point, in model units. A move of the hair and the cloth changes
 * much more slowly than she breathes while nothing swings, so the next frame can add the same moves to the new
 * places of the points and leave the bend itself out.
 */
export function createBendMemory() {
  const kept: Float32Array[] = []
  const moved: boolean[] = []
  let of: Affine | undefined

  return {
    /** Whether there are moves of a bend of a model that stood as it does now. */
    holds(toWindow: Affine): boolean {
      return of !== undefined && of.a === toWindow.a && of.b === toWindow.b && of.c === toWindow.c && of.d === toWindow.d && of.tx === toWindow.tx && of.ty === toWindow.ty
    },
    /** A bend begins at this place of the model, with nothing moved yet. */
    start(toWindow: Affine): void {
      of = { ...toWindow }
      moved.length = 0
    },
    /** A mesh was moved from `from`, read at `at`, to `to`. */
    keep(drawable: number, from: Float32Array, at: number, to: Float32Array): void {
      let delta = kept[drawable]
      if (!delta || delta.length !== to.length)
        delta = kept[drawable] = new Float32Array(to.length)
      for (let i = 0; i < to.length; i += 1)
        delta[i] = to[i]! - from[at + i]!
      moved[drawable] = true
    },
    /** The move of each point of a mesh, or `undefined` when it was not moved. */
    get(drawable: number): Float32Array | undefined {
      return moved[drawable] ? kept[drawable] : undefined
    },
  }
}

export type BendMemory = ReturnType<typeof createBendMemory>

/** Whether a mesh has a point under a height of the window. */
function reachesBelow(vertices: Float32Array, toWindow: Affine, height: number): boolean {
  for (let i = 0; i + 1 < vertices.length; i += 2) {
    if (toWindow.b * vertices[i]! + toWindow.d * vertices[i + 1]! + toWindow.ty > height)
      return true
  }
  return false
}

/** One-frame offsets in model space, applied after the cached bend and before capture. */
export type MeshFinish = (drawable: number) => ((vertices: Float32Array, original: Float32Array, at: number) => void) | undefined

interface BendOptions {
  core: MeshCore
  toWindow: Affine
  draw: () => void
  deform?: Deform
  layer?: MeshLayer
  capture?: MeshCapture
  memory?: BendMemory
  again?: boolean
  finish?: MeshFinish
}

/**
 * Returns a function that runs a draw with the meshes moved: by the layer of each mesh, and then by the bend of
 * the figure. A mesh that neither one moves is not touched. It keeps its buffer from frame to frame.
 *
 * With a `memory`, the moves of a bend are kept in it. With `again`, nothing is worked out: the kept moves are
 * added to the points as they are now.
 */
export function createMeshBender() {
  let saved = new Float32Array(0)
  return ({ core, toWindow, deform, draw, layer, capture, memory, again = false, finish }: BendOptions) => {
    capture?.clear()
    const back = invert(toWindow)
    if (!back) {
      draw()
      return
    }
    const count = core.getDrawableCount()
    let total = 0
    for (let drawable = 0; drawable < count; drawable += 1)
      total += core.getDrawableVertices(drawable).length
    if (saved.length < total)
      saved = new Float32Array(total)

    const touched: Array<[drawable: number, at: number]> = []
    let at = 0
    if (!again)
      memory?.start(toWindow)
    for (let drawable = 0; drawable < count; drawable += 1) {
      const delta = again ? memory?.get(drawable) : undefined
      const own = again ? undefined : layer?.(drawable)
      // An arm and a leg have a move of their own, or none (see `partDeform`).
      const move = again ? undefined : deform?.forMesh ? deform.forMesh(drawable) : deform
      const last = finish?.(drawable)
      if (!last && (again ? !delta : !own && !move))
        continue
      const vertices = core.getDrawableVertices(drawable)
      // Nothing moves a mesh that lies above the move of the figure, and it is left as it is.
      if (delta ? delta.length !== vertices.length : !last && !own && move?.top !== undefined && !reachesBelow(vertices, toWindow, move.top))
        continue
      saved.set(vertices, at)
      // A move may leave every point of a mesh as it is, and then there is nothing to put back or to keep.
      let changed = delta !== undefined
      if (delta) {
        for (let i = 0; i < vertices.length; i += 1)
          vertices[i] = vertices[i]! + delta[i]!
      }
      else if (own || move) {
        // One point object for all points of a mesh: the moves read it, and none of them keeps it.
        const point = { x: 0, y: 0 }
        for (let i = 0; i + 1 < vertices.length; i += 2) {
          const x = vertices[i]!
          const y = vertices[i + 1]!
          point.x = toWindow.a * x + toWindow.c * y + toWindow.tx
          point.y = toWindow.b * x + toWindow.d * y + toWindow.ty
          let moved: Point = point
          if (own)
            moved = own(moved, i / 2)
          if (move)
            moved = move(moved, i / 2)
          // The point object itself came back: the point stays, and is not written through the two matrices.
          if (moved === point)
            continue
          changed = true
          vertices[i] = back.a * moved.x + back.c * moved.y + back.tx
          vertices[i + 1] = back.b * moved.x + back.d * moved.y + back.ty
        }
        if (changed)
          memory?.keep(drawable, saved, at, vertices)
      }
      if (last) {
        capture?.beforeFinish(drawable, vertices)
        last(vertices, saved, at)
      }
      if (!changed && !last)
        continue
      touched.push([drawable, at])
      at += vertices.length
      capture?.keep(drawable, vertices)
    }
    try {
      draw()
    }
    finally {
      for (const [drawable, from] of touched) {
        const vertices = core.getDrawableVertices(drawable)
        vertices.set(saved.subarray(from, from + vertices.length))
      }
    }
  }
}
