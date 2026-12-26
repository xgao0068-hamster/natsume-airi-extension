import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import type { TriggerName } from '../../shared/performances'

import { PETTING } from '../../main/life/petting'
import { DAILY_SCENES, sulkScene, WAKE_SCENE } from '../../main/life/scenes'
import { TRIGGERS } from '../../main/triggers'
import { ACT_NAMES, ACTION_MS, folderOf, GESTURE_NAMES, GESTURES } from '../../shared/performances'
import { SMILE_CAPS } from '../../shared/smile'
import { clampPose, GESTURE_KEEP_MS, GESTURE_LATE_MS, gesturesToRelease, gestureValues, isLateGesture, limitsOf, playedAction, sipMouthLimit, wantedPoseOf } from './gesture'
import { createPerformer, sampleAction } from './performer'
import { POSES, PRELOAD_POSE_IDS } from './pose'
import { headOffsetOf, parsePoseAnchors, poseChinInWindow } from './pose-anchors'

describe('the pose of a gesture (PRO-1237)', () => {
  it('has an action and a suite for each gesture, and preloads none of them', () => {
    expect(GESTURE_NAMES).toEqual(['wave', 'chin', 'hips', 'giggle', 'shush', 'readPaper', 'holdTea', 'bigStretch', 'curtsy', 'cheeks', 'rubEye', 'crouchWatch', 'cheer'])
    for (const name of GESTURE_NAMES) {
      expect(ACTION_MS[name]).toBe(GESTURES[name].ms)
      expect(POSES[name].manifestPath).toBe(`models/natsume/${folderOf(name)}/multi-angle-switch.json`)
      expect(PRELOAD_POSE_IDS).not.toContain(name)
    }
  })

  it('has its head where the standing head is', () => {
    const anchors = parsePoseAnchors(JSON.parse(readFileSync(new URL('../models/natsume/pose-anchors.json', import.meta.url), 'utf8')))
    const fit = { scale: 0.1, x: 108, y: 200 }
    const pivot = { x: 1024, y: 1400 }
    for (const name of GESTURE_NAMES) {
      expect(headOffsetOf(anchors, name)).toEqual([0, 0])
      // The squat is the one whose head is lower. `cute-poses.test.ts` has it.
      if (name !== 'crouchWatch')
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
  it('raises the hand, waves three times with decreasing reach and lowers it (PRO-1451)', () => {
    const wave = (at: number, id = 'ParamWave', reduced = false) =>
      gestureValues('wave', at, reduced).find(item => item.parameter === id)!.value
    expect(GESTURES.wave.ms).toBe(3400)
    expect(wave(340, 'ParamWaveRaise')).toBeCloseTo(0.41, 1)
    const beats = [810, 1090, 1370, 1650, 1930, 2210, 2490]
    for (const [i, at] of beats.entries()) {
      expect(wave(at, 'ParamWaveRaise')).toBeCloseTo(1, 3)
      expect(wave(at) * (-1) ** i).toBeGreaterThan(0.25)
      if (i > 0)
        expect(Math.abs(wave(at))).toBeLessThan(Math.abs(wave(beats[i - 1]!)))
    }
    expect(wave(3100, 'ParamWaveRaise')).toBeLessThan(0.5)
    // The strongest elbow stroke in the art covers 0.172 in one 60 Hz frame.
    for (let at = 16; at <= GESTURES.wave.ms; at += 16)
      expect(Math.abs(wave(at) - wave(at - 16)), `at ${at}`).toBeLessThan(0.172)
    expect(wave(810, 'ParamWave', true)).toBeCloseTo(wave(810) * 0.35, 6)
    expect(gestureValues('hips', 100)).toEqual([])
  })

  it.each(['wave', 'chin', 'hips'] as const)('keeps the head within the limits of %s, and leaves the standing pose alone', (name) => {
    const values: Record<string, number> = { ParamAngleX: 28, ParamAngleY: -20, ParamAngleZ: 4 }
    const core = {
      getParameterValueById: (id: string) => values[id]!,
      setParameterValueById: (id: string, value: number) => { values[id] = value },
    }
    clampPose(core, limitsOf('standing'))
    expect(values).toEqual({ ParamAngleX: 28, ParamAngleY: -20, ParamAngleZ: 4 })
    clampPose(core, limitsOf(name))
    expect(values).toEqual({ ParamAngleX: 15, ParamAngleY: -12, ParamAngleZ: 4 })
  })

  it('keeps her head from a far turn on the seat, and leaves her tilt there and the carried pose alone', () => {
    expect(limitsOf('sit')).toEqual({ ParamAngleX: 18 })
    expect(limitsOf('carry')).toBeUndefined()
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

const HANDS = ['giggle', 'shush', 'readPaper', 'holdTea', 'bigStretch'] as const

/** Every value of one parameter of a gesture, 30 times in a second from its start to its end. */
function walk(name: typeof HANDS[number], parameter: string, reducedMotion = false): number[] {
  return Array.from({ length: Math.floor(GESTURES[name].ms / 33) + 1 }, (_, i) =>
    gestureValues(name, Math.min(GESTURES[name].ms, i * 33), reducedMotion).find(item => item.parameter === parameter)!.value)
}

describe('the five gestures of the hands (PRO-1258)', () => {
  it('can each be asked for by itself, as an action of its own', () => {
    for (const name of HANDS)
      expect(ACT_NAMES).toContain(`action.${name}`)
  })

  it('move their part once, from rest to rest, and not over and over', () => {
    for (const name of HANDS) {
      for (const { parameter } of GESTURES[name].curves) {
        const values = walk(name, parameter)
        expect(values[0], `${name} ${parameter}`).toBe(0)
        expect(gestureValues(name, GESTURES[name].ms).find(item => item.parameter === parameter)!.value, `${name} ${parameter}`).toBe(0)
        expect(Math.max(...values.map(Math.abs)), `${name} ${parameter}`).toBeGreaterThan(0.3)
        // Past its end it stays there: it does not start again.
        expect(gestureValues(name, GESTURES[name].ms * 1.5).find(item => item.parameter === parameter)!.value).toBe(0)
      }
    }
  })

  it('keeps the parts of the picture within what the art can show', () => {
    expect(Math.max(...walk('holdTea', 'ParamTeaSip'))).toBe(1)
    const values: Record<string, number> = { ParamAngleX: 28, ParamAngleY: -28, ParamAngleZ: -28, ParamTeaSip: 1, ParamEyeBallX: 1 }
    const core = {
      getParameterValueById: (id: string) => values[id] ?? 0,
      setParameterValueById: (id: string, value: number) => { values[id] = value },
    }
    const after = (name: typeof HANDS[number]) => {
      Object.assign(values, { ParamAngleX: 28, ParamAngleY: -28, ParamAngleZ: -28, ParamTeaSip: 1, ParamEyeBallX: 1 })
      clampPose(core, limitsOf(name))
      return [values.ParamAngleX, values.ParamAngleY, values.ParamAngleZ, values.ParamTeaSip, values.ParamEyeBallX]
    }
    // The eyes go where they like.
    expect(after('giggle')).toEqual([6, -6, -6, 1, 1])
    expect(after('shush')).toEqual([6, -6, -6, 1, 1])
    expect(after('readPaper')).toEqual([12, -28, -12, 1, 1])
    expect(after('holdTea')).toEqual([6, -8, -6, 1, 1])
    expect(after('bigStretch')).toEqual([10, -10, -8, 1, 1])
  })

  it('brings the steam of the cup in and out, and shows none while the cup only fades', () => {
    const steam = walk('holdTea', 'ParamTeaSteam')
    expect(steam[0]).toBe(0)
    expect(steam.at(-1)).toBeLessThan(0.05)
    expect(Math.max(...steam)).toBeGreaterThan(0.95)
    for (let i = 1; i < steam.length; i += 1)
      expect(Math.abs(steam[i]! - steam[i - 1]!)).toBeLessThan(0.15)
    // The model starts with the steam on.
    expect(gestureValues('holdTea', undefined)).toEqual([{ parameter: 'ParamTeaSteam', value: 0 }])
    for (const name of HANDS.filter(item => item !== 'holdTea'))
      expect(gestureValues(name, undefined)).toEqual([])
    expect(gestureValues('wave', undefined)).toEqual([])
  })

  it('goes less of the way with reduced motion, but for the steam and the breath', () => {
    expect(Math.max(...walk('bigStretch', 'ParamStretch', true))).toBeCloseTo(0.35, 6)
    expect(Math.max(...walk('bigStretch', 'ParamBreath', true))).toBeCloseTo(1, 6)
    expect(Math.max(...walk('holdTea', 'ParamTeaSteam', true))).toBeGreaterThan(0.95)
    expect(Math.max(...walk('holdTea', 'ParamTeaSip', true))).toBeCloseTo(0.35)
    expect(Math.max(...walk('giggle', 'ParamGiggleRaise', true))).toBeCloseTo(0.35)
  })

  it('gives way to an older action while she sits or faces aside', () => {
    expect(playedAction('bigStretch', 'standing', true)).toBe('bigStretch')
    expect(playedAction('bigStretch', 'standing', false)).toBe('stretch')
    expect(playedAction('bigStretch', 'sitting', true)).toBe('stretch')
    expect(playedAction('bigStretch', 'held', true)).toBe('stretch')
    // No finger, page, or cup to be seen: the older action says it.
    expect((['shush', 'readPaper', 'holdTea'] as const).map(name => playedAction(name, 'sitting', true))).toEqual(['nod', 'lookDown', 'deepBreath'])
    expect(playedAction('holdTea', 'standing', true)).toBe('holdTea')
    // A laugh reads without the hand.
    expect(playedAction('giggle', 'sitting', true)).toBe('giggle')
    expect(playedAction('nod', 'sitting', false)).toBe('nod')
  })

  it('keeps the head of each inside its limits by its own move too', () => {
    for (const name of HANDS) {
      const limits: Readonly<Record<string, number>> = GESTURES[name].limits
      for (let at = 0; at <= ACTION_MS[name]; at += 33) {
        const sample = sampleAction(name, at)
        for (const [channel, id] of [['headX', 'ParamAngleX'], ['headY', 'ParamAngleY'], ['headZ', 'ParamAngleZ']] as const) {
          if (limits[id] !== undefined)
            expect(Math.abs(sample[channel] ?? 0) * 30, `${name} ${channel}`).toBeLessThanOrEqual(limits[id] + 1e-9)
        }
      }
    }
  })

  it('comes with its own face', () => {
    const at = (name: typeof HANDS[number], share: number) => sampleAction(name, share * ACTION_MS[name])
    expect(at('giggle', 0.5)).toMatchObject({ eyeSmile: SMILE_CAPS.happy.eyeSmile, cheek: SMILE_CAPS.happy.cheek })
    expect(at('bigStretch', 0.3)).toMatchObject({ eyeOpenL: -1, eyeOpenR: -1 })
    expect(at('readPaper', 0.5).headY).toBeLessThan(-0.25)
    expect(at('holdTea', 0.36).mouthO).toBeGreaterThan(0)
  })

  it('blows before the sip, closes her lips at contact and brings back the steam', () => {
    const tea = (ms: number) => Object.fromEntries(gestureValues('holdTea', ms).map(({ parameter, value }) => [parameter, value]))
    expect(tea(1872).ParamTeaSip).toBeCloseTo(0.87)
    expect(sampleAction('holdTea', 1872).mouthOpen).toBeGreaterThan(0)
    for (const ms of [2410, 2700, 3040]) {
      expect(tea(ms).ParamTeaSip).toBe(1)
      expect(tea(ms).ParamTeaSteam).toBeLessThanOrEqual(0.081)
      expect(sampleAction('holdTea', ms)).toMatchObject({ mouthOpen: 0, mouthO: 0, eyeOpenL: -0.5, eyeOpenR: -0.5 })
    }
    expect(tea(3980)).toMatchObject({ ParamTeaSip: 0, ParamTeaSteam: 1 })
  })

  it('limits speech as the cup approaches without muting it during a reduced lift', () => {
    expect(sipMouthLimit(0.35)).toBe(1)
    expect(sipMouthLimit(0.87)).toBeCloseTo(0.055)
    expect(sipMouthLimit(1)).toBe(0)
  })

  it('shakes the hand only while it covers the mouth', () => {
    for (let ms = 0; ms <= 3200; ms += 20) {
      const hand = Object.fromEntries(gestureValues('giggle', ms).map(({ parameter, value }) => [parameter, value]))
      if (hand.ParamGiggleHand !== 0)
        expect(hand.ParamGiggleRaise).toBe(1)
    }
    expect(Math.min(...walk('giggle', 'ParamGiggleHand'))).toBeLessThan(-0.3)
  })

  it('takes their part in what she does', () => {
    const actions = (name: TriggerName) => TRIGGERS[name].candidates.map(candidate => candidate.action)
    for (const name of ['praise', 'success', 'commandSucceeded'] as const) {
      expect(actions(name)).toContain('giggle')
      // It takes turns with the older ones.
      expect(actions(name).filter(action => action !== 'giggle').length).toBeGreaterThan(0)
    }
    expect(PETTING.head[1].map(item => item.action)).toContain('giggle')
    for (const [trigger, gesture] of [['hushed', 'shush'], ['schedule', 'readPaper'], ['readPaper', 'readPaper'], ['tea', 'holdTea'], ['sit', 'bigStretch']] as const)
      expect(new Set(actions(trigger)), trigger).toEqual(new Set([gesture]))
    const scenes = [...DAILY_SCENES, WAKE_SCENE].flatMap(scene => scene.steps.map(step => step.action))
    for (const name of ['readPaper', 'holdTea', 'bigStretch'])
      expect(scenes).toContain(name)
    expect(DAILY_SCENES.find(scene => scene.name === 'teaBreak')!.prefers).toEqual({ afternoon: 4 })
  })
})
