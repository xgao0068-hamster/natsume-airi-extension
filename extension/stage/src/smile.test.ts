import type { ActionName, FaceName } from '../../shared/performances'
import type { ChannelValues } from './performance-data'
import type { PerformanceCore } from './performer'

import { describe, expect, it } from 'vitest'

import { PETTING } from '../../main/life/petting'
import { DRAWN_SCENES } from '../../main/drawn-face-triggers'
import { TRIGGERS } from '../../main/triggers'
import { ACTION_NAMES, FACE_NAMES, FACE_SYMBOLS } from '../../shared/performances'
import { DELIGHTED_HOLD_MS, LOPSIDED, SMILE_CAPS, SMILE_TIERS, SMIRK_SIDE_CAP } from '../../shared/smile'
import { DRAWN_FACES } from './drawn-face'
import { ACTIONS, CHANNEL_PARAMETERS, FACES } from './performance-data'
import { createPerformer, resolveChannels, sampleAction, sampleFace } from './performer'

const smiles = FACE_NAMES.filter(name => SMILE_TIERS[name] !== undefined)

/** A model that has the parameters of every channel but those of `lacks`. Only the lookup of them is used. */
function coreWithout(lacks: readonly string[]): PerformanceCore {
  const ids = [...new Set(Object.values(CHANNEL_PARAMETERS).flat())].filter(id => !lacks.some(part => id.includes(part)))
  return {
    getParameterIndex: (id: string) => (ids.includes(id as typeof ids[number]) ? ids.indexOf(id as typeof ids[number]) : ids.length),
    getParameterCount: () => ids.length,
  } as unknown as PerformanceCore
}

/** Lopsided on purpose, so held to `SMIRK_SIDE_CAP` on a side. The hand on her hip is an action. */
const SMIRKS: readonly FaceName[] = ['smug', 'mischief']

/** How far up one side of her mouth goes: its shape and that corner together. */
function side(values: ChannelValues): number {
  return (values.mouthForm ?? 0) + Math.max(values.cornerL ?? 0, values.cornerR ?? 0)
}

const LIDS = ['EyeLSmile', 'EyeRSmile', 'Squint']
/** The front, and what the other directions do without (the lids of a smile, the corners, the blush). */
const DIRECTIONS: ReadonlyArray<{ name: string, core: PerformanceCore, lids: boolean }> = [
  { name: 'all parameters', core: coreWithout([]), lids: true },
  { name: 'no smiling lids', core: coreWithout(LIDS), lids: false },
  { name: 'no corners', core: coreWithout(['MouthCorner']), lids: true },
  { name: 'back', core: coreWithout([...LIDS, 'MouthCorner', 'Cheek']), lids: false },
]

/** `lids`: the direction has smiling lids. Where it has not, the eyes shut a little more in their place. */
function withinCap(values: ChannelValues, name: FaceName, where: string, lids: boolean): void {
  const cap = SMILE_CAPS[SMILE_TIERS[name]!]
  const most = 1e-9
  // The more open of her two eyes: a wink shuts one of them.
  const shut = -Math.max(values.eyeOpenL ?? 0, values.eyeOpenR ?? 0)
  expect(values.mouthForm ?? 0, `${where} mouthForm`).toBeLessThanOrEqual(cap.mouthForm + most)
  expect(values.mouthOpen ?? 0, `${where} mouthOpen`).toBeLessThanOrEqual(cap.mouthOpen + most)
  expect(values.eyeSmile ?? 0, `${where} eyeSmile`).toBeLessThanOrEqual(cap.eyeSmile + most)
  expect(shut, `${where} eyes`).toBeLessThanOrEqual(cap.eyeShut + (lids ? 0 : 0.35 * cap.eyeSmile) + most)
  expect(values.cheek ?? 0, `${where} cheek`).toBeLessThanOrEqual(cap.cheek + most)
  expect(Math.abs(values.headZ ?? 0), `${where} headZ`).toBeLessThanOrEqual(cap.headZ + most)
}

describe('how far she smiles (PRO-1347)', () => {
  it('has a gentle everyday smile: her mouth shut and turned up by half, her eyes a little, almost no blush', () => {
    const { channels } = FACES.smile
    expect(channels.mouthOpen ?? 0).toBe(0)
    expect(channels.mouthForm).toBeLessThanOrEqual(0.5)
    expect(channels.mouthForm).toBeGreaterThanOrEqual(0.35)
    expect(channels.eyeSmile).toBeLessThanOrEqual(0.35)
    expect(channels.cheek).toBeLessThanOrEqual(0.1)
    expect(Math.abs(channels.headZ!)).toBeLessThanOrEqual(0.1)
    // Not quite even.
    expect(channels.cornerL).toBeGreaterThan(channels.cornerR ?? 0)
  })

  it('goes up from tier to tier, and none goes to the most of the art', () => {
    for (const key of ['mouthForm', 'mouthOpen', 'eyeSmile', 'cheek', 'headZ'] as const) {
      expect(SMILE_CAPS.daily[key], key).toBeLessThan(SMILE_CAPS.happy[key])
      expect(SMILE_CAPS.happy[key], key).toBeLessThan(SMILE_CAPS.delighted[key])
      expect(SMILE_CAPS.delighted[key], key).toBeLessThan(0.8)
    }
  })

  it.each(smiles)('%s stays within its tier, also in a direction that lacks a parameter', (name) => {
    for (const direction of DIRECTIONS)
      withinCap(resolveChannels(direction.core, FACES[name].channels, false), name, direction.name, direction.lids)
  })

  it.each(smiles)('%s: one side of her mouth stays within its own cap', (name) => {
    const cap = SMIRKS.includes(name) ? SMIRK_SIDE_CAP : SMILE_CAPS[SMILE_TIERS[name]!].mouthForm + LOPSIDED / 2
    for (const direction of DIRECTIONS)
      expect(side(resolveChannels(direction.core, FACES[name].channels, false)), direction.name).toBeLessThanOrEqual(cap + 1e-9)
  })

  it('has a shut mouth where a parted one would hide the smile: hope, relief, star eyes, and heart eyes', () => {
    for (const name of ['relieved', 'expectant', 'starEyes', 'heartEyes'] as const) {
      expect(FACES[name].channels.mouthOpen ?? 0, name).toBe(0)
      expect(FACES[name].channels.mouthForm, name).toBeGreaterThanOrEqual(0.35)
    }
    // Her eyes stay nearly open in relief.
    expect(FACES.relieved.channels.eyeOpenL).toBeGreaterThan(-0.2)
  })

  it('keeps her mouth shut while her eyes shine in an action, so that the smile shows there too', () => {
    const shining = sampleAction('starryEyes', ACTIONS.starryEyes.durationMs / 2)
    expect(shining.mouthOpen ?? 0).toBe(0)
    expect(shining.mouthForm).toBeGreaterThan(SMILE_CAPS.happy.mouthForm)
  })

  it('has a tier for every face that turns her mouth up, apart from those that say something else', () => {
    const untiered = FACE_NAMES.filter(name => SMILE_TIERS[name] === undefined && (FACES[name].channels.mouthForm ?? 0) >= 0.4)
    expect(untiered).toEqual(['shy', 'catPlead', 'drool'])
  })

  it('leaves the other faces as they were', () => {
    expect(FACES.shy.channels).toEqual({ cheek: 1, mouthForm: 0.4, gazeY: -0.4, eyeSquint: 0.35, browAngle: 0.5, headY: -0.25, headZ: -0.2, bodyX: -0.15 })
    expect(FACES.sleepy.channels).toEqual({ eyeOpenL: -0.7, eyeOpenR: -0.7, browY: -0.3, eyeSquint: 0.2, browAngle: 0.3, headY: -0.3, headZ: 0.2 })
    expect(FACES.surprised.channels).toEqual({ eyeOpenL: 0.1, eyeOpenR: 0.1, ballForm: -0.35, mouthOpen: 0.45, mouthO: 0.4, browY: 0.8, browAngle: 0.3, headY: 0.2, lean: -0.2 })
    expect(FACES.angry.channels).toEqual({ eyeOpenL: -0.1, eyeOpenR: -0.1, mouthForm: -0.5, browY: -0.8, eyeForm: 0.6, browAngle: -0.8, eyeSquint: 0.1, headY: -0.15, lean: 0.2 })
  })

  it.each(ACTION_NAMES)('%s: no smile of an action goes past the delighted tier, and no lid past a happy one', (name: ActionName) => {
    for (let at = 0; at <= ACTIONS[name].durationMs; at += 16) {
      for (const values of [sampleAction(name, at), sampleAction(name, at, true), sampleFace(name, at)]) {
        expect(values.mouthForm ?? 0).toBeLessThanOrEqual(SMILE_CAPS.delighted.mouthForm + 1e-9)
        expect(values.eyeSmile ?? 0).toBeLessThanOrEqual(SMILE_CAPS.happy.eyeSmile + 1e-9)
        expect(side(values)).toBeLessThanOrEqual(SMIRK_SIDE_CAP + 1e-9)
      }
    }
  })

  it.each(ACTION_NAMES)('%s: a smile that it brings has the comic flower only when it is a delighted one', (name: ActionName) => {
    const { cues, durationMs } = ACTIONS[name]
    for (const [at, cue] of cues ?? []) {
      if (cue.mark !== 'flower')
        continue
      // A cue names no face: the smile that comes with it is read off the tracks, once it has had time to come in.
      const mouths = Array.from({ length: 20 }, (_, step) => at * durationMs + step * 16)
        .flatMap(ms => [sampleAction(name, ms).mouthForm ?? 0, sampleFace(name, ms).mouthForm ?? 0])
      expect(Math.max(...mouths)).toBeGreaterThan(SMILE_CAPS.happy.mouthForm)
    }
  })

  it('brings a smile in slower than another face, and goes past nothing', () => {
    const share = (name: FaceName) => {
      const performer = createPerformer({ random: () => 0.5 })
      performer.step(0)
      performer.setFace(name, 0, { holdMs: 60_000 })
      const at: number[] = []
      for (let ms = 16; ms <= 1500; ms += 16)
        at.push((performer.step(ms).values.browY ?? 0) / FACES[name].channels.browY!)
      return { early: at[8]!, most: Math.max(...at) }
    }
    expect(share('smile').early).toBeLessThan(share('angry').early - 0.15)
    expect(share('smile').most).toBeLessThanOrEqual(1.001)
  })

  it('keeps the comic flower for the delighted', () => {
    for (const name of FACE_NAMES) {
      const marks = FACE_SYMBOLS[name]
      if (!('none' in marks) && marks.includes('flower'))
        expect(SMILE_TIERS[name], name).toBe('delighted')
    }
  })

  it('keeps the cat mouth and the slit eyes that were asked for, and the star eyes', () => {
    expect(DRAWN_FACES.catSmile).toMatchObject({ mouth: 'cat', eyes: 'slit' })
    expect(DRAWN_FACES.starEyes).toMatchObject({ eyes: 'star' })
  })
})

describe('how often she smiles how much (PRO-1347)', () => {
  const tables = {
    triggers: Object.values(TRIGGERS).map(trigger => trigger.candidates),
    petting: Object.values(PETTING).flat(),
  }

  it.each(Object.entries(tables))('%s: most of the smiles of the day are the everyday one', (_, rows) => {
    const tiers = rows.flat().flatMap(item => (item.face !== undefined && SMILE_TIERS[item.face] !== undefined ? [SMILE_TIERS[item.face]] : []))
    expect(tiers.filter(tier => tier === 'daily').length / tiers.length).toBeGreaterThan(0.5)
    expect(tiers.filter(tier => tier === 'delighted').length / tiers.length).toBeLessThanOrEqual(0.3)
  })

  it('picks the delighted ones now and then, and lets them go soon', () => {
    for (const row of [...tables.triggers, ...tables.petting]) {
      for (const item of row) {
        if (item.face !== undefined && SMILE_TIERS[item.face] === 'delighted')
          expect(item.holdMs, item.face).toBeLessThanOrEqual(DELIGHTED_HOLD_MS)
      }
    }
    for (const step of DRAWN_SCENES.flatMap(scene => scene.steps))
      expect(step.ms).toBeLessThanOrEqual(DELIGHTED_HOLD_MS)
  })
})
