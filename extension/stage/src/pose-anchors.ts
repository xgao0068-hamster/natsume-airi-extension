import type { StandFit } from './placement'
import type { PoseId } from './pose'

import { array, literal, number, object, optional, parse, pipe, tuple } from 'valibot'

/**
 * The anchors of the sit pose and the carried pose.
 *
 * The art of a pose is a model with the same canvas as the standing one (2048 by 2800), with the head
 * moved down or up. `pose-anchors.json` has the numbers in canvas pixels. This file turns them into the
 * places of the window, so that the stage and the body process use the same numbers:
 *
 * - The head stays where the standing head is. A pose is placed with the shift of its head offset, so
 *   a change of pose does not move the face.
 * - The seat line of the sit pose is where the top edge of the window goes, and the soles are the bottom of
 *   the legs.
 * - The grip point of the carried pose is the point of the collar. The pointer is put on it.
 */

export const poseAnchorsFormat = 'natsume-live2d-pose-anchors-v1'

const pair = tuple([number(), number()])

const anchorsSchema = object({
  format: literal(poseAnchorsFormat),
  canvas: object({ width: pipe(number()), height: pipe(number()) }),
  poses: object({
    standing: object({ foot_ground_y: number(), chin_y: optional(number()), headband_top_y: optional(number()), eye_y: optional(number()) }),
    sit: object({
      head_offset_px: pair,
      seat_surface_y: number(),
      shoe_bottom_y: number(),
    }),
    carry: object({
      head_offset_px: pair,
      grip_point_xy: pair,
      shoe_tips_y: array(number()),
    }),
  }),
})

export interface PoseAnchors {
  canvas: { width: number, height: number }
  /** The sole of the standing pose, in canvas pixels. */
  standingFootY: number
  /** The chin of the standing pose, in canvas pixels. */
  standingChinY?: number
  /** The top of the head and the eyes of the standing pose, in canvas pixels. The comic marks are placed by them. */
  standingHeadTopY?: number
  standingEyeY?: number
  sit: {
    /** How far the head of the pose is from the standing head, in canvas pixels. */
    headOffset: readonly [number, number]
    seatSurfaceY: number
    shoeBottomY: number
  }
  carry: {
    headOffset: readonly [number, number]
    gripPoint: readonly [number, number]
  }
}

/** Parses the anchors. It throws when the JSON is not a `natsume-live2d-pose-anchors-v1` file. */
export function parsePoseAnchors(json: unknown): PoseAnchors {
  const anchors = parse(anchorsSchema, json)
  if (!(anchors.canvas.width > 0 && anchors.canvas.height > 0))
    throw new Error('Pose anchors have a canvas without a size')
  return {
    canvas: { width: anchors.canvas.width, height: anchors.canvas.height },
    standingFootY: anchors.poses.standing.foot_ground_y,
    standingChinY: anchors.poses.standing.chin_y,
    standingHeadTopY: anchors.poses.standing.headband_top_y,
    standingEyeY: anchors.poses.standing.eye_y,
    sit: {
      headOffset: anchors.poses.sit.head_offset_px,
      seatSurfaceY: anchors.poses.sit.seat_surface_y,
      shoeBottomY: anchors.poses.sit.shoe_bottom_y,
    },
    carry: {
      headOffset: anchors.poses.carry.head_offset_px,
      gripPoint: anchors.poses.carry.grip_point_xy,
    },
  }
}

export interface Point {
  x: number
  y: number
}

/**
 * The fit of a pose: the fit of the standing pose, moved so that the head of the pose lies on the standing head.
 * The head of the pose is `headOffset` pixels below (positive) or above (negative) the standing head in the canvas.
 */
export function poseFit(base: StandFit, headOffset: readonly [number, number]): StandFit {
  return {
    scale: base.scale,
    x: base.x - base.scale * headOffset[0],
    y: base.y - base.scale * headOffset[1],
  }
}

/** The place in the window of a point of the canvas, for a model with this fit. `pivot` is the pivot of the model in the canvas. */
export function canvasPointInWindow(fit: StandFit, pivot: Point, canvasX: number, canvasY: number): Point {
  return {
    x: fit.x + fit.scale * (canvasX - pivot.x),
    y: fit.y + fit.scale * (canvasY - pivot.y),
  }
}

/** How far the head of a pose is from the standing head. A pose with no anchors, such as a gesture, has it at the standing head. */
export function headOffsetOf(anchors: PoseAnchors, pose: PoseId): readonly [number, number] {
  return pose === 'sit' || pose === 'carry' ? anchors[pose].headOffset : [0, 0]
}

/** The active art uses the same head offset as its transformed chin anchor. */
export function poseChinInWindow(
  anchors: PoseAnchors, fit: StandFit, pivot: Point, pose: PoseId,
): number | undefined {
  if (anchors.standingChinY === undefined)
    return undefined
  const offset = headOffsetOf(anchors, pose)
  return canvasPointInWindow(poseFit(fit, offset), pivot, offset[0], anchors.standingChinY + offset[1]).y
}

export interface PoseGeometry {
  /** The seat line and the soles of the sit pose, in window coordinates. */
  sit: { seatY: number, bottom: number }
  /** The grip point of the carried pose, in window coordinates. */
  grip: Point
}

/** The places in the window that the other layers need, for the standing fit of the window. */
export function poseGeometry(anchors: PoseAnchors, standFit: StandFit, pivot: Point): PoseGeometry {
  const sitFit = poseFit(standFit, anchors.sit.headOffset)
  const carryFit = poseFit(standFit, anchors.carry.headOffset)
  return {
    sit: {
      seatY: canvasPointInWindow(sitFit, pivot, 0, anchors.sit.seatSurfaceY).y,
      bottom: canvasPointInWindow(sitFit, pivot, 0, anchors.sit.shoeBottomY).y,
    },
    grip: canvasPointInWindow(carryFit, pivot, anchors.carry.gripPoint[0], anchors.carry.gripPoint[1]),
  }
}
