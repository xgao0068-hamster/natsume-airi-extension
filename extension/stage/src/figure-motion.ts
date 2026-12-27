/**
 * The motion of the whole character, on top of the parameters of the model: a turn at the belt, a move of the
 * upper body down or aside, a slide, and a small tilt.
 *
 * Her bones do not give (PRO-1345). Nothing here scales her, so her head, her torso, her arms, her legs, and
 * her shoes keep their lengths and widths in every frame. What is over the belt moves as one rigid piece, the
 * skirt follows the hips, and the legs turn about the ankles (see `createDeform`). Only the
 * clothes and the hair are soft. The scene moves the points of the meshes so.
 *
 * The slide and the tilt turn about the point that she rests on: the feet while she stands, the seat while she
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

export type BodyKey = 'x' | 'shift' | 'sway' | 'tilt' | 'bend' | 'dip' | 'lift' | 'sink'

/**
 * The offsets of an action from her rest.
 *
 * - `x`: to the right, in points of the design window.
 * - `shift`: weight transfer in degrees at the ankles or the seat.
 * - `sway`: what is over her belt to the right, in the same points, over legs that stay.
 * - `tilt`: in degrees. Above 0 the top goes to the right.
 * - `bend`: the turn of the upper body at the belt, in degrees. Above 0 the far end goes to the right.
 * - `dip`: how far the upper body goes down, as a share of her drawn height. Her knees give behind the
 *   skirt, or she leans toward the viewer. Under 0 she draws herself up a little.
 */
export type BodyValues = Partial<Record<BodyKey, number>>

export const BODY_KEYS: readonly BodyKey[] = Object.freeze(['x', 'shift', 'sway', 'tilt', 'bend', 'dip', 'lift', 'sink'])

/** The frame that the numbers of the tracks are written for: that of her window at the size 0.6 (see `stage-frame.ts`). */
export const DESIGN_SIZE = Object.freeze({ width: 216, height: 312 })
/** With reduced motion, the transform goes this much of the way. */
export const REDUCED_FIGURE_SCALE = 0.3
/** Below this, a value is no offset. */
export const BODY_EPSILON: Readonly<Record<BodyKey, number>> = Object.freeze({ x: 0.05, shift: 0.01, sway: 0.05, tilt: 0.02, bend: 0.05, dip: 0.001, lift: 0.001, sink: 0.001 })
/** Half of the distance between the outer edges of her shoes, as a share of the width of the drawn body. */
export const FOOT_HALF_WIDTH = 0.18
/** The turn at the belt stays within this many degrees. A body with bones does not fold farther from the side. */
export const MAX_BEND = 7
/** The upper body goes down by no more than this share of her drawn height, so that the skirt can take it up. */
export const MAX_DIP = 0.09
/** The upper body draws up by no more than this share, as with a deep breath. */
export const MAX_RISE = 0.02
/** Her belt, as a share of her drawn height over her soles. Over it she moves as one rigid piece. */
export const BELT = 0.47
/** A turn comes in over this share under the belt, in the top of the skirt. */
export const BELT_BAND = 0.14
/** The hem of the skirt, as a share of her drawn height. A lateral move fades between the belt and the hem. */
export const HEM = 0.12
/** The belt on the seat, as a share of the way from the seat line to the top of her head. */
export const SEAT_BELT = 0.31
/** The belt while she is carried, as a share of the way from the grip down to her soles. Under it she swings. */
export const GRIP_BELT = 0.17
/** The usual share of the window height that her body takes. `placement.ts` fits her so. */
const USUAL_HEIGHT_FILL = 0.82

/** The one place that holds the limits of the upper body. */
export function limitBody(values: BodyValues): BodyValues {
  const held = { ...values }
  if (held.bend !== undefined)
    held.bend = Math.max(-MAX_BEND, Math.min(MAX_BEND, held.bend))
  if (held.dip !== undefined)
    held.dip = Math.max(-MAX_RISE, Math.min(MAX_DIP, held.dip))
  return held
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
  /** The turn at the belt, in radians. */
  bend: number
  /** How far the upper body goes down, in points of the window. Under 0 it draws up. */
  dip: number
  /** What is over the belt to the side, in points of the window. */
  sway?: number
  /** Ankle rotation in radians. */
  shift?: number
}

export const IDENTITY: Readonly<FigureTransform> = Object.freeze({ x: 0, y: 0, angle: 0, bend: 0, dip: 0 })

export function isStill(transform: Readonly<FigureTransform>): boolean {
  return transform.x === 0 && transform.y === 0 && transform.angle === 0 && transform.bend === 0 && transform.dip === 0 && !transform.sway && !transform.shift
}

/** What she rests on. `air` is nothing: she turns about her middle. */
export type Support = 'feet' | 'seat' | 'grip' | 'air'

/** The point that stays while she tilts. Without the anchors of the poses it is the point under her feet. */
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

/** Where a turn and a move of the upper body start, and which way they go. */
export interface DeformSpec {
  /** The point that stays. */
  x: number
  y: number
  /** The distance from it to the far end of her. */
  length: number
  /** The far end is below the point: she hangs from it. */
  down: boolean
  /** Where a turn comes in, from none of it to all of it, as shares of `length` from the point. */
  turn: readonly [number, number]
  /** Where a move of the upper body down or aside comes in, in the same way. */
  drop: readonly [number, number]
}

/** A standing and a flying body are measured from the feet, a sitting one from the seat, and a carried one from the grip. */
export function deformSpecOf(support: Support, body: Rect, poses: PoseGeometry | undefined): DeformSpec {
  const x = body.x + body.width / 2
  if (support === 'seat' && poses)
    return { x, y: poses.sit.seatY, length: poses.sit.seatY - body.y, down: false, turn: [SEAT_BELT - BELT_BAND, SEAT_BELT], drop: [0, SEAT_BELT] }
  const band = [GRIP_BELT, GRIP_BELT + BELT_BAND] as const
  if (support === 'grip' && poses)
    return { x: poses.grip.x, y: poses.grip.y, length: body.y + body.height - poses.grip.y, down: true, turn: band, drop: band }
  return { x, y: body.y + body.height, length: body.height, down: false, turn: [BELT - BELT_BAND, BELT], drop: [HEM, BELT] }
}

/**
 * Moves a point of the resting figure. A move with a `top` moves no point above that height of the window, so a
 * mesh that is all above it needs no work. The renderer passes the vertex index for mixed-material meshes.
 */
export type Deform = ((point: Point, vertex?: number) => Point) & {
  top?: number
  /** The move of an arm and of what a hand holds: all of it goes with the upper body, also what hangs below the belt. */
  arm?: Deform
  /** The move of a leg and a shoe. Without it they do not move at all. A carried body swings them. */
  leg?: Deform
  shoe?: Deform
  /** The move of one mesh of a model, for a move that is not the same for all of them. */
  forMesh?: (drawable: number) => Deform | undefined
}

/** The parts of her that do not go by their height: see `partDeform`. */
export type BodyPart = 'torso' | 'arm' | 'leg' | 'shoe'

/**
 * Which part a mesh of a model is, by its id. In the standing art a layer mesh is a heel of the side
 * directions, and in the other poses it is a hand or what the hand holds.
 */
export function partOfMesh(id: string, pose: string, front = true): BodyPart | undefined {
  // Only the front standing model has a separate belt. In the other views
  // Topwear includes the apron and Bottomwear can be the hem itself. Use
  // the common field (rigid above the belt) even on these mixed meshes.
  if (/^ArtMesh(?:Topwear|Bottomwear$)/.test(id))
    return pose === 'standing' && !front ? undefined : 'torso'
  if (/^ArtMeshFootwear/.test(id))
    return 'shoe'
  if (/^ArtMesh(?:Legwear|_leg)/.test(id))
    return 'leg'
  // The three models of a throw name their arms by the side alone.
  if (/^ArtMesh(?:Handwear|_left_|_right_)/.test(id))
    return 'arm'
  // Jointed sleeves, the resting palms and both sides of each articulated hand.
  if (/^ArtMesh(?:(?:Upper|Forearm|Cuff)[LR]|[LR](?:RestPalm|(?:Front|Back)(?:Palm|(?:Thumb|Index|Middle|Ring|Pinky)(?:Base|Tip))))$/.test(id))
    return 'arm'
  if (/^ArtMeshLayer/.test(id))
    return pose === 'standing' ? 'shoe' : 'arm'
  return undefined
}

/**
 * The move of a part. Only legs turn about the ankles. Shoes stay planted. An arm goes
 * with the upper body as one piece. All else goes by its height.
 */
export function partDeform(deform: Deform, part: BodyPart | undefined): Deform | undefined {
  if (part === 'shoe')
    return deform.shoe
  if (part === 'leg')
    return deform.leg
  return part === 'arm' || part === 'torso' ? deform.arm ?? deform : deform
}

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

/** How much of a move that comes in over `band` reaches a point that is this far along her, both as shares. */
export function bandWeight(band: readonly [number, number], along: number): number {
  return smooth((along - band[0]) / (band[1] - band[0]))
}

/**
 * The turn at the belt and the move of the upper body as a move of each point, or `undefined` when there is
 * none.
 *
 * What is over the belt turns about the middle of the belt and moves as one piece, so it keeps its shape.
 * Under the belt the turn fades over a narrow band and sway fades over the skirt. A standing dip
 * carries the hem with the belt, leaving the legs and shoes to their own transforms.
 * A carried body hangs from the grip and swings under the belt.
 *
 * `dip` and `sway` are in points of the window.
 */
export function createDeform(spec: DeformSpec, bend: number, dip = 0, sway = 0, shift = 0): Deform | undefined {
  const moveDown = spec.down ? 0 : dip
  if ((bend === 0 && moveDown === 0 && sway === 0 && shift === 0) || !(spec.length > 0))
    return undefined
  // The ankle is 6% of the front model's height above the sole. A single
  // rotation carries the leg to the hidden hip. Everything above it and the
  // entire skirt travel the same distance, independent of vertex height.
  const ankle = spec.y - 0.06 * spec.length
  const sinShift = Math.sin(shift)
  const cosShift = Math.cos(shift)
  const across = (BELT - 0.06) * spec.length * sinShift
  const sign = spec.down ? 1 : -1
  const angle = spec.down ? -bend : bend
  const belt = { x: spec.x, y: spec.y + sign * spec.length * (spec.down ? spec.turn[0] : spec.turn[1]) }

  // Match the container translation even when a simultaneous turn requires
  // per-vertex motion. Only a seated dip fades towards the support.
  const kneeDip = moveDown !== 0 && spec.drop[0] === HEM
  const moved = (point: Point, turned: number, share: number): Point => {
    const dyDip = kneeDip ? moveDown : moveDown * share
    if (angle === 0)
      return { x: point.x + across + sway * share, y: point.y + dyDip }
    const theta = angle * turned
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    const dx = point.x - belt.x
    const dy = point.y - belt.y
    return {
      x: belt.x + dx * cos - dy * sin + across + sway * share,
      y: belt.y + dx * sin + dy * cos + dyDip,
    }
  }

  // Below this nothing has come in yet: a point stays, and no new one is made.
  const fixed = kneeDip ? 0 : spec.length * Math.min(bend === 0 ? Number.POSITIVE_INFINITY : spec.turn[0], moveDown === 0 && sway === 0 ? Number.POSITIVE_INFINITY : spec.drop[0])

  const deform: Deform = (point: Point): Point => {
    if (shift && !bend && !sway && !moveDown)
      return { x: point.x + across, y: point.y }
    const s = (point.y - spec.y) * sign
    if (s <= fixed)
      return shift ? { x: point.x + across, y: point.y } : point
    const along = s / spec.length
    return moved(point, bandWeight(spec.turn, along), bandWeight(spec.drop, along))
  }
  if (spec.down) {
    // A carried body hangs from its top: its arms stay with it, and its legs swing.
    deform.arm = point => point
    deform.shoe = deform
  }
  else {
    deform.arm = point => moved(point, 1, 1)
  }
  deform.leg = spec.down ? deform : !shift ? undefined : ({ x, y }) => ({
    x: spec.x + (x - spec.x) * cosShift - (y - ankle) * sinShift,
    y: ankle + (x - spec.x) * sinShift + (y - ankle) * cosShift,
  })
  return deform
}

// A seat supports the pelvis directly. Only the small seated tilt needs a
// counter-rotation at the neck. A standing transfer leaves the head level.
export function shiftAngle(degrees: number, seated: boolean): number {
  const limit = seated ? 4.5 : 6.35
  return Math.max(-limit, Math.min(limit, degrees))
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
  const shift = shiftAngle(values.shift ?? 0, support === 'seat') * Math.PI / 180
  const angle = (values.tilt ?? 0) * Math.PI / 180 + (support === 'seat' ? shift : 0)
  const roll = support === 'feet' && angle !== 0 ? -Math.abs(Math.sin(angle)) * bodyWidth * FOOT_HALF_WIDTH : 0
  // A spring swings past its rest: a landing does not go through the ground, and coming up does not hop.
  const rise = support === 'feet' ? (Math.max(0, values.lift ?? 0) - Math.max(0, values.sink ?? 0)) * bodyHeight : 0
  const held = limitBody(values)
  return {
    x: (values.x ?? 0) * windowHeight / DESIGN_SIZE.height,
    y: roll - rise,
    angle,
    bend: (held.bend ?? 0) * Math.PI / 180,
    dip: (held.dip ?? 0) * bodyHeight || 0,
    ...(shift && support === 'feet' ? { shift } : {}),
    ...(values.sway ? { sway: values.sway * windowHeight / DESIGN_SIZE.height } : {}),
  }
}

/** Where a point of the window goes. */
export function transformPoint(transform: Readonly<FigureTransform>, pivot: Point, point: Point): Point {
  const dx = point.x - pivot.x
  const dy = point.y - pivot.y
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

/** The points of the sides of a rectangle that a turn at the belt can carry farthest. */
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
  /** How she turns at the belt. It must be given when the transform bends, dips, or sways. */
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

  const measure = (x: number): Rect => transformedBounds({ ...result, x }, pivot, body, spec && createDeform(spec, result.bend, result.dip, result.sway, result.shift))
  let bounds = measure(result.x)
  // Shorten a weight transfer before a window correction can slide the shoes.
  for (let step = 0; step < 12 && result.shift && (bounds.x < 0 || bounds.x + bounds.width > window.width); step += 1) {
    result.shift *= 0.7
    bounds = measure(result.x)
  }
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
  // A hop goes only as high as the room over her head.
  if (!free && bounds.y < 0 && result.y < 0) {
    result.y = Math.min(0, result.y - bounds.y)
    bounds = measure(0)
  }
  // She draws herself up only as far as there is room over her head.
  if (!free && bounds.y < 0 && result.dip < 0 && above > 0) {
    result.dip = Math.min(0, result.dip - bounds.y)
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
