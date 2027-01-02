import type { GestureName } from '../../shared/performances'
import type { HandoverCore } from './handover'
import type { PoseId } from './pose'

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { showOnly } from './crossfade'
import { clampPose, limitsOf } from './gesture'
import { createHandover, headLimits, HEAD_EASE_DEG_PER_MS, placesOf, RELEASE_MS, SHARED_PARAMETERS, sharesPlace } from './handover'

const HANDS: readonly GestureName[] = ['giggle', 'shush', 'readPaper', 'holdTea', 'bigStretch']
const HEAD = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']
/** The frame of 60 Hz. */
const FRAME_MS = 1000 / 60
/** Two angles this near to each other show as one head, in degrees. */
const SAME = 0.01

/** A model whose own motion puts it at `own`. What is written to it lasts for one frame, as in the library. */
function model(pose: PoseId, own: Record<string, number>) {
  const layer = {
    pose,
    own,
    visible: false,
    deltaTime: 0,
    shown: {} as Record<string, number>,
  }
  return layer
}
type Fake = ReturnType<typeof model>

/** The frames of the scene: the bound on the head, then the one model on the screen, which changes with a cut. */
function scene(first: Fake) {
  const handover = createHandover<Fake>()
  let shown = first
  let wanted = first
  let now = 0
  first.visible = true

  const draw = (layer: Fake): void => {
    const values = { ...layer.own }
    const core: HandoverCore = {
      getParameterValueById: id => values[id] ?? 0,
      setParameterValueById: (id, value) => { values[id] = value },
    }
    clampPose(core, limitsOf(layer.pose))
    handover.write(core, layer, now)
    layer.shown = values
  }

  return {
    want(layer: Fake): void {
      wanted = layer
    },
    /** One frame. In the frame of a cut, it returns the model that she left. */
    frame(): Fake | undefined {
      now += FRAME_MS
      let left: Fake | undefined
      if (wanted !== shown && (limitsOf(wanted.pose) === undefined || handover.fits(headLimits(wanted.pose)))) {
        left = shown
        shown = wanted
        handover.begin()
        showOnly(shown, [left])
      }
      handover.ease(headLimits(wanted.pose, shown.pose), FRAME_MS)
      draw(shown)
      return left
    },
  }
}

/** The standing model far to one side, as when she looks after the pointer, and the idle motion of another time in the other. */
const AWAY = { ParamAngleX: 24, ParamAngleY: -17, ParamAngleZ: 11, ParamBodyAngleX: 3, ParamBodyAngleY: -2, ParamBodyAngleZ: 1.5, ParamBreath: 0.9, ParamArmLSwing: 0.4, ParamEyeLOpen: 1, ParamEyeROpen: 1 }
const OTHER = { ParamAngleX: -1.5, ParamAngleY: 1.7, ParamAngleZ: -2.3, ParamBodyAngleX: -1, ParamBodyAngleY: 1.2, ParamBodyAngleZ: -0.4, ParamBreath: 0.1, ParamArmLSwing: -0.2, ParamEyeLOpen: 0.2, ParamEyeROpen: 0.2 }

/**
 * Runs frames. It holds the head of the model on the screen to its limits, and the model of each cut to the angles of
 * the one that she left, apart from the eyes. It returns the count of cuts.
 */
function run(frames: number, stage: ReturnType<typeof scene>, watch: Fake[], seen: number[][]): number {
  let cuts = 0
  for (let index = 0; index < frames; index += 1) {
    const left = stage.frame()
    const visible = watch.filter(layer => layer.visible)
    expect(visible).toHaveLength(1)
    const front = visible[0]!
    seen.push(SHARED_PARAMETERS.map(id => front.shown[id] ?? 0))
    for (const [id, most] of Object.entries(limitsOf(front.pose) ?? {})) {
      if (HEAD.includes(id))
        expect(Math.abs(front.shown[id]!), `${front.pose} ${id}`).toBeLessThanOrEqual(most + SAME)
    }
    if (!left)
      continue
    cuts += 1
    for (const id of SHARED_PARAMETERS.filter(id => !id.startsWith('ParamEye')))
      expect(Math.abs((front.shown[id] ?? 0) - (left.shown[id] ?? 0)), id).toBeLessThanOrEqual(SAME)
  }
  return cuts
}

/** The most that the head of the picture moves from one frame to the next, in degrees. */
function step(seen: number[][]): number {
  let most = 0
  for (let index = 1; index < seen.length; index += 1) {
    for (let parameter = 0; parameter < HEAD.length; parameter += 1)
      most = Math.max(most, Math.abs(seen[index]![parameter]! - seen[index - 1]![parameter]!))
  }
  return most
}

describe('the change into and out of a gesture (PRO-1258)', () => {
  it.each(HANDS)('%s: the model of a cut takes the head and the body of the one before, in and out', (name) => {
    const standing = model('standing', AWAY)
    const gesture = model(name, OTHER)
    const stage = scene(standing)
    const seen: number[][] = []

    run(5, stage, [standing], seen)
    stage.want(gesture)
    expect(run(60, stage, [standing, gesture], seen)).toBe(1)
    // Afterwards it is where its own motion puts it, inside its limits.
    for (const id of SHARED_PARAMETERS) {
      const most = limitsOf(name)?.[id]
      const own = (OTHER as Record<string, number>)[id] ?? 0
      expect(gesture.shown[id], id).toBeCloseTo(most === undefined ? own : Math.max(-most, Math.min(most, own)), 6)
    }

    stage.want(standing)
    expect(run(60, stage, [standing, gesture], seen)).toBe(1)
    for (const id of SHARED_PARAMETERS)
      expect(standing.shown[id], id).toBeCloseTo((AWAY as Record<string, number>)[id] ?? 0, 6)

    // Nothing jumps: the head moves no faster than it comes into the limits, and the release is soft.
    // The eyes of the two differ here, which the eyelids of the stage hide.
    expect(step(seen)).toBeLessThanOrEqual(HEAD_EASE_DEG_PER_MS * FRAME_MS + 2)
  })

  it('goes from one gesture to another with the head inside both', () => {
    const standing = model('standing', AWAY)
    const stretch = model('bigStretch', { ParamAngleX: 9, ParamAngleZ: -7 })
    const hush = model('shush', OTHER)
    const stage = scene(standing)
    const seen: number[][] = []
    run(5, stage, [standing], seen)
    stage.want(stretch)
    run(60, stage, [standing, stretch], seen)
    stage.want(hush)
    expect(run(60, stage, [stretch, hush], seen)).toBe(1)
  })

  it('turns back right after a cut with no difference between the two', () => {
    const standing = model('standing', AWAY)
    const gesture = model('giggle', OTHER)
    const stage = scene(standing)
    const seen: number[][] = []
    run(5, stage, [standing], seen)
    stage.want(gesture)
    // On to the frame of the cut.
    let frames = 0
    while (!stage.frame())
      expect(frames += 1, 'the change starts').toBeLessThan(60)
    stage.want(standing)
    expect(run(60, stage, [standing, gesture], seen)).toBe(1)
  })

  it('starts at once when the head is inside already, and soon when it is not', () => {
    const inside = scene(model('standing', OTHER))
    inside.frame()
    inside.want(model('shush', OTHER))
    expect(inside.frame()).toBeDefined()

    const away = scene(model('standing', AWAY))
    away.frame()
    away.want(model('shush', OTHER))
    let waited = 0
    while (!away.frame())
      waited += FRAME_MS
    expect(waited).toBeGreaterThan(0)
    expect(waited).toBeLessThanOrEqual(300)
  })

  it('knows which models share the place of the head, and the tightest limits of those in play', () => {
    expect(sharesPlace('standing', 0)).toBe(true)
    expect(sharesPlace('shush', 0)).toBe(true)
    for (const [pose, direction] of [['standing', 1], ['sit', 0], ['carry', 0]] as const)
      expect(sharesPlace(pose, direction)).toBe(false)
    expect(headLimits('standing', 'standing')).toBeUndefined()
    expect(headLimits('bigStretch', 'standing', 'shush')).toEqual({ ParamAngleX: 6, ParamAngleY: 6, ParamAngleZ: 6 })
    expect(headLimits('holdTea')).toEqual({ ParamAngleX: 6, ParamAngleY: 8, ParamAngleZ: 6 })
  })
})

/** The parameter ids of the front model of a pose, in the order of the model. */
function idsOf(pose: PoseId): string[] {
  const folder = fileURLToPath(new URL(`../models/natsume/${pose}/00_front/`, import.meta.url))
  const file = readdirSync(folder).find(name => name.endsWith('.cdi3.json'))!
  return (JSON.parse(readFileSync(`${folder}${file}`, 'utf8')) as { Parameters: Array<{ Id: string }> }).Parameters.map(item => item.Id)
}

describe('a solid handover (PRO-1435)', () => {
  it('takes the last drawn head and matched physics without opening the new lids or carrying a stale pose', () => {
    const handover = createHandover<object>()
    const from = {}
    const to = {}
    const write = (key: object, now: number, shared: boolean, hair: string, value: number) => {
      const skirt = 'm36_simulation_ParamSimpresetskirt_1_3f721d413b'
      const shown: Record<string, number> = { [skirt]: value, [hair]: value, ParamAngleX: value, ParamEyeLOpen: value }
      handover.write({
        getParameterValueById: id => shown[id] ?? 0,
        setParameterValueById: (id, next) => { shown[id] = next },
      }, key, now, placesOf([hair, skirt], shared))
      return [shown.ParamAngleX, shown.ParamEyeLOpen, shown[hair], shown[skirt]]
    }
    write(from, 0, true, 'ParamFront_a', 1)
    handover.begin()
    expect(write(to, 16, true, 'ParamFront_b', 0)).toEqual([1, 0, 1, 1])
    expect(write(to, 16 + RELEASE_MS / 2, true, 'ParamFront_b', 0)).toEqual([0.5, 0, 0.5, 0.5])
    handover.begin()
    expect(write(from, 240, false, 'ParamFront_c', 0)).toEqual([0, 0, 0.5, 0.5])
    expect(write(from, 240 + RELEASE_MS, false, 'ParamFront_c', 0)).toEqual([0, 0, 0, 0])
  })
})

describe('the hair at a change into and out of a gesture (PRO-1258)', () => {
  const standing = placesOf(idsOf('standing'))
  const hair = (places: ReturnType<typeof placesOf>) => places.filter(place => /^Param(?:Front|Back)_/.test(place.id))

  it.each(HANDS)('%s: has a lock of its own for each lock of the standing pose, under other ids', (name) => {
    const places = placesOf(idsOf(name))
    expect(hair(standing).length).toBeGreaterThan(0)
    expect(hair(places).map(place => place.slot)).toEqual(hair(standing).map(place => place.slot))
    // Every other place of the gesture is one that the standing pose has too, such as the simulated skirt.
    expect(standing.map(place => place.slot)).toEqual(expect.arrayContaining(places.map(place => place.slot)))
    expect(places.map(place => place.slot)).toContain('ParamSimpresetskirt_1')
    expect(hair(places).map(place => place.id)).not.toEqual(hair(standing).map(place => place.id))
  })

  it('gives the new model the bangs and the simulated clothes of the one before, and lets go of them after', () => {
    const handover = createHandover<object>()
    const lower = {}
    const upper = {}
    const below = placesOf(['ParamFront_aaaaaa_1', 'ParamBack_bbbbbb_1', 'm36_simulation_ParamSimpresettop_1_3f721d413b'])
    const top = placesOf(['ParamFront_cccccc_1', 'ParamBack_dddddd_1', 'ParamBack_eeeeee_1', 'm37_simulation_ParamSimpresettop_1_0a1b2c3d4e'])
    const write = (values: Record<string, number>, key: object, nowMs: number, places: ReturnType<typeof placesOf>) => {
      const shown = { ...values }
      handover.write({ getParameterValueById: id => shown[id] ?? 0, setParameterValueById: (id, value) => { shown[id] = value } }, key, nowMs, places)
      return shown
    }
    const own = { ParamFront_cccccc_1: -0.5, ParamBack_dddddd_1: 0.2, ParamBack_eeeeee_1: 0.3, m37_simulation_ParamSimpresettop_1_0a1b2c3d4e: -0.1 }

    write({ ParamFront_aaaaaa_1: 0.7, ParamBack_bbbbbb_1: 0.9, m36_simulation_ParamSimpresettop_1_3f721d413b: 0.4 }, lower, 0, below)
    handover.begin()
    const cut = write(own, upper, 0, top)
    expect(cut.ParamFront_cccccc_1).toBe(0.7)
    expect(cut.m37_simulation_ParamSimpresettop_1_0a1b2c3d4e).toBe(0.4)
    // Another number of locks: there is no telling which is which.
    expect([cut.ParamBack_dddddd_1, cut.ParamBack_eeeeee_1]).toEqual([0.2, 0.3])

    const after = write(own, upper, RELEASE_MS, top)
    expect(after.ParamFront_cccccc_1).toBe(-0.5)
  })
})
