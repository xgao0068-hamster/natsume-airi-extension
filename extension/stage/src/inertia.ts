/**
 * The motion of the whole character, as the physics of the models sees it. The physics reads the angles of
 * the head and the body, and knows nothing of a bend, a slide, or a flight. So the speed and the change of
 * speed of her head are added to those angles while the physics runs, and taken away again after it: the
 * hair, the skirt, and the ribbon trail behind, and swing once more when she stops, but the head itself does
 * not turn by it. It does not touch Live2D, so a test can run it.
 */

import { headForPhysics } from './head-limits'

/** The head speeds in the window, in points per second, that give the full push. */
const FULL_HEAD_SPEED = 160
/** The speeds of a flight, in points per second, that give the full push. */
const FULL_FLIGHT_SPEED = 2200
/** How much of the change of speed is added, as the time that it is carried forward, in seconds. */
const ACCELERATION_S = 0.06
/** The smoothing of the speed, in milliseconds. */
const SMOOTH_MS = 40
const EPSILON = 0.01

/** The parameters that the push goes to, with the share of the push each one gets. */
export const INERTIA_PARAMETERS: ReadonlyArray<{ id: string, axis: 'side' | 'up', share: number }> = Object.freeze([
  { id: 'ParamAngleX', axis: 'side', share: 0.6 },
  { id: 'ParamAngleZ', axis: 'side', share: 0.5 },
  { id: 'ParamBodyAngleX', axis: 'side', share: 0.6 },
  { id: 'ParamBodyAngleZ', axis: 'side', share: 0.5 },
  { id: 'ParamAngleY', axis: 'up', share: 0.7 },
  { id: 'ParamBodyAngleY', axis: 'up', share: 0.7 },
])

/** The push to the side (right is above 0) and up, each from -1 to 1. */
export interface Inertia {
  side: number
  up: number
}

export interface InertiaInput {
  nowMs: number
  /** Where her head is in the window, moved from rest, in points. `y` is down. */
  head: { x: number, y: number }
  /** The speed of the whole window in a flight, in points per second. */
  flight: { x: number, y: number }
}

function clamp(value: number): number {
  return Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0))
}

export function createInertia() {
  let lastAt: number | undefined
  let place = { x: 0, y: 0 }
  let speed = { x: 0, y: 0 }

  return {
    step({ nowMs, head, flight }: InertiaInput): Inertia {
      const dt = lastAt === undefined ? 0 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      if (dt <= 0) {
        place = { ...head }
        return { side: 0, up: 0 }
      }
      const raw = {
        x: (head.x - place.x) / dt * 1000 / FULL_HEAD_SPEED + flight.x / FULL_FLIGHT_SPEED,
        y: (head.y - place.y) / dt * 1000 / FULL_HEAD_SPEED + flight.y / FULL_FLIGHT_SPEED,
      }
      place = { ...head }
      const k = 1 - Math.exp(-dt / SMOOTH_MS)
      const next = { x: speed.x + (raw.x - speed.x) * k, y: speed.y + (raw.y - speed.y) * k }
      const change = { x: (next.x - speed.x) / dt * 1000, y: (next.y - speed.y) / dt * 1000 }
      speed = next
      const side = clamp(next.x + change.x * ACCELERATION_S)
      const up = clamp(-(next.y + change.y * ACCELERATION_S))
      return { side: Math.abs(side) < EPSILON ? 0 : side, up: Math.abs(up) < EPSILON ? 0 : up }
    },
  }
}

/** What the push needs of the core model. */
export interface InertiaCore {
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  getParameterMaximumValue: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
}

/**
 * Adds the push to the angles before the physics. It returns the function that puts them back after it.
 */
export function pushPhysics(core: InertiaCore, inertia: Readonly<Inertia>): () => void {
  const before: Array<[string, number]> = []
  const head = headForPhysics(core)
  if (head || inertia.side !== 0 || inertia.up !== 0) {
    for (const { id, axis, share } of INERTIA_PARAMETERS) {
      const push = inertia[axis] * share
      const index = core.getParameterIndex(id)
      const angle = head?.[id]
      if ((push === 0 && angle === undefined) || index < 0 || index >= core.getParameterCount())
        continue
      const value = core.getParameterValueById(id)
      before.push([id, value])
      // Keep the kick of the whole figure, scaled to the smaller turn of the head.
      const range = core.getParameterMaximumValue(index)
      core.setParameterValueById(id, (angle ?? value) + push * (angle === undefined ? range : range * 0.45))
    }
  }
  return () => {
    for (const [id, value] of before)
      core.setParameterValueById(id, value)
  }
}

/**
 * The outputs of the physics that move the loose ends up and down: the bounce of each lock of hair, and of
 * the skirt, the top, and the sleeves. Their ids differ from model to model, and share this form.
 */
export const LOOSE_END = /^(?:ParamFront|ParamBack)_\w+_Y$|Simpreset(?:skirt|top|sleeves)_Y_/i
/**
 * The outputs of the physics of a model that swing its skirt. Where the stage swings the skirt itself, these
 * are turned down, so that one skirt does not get two swings (PRO-1345).
 */
export const SKIRT_OUTPUT = /Simpresetskirt_/i

export interface SkirtCore {
  getParameterIndex: (id: string) => number
  getParameterDefaultValue: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
}

/** Leaves `share` of what the physics wrote to the skirt, after the physics. With 1 nothing changes. */
export function writeSkirtShare(core: SkirtCore, ids: readonly string[], share: number): void {
  if (share === 1)
    return
  for (const id of ids) {
    const rest = core.getParameterDefaultValue(core.getParameterIndex(id))
    core.setParameterValueById(id, rest + (core.getParameterValueById(id) - rest) * share)
  }
}

/** The sign that makes a positive lift raise them. The black-box test judges the look, and a wrong sign is changed here. */
export const LIFT_SIGN = 1

export interface LiftCore {
  getParameterIndex: (id: string) => number
  getParameterMaximumValue: (index: number) => number
  addParameterValueById: (id: string, value: number) => void
}

/** Lifts or drags the loose ends, after the physics. `lift` is from -1 to 1. */
export function writeLift(core: LiftCore, ids: readonly string[], lift: number): void {
  if (lift === 0)
    return
  for (const id of ids)
    core.addParameterValueById(id, clamp(lift) * LIFT_SIGN * core.getParameterMaximumValue(core.getParameterIndex(id)))
}
