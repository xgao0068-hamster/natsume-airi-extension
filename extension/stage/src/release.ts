/**
 * What is let go when it is off the screen for a while. The stage alone takes a texture off the graphics card:
 * Pixi does not (see `StageScene.create`). There is one rule, `toRelease`, and this is its table.
 *
 * | What | Off the screen for | What goes |
 * | --- | --- | --- |
 * | a gesture | 60 s for the newest one; the others at once, and all of them while another loads | its model |
 * | the three of the air | 30 s, all together | their models |
 * | her sides and her back, the carried pose, the sit pose | 60 s | the textures on the card; the model stays |
 * | her front, her three-quarter directions, a gesture on a body of its own | for as long as the stage | nothing |
 */

import type { PoseId } from './pose'

import { isGesture, kneesOf } from '../../shared/performances'
import { isAirPose } from './pose'
import { WALK_VIEW } from './walk-view'

export const GESTURE_KEEP_MS = 60_000
export const AIR_KEEP_MS = 30_000
export const TEXTURE_KEEP_MS = 60_000

/** What goes as one thing: a gesture, the three of the air, or one direction of a pose that stays loaded. */
export type Unit = PoseId | 'air' | `${PoseId}:${number}`

/** The unit of a model, or `undefined` for one that never goes. */
export function unitOf(pose: PoseId, yawDeg: number): Unit | undefined {
  if (isGesture(pose))
    return kneesOf(pose) ? undefined : pose
  if (isAirPose(pose))
    return 'air'
  // A walk turns through these at once, also after a long rest, and she comes back to the front in a move.
  if (pose === 'standing' && Math.abs(yawDeg) <= WALK_VIEW.turnStepDeg)
    return undefined
  return `${pose}:${yawDeg}`
}

/**
 * The units to release, of those that are loaded and off the screen. Of the gestures, only the one that was used
 * last is kept for a while, so that the same one comes again without a load and they do not add up. While another
 * one loads, none is kept. A gesture that goes on a body of its own stays.
 */
export function toRelease<Name extends Unit>(idle: ReadonlyArray<{ name: Name, usedAt: number }>, nowMs: number, loading = false): Name[] {
  let gestures = 0
  return [...idle].sort((a, b) => b.usedAt - a.usedAt).filter(({ name, usedAt }) => {
    const idleMs = nowMs - usedAt
    if (name === 'air')
      return idleMs >= AIR_KEEP_MS
    if (!isGesture(name))
      return idleMs >= TEXTURE_KEEP_MS
    if (kneesOf(name))
      return false
    const newest = gestures++ === 0
    return loading || !newest || idleMs >= GESTURE_KEEP_MS
  }).map(item => item.name)
}
