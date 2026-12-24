/**
 * The rules of the gestures: when their pose shows, what it moves, how far its parameters may go, and when
 * its model is released. It does not touch Live2D, so a test can run it.
 */

import type { ActionName, GestureDefinition, GestureName } from '../../shared/performances'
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

/** The value of a curve at a share of its time. It comes to each of its points softly, so that she stops there. */
function curveAt(keys: ReadonlyArray<readonly [number, number]>, t: number): number {
  const next = Math.max(1, keys.findIndex(([at]) => at >= t))
  const [fromAt, from] = keys[next - 1]!
  const [toAt, to] = keys[next]!
  const u = Math.max(0, Math.min(1, (t - fromAt) / (toAt - fromAt)))
  return from + (to - from) * u * u * (3 - 2 * u)
}

/**
 * The parameters that the pose of a gesture writes now. Without `elapsedMs` the gesture does not play: the
 * pose is fading in or out, and only what must not show at the start of its model is written.
 */
export function gestureValues(name: GestureName, elapsedMs: number | undefined, reducedMotion = false): Array<{ parameter: string, value: number }> {
  const { curves = [], ms } = GESTURES[name] as GestureDefinition
  if (elapsedMs === undefined)
    return curves.flatMap(({ parameter, rest }) => rest === undefined ? [] : [{ parameter, value: rest }])
  const swing = swingValue(name, elapsedMs, reducedMotion)
  const t = Math.max(0, Math.min(1, elapsedMs / ms))
  return [
    ...(swing ? [swing] : []),
    ...curves.map(({ parameter, keys, still }) => ({ parameter, value: curveAt(keys, t) * (reducedMotion && !still ? REDUCED_SWING_SCALE : 1) })),
  ]
}

/** What plays when she is asked for an action: the older one, when the pose of a gesture that has one cannot show. */
export function playedAction(name: ActionName, state: MotionState, front: boolean): ActionName {
  if (!isGesture(name) || wantedPoseOf(state, name, front) === name)
    return name
  return (GESTURES[name] as GestureDefinition).fallback ?? name
}

export function limitsOf(pose: PoseId): Readonly<Record<string, number>> | undefined {
  return isGesture(pose) ? (GESTURES[pose] as GestureDefinition).limits : undefined
}

export function clampPose(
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
