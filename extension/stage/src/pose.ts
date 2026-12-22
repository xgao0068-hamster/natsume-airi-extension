/**
 * The poses of the stage.
 *
 * One pose is one suite of models, and the suite holds the directions (front, left 3/4, and so on).
 * A suite lives in its own folder under `models/natsume/` and lists its directions in a
 * `multi-angle-switch.json` manifest. To add a pose, put its suite in a new folder and add one
 * entry here. The stage code does not change.
 */

export const POSE_IDS = ['standing'] as const

export type PoseId = (typeof POSE_IDS)[number]

export interface PoseDefinition {
  id: PoseId
  /** The manifest of the suite, relative to the stage page. */
  manifestPath: string
}

export const POSES: Readonly<Record<PoseId, PoseDefinition>> = Object.freeze({
  standing: { id: 'standing', manifestPath: 'models/natsume/standing/multi-angle-switch.json' },
})

/** The pose that the stage shows when it starts. */
export const DEFAULT_POSE_ID: PoseId = 'standing'

/** The absolute URL of the manifest of a pose, resolved against the stage page. */
export function poseManifestUrl(pose: PoseDefinition, pageUrl: string): string {
  return new URL(pose.manifestPath, pageUrl).href
}
