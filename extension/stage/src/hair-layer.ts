/**
 * The hair of the loaded models: which meshes it is, how far each model turns its head and its hair, and the move
 * of each mesh for a frame (see `hair-field.ts`).
 *
 * Nothing about a model is written here. A model is measured when it loads: its meshes are found by name, and its
 * head is turned once to its limit to see how far the head and the hair really go for a degree of the parameter.
 * The hair of a model may turn less than its head, and the side views hardly turn at all.
 *
 * It does not touch Pixi or the Cubism Core, so a test can run it with a plain object.
 */

import type { Deform, Point } from './figure-motion'
import { createHairDeform, hairKindOf, hairLines, hairRuleOf, turnOf } from './hair-field'
import type { Breeze, HairKind, Strands } from './hair-field'
import type { HairPins } from './hair-paint'
import type { HairSwing } from './hair-swing'
import { apply } from './mesh-deform'
import type { Affine, MeshLayer } from './mesh-deform'

/** The parameter that tilts the head in the plane of the screen. */
const TILT_PARAMETER = 'ParamAngleZ'
/** The most points of the head, and of one band of the hair, that a fit reads. */
const SAMPLES = 96
/** The hair behind is measured in this many bands from its top to its tips. */
const BANDS = 4
/** A model that turns its head less than this for the whole parameter turns its hair with it. */
const MEASURABLE_TURN = 2 * Math.PI / 180

/** What the measure needs of the core model of one direction. */
export interface HairCore {
  getDrawableCount: () => number
  getDrawableId: (drawable: number) => unknown
  getDrawableVertices: (drawable: number) => Float32Array
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  getParameterMaximumValue: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
  /** Works out the meshes for the parameters. */
  update: () => void
}

/** A vertex of a mesh. */
type Vertex = readonly [drawable: number, offset: number]

export interface HairModel {
  /** The kind of each drawable. */
  kinds: ReadonlyArray<HairKind | undefined>
  head: readonly Vertex[]
  headRest: readonly Point[]
  /** How far the head turns, in radians on the screen, for one unit of the tilt parameter. */
  perUnit: number
  /** For the hair behind: at a height of the model, the share of the turn of the head that the hair follows. */
  profile: ReadonlyArray<{ y: number, share: number }>
  /** The points of the hair that are painted clothes (see `hair-paint.ts`). */
  pins?: HairPins
}

/**
 * Whether the hair of a direction of the body hangs: only the front does. In the art of the side directions the
 * hair behind is cut out where the body covers it, and pieces of the clothes are painted into the same meshes.
 * The art of the back has no body under the hair at all. Hair that moved there would show the holes and carry
 * the pieces away, so it stays as the model has it.
 */
export function hairHangsAt(yawDeg: number): boolean {
  return yawDeg === 0
}

/** The points in model units, with `y` turned down as on the screen. */
function read(core: HairCore, vertices: readonly Vertex[]): Point[] {
  return vertices.map(([drawable, offset]) => {
    const points = core.getDrawableVertices(drawable)
    return { x: points[offset]!, y: -points[offset + 1]! }
  })
}

function sample(vertices: readonly Vertex[]): Vertex[] {
  const stride = Math.max(1, Math.ceil(vertices.length / SAMPLES))
  return vertices.filter((_, index) => index % stride === 0)
}

function verticesOf(core: HairCore, drawable: number): Vertex[] {
  const length = core.getDrawableVertices(drawable).length
  return Array.from({ length: length >> 1 }, (_, index) => [drawable, index * 2] as const)
}

/**
 * Finds the hair of a model and measures it. It is to be called before the first frame, while every parameter is
 * at its default. A model with no hair or no head by the rule of its pose gives `undefined`, and is left alone.
 */
export function measureHair(core: HairCore, pose: string): HairModel | undefined {
  const rule = hairRuleOf(pose)
  const ids = Array.from({ length: core.getDrawableCount() }, (_, drawable) => String(core.getDrawableId(drawable)))
  const kinds = ids.map(id => hairKindOf(rule, id))
  const headAt = rule.head.map(name => ids.findIndex(id => name.test(id))).find(index => index >= 0)
  if (headAt === undefined || !kinds.some(kind => kind !== undefined))
    return undefined

  core.update()
  const head = sample(verticesOf(core, headAt))
  const headRest = read(core, head)

  const back = kinds.flatMap((kind, drawable) => kind === 'back' ? verticesOf(core, drawable) : [])
  const backRest = read(core, back)
  const top = backRest.reduce((low, point) => Math.min(low, point.y), Number.POSITIVE_INFINITY)
  const bottom = backRest.reduce((high, point) => Math.max(high, point.y), Number.NEGATIVE_INFINITY)
  const bands = Array.from({ length: BANDS }, (_, band) => {
    const from = top + (bottom - top) * band / BANDS
    const to = top + (bottom - top) * (band + 1) / BANDS
    const points = sample(back.filter((_, index) => backRest[index]!.y >= from && backRest[index]!.y <= to))
    return { y: (from + to) / 2, points, rest: read(core, points) }
  }).filter(band => band.points.length > 2)

  let perUnit = 0
  let shares = bands.map(() => 1)
  const index = core.getParameterIndex(TILT_PARAMETER)
  if (index >= 0 && index < core.getParameterCount()) {
    const before = core.getParameterValueById(TILT_PARAMETER)
    const limit = core.getParameterMaximumValue(index)
    core.setParameterValueById(TILT_PARAMETER, limit)
    core.update()
    const turned = turnOf(headRest, read(core, head)).angle
    if (limit > before) {
      perUnit = turned / (limit - before)
      if (Math.abs(turned) >= MEASURABLE_TURN)
        shares = bands.map(band => Math.max(0, Math.min(1.25, turnOf(band.rest, read(core, band.points)).angle / turned)))
    }
    core.setParameterValueById(TILT_PARAMETER, before)
    core.update()
  }
  // The models have their `y` up, so the line of a band goes back to it.
  const profile = bands.map((band, at) => ({ y: -band.y, share: shares[at]! }))
  return { kinds, head, headRest, perUnit, profile }
}

/** The height of the lowest point of the head at rest, in model units. */
export function chinOf(model: HairModel): number {
  return -model.headRest.reduce((low, point) => Math.max(low, point.y), Number.NEGATIVE_INFINITY)
}

/** The value between the points of a line that goes down the hair, held at its ends. */
function along(line: ReadonlyArray<{ depth: number, share: number }>, depth: number): number {
  const next = line.findIndex(point => point.depth >= depth)
  if (next === 0)
    return line[0]!.share
  if (next < 0)
    return line.at(-1)?.share ?? 1
  const a = line[next - 1]!
  const b = line[next]!
  return a.share + (b.share - a.share) * (depth - a.depth) / (b.depth - a.depth)
}

export interface HairFrame {
  /** From the points of the model to the window, before the figure moves. */
  toWindow: Affine
  /** The head at rest in the window. */
  head: { top: number, eye: number, chin: number }
  /** The value that the tilt parameter had for the meshes of this frame. */
  tilt: number
  swing: Readonly<HairSwing>
  /** The turn that the figure and the bend add at a height of the window. */
  outer: (y: number) => number
  /** The pieces of the soft locks behind and in front, when she has them. */
  strands?: Readonly<Record<HairKind, Strands>>
  breeze?: Readonly<Record<HairKind, Breeze>>
  /** The dent of a hand in her hair, on the points where they are drawn. */
  press?: Deform
  /** A lock that would move no farther than this, in window points, is left as the model has it. */
  still?: number
}

export interface ShapedHair {
  /** The move of each mesh, or `undefined` when none moves. */
  layer: MeshLayer | undefined
  /** The middle of the head now and at rest, in the window. The swing follows it. */
  now: Point
  rest: Point
}

/** The move of the hair of a model for the meshes as they are now. */
export function shapeHair(core: HairCore, model: HairModel, frame: HairFrame): ShapedHair {
  const fit = turnOf(model.headRest, read(core, model.head))
  const inWindow = (point: Point): Point => apply(frame.toWindow, point.x, -point.y)
  const now = inWindow(fit.to)
  const rest = inWindow(fit.from)
  const lines = hairLines(frame.head)
  // What the hair behind does not follow of the tilt of the head.
  const tilt = model.perUnit * frame.tilt
  const profile = model.profile.map(({ y, share }) => ({ depth: apply(frame.toWindow, 0, y).y - lines.root, share }))
  const pose = { head: { now, rest, turn: fit.angle }, lines, swing: frame.swing, outer: frame.outer, still: frame.still }
  const moves: Record<HairKind, Deform | undefined> = {
    back: createHairDeform('back', { ...pose, strands: frame.strands?.back, breeze: frame.breeze?.back, own: depth => fit.angle - (1 - along(profile, depth)) * tilt }),
    front: createHairDeform('front', { ...pose, strands: frame.strands?.front, breeze: frame.breeze?.front, own: () => fit.angle }),
  }
  const { press } = frame
  const held = model.pins?.move(core)
  const layer: MeshLayer | undefined = moves.back || moves.front || held?.off.size || press
    ? (drawable) => {
        const kind = model.kinds[drawable]
        const swung = kind && moves[kind]
        // A hand presses the hair where it hangs now.
        const hang: Deform | undefined = kind && press ? (swung ? point => press(swung(point)) : press) : swung
        const pinned = held?.points.get(drawable)
        // A held point is held against the hang too, also when it is in its place.
        if (!pinned || (!hang && !held!.off.has(drawable)))
          return hang
        return (point, vertex) => {
          const to = pinned.get(vertex)
          if (to)
            return apply(frame.toWindow, to.x, to.y)
          return hang ? hang(point) : point
        }
      }
    : undefined
  return { layer, now, rest }
}
