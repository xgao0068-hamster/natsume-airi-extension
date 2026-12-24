/**
 * How fast she moves on the screen, from the points of her meshes as they are drawn. A spring that is coming to
 * rest, or an idle look to a side, may go on for seconds while nothing moves by as much as a pixel in a frame,
 * and the rest rate draws that as well as the full one. Her eyes and her mouth are measured apart: a blink is
 * drawn at the rest rate as it is, and says nothing about her hair. It does not touch Pixi or Live2D, so a test
 * can run it.
 *
 * The pixels are those of the screen, not those of the canvas, which is drawn twice as fine.
 */

import type { Affine } from './mesh-deform'

/** A pixel of the screen in each frame of 60 a second. What moves faster wants the full rate. */
export const SEEN_PX_PER_SECOND = 60
/** To leave the full rate she has to be slower than this, so that the rate does not go to and fro. */
export const CALM_PX_PER_SECOND = 45
/** And for this long: a swing stands for a moment where it turns. */
export const CALM_MS = 300

/** Every this many points of a mesh is followed. */
const EVERY = 4

/** The eyes, the brows, and the mouth, or all else of her. */
export type MotionPart = 'body' | 'face'
const FACE_MESH = /^ArtMesh(?:Irides|Eye|Mouth|Tooth|Tongue)/

export function motionPartOf(drawableId: string): MotionPart {
  return FACE_MESH.test(drawableId) ? 'face' : 'body'
}

/** The farthest that a followed point went since the frame before, and the mesh that it is of. */
export interface Farthest {
  far: number
  drawable: number | undefined
}

interface Seen {
  /** The places of the followed points, as x and y pairs. */
  places: Float32Array
  /** The last frame that they were seen in. */
  frame: number
}

export function createMotionMeter() {
  const models = new WeakMap<object, Array<Seen | undefined>>()
  let frame = 0
  const farthest: Record<MotionPart, Farthest> = { body: { far: 0, drawable: undefined }, face: { far: 0, drawable: undefined } }

  return {
    /** A frame begins. */
    begin(): void {
      frame += 1
      for (const part of [farthest.body, farthest.face]) {
        part.far = 0
        part.drawable = undefined
      }
    },
    /**
     * The points of one mesh of a model, as they are drawn now. A mesh that was not seen in the frame before
     * has no speed yet.
     */
    add(model: object, drawable: number, vertices: Float32Array, toWindow: Affine, part: MotionPart = 'body'): void {
      let meshes = models.get(model)
      if (!meshes)
        models.set(model, meshes = [])
      const length = Math.ceil(vertices.length / (2 * EVERY)) * 2
      let seen = meshes[drawable]
      if (!seen || seen.places.length !== length)
        seen = meshes[drawable] = { places: new Float32Array(length), frame: -1 }
      const known = seen.frame === frame - 1
      const { places } = seen
      const { a, b, c, d, tx, ty } = toWindow
      const most = farthest[part]
      for (let from = 0, to = 0; to < length; from += 2 * EVERY, to += 2) {
        const x = a * vertices[from]! + c * vertices[from + 1]! + tx
        const y = b * vertices[from]! + d * vertices[from + 1]! + ty
        if (known) {
          const far = Math.max(Math.abs(x - places[to]!), Math.abs(y - places[to + 1]!))
          if (far > most.far) {
            most.far = far
            most.drawable = drawable
          }
        }
        places[to] = x
        places[to + 1] = y
      }
      seen.frame = frame
    },
    /** Of this frame, in window points. */
    farthest(part: MotionPart = 'body'): Readonly<Farthest> {
      return farthest[part]
    },
  }
}

export type MotionMeter = ReturnType<typeof createMotionMeter>

/** Whether she is slow enough for the rest rate. It takes a while of being slow to say yes, and none to say no. */
export function createSlowGate() {
  let slow = false
  let calmSince: number | undefined

  return {
    step(pxPerSecond: number, nowMs: number): boolean {
      // Written so that a speed that is not a number counts as fast.
      if (!(pxPerSecond <= (slow ? SEEN_PX_PER_SECOND : CALM_PX_PER_SECOND))) {
        slow = false
        calmSince = undefined
      }
      else if (!slow) {
        calmSince ??= nowMs
        slow = nowMs - calmSince >= CALM_MS
      }
      return slow
    },
  }
}

export type SlowGate = ReturnType<typeof createSlowGate>
