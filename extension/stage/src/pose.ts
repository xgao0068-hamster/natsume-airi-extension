/**
 * The poses of the stage.
 *
 * One pose is one suite of models, and the suite holds the directions (front, left 3/4, and so on).
 * A suite lives in its own folder under `models/natsume/` and lists its directions in a
 * `multi-angle-switch.json` manifest. A new gesture is that folder and one row of `GESTURES` in
 * `shared/performances.ts`. The stage code does not change.
 *
 * The standing pose has six directions. The carried pose (she is held by the collar) and the sit pose (she
 * sits on the edge of a window) have the front only. They share the canvas of the standing pose, and
 * `pose-anchors.json` says where their anchors are in it.
 *
 * The gestures (a wave, the chin on the hand, a cup of tea, and the rest) have the front only too. Their heads and
 * their feet are where those of the standing pose are.
 */
import type { GestureName } from '../../shared/performances'
import type { MotionState } from './pose-motion'

import { GESTURE_NAMES } from '../../shared/performances'

export type PoseId = 'standing' | 'carry' | 'sit' | GestureName

export const POSE_IDS: readonly PoseId[] = Object.freeze(['standing', 'carry', 'sit', ...GESTURE_NAMES])

export interface PoseDefinition {
  id: PoseId
  /** The manifest of the suite, relative to the stage page. */
  manifestPath: string
}

export const POSES = Object.freeze(Object.fromEntries(POSE_IDS.map(id => [
  id,
  { id, manifestPath: `models/natsume/${id}/multi-angle-switch.json` },
]))) as Readonly<Record<PoseId, PoseDefinition>>

/**
 * The poses that load after the first frame and stay, in the order of their load. Standing loads first, because
 * it is the first thing she shows. The gestures load when they are wanted (see `gesture.ts`).
 */
export const PRELOAD_POSE_IDS: readonly PoseId[] = Object.freeze(['carry', 'sit'])

/** The anchors of the poses (the seat line, the grip point, and how far the head sits from the standing head), relative to the stage page. */
export const ANCHORS_PATH = 'models/natsume/pose-anchors.json'

/** The pose that shows a state of the body: the carried pose while she is held, the sit pose while she sits, and the standing pose for the rest. */
export function poseOfMotion(state: MotionState): PoseId {
  switch (state) {
    case 'held':
      return 'carry'
    case 'sitting':
      return 'sit'
    default:
      return 'standing'
  }
}

/** The pose that the stage shows when it starts. */
export const DEFAULT_POSE_ID: PoseId = 'standing'

/** The absolute URL of the manifest of a pose, resolved against the stage page. */
export function poseManifestUrl(pose: PoseDefinition, pageUrl: string): string {
  return new URL(pose.manifestPath, pageUrl).href
}

/** The absolute URL of the anchors of the poses, resolved against the stage page. */
export function anchorsUrl(pageUrl: string): string {
  return new URL(ANCHORS_PATH, pageUrl).href
}
