/**
 * The rules of the gestures: when their pose shows, what it moves, how far the head may turn in it, and when
 * its model is released. It does not touch Live2D, so a test can run it.
 */

import type { GestureDefinition, GestureName } from '../../shared/performances'
import type { PoseId } from './pose'
import type { MotionState } from './pose-motion'

import { GESTURES, isGesture } from '../../shared/performances'
import { poseOfMotion } from './pose'

/** A gesture that is off the screen this long is released. */
export const GESTURE_KEEP_MS = 60_000
/** A gesture whose model takes longer than this to load is not done: its moment is over. */
export const GESTURE_LATE_MS = 1500
/** With reduced motion, the swing goes this much of the way. */
const REDUCED_SWING_SCALE = 0.35

/** The body comes first. A gesture shows only while she stands and faces the front. */
export function wantedPoseOf(state: MotionState, gesture: GestureName | undefined, front: boolean): PoseId {
  return state === 'standing' && gesture !== undefined && front ? gesture : poseOfMotion(state)
}

export function isLateGesture(askedAtMs: number, nowMs: number): boolean {
  return nowMs - askedAtMs > GESTURE_LATE_MS
}

/** The parameter that a gesture moves and its value now, or `undefined` for a gesture that holds still. */
export function swingValue(name: GestureName, elapsedMs: number, reducedMotion = false): { parameter: string, value: number } | undefined {
  const swing = (GESTURES[name] as GestureDefinition).swing
  if (!swing)
    return undefined
  const t = (elapsedMs % swing.periodMs) / swing.periodMs
  const next = Math.max(1, swing.keys.findIndex(([at]) => at >= t))
  const [fromAt, from] = swing.keys[next - 1]!
  const [toAt, to] = swing.keys[next]!
  const value = from + (to - from) * Math.max(0, Math.min(1, (t - fromAt) / (toAt - fromAt)))
  return { parameter: swing.parameter, value: value * (reducedMotion ? REDUCED_SWING_SCALE : 1) }
}

export function headLimitsOf(pose: PoseId): Readonly<Record<string, number>> | undefined {
  return isGesture(pose) ? (GESTURES[pose] as GestureDefinition).limits : undefined
}

export function clampHead(
  core: { getParameterValueById: (id: string) => number, setParameterValueById: (id: string, value: number) => void },
  limits: Readonly<Record<string, number>> | undefined,
): void {
  for (const [id, most] of Object.entries(limits ?? {})) {
    const value = core.getParameterValueById(id)
    if (Math.abs(value) > most)
      core.setParameterValueById(id, Math.sign(value) * most)
  }
}

/**
 * The gestures to release, of those that are loaded and off the screen. The one that was used last is kept for
 * a while, so that the same one comes again without a load. The others go at once, so that they do not add up.
 * While another one loads, none is kept: one gesture at most is there beside the poses that stay.
 */
export function gesturesToRelease(idle: ReadonlyArray<{ name: GestureName, usedAt: number }>, nowMs: number, loading = false): GestureName[] {
  const newestFirst = [...idle].sort((a, b) => b.usedAt - a.usedAt)
  return newestFirst.filter((item, index) => loading || index > 0 || nowMs - item.usedAt >= GESTURE_KEEP_MS).map(item => item.name)
}
