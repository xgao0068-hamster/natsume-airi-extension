/**
 * Puts the drawn features on a model. They are drawn inside the model, right after the mouth of the art, so
 * the fringe, the brows, and a hand before her mouth lie over them. Each piece is a flat picture that goes
 * with a mesh of the art: the line of a shut eye, the nose, or the shut mouth. How that mesh moved from its
 * place at rest says how the picture moves, so it turns, tilts, narrows, and bends with her head.
 *
 * The meshes of the art that a drawn feature takes the place of are hidden while the model is drawn, and
 * put back after it, as `mesh-deform.ts` does. It does not touch Pixi, WebGL, or the page, so a test can run
 * it with plain objects.
 */

import type { AnchorName, ExtraPart, EyePart, FacePiece } from './drawn-face-art'
import type { DrawnFrame, EyeCover } from './drawn-face'
import type { Affine } from './mesh-deform'

import { EYE_PARTS, piecesOf } from './drawn-face-art'
import { BLINKING_EYES, EYE_COVER, eyeShows, mouthScale } from './drawn-face'
import { apply } from './mesh-deform'

/** The texture place of the renderer that the pictures use. The models use the first few. */
export const FACE_TEXTURE_SLOT = 64

type LashAnchor = 'lashR' | 'lashL'
const ANCHOR_IDS: Readonly<Record<Exclude<AnchorName, LashAnchor>, string>> = {
  eyeR: 'ArtMeshEyeCloseR',
  eyeL: 'ArtMeshEyeCloseL',
  irisR: 'ArtMeshIridesR5',
  irisL: 'ArtMeshIridesL5',
  nose: 'ArtMeshNose',
  mouth: 'ArtMeshMouthClose',
}
/** The upper lashes, and the way to their outer end: the left of the screen for her right eye. */
const LASH_IDS: Readonly<Record<LashAnchor, { id: string, outward: -1 | 1 }>> = {
  lashR: { id: 'ArtMeshEyelashR2', outward: -1 },
  lashL: { id: 'ArtMeshEyelashL2', outward: 1 },
}
/** The points of a lash within this of its outer end say how that end moves, in canvas pixels. */
const LASH_END_REACH = 45
const MOUTH_MESH = /^ArtMesh(?:Mouth|Tooth|Tongue)/
/** The meshes of one eye: the last letter before the number says which. */
const eyeMesh = (side: 'R' | 'L') => new RegExp(`^ArtMesh(?:Eyewhite|Irides|Eyelash|EyeClose)${side}\\d*$`)
const irisMesh = (side: 'R' | 'L') => new RegExp(`^ArtMeshIrides${side}\\d*$`)

export type EyeSide = 'eyeR' | 'eyeL'

const ON_THE_SKIN: ReadonlySet<ExtraPart> = new Set<ExtraPart>(['gloom', 'blush'])
const IN_FRONT: ReadonlySet<ExtraPart> = new Set<ExtraPart>(['bubble', 'pop'])

const sideOf = (anchor: AnchorName): EyeSide => (anchor.endsWith('R') ? 'eyeR' : 'eyeL')
const isLash = (anchor: AnchorName): boolean => anchor === 'lashR' || anchor === 'lashL'
/** The lids must be this far open for a lash to have its point: a shut eye has other lines. */
const WING_FROM = 0.6
const isEyePart = (part: string): part is EyePart => (EYE_PARTS as readonly string[]).includes(part)

/** The parameters that shape the mouth. Under a drawn mouth they rest, so the mesh that places it keeps its shape. */
const MOUTH_PARAMETERS = [
  'ParamMouthForm',
  'ParamMouthOpenY',
  'ParamO',
  'ParamMouthX',
  'ParamMouthPuckerWiden',
  'ParamMouthShrug',
  'ParamMouthPressLipOpen',
  'ParamMouthFunnel',
  'ParamMouthCornerL',
  'ParamMouthCornerR',
  'ParamJawOpen',
  'ParamCheekPuff',
] as const
const EYE_OPEN = ['ParamEyeLOpen', 'ParamEyeROpen'] as const

/** What the layer needs of the core model of one direction. */
export interface FaceCore {
  getDrawableCount: () => number
  getDrawableId: (drawable: number) => unknown
  getDrawableVertices: (drawable: number) => Float32Array
  getDrawableRenderOrders: () => Int32Array
  getModel: () => {
    drawables: { opacities: Float32Array }
    canvasinfo: { CanvasOriginX: number, CanvasOriginY: number, PixelsPerUnit: number }
  }
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  getParameterDefaultValue: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
}

export interface FaceAnchor {
  drawable: number
  /** The points that are followed, at rest. */
  rest: Float32Array
  /** Which points of the mesh those are, when not all of them. */
  points?: readonly number[]
  /** The place of the anchor at rest, in canvas pixels. */
  x: number
  y: number
}

export interface FaceMeshes {
  /**
   * For each anchor its mesh. Its place is the middle of the box of the mesh, or the outer end of a lash. A
   * model without the lashes has the rest.
   */
  anchors: Readonly<Record<Exclude<AnchorName, LashAnchor>, FaceAnchor> & Partial<Record<LashAnchor, FaceAnchor>>>
  mouth: readonly number[]
  eyes: Readonly<Record<EyeSide, Readonly<Record<EyeCover, readonly number[]>>>>
}

/** The box of points in model units, whose `y` grows upward. */
function boxOf(points: Float32Array): { x: number, y: number } {
  let [left, bottom, right, top] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY]
  for (let i = 0; i + 1 < points.length; i += 2) {
    left = Math.min(left, points[i]!)
    right = Math.max(right, points[i]!)
    bottom = Math.min(bottom, points[i + 1]!)
    top = Math.max(top, points[i + 1]!)
  }
  return { x: (left + right) / 2, y: (bottom + top) / 2 }
}

function pick(points: Float32Array, which: readonly number[]): Float32Array {
  return Float32Array.from(which.flatMap(point => [points[point * 2]!, points[point * 2 + 1]!]))
}

/** The outer end of a lash mesh, and the points near it. `reach` is in model units. */
function lashEnd(vertices: Float32Array, outward: -1 | 1, reach: number): { points: number[], x: number, y: number } {
  const all = Array.from({ length: vertices.length >> 1 }, (_, point) => point)
  const end = all.reduce((most, point) => (vertices[point * 2]! * outward > vertices[most * 2]! * outward ? point : most), 0)
  const [x, y] = [vertices[end * 2]!, vertices[end * 2 + 1]!]
  return { points: all.filter(point => Math.hypot(vertices[point * 2]! - x, vertices[point * 2 + 1]! - y) <= reach), x, y }
}

/**
 * Finds the meshes of the face by name. It is to be called while every parameter is at its default. A
 * direction that lacks one of them gets no drawn features: the sides and the back.
 */
export function measureFace(core: FaceCore): FaceMeshes | undefined {
  const ids = Array.from({ length: core.getDrawableCount() }, (_, drawable) => String(core.getDrawableId(drawable)))
  const { CanvasOriginX, CanvasOriginY, PixelsPerUnit } = core.getModel().canvasinfo
  const anchors = {} as Record<AnchorName, FaceAnchor>
  for (const [name, id] of Object.entries(ANCHOR_IDS) as Array<[Exclude<AnchorName, LashAnchor>, string]>) {
    const drawable = ids.indexOf(id)
    if (drawable < 0)
      return undefined
    const rest = core.getDrawableVertices(drawable).slice()
    const middle = boxOf(rest)
    anchors[name] = { drawable, rest, x: middle.x * PixelsPerUnit + CanvasOriginX, y: -middle.y * PixelsPerUnit + CanvasOriginY }
  }
  for (const [name, { id, outward }] of Object.entries(LASH_IDS) as Array<[LashAnchor, { id: string, outward: -1 | 1 }]>) {
    const drawable = ids.indexOf(id)
    if (drawable < 0)
      continue
    const vertices = core.getDrawableVertices(drawable)
    const { points, x, y } = lashEnd(vertices, outward, LASH_END_REACH / PixelsPerUnit)
    anchors[name] = { drawable, rest: pick(vertices, points), points, x: x * PixelsPerUnit + CanvasOriginX, y: -y * PixelsPerUnit + CanvasOriginY }
  }
  const named = (pattern: RegExp) => ids.flatMap((id, drawable) => (pattern.test(id) ? [drawable] : []))
  const eye = (side: 'R' | 'L') => ({ none: [], irises: named(irisMesh(side)), all: named(eyeMesh(side)) })
  return { anchors, mouth: named(MOUTH_MESH), eyes: { eyeR: eye('R'), eyeL: eye('L') } }
}

/** The affine map that takes the points `from` as near to the points `to` as one can, by least squares. */
export function fitAffine(from: Float32Array, to: Float32Array): Affine {
  const count = Math.min(from.length, to.length) >> 1
  let [fx, fy, tx, ty] = [0, 0, 0, 0]
  for (let i = 0; i < count; i += 1) {
    fx += from[i * 2]! / count
    fy += from[i * 2 + 1]! / count
    tx += to[i * 2]! / count
    ty += to[i * 2 + 1]! / count
  }
  let [xx, xy, yy, ux, uy, vx, vy] = [0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < count; i += 1) {
    const x = from[i * 2]! - fx
    const y = from[i * 2 + 1]! - fy
    const u = to[i * 2]! - tx
    const v = to[i * 2 + 1]! - ty
    xx += x * x
    xy += x * y
    yy += y * y
    ux += u * x
    uy += u * y
    vx += v * x
    vy += v * y
  }
  const det = xx * yy - xy * xy
  // Points on one line say nothing of the shape: the picture only moves with them.
  const flat = !(det > xx * yy * 1e-6)
  const a = flat ? 1 : (ux * yy - uy * xy) / det
  const c = flat ? 0 : (uy * xx - ux * xy) / det
  const b = flat ? 0 : (vx * yy - vy * xy) / det
  const d = flat ? 1 : (vy * xx - vx * xy) / det
  return { a, b, c, d, tx: tx - a * fx - c * fy, ty: ty - b * fx - d * fy }
}

/** One picture of a frame, with how large it is now. */
export interface FaceSprite {
  piece: FacePiece
  scaleX: number
  scaleY: number
  /** The clock of its picture. */
  ms: number
  /** How round the pupil of a cat eye is, from 0 to 1. */
  round?: number
}

/**
 * The pictures of a frame, the ones below first. `open` is how far her right and left eye are open, from 0
 * to 1.
 */
export function spritesOf(frame: DrawnFrame, open: { eyeR: number, eyeL: number }): FaceSprite[] {
  const sprites: FaceSprite[] = []
  const { mouth, eyes } = frame
  const addExtras = (parts: ReadonlySet<ExtraPart>): void => {
    for (const extra of frame.extras) {
      if (!parts.has(extra.part))
        continue
      for (const piece of piecesOf(extra.part))
        sprites.push({ piece, scaleX: extra.size, scaleY: extra.size, ms: extra.ms })
    }
  }
  // The colour on her face lies under her eyes, and the bubble over her mouth.
  addExtras(ON_THE_SKIN)
  if (eyes.part) {
    for (const piece of piecesOf(eyes.part)) {
      const lids = open[sideOf(piece.anchor)]
      // An eye that is shut, or all but shut, is the shut one of the art.
      if (!eyeShows(eyes.part, eyes.size, lids))
        continue
      if (eyes.part === 'slit') {
        // The pupil is never smaller than its place, or the painted one would show: the lids of the art shut
        // over it. The point of the lashes grows with the change, and a blink takes it.
        const size = isLash(piece.anchor) ? Math.min(1, eyes.size) : 1
        if (!isLash(piece.anchor) || lids >= WING_FROM)
          sprites.push({ piece, scaleX: size, scaleY: size, ms: frame.ms, round: frame.pupil ?? 0 })
        continue
      }
      const tall = BLINKING_EYES.has(eyes.part) ? lids : 1
      sprites.push({ piece, scaleX: 0.6 + 0.4 * eyes.size, scaleY: eyes.size * tall, ms: frame.ms })
    }
  }
  if (mouth.part) {
    const size = mouthScale(mouth.size)
    for (const piece of piecesOf(mouth.part))
      sprites.push({ piece, scaleX: size, scaleY: size, ms: frame.ms })
  }
  addExtras(IN_FRONT)
  return sprites
}

/** Where a picture lies in the sheet of pictures, as shares of it. `v` grows upward. */
export interface SheetRect {
  left: number
  right: number
  top: number
  bottom: number
}

export interface FaceSheet {
  texture: unknown
  /** The place of each sprite, in the order of the sprites. */
  rects: readonly SheetRect[]
}

export interface FaceQuads {
  positions: Float32Array
  uvs: Float32Array
  indices: Uint16Array
}

/** The empty pixels between two pictures of a sheet, so that neither bleeds into the other. */
const SHEET_GAP = 2

/** The pictures side by side in one sheet, with `scale` pixels of it for a pixel of the model canvas. */
export function packSprites(sprites: readonly FaceSprite[], scale: number) {
  let width = SHEET_GAP
  let height = 1
  const places = sprites.map(({ piece }) => {
    const place = { x: width, y: SHEET_GAP, width: Math.ceil(piece.half[0] * 2 * scale), height: Math.ceil(piece.half[1] * 2 * scale) }
    width += place.width + SHEET_GAP
    height = Math.max(height, place.height + SHEET_GAP * 2)
    return place
  })
  const rects = places.map((place, index): SheetRect => {
    const { half } = sprites[index]!.piece
    return {
      left: place.x / width,
      right: (place.x + half[0] * 2 * scale) / width,
      top: 1 - place.y / height,
      bottom: 1 - (place.y + half[1] * 2 * scale) / height,
    }
  })
  return { width, height, places, rects }
}

/** The corners of the pictures in model units, where the meshes of this moment put them. */
export function quadsOf(core: FaceCore, meshes: FaceMeshes, sprites: readonly FaceSprite[], rects: readonly SheetRect[]): FaceQuads {
  const { CanvasOriginX, CanvasOriginY, PixelsPerUnit } = core.getModel().canvasinfo
  const fits = new Map<AnchorName, Affine>()
  const positions = new Float32Array(sprites.length * 8)
  const uvs = new Float32Array(sprites.length * 8)
  const indices = new Uint16Array(sprites.length * 6)
  sprites.forEach(({ piece, scaleX, scaleY }, index) => {
    const anchor = meshes.anchors[piece.anchor]
    // A model without that mesh: the four corners stay as one point, and nothing is drawn.
    if (!anchor)
      return
    let fit = fits.get(piece.anchor)
    if (!fit) {
      const now = core.getDrawableVertices(anchor.drawable)
      fit = fitAffine(anchor.rest, anchor.points ? pick(now, anchor.points) : now)
      fits.set(piece.anchor, fit)
    }
    const rect = rects[index]!
    const corners = [[-1, -1, rect.left, rect.top], [1, -1, rect.right, rect.top], [1, 1, rect.right, rect.bottom], [-1, 1, rect.left, rect.bottom]] as const
    corners.forEach(([sx, sy, u, v], corner) => {
      const x = anchor.x + piece.pivot[0] + (piece.at[0] + sx * piece.half[0] - piece.pivot[0]) * scaleX
      const y = anchor.y + piece.pivot[1] + (piece.at[1] + sy * piece.half[1] - piece.pivot[1]) * scaleY
      const point = apply(fit, (x - CanvasOriginX) / PixelsPerUnit, -(y - CanvasOriginY) / PixelsPerUnit)
      positions.set([point.x, point.y], index * 8 + corner * 2)
      uvs.set([u, v], index * 8 + corner * 2)
    })
    indices.set([0, 1, 2, 0, 2, 3].map(at => index * 4 + at), index * 6)
  })
  return { positions, uvs, indices }
}

/**
 * What a drawn frame does to the parameters of a model, after its motions and its eyelids. It returns how
 * far her eyes were open, which the drawn eyes follow.
 */
export function writeFaceParameters(core: FaceCore, frame: DrawnFrame): { eyeR: number, eyeL: number } {
  const rest = (id: string): number | undefined => {
    const index = core.getParameterIndex(id)
    return index >= 0 && index < core.getParameterCount() ? core.getParameterDefaultValue(index) : undefined
  }
  const open = EYE_OPEN.map((id) => {
    const full = rest(id)
    return full ? Math.max(0, Math.min(1, core.getParameterValueById(id) / full)) : 1
  })
  // The eyes of the art shut before others take their place, and open again after them. Where drawn eyes
  // take the place of the whole eye and are not drawn, the eye of the art is shut.
  const { eyes, mouth } = frame
  const whole = eyes.part && EYE_COVER[eyes.part] === 'all' ? eyes.part : undefined
  EYE_OPEN.forEach((id, side) => {
    const share = whole ? (eyeShows(whole, eyes.size, open[side]!) ? 1 : 0) : Math.max(0, Math.min(1, eyes.size))
    if (share < 1 && rest(id) !== undefined)
      core.setParameterValueById(id, core.getParameterValueById(id) * share)
  })
  if (mouth.part) {
    for (const id of MOUTH_PARAMETERS) {
      const value = rest(id)
      if (value !== undefined)
        core.setParameterValueById(id, value)
    }
  }
  return { eyeL: open[0]!, eyeR: open[1]! }
}

/** What the layer needs of the renderer of a model. */
export interface FaceRenderer {
  drawMesh: (...args: any[]) => void
  /** Whether two meshes may go in one draw. The renderer of the installed library has it. */
  canShareBuffers?: (model: unknown, clips: unknown, first: number, next: number) => boolean
  bindTexture: (slot: number, texture: any) => void
  getClippingContextBufferForDraw: () => unknown
  setClippingContextBufferForDraw: (clip: any) => void
  isCulling: () => boolean
  setIsCulling: (culling: boolean) => void
}

/** The place in `drawMesh` of the number of the first mesh of a draw. */
const DRAWABLE_ARGUMENT = 9

/** The pictures that go at one place of the order of drawing. */
interface Batch {
  quads: FaceQuads
  drawn: boolean
}

interface Pending {
  sheet: FaceSheet
  /** Those that go after the mouth. */
  face?: Batch
  /** Those that lie on an iris, by the last mesh of that iris. */
  irises: Map<number, Batch>
}

/** The quads of some of the sprites: the corners are those of all, and the triangles of these only. */
function only(quads: FaceQuads, which: readonly number[]): FaceQuads {
  const indices = new Uint16Array(which.length * 6)
  which.forEach((sprite, index) => indices.set(quads.indices.subarray(sprite * 6, sprite * 6 + 6), index * 6))
  return { positions: quads.positions, uvs: quads.uvs, indices }
}

/**
 * Hooks the renderer of one model. It returns `undefined` for a renderer that does not say which mesh it
 * draws: then she keeps the face of the art, and nothing of it is hidden.
 */
export function createFaceLayer(core: FaceCore, renderer: FaceRenderer, meshes: FaceMeshes) {
  const share = renderer.canShareBuffers
  if (!share)
    return undefined
  const drawMesh = renderer.drawMesh
  let pending: Pending | undefined
  /** The place of the mouth in the order of drawing. */
  const mouthOrder = (): number => {
    const order = core.getDrawableRenderOrders()
    return meshes.mouth.reduce((most, drawable) => Math.max(most, order[drawable]!), order[meshes.anchors.mouth.drawable]!)
  }
  /** The mesh of an iris that is drawn last. */
  const irisTop = (side: EyeSide): number => {
    const order = core.getDrawableRenderOrders()
    return meshes.eyes[side].irises.reduce((top, drawable) => (order[drawable]! > order[top]! ? drawable : top))
  }
  /** Draws pictures with the mask that is given, in the plain colours of the mesh `drawable`. */
  const paint = (batch: Batch, sheet: FaceSheet, drawable: number, mask: unknown): void => {
    batch.drawn = true
    const clip = renderer.getClippingContextBufferForDraw()
    const culling = renderer.isCulling()
    renderer.setClippingContextBufferForDraw(mask)
    renderer.setIsCulling(false)
    const { positions, uvs, indices } = batch.quads
    renderer.bindTexture(FACE_TEXTURE_SLOT, sheet.texture)
    drawMesh.call(renderer, FACE_TEXTURE_SLOT, indices.length, positions.length / 2, indices, positions, uvs, 1, 0, false, drawable)
    renderer.setClippingContextBufferForDraw(clip)
    renderer.setIsCulling(culling)
  }

  renderer.canShareBuffers = (model, clips, first, next) => {
    // A draw of several meshes must not go across a place of the pictures.
    if (pending) {
      const order = core.getDrawableRenderOrders()
      const at = mouthOrder()
      if (pending.face && order[first]! <= at && order[next]! > at)
        return false
      // The last mesh of an iris is drawn alone, so that its draw names it.
      if (pending.irises.has(first) || pending.irises.has(next))
        return false
    }
    return share.call(renderer, model, clips, first, next)
  }
  renderer.drawMesh = (...args) => {
    const drawable = args[DRAWABLE_ARGUMENT] as number | undefined
    // The draws of the clipping masks name no mesh.
    if (!pending || drawable === undefined) {
      drawMesh.apply(renderer, args)
      return
    }
    const { face, sheet } = pending
    if (face && !face.drawn && core.getDrawableRenderOrders()[drawable]! > mouthOrder())
      // The mesh number is the one of the mesh that comes: its colours are the plain ones.
      paint(face, sheet, drawable, null)
    const iris = pending.irises.get(drawable)
    // Read before the draw of the iris, which lets go of its mask.
    const mask = iris ? renderer.getClippingContextBufferForDraw() : undefined
    drawMesh.apply(renderer, args)
    // Over the iris and in its mask, so the lids lie over the picture as they lie over the eye.
    if (iris && !iris.drawn)
      paint(iris, sheet, drawable, mask)
  }

  return {
    meshes,
    /**
     * Draws the model with the features of a frame: the meshes that they take the place of are hidden, the
     * mouth that goes shrinks toward its middle, and the pictures are drawn after the mouth or on the iris.
     * Everything of the model is as it was after it.
     */
    around(frame: DrawnFrame, sprites: readonly FaceSprite[], sheet: FaceSheet | undefined, draw: () => void): void {
      // The places come from the meshes before any of them is moved.
      const quads = sheet && sprites.length > 0 ? quadsOf(core, meshes, sprites, sheet.rects) : undefined
      const opacities = core.getModel().drawables.opacities
      const faded: Array<[number, number]> = []
      const moved: Array<[number, Float32Array]> = []
      const hidden = new Set<number>()
      for (const { piece } of sprites) {
        if (isEyePart(piece.part)) {
          for (const drawable of meshes.eyes[sideOf(piece.anchor)][EYE_COVER[piece.part]])
            hidden.add(drawable)
        }
      }
      if (frame.mouth.part) {
        for (const drawable of meshes.mouth)
          hidden.add(drawable)
      }
      else if (frame.mouth.size < 1) {
        const size = mouthScale(frame.mouth.size)
        const middle = boxOf(core.getDrawableVertices(meshes.anchors.mouth.drawable))
        for (const drawable of meshes.mouth) {
          const points = core.getDrawableVertices(drawable)
          moved.push([drawable, points.slice()])
          for (let i = 0; i + 1 < points.length; i += 2) {
            points[i] = middle.x + (points[i]! - middle.x) * size
            points[i + 1] = middle.y + (points[i + 1]! - middle.y) * size
          }
        }
      }
      for (const drawable of hidden) {
        faded.push([drawable, opacities[drawable]!])
        opacities[drawable] = 0
      }
      pending = undefined
      if (quads && sheet) {
        const onIris = (anchor: AnchorName): boolean => anchor === 'irisR' || anchor === 'irisL'
        const rest = sprites.flatMap(({ piece }, index) => (onIris(piece.anchor) ? [] : [index]))
        const irises = new Map(sprites.flatMap(({ piece }, index) => (
          onIris(piece.anchor) ? [[irisTop(sideOf(piece.anchor)), { quads: only(quads, [index]), drawn: false }] as const] : []
        )))
        pending = { sheet, irises, ...(rest.length > 0 ? { face: { quads: only(quads, rest), drawn: false } } : {}) }
      }
      try {
        draw()
      }
      finally {
        pending = undefined
        for (const [drawable, opacity] of faded)
          opacities[drawable] = opacity
        for (const [drawable, points] of moved)
          core.getDrawableVertices(drawable).set(points)
      }
    },
  }
}

export type FaceLayer = NonNullable<ReturnType<typeof createFaceLayer>>
