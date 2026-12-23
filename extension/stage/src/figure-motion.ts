/**
 * The motion of the whole character, on top of the parameters of the model: a slide to the side, a tilt,
 * and a squash or stretch. The parameters of the model move her only a little, so this is what makes an
 * action readable at a small size.
 *
 * The transform turns and scales about the point that she rests on: the feet while she stands, the seat
 * while she sits, and the grip point while she is carried. It never lifts her from the ground. It does not
 * touch Pixi, so a test can run it. The scene puts the result on the container of the models.
 */

import type { Rect, Size } from './geometry'
import type { PoseGeometry } from './pose-anchors'

export type BodyKey = 'x' | 'tilt' | 'sx' | 'sy'

/**
 * The offsets of an action from her rest.
 *
 * - `x`: to the right, in points of the design window.
 * - `tilt`: in degrees. Above 0 the top goes to the right.
 * - `sx` and `sy`: added to a scale of 1, so -0.1 is a tenth narrower or lower.
 */
export type BodyValues = Partial<Record<BodyKey, number>>

export const BODY_KEYS: readonly BodyKey[] = Object.freeze(['x', 'tilt', 'sx', 'sy'])

/** The window that the numbers of the tracks are written for: her window at the size 0.6. */
export const DESIGN_SIZE = Object.freeze({ width: 216, height: 312 })
/** With reduced motion, the transform goes this much of the way. */
export const REDUCED_FIGURE_SCALE = 0.3
/** Below this, a value is no offset. */
export const BODY_EPSILON: Readonly<Record<BodyKey, number>> = Object.freeze({ x: 0.05, tilt: 0.02, sx: 0.001, sy: 0.001 })
/** Half of the distance between the outer edges of her shoes, as a share of the width of the drawn body. */
export const FOOT_HALF_WIDTH = 0.18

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
}

export const IDENTITY: Readonly<FigureTransform> = Object.freeze({ x: 0, y: 0, angle: 0, scaleX: 1, scaleY: 1 })

export function isStill(transform: Readonly<FigureTransform>): boolean {
  return transform.x === 0 && transform.y === 0 && transform.angle === 0 && transform.scaleX === 1 && transform.scaleY === 1
}

/** What she rests on. */
export type Support = 'feet' | 'seat' | 'grip'

/** The point that stays while she tilts and scales. Without the anchors of the poses it is the point under her feet. */
export function pivotOf(support: Support, body: Rect, poses: PoseGeometry | undefined): Point {
  const x = body.x + body.width / 2
  if (support === 'seat' && poses)
    return { x, y: poses.sit.seatY }
  if (support === 'grip' && poses)
    return { x: poses.grip.x, y: poses.grip.y }
  return { x, y: body.y + body.height }
}

/**
 * The transform of the offsets of a frame, for a window of this height.
 *
 * A tilt about the middle between the feet would push one shoe below the ground, so a standing body rolls
 * on the edge of that shoe: it goes up by as much.
 */
export function figureTransform(values: Readonly<BodyValues>, windowHeight: number, support: Support, bodyWidth: number): FigureTransform {
  const angle = (values.tilt ?? 0) * Math.PI / 180
  const scaleX = 1 + (values.sx ?? 0)
  return {
    x: (values.x ?? 0) * windowHeight / DESIGN_SIZE.height,
    y: support === 'feet' && angle !== 0 ? -Math.abs(Math.sin(angle)) * bodyWidth * scaleX * FOOT_HALF_WIDTH : 0,
    angle,
    scaleX,
    scaleY: 1 + (values.sy ?? 0),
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

/** The box around a rectangle after the transform. */
export function transformedBounds(transform: Readonly<FigureTransform>, pivot: Point, rect: Rect): Rect {
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x + rect.width, y: rect.y + rect.height },
  ].map(corner => transformPoint(transform, pivot, corner))
  const xs = corners.map(corner => corner.x)
  const ys = corners.map(corner => corner.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/**
 * Makes a transform smaller where the edges of the window would cut her. A body of the usual width needs
 * none of it: the tracks are written to fit. The bottom corners of the box are not checked for a tilt,
 * because no art is there. The soles are.
 *
 * @param body - The drawn body at rest. For the sit pose it reaches down to the soles.
 */
export function keepInWindow(transform: Readonly<FigureTransform>, pivot: Point, body: Rect, window: Size): FigureTransform {
  const result: FigureTransform = { ...transform }
  const above = pivot.y - body.y
  const below = body.y + body.height - pivot.y
  if (above > 0)
    result.scaleY = Math.min(result.scaleY, Math.max(1, (pivot.y + result.y) / above))
  if (below > 0.5)
    result.scaleY = Math.min(result.scaleY, Math.max(1, (window.height - pivot.y) / below))
  result.scaleX = Math.min(result.scaleX, Math.max(1, window.width / body.width))

  let bounds = transformedBounds({ ...result, x: 0 }, pivot, body)
  for (let step = 0; step < 12 && bounds.width > window.width && result.angle !== 0; step += 1) {
    result.angle *= 0.7
    bounds = transformedBounds({ ...result, x: 0 }, pivot, body)
  }
  // The higher corner of a tilted head rises a little more.
  if (bounds.y < 0 && above > 0) {
    result.scaleY = Math.max(1, result.scaleY + bounds.y / above)
    bounds = transformedBounds({ ...result, x: 0 }, pivot, body)
  }
  // The slide that keeps the left and the right inside. A body wider than the window goes to the middle.
  const lowest = -bounds.x
  const highest = window.width - (bounds.x + bounds.width)
  result.x = lowest <= highest ? Math.max(lowest, Math.min(highest, result.x)) : (lowest + highest) / 2
  return result
}
