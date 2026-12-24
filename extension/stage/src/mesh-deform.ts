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

/**
 * Returns a function that runs a draw with the meshes bent. It keeps its buffer from frame to frame.
 */
export function createMeshBender(): (core: MeshCore, toWindow: Affine, deform: Deform, draw: () => void) => void {
  let saved = new Float32Array(0)
  return (core, toWindow, deform, draw) => {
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

    let at = 0
    for (let drawable = 0; drawable < count; drawable += 1) {
      const vertices = core.getDrawableVertices(drawable)
      saved.set(vertices, at)
      at += vertices.length
      for (let i = 0; i + 1 < vertices.length; i += 2) {
        const moved = deform(apply(toWindow, vertices[i]!, vertices[i + 1]!))
        vertices[i] = back.a * moved.x + back.c * moved.y + back.tx
        vertices[i + 1] = back.b * moved.x + back.d * moved.y + back.ty
      }
    }
    try {
      draw()
    }
    finally {
      let from = 0
      for (let drawable = 0; drawable < count; drawable += 1) {
        const vertices = core.getDrawableVertices(drawable)
        vertices.set(saved.subarray(from, from + vertices.length))
        from += vertices.length
      }
    }
  }
}
