import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { PETTING } from '../../main/life/petting'
import { DAILY_SCENES, sulkScene, WAKE_SCENE } from '../../main/life/scenes'
import { ACTION_MS, GESTURE_NAMES, GESTURES } from '../../shared/performances'
import { clampHead, GESTURE_KEEP_MS, GESTURE_LATE_MS, gesturesToRelease, headLimitsOf, isLateGesture, swingValue, wantedPoseOf } from './gesture'
import { createPerformer } from './performer'
import { POSES, PRELOAD_POSE_IDS } from './pose'
import { headOffsetOf, parsePoseAnchors, poseChinInWindow } from './pose-anchors'

describe('the pose of a gesture (PRO-1237)', () => {
  it('has an action and a suite for each gesture, and preloads none of them', () => {
    expect(GESTURE_NAMES).toEqual(['wave', 'chin', 'hips'])
    for (const name of GESTURE_NAMES) {
      expect(ACTION_MS[name]).toBe(GESTURES[name].ms)
      expect(POSES[name].manifestPath).toBe(`models/natsume/${name}/multi-angle-switch.json`)
      expect(PRELOAD_POSE_IDS).not.toContain(name)
    }
  })

  it('has its head where the standing head is', () => {
    const anchors = parsePoseAnchors(JSON.parse(readFileSync(new URL('../models/natsume/pose-anchors.json', import.meta.url), 'utf8')))
    const fit = { scale: 0.1, x: 108, y: 200 }
    const pivot = { x: 1024, y: 1400 }
    for (const name of GESTURE_NAMES) {
      expect(headOffsetOf(anchors, name)).toEqual([0, 0])
      expect(poseChinInWindow(anchors, fit, pivot, name)).toBe(poseChinInWindow(anchors, fit, pivot, 'standing'))
    }
  })

  it('shows only while she stands and faces the front, and the body comes first', () => {
    expect(wantedPoseOf('standing', 'wave', true)).toBe('wave')
    expect(wantedPoseOf('standing', undefined, true)).toBe('standing')
    expect(wantedPoseOf('standing', 'wave', false)).toBe('standing')
    expect(wantedPoseOf('held', 'wave', true)).toBe('carry')
    expect(wantedPoseOf('sitting', 'chin', true)).toBe('sit')
    expect(wantedPoseOf('air', 'hips', true)).toBe('standing')
    expect(wantedPoseOf('landing', 'hips', true)).toBe('standing')
  })

  it('is over when its model took too long', () => {
    expect(isLateGesture(1000, 1000 + GESTURE_LATE_MS)).toBe(false)
    expect(isLateGesture(1000, 1001 + GESTURE_LATE_MS)).toBe(true)
  })

  it('is what the performer plays, until it ends, another action comes, or it is dropped', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('wave', 0)
    expect(performer.step(100).gesture).toEqual({ name: 'wave', elapsedMs: 100 })
    expect(performer.step(ACTION_MS.wave + 1).gesture).toBeUndefined()

    performer.play('chin', 4000)
    performer.play('blink', 4100)
    expect(performer.step(4200).gesture?.name).toBe('chin')
    performer.play('nod', 4300)
    expect(performer.step(4400).gesture).toBeUndefined()

    performer.play('hips', 6000)
    performer.dropGesture(6100)
    expect(performer.step(6200).gesture).toBeUndefined()

    performer.play('nod', 8000)
    performer.dropGesture(8100)
    expect(performer.step(8200).values.headY).toBeDefined()
  })
})

describe('what a gesture moves (PRO-1237)', () => {
  it('waves the hand over and back in each period, and less with reduced motion', () => {
    const period = GESTURES.wave.swing.periodMs
    expect(swingValue('wave', 0)).toEqual({ parameter: 'ParamWave', value: 0 })
    expect(swingValue('wave', period * 0.147)!.value).toBeCloseTo(1)
    expect(swingValue('wave', period * 1.347)!.value).toBeCloseTo(-1)
    expect(swingValue('wave', period * 0.147, true)!.value).toBeCloseTo(0.35)
    expect(swingValue('hips', 100)).toBeUndefined()
  })

  it('keeps the head within the limits of the chin on the hand, and leaves the other poses alone', () => {
    const values: Record<string, number> = { ParamAngleX: 28, ParamAngleY: -20, ParamAngleZ: 4 }
    const core = {
      getParameterValueById: (id: string) => values[id]!,
      setParameterValueById: (id: string, value: number) => { values[id] = value },
    }
    clampHead(core, headLimitsOf('standing'))
    clampHead(core, headLimitsOf('wave'))
    expect(values).toEqual({ ParamAngleX: 28, ParamAngleY: -20, ParamAngleZ: 4 })
    clampHead(core, headLimitsOf('chin'))
    expect(values).toEqual({ ParamAngleX: 15, ParamAngleY: -12, ParamAngleZ: 4 })
  })
})

describe('the release of a gesture (PRO-1237)', () => {
  it('keeps the last one for a while, and drops the others at once', () => {
    const idle = [{ name: 'wave', usedAt: 1000 }, { name: 'hips', usedAt: 5000 }] as const
    expect(gesturesToRelease(idle, 6000)).toEqual(['wave'])
    expect(gesturesToRelease(idle, 6000, true)).toEqual(['hips', 'wave'])
    expect(gesturesToRelease([idle[1]], 5000 + GESTURE_KEEP_MS - 1)).toEqual([])
    expect(gesturesToRelease([idle[1]], 5000 + GESTURE_KEEP_MS)).toEqual(['hips'])
  })
})

describe('where the gestures come in her own life (PRO-1237)', () => {
  const actionsOf = (name: string) => DAILY_SCENES.find(scene => scene.name === name)!.steps.map(step => step.action)

  it('waves when you are back, has her chin on her hand while she thinks, and her hands on her hips after a throw', () => {
    // She waves, and then she hops for joy before she can stop it.
    expect(WAKE_SCENE.steps.slice(-2).map(step => step.action)).toEqual(['wave', 'hopTwice'])
    expect(actionsOf('idea')).toContain('chin')
    expect(actionsOf('daydream')).toContain('chin')
    expect(sulkScene(1).steps.at(-1)).toMatchObject({ facing: 0, action: 'hips' })
  })

  it('has her hands on her hips as one answer to many taps in a row', () => {
    for (const part of ['head', 'body'] as const)
      expect(PETTING[part][2].map(item => item.action)).toContain('hips')
  })
})
