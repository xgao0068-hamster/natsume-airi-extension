/**
 * The poses of the stage.
 *
 * One pose is one suite of models, and the suite holds the directions (front, left 3/4, and so on).
 * A suite lives in its own folder under `models/natsume/` and lists its directions in a
 * `multi-angle-switch.json` manifest. To add a pose, put its suite in a new folder and add one
 * entry here. The stage code does not change.
 *
 * The standing pose has six directions. The carried pose (she is held by the collar) and the sit pose (she
 * sits on the edge of a window) have the front only. They share the canvas of the standing pose, and
 * `pose-anchors.json` says where their anchors are in it.
 */
import type { MotionState } from './pose-motion'

export const POSE_IDS = ['standing', 'carry', 'sit'] as const

export type PoseId = (typeof POSE_IDS)[number]

export interface PoseDefinition {
  id: PoseId
  /** The manifest of the suite, relative to the stage page. */
  manifestPath: string
}

export const POSES: Readonly<Record<PoseId, PoseDefinition>> = Object.freeze({
  standing: { id: 'standing', manifestPath: 'models/natsume/standing/multi-angle-switch.json' },
  carry: { id: 'carry', manifestPath: 'models/natsume/carry/multi-angle-switch.json' },
  sit: { id: 'sit', manifestPath: 'models/natsume/sit/multi-angle-switch.json' },
})

/** The poses that load after the first frame, in the order of their load. Standing loads first, because it is the first thing she shows. */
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
