/**
 * The rules of the gestures: when their pose shows, what it moves, how far its parameters may go, and when
 * its model is released. It does not touch Live2D, so a test can run it.
 */

import type { ActionName, GestureCurve, GestureDefinition, GestureName } from '../../shared/performances'
import type { PoseId } from './pose'
import type { MotionState } from './pose-motion'

import { GESTURES, isGesture, kneesOf } from '../../shared/performances'
import { poseOfMotion } from './pose'

/** A gesture that is off the screen this long is released. */
export const GESTURE_KEEP_MS = 60_000
/** A gesture whose model takes longer than this to load is not done: its moment is over. */
export const GESTURE_LATE_MS = 1500
/** With reduced motion, the parts of a gesture go this much of the way. */
const REDUCED_CURVE_SCALE = 0.35

/** The body comes first. A gesture shows only while she stands and faces the front. */
export function wantedPoseOf(state: MotionState, gesture: GestureName | undefined, front: boolean): PoseId {
  return state === 'standing' && gesture !== undefined && front ? gesture : poseOfMotion(state)
}

/**
 * Whether the art goes with an action that starts now, for a pose that goes on a body of its own (see
 * `knees` of a gesture). It is decided once, at the start: she does not wait for a model, and none comes in
 * the middle. Where it is `false`, the action plays with her body only.
 */
export function artGoesWith(pose: GestureName, now: { state: MotionState, front: boolean, walking: boolean, ready: boolean }): boolean {
  return now.ready && !now.walking && wantedPoseOf(now.state, pose, now.front) === pose
}

export function isLateGesture(askedAtMs: number, nowMs: number): boolean {
  return nowMs - askedAtMs > GESTURE_LATE_MS
}

/** The value of a curve at a share of its time. Sparse keys ease to a stop. Samples of the art keep their timing. */
function curveAt({ keys, linear }: GestureCurve, t: number): number {
  const next = Math.max(1, keys.findIndex(([at]) => at >= t))
  const [fromAt, from] = keys[next - 1]!
  const [toAt, to] = keys[next]!
  const u = Math.max(0, Math.min(1, (t - fromAt) / (toAt - fromAt)))
  return from + (to - from) * (linear ? u : u * u * (3 - 2 * u))
}

/**
 * The parameters that the pose of a gesture writes now. Without `elapsedMs` the gesture does not play: the
 * pose is fading in or out, and only what must not show at the start of its model is written. `knees` is the
 * value of the parameter that goes with her knees, for a gesture that has one. A lift to the mouth ignores
 * random size, but still follows the hand back to rest on interruption (`remaining`).
 */
export function gestureValues(name: GestureName, elapsedMs: number | undefined, reducedMotion = false, knees = 0, size = 1, remaining = 1): Array<{ parameter: string, value: number }> {
  const { curves = [], ms } = GESTURES[name] as GestureDefinition
  const follows = kneesOf(name)
  const scale = reducedMotion ? REDUCED_CURVE_SCALE : 1
  const followed = follows ? [{ parameter: follows.parameter, value: elapsedMs === undefined ? 0 : knees * scale }] : []
  if (elapsedMs === undefined)
    return [...curves.flatMap(({ parameter, rest }) => rest === undefined ? [] : [{ parameter, value: rest }]), ...followed]
  const t = Math.max(0, Math.min(1, elapsedMs / ms))
  return [
    ...curves.map((curve) => {
      const reach = curve.contact ? 1 : Math.min(1, size)
      return { parameter: curve.parameter, value: curveAt(curve, t) * (curve.still ? 1 : scale * reach * remaining) }
    }),
    ...followed,
  ]
}

const SIP_MOUTH: GestureCurve = { parameter: 'ParamMouthOpenY', keys: [[0, 1], [0.65, 1], [0.87, 0.055], [1, 0]] }

/** Limit even a speaking mouth as the rim approaches. A reduced lift never reaches the lips. */
export function sipMouthLimit(lift: number): number {
  return curveAt(SIP_MOUTH, lift)
}

/**
 * Before one gesture changes into another, the hand of the old one comes back to its rest in this time, so that
 * two hands in two places are not seen through each other (PRO-1285).
 */
export const GESTURE_SETTLE_MS = 100
/**
 * A change of the pose of a gesture is hidden (PRO-1285): she presses down and blinks, the two models fade
 * into each other while she is down with her eyes shut, and she springs back up. Without it the two hands of
 * the two models show through each other.
 */
export const SWAP_DOWN_MS = GESTURE_SETTLE_MS
/** The fade of such a change, which starts when she is down. */
export const SWAP_FADE_MS = 90
/** How far down her upper body goes, as a share of her height. */
export const SWAP_SINK = 0.03
/** She stays down this long: the fade, and a slow frame or two before it starts. */
const SWAP_HOLD_MS = 120
/** Then she comes up in this time, and hops a little past her height. */
const SWAP_UP_MS = 140
const SWAP_HOP = { size: 0.01, afterMs: 40, ms: 200 }
/** The lids come down in this time before she is down, and open in this time after. */
const SWAP_LID = { fromMs: 40, shutMs: 90, openMs: 60 }

/** What a change of pose does to her, `sinceMs` after it began, or `undefined` when it is over. */
export function swapAt(sinceMs: number): { down: number, shut: number, hop: number } | undefined {
  const heldTo = SWAP_DOWN_MS + SWAP_HOLD_MS
  const hopFrom = heldTo + SWAP_HOP.afterMs
  if (!(sinceMs >= 0) || sinceMs >= hopFrom + SWAP_HOP.ms)
    return undefined
  const ramp = (u: number): number => Math.max(0, Math.min(1, u))
  const soft = (u: number): number => ramp(u) * ramp(u) * (3 - 2 * ramp(u))
  const down = sinceMs <= heldTo ? soft(sinceMs / SWAP_DOWN_MS) : 1 - soft((sinceMs - heldTo) / SWAP_UP_MS)
  const shut = sinceMs <= heldTo ? ramp((sinceMs - SWAP_LID.fromMs) / (SWAP_LID.shutMs - SWAP_LID.fromMs)) : 1 - ramp((sinceMs - heldTo) / SWAP_LID.openMs)
  const hop = SWAP_HOP.size * Math.sin(Math.PI * ramp((sinceMs - hopFrom) / SWAP_HOP.ms))
  return { down, shut, hop }
}

/** A part of a hand that is this near its rest needs no time to come back. */
const SETTLED_HAND = 0.05

/** Whether a part of the hand of a gesture is away from its rest now. */
export function handIsOut(name: GestureName, elapsedMs: number): boolean {
  const { curves = [], ms } = GESTURES[name] as GestureDefinition
  const t = Math.max(0, Math.min(1, elapsedMs / ms))
  return curves.some(curve => !curve.still && Math.abs(curveAt(curve, t)) > SETTLED_HAND)
}

/**
 * What plays when she is asked for an action: the older one, when the pose of a gesture that has one cannot
 * show. A cute pose also gives way to it with reduced motion.
 */
export function playedAction(name: ActionName, state: MotionState, front: boolean, reducedMotion = false): ActionName {
  if (!isGesture(name))
    return name
  const { fallback, cute } = GESTURES[name] as GestureDefinition
  if (wantedPoseOf(state, name, front) === name && !(cute && reducedMotion))
    return name
  return fallback ?? name
}

/**
 * What starts once the load of the model of a gesture has ended. Nothing starts when it took too long. Where
 * the model did not load, a cute pose gives way to its older action, and another gesture moves her head and
 * body without its art.
 */
export function afterLoad(name: GestureName, ready: boolean, late: boolean): ActionName | undefined {
  if (late)
    return undefined
  const { fallback, cute } = GESTURES[name] as GestureDefinition
  return !ready && cute ? fallback ?? name : name
}

/** How far her upper body goes down to hide the change into or out of the pose of a gesture. */
export function sinkOf(name: GestureName | undefined): number {
  return (name && (GESTURES[name] as GestureDefinition).sink) || SWAP_SINK
}

/** On the seat, a head that is turned farther has the end of its headband beside her hair (PRO-1284). */
const SIT_LIMITS = Object.freeze({ ParamAngleX: 18 })

export function limitsOf(pose: PoseId): Readonly<Record<string, number>> | undefined {
  if (pose === 'sit')
    return SIT_LIMITS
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
 * While another one loads, none is kept: one gesture at most is there beside the poses that stay. A gesture
 * that goes on a body of its own stays, as those poses do.
 */
export function gesturesToRelease(idle: ReadonlyArray<{ name: GestureName, usedAt: number }>, nowMs: number, loading = false): GestureName[] {
  const newestFirst = idle.filter(item => !kneesOf(item.name)).sort((a, b) => b.usedAt - a.usedAt)
  return newestFirst.filter((item, index) => loading || index > 0 || nowMs - item.usedAt >= GESTURE_KEEP_MS).map(item => item.name)
}
