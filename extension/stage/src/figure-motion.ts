/**
 * The motion of the whole character, on top of the parameters of the model: a bend, a slide to the side, a
 * small tilt, and a small squash or stretch.
 *
 * The bend is the main one. The point that she rests on does not move, and the higher a part is over it, the
 * more it goes to the side, as at a waist (see `createDeform`). The scene moves the points of the meshes by it.
 *
 * The tilt and the scale turn about the point that she rests on: the feet while she stands, the seat while she
 * sits, the grip point while she is carried, and her middle while she flies. On the ground it never lifts her.
 * It does not touch Pixi, so a test can run it. The scene puts the result on the container of the models.
 * - `lift`: how far her feet leave the ground, as a share of her drawn height, from 0. The window never
 *   lets it cut her head.
 * - `sink`: how far she goes down behind the bottom edge of the window, as a share of her drawn height,
 *   from 0. The window cuts her there.
 *
 * `lift` and `sink` move a standing body only.
 */

import type { Rect, Size } from './geometry'
import type { PoseGeometry } from './pose-anchors'

export type BodyKey = 'x' | 'sway' | 'tilt' | 'sx' | 'sy' | 'bend' | 'bow' | 'lift' | 'sink'

/**
 * The offsets of an action from her rest.
 *
 * - `x`: to the right, in points of the design window.
 * - `sway`: her middle and what is over it to the right, in the same points, over soles that stay.
 * - `tilt`: in degrees. Above 0 the top goes to the right.
 * - `sx` and `sy`: added to a scale of 1, so -0.1 is a tenth narrower or lower.
 * - `bend`: the angle of the upper body in degrees. Above 0 the far end goes to the right.
 * - `bow`: the share by which the body above the waist is folded toward the viewer, from 0.
 */
export type BodyValues = Partial<Record<BodyKey, number>>

export const BODY_KEYS: readonly BodyKey[] = Object.freeze(['x', 'sway', 'tilt', 'sx', 'sy', 'bend', 'bow', 'lift', 'sink'])

/** The frame that the numbers of the tracks are written for: that of her window at the size 0.6 (see `stage-frame.ts`). */
export const DESIGN_SIZE = Object.freeze({ width: 216, height: 312 })
/** With reduced motion, the transform goes this much of the way. */
export const REDUCED_FIGURE_SCALE = 0.3
/** Below this, a value is no offset. */
export const BODY_EPSILON: Readonly<Record<BodyKey, number>> = Object.freeze({ x: 0.05, sway: 0.05, tilt: 0.02, sx: 0.001, sy: 0.001, bend: 0.05, bow: 0.001, lift: 0.001, sink: 0.001 })
/** Half of the distance between the outer edges of her shoes, as a share of the width of the drawn body. */
export const FOOT_HALF_WIDTH = 0.18
/** No squash and no stretch changes a side by more than this share. */
export const MAX_SQUASH = 0.22
/** How much of a squash goes to the other side, so that she seems to keep her volume. */
export const VOLUME_SHARE = 0.65
/** The bend begins at this share of the length from the resting point, and is complete at the second one. */
export const BEND_FROM = 0.12
export const BEND_TO = 0.62
/** The waist, as a share of the height over the resting point. A bow folds what is above it. */
export const WAIST = 0.45
/** The usual share of the window height that her body takes. `placement.ts` fits her so. */
const USUAL_HEIGHT_FILL = 0.82

/**
 * The one place that holds the limits of a squash: no side changes by more than `limit`, and a side that no
 * track moved goes against the other one.
 */
export function limitSquash(values: BodyValues, limit = MAX_SQUASH): BodyValues {
  const max = Math.min(limit, MAX_SQUASH)
  const hold = (value: number): number => Math.max(-max, Math.min(max, value))
  const { sx, sy } = values
  if (sx === undefined && sy === undefined)
    return values
  const across = hold(sx ?? -VOLUME_SHARE * hold(sy!))
  const along = hold(sy ?? -VOLUME_SHARE * hold(sx!))
  return { ...values, sx: across, sy: along }
}

export interface Point {
  x: number
  y: number
}

export interface FigureTransform {
  /** The slide, in window points. */
  x: number
  y: number
  /** The tilt, in radians. Above 0 is clockwise on the screen. */
  angle: number
  scaleX: number
  scaleY: number
  /** The bend, in radians. */
  bend: number
  /** The share of the fold above the waist. */
  bow: number
  /** Her middle to the side, in points of the window. */
  sway?: number
}

export const IDENTITY: Readonly<FigureTransform> = Object.freeze({ x: 0, y: 0, angle: 0, scaleX: 1, scaleY: 1, bend: 0, bow: 0 })

export function isStill(transform: Readonly<FigureTransform>): boolean {
  return transform.x === 0 && transform.y === 0 && transform.angle === 0 && transform.scaleX === 1 && transform.scaleY === 1
    && transform.bend === 0 && transform.bow === 0 && !transform.sway
}

/** What she rests on. `air` is nothing: she turns about her middle. */
export type Support = 'feet' | 'seat' | 'grip' | 'air'

/** The point that stays while she tilts and scales. Without the anchors of the poses it is the point under her feet. */
export function pivotOf(support: Support, body: Rect, poses: PoseGeometry | undefined): Point {
  const x = body.x + body.width / 2
  if (support === 'seat' && poses)
    return { x, y: poses.sit.seatY }
  if (support === 'grip' && poses)
    return { x: poses.grip.x, y: poses.grip.y }
  if (support === 'air')
    return { x, y: body.y + body.height / 2 }
  return { x, y: body.y + body.height }
}

/** Where a bend starts and which way it goes. */
export interface DeformSpec {
  /** The point that stays. */
  x: number
  y: number
  /** The distance from it to the far end of her. */
  length: number
  /** The far end is below the point: she hangs from it. */
  down: boolean
}

/** A standing and a flying body bend from the feet, a sitting one from the seat, and a carried one hangs from the grip. */
export function deformSpecOf(support: Support, body: Rect, poses: PoseGeometry | undefined): DeformSpec {
  const x = body.x + body.width / 2
  if (support === 'seat' && poses)
    return { x, y: poses.sit.seatY, length: poses.sit.seatY - body.y, down: false }
  if (support === 'grip' && poses)
    return { x: poses.grip.x, y: poses.grip.y, length: body.y + body.height - poses.grip.y, down: true }
  return { x, y: body.y + body.height, length: body.height, down: false }
}

/**
 * Moves a point of the resting figure. A move with a `top` moves no point above that height of the window, so a
 * mesh that is all above it needs no work.
 */
export type Deform = ((point: Point) => Point) & { top?: number }

/** The steps of the middle line of a bend, and how far past the far end it is worked out. */
const BEND_STEPS = 40
const BEND_REACH = 1.25

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

/**
 * The bend and the bow as a move of each point, or `undefined` when there is none.
 *
 * The middle line of her turns by an angle that grows from nothing near the resting point to the full angle
 * at the chest, and keeps its length. Each level of her turns with the line. So the shoes do not move at all,
 * the waist curves, and the head goes over without a change of its shape.
 *
 * `sway` moves her to the side by this many points of the window: nothing where the bend begins, and all of
 * it from the waist up.
 */
export function createDeform(spec: DeformSpec, bend: number, bow = 0, sway = 0): Deform | undefined {
  if ((bend === 0 && bow === 0 && sway === 0) || !(spec.length > 0))
    return undefined
  const step = spec.length * BEND_REACH / BEND_STEPS
  const angleAt = (s: number): number => bend * smooth((s / spec.length - BEND_FROM) / (BEND_TO - BEND_FROM))
  const across = new Float64Array(BEND_STEPS + 1)
  const along = new Float64Array(BEND_STEPS + 1)
  for (let index = 1; index <= BEND_STEPS; index += 1) {
    const angle = angleAt((index - 0.5) * step)
    across[index] = across[index - 1]! + Math.sin(angle) * step
    along[index] = along[index - 1]! + Math.cos(angle) * step
  }
  const sign = spec.down ? 1 : -1
  const waist = spec.length * WAIST

  // Below this the line has not begun to turn, and a bow does not reach: a point stays, and no new one is made.
  const fixed = spec.length * BEND_FROM

  return (point) => {
    let s = (point.y - spec.y) * sign
    if (s <= fixed)
      return point
    let d = point.x - spec.x
    // The bow is for a body that stands or sits. What is above the waist gets shorter and a little wider.
    if (bow !== 0 && !spec.down) {
      d *= 1 + bow * 0.5 * smooth((s / spec.length - (WAIST - 0.15)) / 0.3)
      if (s > waist)
        s -= (s - waist) * bow
    }
    const index = Math.min(BEND_STEPS - 1, Math.floor(s / step))
    // Past the end of the line it goes straight on.
    const rest = s - index * step
    const angle = angleAt(s)
    const inside = rest <= step
    const x = across[index]! + (inside ? (across[index + 1]! - across[index]!) * (rest / step) : Math.sin(bend) * rest)
    const h = along[index]! + (inside ? (along[index + 1]! - along[index]!) * (rest / step) : Math.cos(bend) * rest)
    const aside = sway === 0 ? 0 : sway * smooth((s - fixed) / (waist - fixed))
    return {
      x: spec.x + x + aside + d * Math.cos(angle),
      y: spec.y + sign * h - sign * d * Math.sin(angle),
    }
  }
}

/**
 * The transform of the offsets of a frame, for a window of this height.
 *
 * A tilt about the middle between the feet would push one shoe below the ground, so a standing body rolls
 * on the edge of that shoe: it goes up by as much.
 */
export function figureTransform(
  values: Readonly<BodyValues>,
  windowHeight: number,
  support: Support,
  bodyWidth: number,
  bodyHeight = windowHeight * USUAL_HEIGHT_FILL,
): FigureTransform {
  const angle = (values.tilt ?? 0) * Math.PI / 180
  const scaleX = 1 + (values.sx ?? 0)
  const roll = support === 'feet' && angle !== 0 ? -Math.abs(Math.sin(angle)) * bodyWidth * scaleX * FOOT_HALF_WIDTH : 0
  // A spring swings past its rest: a landing does not go through the ground, and coming up does not hop.
  const rise = support === 'feet' ? (Math.max(0, values.lift ?? 0) - Math.max(0, values.sink ?? 0)) * bodyHeight : 0
  return {
    x: (values.x ?? 0) * windowHeight / DESIGN_SIZE.height,
    y: roll - rise,
    angle,
    scaleX,
    scaleY: 1 + (values.sy ?? 0),
    bend: (values.bend ?? 0) * Math.PI / 180,
    bow: Math.max(0, values.bow ?? 0),
    ...(values.sway ? { sway: values.sway * windowHeight / DESIGN_SIZE.height } : {}),
  }
}

/** Where a point of the window goes. */
export function transformPoint(transform: Readonly<FigureTransform>, pivot: Point, point: Point): Point {
  const dx = (point.x - pivot.x) * transform.scaleX
  const dy = (point.y - pivot.y) * transform.scaleY
  const cos = Math.cos(transform.angle)
  const sin = Math.sin(transform.angle)
  return {
    x: pivot.x + transform.x + dx * cos - dy * sin,
    y: pivot.y + transform.y + dx * sin + dy * cos,
  }
}

/**
 * A transform that is turned on by `angle` about `center`, as she is with the swing that she sits on. It is
 * still a transform about `pivot`.
 */
export function turnAbout(transform: Readonly<FigureTransform>, pivot: Point, center: Point, angle: number): FigureTransform {
  const dx = pivot.x + transform.x - center.x
  const dy = pivot.y + transform.y - center.y
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return {
    ...transform,
    x: center.x + dx * cos - dy * sin - pivot.x,
    y: center.y + dx * sin + dy * cos - pivot.y,
    angle: transform.angle + angle,
  }
}

/** The points of the sides of a rectangle that a bend can carry farthest. */
function outline(rect: Rect): Point[] {
  const points: Point[] = []
  for (let level = 0; level <= 8; level += 1) {
    const y = rect.y + rect.height * level / 8
    points.push({ x: rect.x, y }, { x: rect.x + rect.width, y })
  }
  return points
}

/** The box around a rectangle after the bend and the transform. */
export function transformedBounds(transform: Readonly<FigureTransform>, pivot: Point, rect: Rect, deform?: Deform): Rect {
  const points = outline(rect).map(point => transformPoint(transform, pivot, deform ? deform(point) : point))
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export interface KeepOptions {
  /** How she bends. It must be given when the transform bends or bows. */
  spec?: DeformSpec
  /** She flies: the window may hold her above her feet, so she is moved up or down to stay in it. */
  free?: boolean
  /** She is held: the pivot stays under the pointer, so a tilt that does not fit gets smaller, and she does not slide. */
  pinned?: boolean
}

/**
 * Makes a transform smaller where the edges of the window would cut her. A body of the usual width needs
 * none of it: the tracks are written to fit. The bottom corners of the box are not checked for a tilt,
 * because no art is there. The soles are.
 *
 * @param body - The drawn body at rest. For the sit pose it reaches down to the soles.
 */
export function keepInWindow(transform: Readonly<FigureTransform>, pivot: Point, body: Rect, window: Size, options: KeepOptions = {}): FigureTransform {
  const result: FigureTransform = { ...transform }
  const { spec, free = false, pinned = false } = options
  const above = pivot.y - body.y
  const below = body.y + body.height - pivot.y
  if (!free && above > 0)
    result.scaleY = Math.min(result.scaleY, Math.max(1, (pivot.y + result.y) / above))
  if (!free && below > 0.5)
    result.scaleY = Math.min(result.scaleY, Math.max(1, (window.height - pivot.y) / below))
  result.scaleX = Math.min(result.scaleX, Math.max(1, window.width / body.width))

  const measure = (x: number): Rect => transformedBounds({ ...result, x }, pivot, body, spec && createDeform(spec, result.bend, result.bow, result.sway))
  let bounds = measure(result.x)
  // A bend gives way before she slides, so that the feet stay where they are.
  for (let step = 0; step < 12 && result.bend !== 0 && (bounds.x < 0 || bounds.x + bounds.width > window.width); step += 1) {
    result.bend *= 0.8
    bounds = measure(result.x)
  }
  if (pinned && result.angle !== 0) {
    const fits = (box: Rect): boolean => box.x >= 0 && box.x + box.width <= window.width
    bounds = measure(result.x)
    if (!fits(bounds)) {
      // The largest tilt that fits, so that a swing stops at the edge of the window and not in steps.
      const full = result.angle
      let low = 0
      let high = 1
      for (let step = 0; step < 10; step += 1) {
        const middle = (low + high) / 2
        result.angle = full * middle
        if (fits(measure(result.x)))
          low = middle
        else
          high = middle
      }
      result.angle = full * low
    }
  }
  bounds = measure(0)
  for (let step = 0; step < 12 && bounds.width > window.width && result.angle !== 0; step += 1) {
    result.angle *= 0.7
    bounds = measure(0)
  }
  // In the air she can be moved up and down too, so only a body taller than the window is left. It gets a
  // little lower: that changes smoothly from frame to frame, where a smaller tilt would jump.
  for (let step = 0; step < 4 && free && bounds.height > window.height; step += 1) {
    result.scaleY *= (window.height - 0.5) / bounds.height
    bounds = measure(0)
  }
  // A hop goes only as high as the room over her head.
  if (!free && bounds.y < 0 && result.y < 0) {
    result.y = Math.min(0, result.y - bounds.y)
    bounds = measure(0)
  }
  // The higher corner of a tilted head rises a little more.
  if (!free && bounds.y < 0 && above > 0) {
    result.scaleY = Math.max(1, result.scaleY + bounds.y / above)
    bounds = measure(0)
  }
  // The slide that keeps the left and the right inside. A body wider than the window goes to the middle.
  const lowest = -bounds.x
  const highest = window.width - (bounds.x + bounds.width)
  result.x = lowest <= highest ? Math.max(lowest, Math.min(highest, result.x)) : (lowest + highest) / 2
  if (free) {
    const up = -bounds.y
    const down = window.height - (bounds.y + bounds.height)
    result.y += up <= down ? Math.max(up, Math.min(down, 0)) : (up + down) / 2
  }
  return result
}
