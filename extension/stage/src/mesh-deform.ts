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
  return {
    /** A draw begins: nothing is moved in it yet. */
    clear(): void {
      moved.length = 0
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

/** Whether a mesh has a point under a height of the window. */
function reachesBelow(vertices: Float32Array, toWindow: Affine, height: number): boolean {
  for (let i = 0; i + 1 < vertices.length; i += 2) {
    if (toWindow.b * vertices[i]! + toWindow.d * vertices[i + 1]! + toWindow.ty > height)
      return true
  }
  return false
}

/**
 * Returns a function that runs a draw with the meshes moved: by the layer of each mesh, and then by the bend of
 * the figure. A mesh that neither one moves is not touched. It keeps its buffer from frame to frame.
 */
export function createMeshBender(): (core: MeshCore, toWindow: Affine, deform: Deform | undefined, draw: () => void, layer?: MeshLayer, capture?: MeshCapture) => void {
  let saved = new Float32Array(0)
  return (core, toWindow, deform, draw, layer, capture) => {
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
    for (let drawable = 0; drawable < count; drawable += 1) {
      const own = layer?.(drawable)
      if (!own && !deform)
        continue
      const vertices = core.getDrawableVertices(drawable)
      // Nothing moves a mesh that lies above the move of the figure, and it is left as it is.
      if (!own && deform!.top !== undefined && !reachesBelow(vertices, toWindow, deform!.top))
        continue
      saved.set(vertices, at)
      touched.push([drawable, at])
      at += vertices.length
      for (let i = 0; i + 1 < vertices.length; i += 2) {
        let moved = apply(toWindow, vertices[i]!, vertices[i + 1]!)
        if (own)
          moved = own(moved, i / 2)
        if (deform)
          moved = deform(moved)
        vertices[i] = back.a * moved.x + back.c * moved.y + back.tx
        vertices[i + 1] = back.b * moved.x + back.d * moved.y + back.ty
      }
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
