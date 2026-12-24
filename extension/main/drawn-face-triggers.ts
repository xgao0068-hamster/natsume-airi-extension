/**
 * When she makes the faces whose features are drawn by code (`stage/src/drawn-face.ts`). The rows here are
 * added to the tables of `triggers.ts` and `life/petting.ts`, and the scene to the daily ones of
 * `life/scenes.ts`: they add to what she may do, with the same cooldowns and the same quiet rules. The cat
 * mouth is in more places than each of the others.
 */

import type { FaceName, TriggerName } from '../shared'
import type { PetPart, Stages } from './life/petting'
import type { DailyScene } from './life/scenes'
import type { Performance, Trigger } from './triggers'

/** A second new face of the same one in a row is left out, when there is another to choose. */
const ONCE_IN_A_ROW: ReadonlySet<FaceName> = new Set([
  'catSmile',
  'catSmug',
  'catPlead',
  'catGiggle',
  'tongueOut',
  'starEyes',
  'heartEyes',
  'scrunch',
  'beanStare',
  'teary',
  'drool',
  'flustered',
  'snooze',
])

export const DRAWN_TRIGGERS: Readonly<Partial<Record<TriggerName, readonly Performance[]>>> = Object.freeze({
  tapHead: [{ face: 'catSmile' }, { face: 'catSmile', action: 'tiltRight' }, { face: 'heartEyes' }],
  tapBody: [{ face: 'scrunch' }, { face: 'tongueOut', action: 'tiltRight' }],
  rub: [{ face: 'catSmile' }, { face: 'heartEyes' }],
  thrownLight: [{ face: 'catSmug', holdMs: 2500 }],
  success: [{ face: 'catSmug', action: 'nod' }, { face: 'starEyes', action: 'hop' }],
  failure: [{ face: 'teary', action: 'lookDown' }],
  unclear: [{ face: 'beanStare', action: 'tiltLeft' }],
  praise: [{ face: 'catSmile' }, { face: 'catSmile', action: 'tiltLeft' }, { face: 'heartEyes' }],
  waiting: [{ face: 'catPlead', holdMs: 20_000 }, { face: 'beanStare', holdMs: 20_000 }],
  undo: [{ face: 'tongueOut', holdMs: 3000 }, { face: 'catGiggle', holdMs: 3000 }],
  greet: [{ face: 'catSmile', action: 'wave' }, { face: 'catGiggle' }],
  meal: [{ face: 'drool', action: 'sway' }, { face: 'starEyes' }],
  bedtime: [{ face: 'snooze', action: 'doze' }],
  chargingLow: [{ face: 'catPlead' }],
  netDown: [{ face: 'flustered', action: 'lookAround' }],
  download: [{ face: 'starEyes' }],
  commandSucceeded: [{ face: 'catSmug' }, { face: 'starEyes' }],
  commandFailed: [{ face: 'flustered' }],
})

export const DRAWN_PETTING: Readonly<Partial<Record<PetPart, Partial<Record<0 | 1 | 2, readonly Performance[]>>>>> = Object.freeze({
  head: { 0: [{ face: 'catSmile' }], 1: [{ face: 'catSmile', action: 'tiltRight' }, { face: 'heartEyes' }] },
  face: { 0: [{ face: 'scrunch' }], 1: [{ face: 'catSmile' }], 2: [{ face: 'tongueOut' }] },
  body: { 0: [{ face: 'scrunch' }, { face: 'tongueOut', action: 'tiltRight' }], 1: [{ face: 'catSmile' }] },
})

export const DRAWN_SCENES: readonly DailyScene[] = Object.freeze([
  {
    name: 'catMouth',
    label: '猫猫嘴',
    weight: 1.5,
    cooldownMs: 6 * 60_000,
    sitting: true,
    steps: [
      { ms: 3000, face: 'catSmile' },
      { ms: 2600, face: 'catSmug', look: 'pointer' },
      { ms: 1400, look: [0, 0] },
    ],
  },
  {
    // Tea time comes to her mind.
    name: 'sweetTooth',
    label: '想起下午茶流口水',
    weight: 0.4,
    cooldownMs: 40 * 60_000,
    prefers: { afternoon: 4 },
    sitting: true,
    steps: [
      { ms: 1800, face: 'beanStare', look: [-0.5, 0.6] },
      { ms: 2800, face: 'drool' },
      { ms: 1600, face: 'awkward', intensity: 0.6, look: [0, 0] },
    ],
  },
])

export function withDrawnTriggers(rows: Record<TriggerName, Trigger>): Readonly<Record<TriggerName, Trigger>> {
  const added = Object.entries(rows).map(([name, trigger]) => {
    const extra = DRAWN_TRIGGERS[name as TriggerName] ?? []
    // A face of a rub stays as long as the others of that row: it is renewed while the rub goes on.
    const more = name === 'rub' ? extra.map(item => ({ ...item, holdMs: trigger.candidates[0].holdMs })) : extra
    return [name, { priority: trigger.priority, candidates: [...trigger.candidates, ...more] }]
  })
  return Object.freeze(Object.fromEntries(added) as Record<TriggerName, Trigger>)
}

export function withDrawnPetting(rows: Record<PetPart, Stages>): Readonly<Record<PetPart, Stages>> {
  const added = Object.entries(rows).map(([part, stages]) => [
    part,
    stages.map((pool, stage) => [...pool, ...DRAWN_PETTING[part as PetPart]?.[stage as 0 | 1 | 2] ?? []]),
  ])
  return Object.freeze(Object.fromEntries(added) as Record<PetPart, Stages>)
}

/** What of a pool does not show the same new face as the last one, or all of it when each does. */
export function withoutRepeat<T>(pool: readonly T[], faceOf: (item: T) => FaceName | undefined, lastFace: FaceName | undefined): readonly T[] {
  if (lastFace === undefined || !ONCE_IN_A_ROW.has(lastFace))
    return pool
  const others = pool.filter(item => faceOf(item) !== lastFace)
  return others.length > 0 ? others : pool
}
