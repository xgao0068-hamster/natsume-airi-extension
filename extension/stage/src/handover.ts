/**
 * A solid cut takes the last drawn frame, including matching locks of hair and simulated clothes.
 * The standing front and gestures share a skeleton but have different idle motions and head limits.
 * Bring the head inside those limits before the change, then ease the new pose back to its own motion.
 * With a nonzero fade, take the values from the drawing below while both are on screen.
 */

import type { PoseId } from './pose'

import { isGesture } from '../../shared/performances'
import { limitsOf } from './gesture'

/** What places her head, her body, and her eyes in the canvas that the poses share. */
export const SHARED_PARAMETERS: readonly string[] = Object.freeze([
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
  'ParamBodyLean',
  'ParamBreath',
  'ParamBustY',
  'ParamArmLSwing',
  'ParamArmRSwing',
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamEyeBallForm',
])

/** A parameter of one model, and the `slot` that names its part of her in every model. */
export interface Place {
  slot: string
  id: string
}

/** The outputs of the physics for the locks of hair. Their ids are of each model. */
const HAIR_GROUPS = ['ParamFront_', 'ParamBack_'] as const
/**
 * The outputs of the preset simulations of the art. The id has the preset and its segment in the middle, and
 * a number of the model before and after it.
 */
const SIMULATION = /^m\d+_simulation_(.+)_[0-9a-f]+$/

const SHARED_PLACES: readonly Place[] = Object.freeze(SHARED_PARAMETERS.map(id => ({ slot: id, id })))

/**
 * What two models have to agree on, from the parameter ids of one of them in its own order. A lock of hair
 * has its place in that order. Models with another number of them do not share their places.
 */
export function placesOf(ids: readonly string[], shared = true): readonly Place[] {
  const hair = HAIR_GROUPS.flatMap((group) => {
    const own = ids.filter(id => id.startsWith(group))
    return own.map((id, index) => ({ slot: `${group}${index}/${own.length}`, id }))
  })
  const simulated = ids.flatMap((id) => {
    const preset = SIMULATION.exec(id)?.[1]
    return preset ? [{ slot: preset, id }] : []
  })
  return shared ? [...SHARED_PLACES, ...hair, ...simulated] : [...hair, ...simulated]
}

const HEAD: readonly string[] = SHARED_PARAMETERS.slice(0, 3)
/** The end of the range of the head, in degrees. */
const HEAD_RANGE = 30
/** How fast the head comes into the limits of a gesture, and goes out again. */
export const HEAD_EASE_DEG_PER_MS = 0.12
/** After a change, a model goes from what the one before it showed to its own in this time. */
export const RELEASE_MS = 400

export type Limits = Readonly<Record<string, number>>

/** `under` is the solid model of a change, `over` the one that fades in on it, and `alone` any other. */
export type ChangeRole = 'under' | 'over' | 'alone'

export interface HandoverCore {
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
}

/** The standing front and the gestures have their heads at the same place. The other directions and poses do not. */
export function sharesPlace(pose: PoseId, switchId: number): boolean {
  return isGesture(pose) || (pose === 'standing' && switchId === 0)
}

/** The tightest limits on the head of the gestures among these poses, or `undefined` when none limits it. */
export function headLimits(...poses: ReadonlyArray<PoseId | undefined>): Limits | undefined {
  const tightest: Record<string, number> = {}
  for (const pose of poses) {
    const limits = pose && limitsOf(pose)
    for (const id of HEAD) {
      const most = limits?.[id]
      if (most !== undefined)
        tightest[id] = Math.min(most, tightest[id] ?? most)
    }
  }
  return Object.keys(tightest).length > 0 ? tightest : undefined
}

export function createHandover<Key extends object>() {
  /** The bound on each parameter of the head that is held now. */
  const bounds = new Map<string, number>()
  /** What a model that was on top still has of the one below. */
  const rests = new WeakMap<Key, { offset: number[], sinceMs: number }>()
  /** What the solid model of the change showed last, by slot. */
  let under: Map<string, number> | undefined
  // Keep only the most recent parameter arrays, never the old model or a texture.
  let drawn: { places: readonly Place[], values: number[] } | undefined
  let cut: typeof drawn
  /** The last head angles on the shared skeleton. */
  let last: number[] | undefined

  const bounded = (value: number, id: string): number => {
    const most = bounds.get(id)
    return most === undefined ? value : Math.max(-most, Math.min(most, value))
  }

  /** Whether the head that was shown last is inside `limits`, so that a change into that pose may start. */
  const fits = (limits: Limits | undefined): boolean =>
    !last || HEAD.every((id, index) => limits?.[id] === undefined || Math.abs(last![index]!) <= limits[id] + 0.01)

  return {
    fits,

    /** A cut starts with the last visible frame. A fade reads the model below as it draws. */
    begin(solid = false): void {
      cut = solid ? drawn : undefined
      under = undefined
    },

    /** Once in each frame: the head comes toward `limits`, or goes free of them. */
    ease(limits: Limits | undefined, deltaMs: number): void {
      const step = HEAD_EASE_DEG_PER_MS * deltaMs
      for (const [index, id] of HEAD.entries()) {
        const most = limits?.[id]
        const bound = bounds.get(id)
        if (most === undefined) {
          if (bound === undefined)
            continue
          if (bound + step >= HEAD_RANGE)
            bounds.delete(id)
          else
            bounds.set(id, bound + step)
          continue
        }
        const shown = Math.abs(last?.[index] ?? 0)
        // It starts at the head as it is, so that it moves at once. A head that is inside is held there.
        const from = bound ?? Math.max(most, shown)
        bounds.set(id, shown <= most + 0.01 ? most : Math.max(most, from - step))
      }
    },

    /**
     * The last word on the head, the body, and the hair of one model that shares the place, in each frame that
     * it is drawn. The model below is drawn first. Only a shared skeleton starts with the head.
     */
    write(core: HandoverCore, key: Key, role: ChangeRole, nowMs: number, places: readonly Place[] = SHARED_PLACES): void {
      let values = places.map(({ id }) => bounded(core.getParameterValueById(id), id))
      let below = role === 'over' ? under : undefined
      if (cut) {
        // The old model is already hidden. Copy matched physics outputs in every view.
        // Only front gestures also share a skeleton. The current blink owns the lids.
        below = new Map()
        for (const [index, { slot }] of cut.places.entries()) {
          if (!slot.startsWith('ParamEye'))
            below.set(slot, cut.values[index]!)
        }
        cut = undefined
      }
      if (below) {
        const taken = places.map(({ slot }, index) => below.get(slot) ?? values[index]!)
        rests.set(key, { offset: taken.map((value, index) => value - values[index]!), sinceMs: nowMs })
        values = taken
      }
      else {
        const rest = rests.get(key)
        const share = rest ? (nowMs - rest.sinceMs) / RELEASE_MS : 1
        if (rest && share < 1) {
          const weight = 1 - share * share * (3 - 2 * share)
          values = values.map((value, index) => bounded(value + rest.offset[index]! * weight, places[index]!.id))
        }
        else {
          rests.delete(key)
        }
      }
      for (const [index, { id }] of places.entries())
        core.setParameterValueById(id, values[index]!)
      if (role === 'under')
        under = new Map(places.map(({ slot }, index) => [slot, values[index]!]))
      drawn = { places, values }
      if (places[0]?.id === HEAD[0])
        last = values.slice(0, HEAD.length)
    },
  }
}
