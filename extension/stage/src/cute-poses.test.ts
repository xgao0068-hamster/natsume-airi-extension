/**
 * The four cute poses (PRO-1351), as far as the stage decides them without a model: their suites, what their
 * curves write, how they give way, and how she goes into and out of them. The parameters of the models
 * themselves are checked with the other gestures in `pose.test.ts`.
 */
import type { GestureName } from '../../shared/performances'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, folderOf, GESTURE_NAMES, isCute } from '../../shared/performances'
import { MAX_DIP } from './figure-motion'
import { afterLoad, gestureValues, limitsOf, playedAction, SWAP_SINK } from './gesture'
import { ACTIONS, MOTION_CHANNELS } from './performance-data'
import { createPerformer } from './performer'
import { POSES } from './pose'
import { headOffsetOf, parsePoseAnchors, poseChinInWindow } from './pose-anchors'

const CUTE = ['cheeks', 'rubEye', 'crouchWatch', 'cheer'] as const

/** The ranges of the parameters, from the wiring note of the art. */
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  ParamCheeksTilt: [-1, 1],
  ParamCheeksL: [-1, 1],
  ParamCheeksR: [-1, 1],
  ParamCheeksGaze: [0, 1],
  ParamRubEyeStroke: [-1, 1],
  ParamRubEyeOpen: [0, 1],
  ParamRubEyeWrist: [-1, 1],
  ParamRubEyeTilt: [0, 1],
  ParamCrouchSway: [-1, 1],
  ParamCrouchTilt: [-1, 1],
  ParamCrouchGaze: [0, 1],
  ParamCrouchGrip: [0, 1],
  ParamCheerRaise: [0, 1],
  ParamCheerToe: [0, 1],
  ParamCheerWrist: [-1, 1],
  ParamCheerSmile: [0, 1],
}

const read = (path: string) => JSON.parse(readFileSync(new URL(`../models/natsume/${path}`, import.meta.url), 'utf8'))

/** The frames of a play from `from` to `to`, one each 10 ms. */
function frames(performer: ReturnType<typeof createPerformer>, from: number, to: number) {
  return Array.from({ length: Math.floor((to - from) / 10) + 1 }, (_, index) => performer.step(from + index * 10))
}

describe('the suites of the cute poses', () => {
  it('are the four, at the paths of the art', () => {
    expect(GESTURE_NAMES.filter(isCute)).toEqual(CUTE)
    expect(CUTE.map(folderOf)).toEqual(['cheeks', 'rubEye', 'crouch', 'cheer'])
    for (const name of CUTE) {
      const folder = folderOf(name)
      expect(POSES[name].manifestPath).toBe(`models/natsume/${folder}/multi-angle-switch.json`)
      expect(read(`${folder}/multi-angle-switch.json`).angles).toMatchObject([{ switch_id: 0, model3: `00_front/natsume_${folder}.model3.json` }])
    }
  })

  it('stand on the standing feet, and the squat has its head 752 pixels of the canvas lower', () => {
    const anchors = parsePoseAnchors(read('pose-anchors.json'))
    const fit = { scale: 0.1, x: 108, y: 200 }
    const pivot = { x: 1024, y: 1400 }
    const chin = (name: GestureName | 'standing') => poseChinInWindow(anchors, fit, pivot, name)!
    for (const name of CUTE) {
      // No pose is moved: its soles are where the standing soles are.
      expect(headOffsetOf(anchors, name)).toEqual([0, 0])
      expect(chin(name) - chin('standing'), name).toBeCloseTo(name === 'crouchWatch' ? 75.2 : 0)
    }
  })
})

describe('the curves of the cute poses', () => {
  it.each(CUTE)('%s: move the parameters of its art within their ranges, from rest to rest', (name) => {
    const ms = ACTION_MS[name]
    const most = new Map<string, number>()
    for (let at = 0; at <= ms; at += 16) {
      for (const { parameter, value } of gestureValues(name, at)) {
        const [low, high] = RANGES[parameter]!
        expect(value, `${parameter} at ${at}`).toBeGreaterThanOrEqual(low)
        expect(value, `${parameter} at ${at}`).toBeLessThanOrEqual(high)
        most.set(parameter, Math.max(most.get(parameter) ?? 0, Math.abs(value)))
      }
    }
    for (const [parameter, value] of most)
      expect(value, parameter).toBeGreaterThan(0.3)
    // While the pose comes and goes, nothing of it moves.
    for (const at of [0, 100, ms - 150, ms]) {
      for (const { parameter, value } of gestureValues(name, at))
        expect(value, `${parameter} at ${at}`).toBe(0)
    }
  })

  it.each(CUTE)('%s: has no move of her head or body beside them, and no bone to stretch', (name) => {
    expect(ACTIONS[name].body).toBeUndefined()
    expect(Object.keys(ACTIONS[name].tracks).filter(channel => MOTION_CHANNELS.has(channel as never))).toEqual([])
  })

  it('keep the head of the model still where the art turns it', () => {
    for (const name of ['cheeks', 'rubEye'] as const)
      expect(limitsOf(name)).toMatchObject({ ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 })
    expect(limitsOf('crouchWatch')).toMatchObject({ ParamAngleZ: 0, ParamBodyAngleZ: 0 })
    // Her smile in the cheer is a shut one.
    expect(limitsOf('cheer')).toMatchObject({ ParamMouthOpenY: 0 })
  })
})

describe('when a cute pose gives way to her older action', () => {
  const OLDER = { cheeks: 'tiltLeft', rubEye: 'yawning', crouchWatch: 'tiltRight', cheer: 'hop' } as const

  it.each(CUTE)('%s: seated, turned away, or with reduced motion', (name) => {
    expect(playedAction(name, 'standing', true)).toBe(name)
    expect(playedAction(name, 'sitting', true)).toBe(OLDER[name])
    expect(playedAction(name, 'standing', false)).toBe(OLDER[name])
    expect(playedAction(name, 'standing', true, true)).toBe(OLDER[name])
  })

  it.each(CUTE)('%s: where its model did not load, and nothing where it took too long', (name) => {
    expect(afterLoad(name, true, false)).toBe(name)
    expect(afterLoad(name, false, false)).toBe(OLDER[name])
    expect(afterLoad(name, true, true)).toBeUndefined()
    expect(afterLoad(name, false, true)).toBeUndefined()
  })

  it('leaves the other gestures as they were', () => {
    expect(playedAction('wave', 'standing', true, true)).toBe('wave')
    expect(afterLoad('shush', false, false)).toBe('shush')
  })
})

describe('the way into and out of a cute pose', () => {
  it('plays by the same clock each time', () => {
    for (const random of [0, 0.999]) {
      const performer = createPerformer({ random: () => random })
      performer.step(0)
      performer.play('cheer', 0)
      expect(performer.step(900).gesture).toEqual({ name: 'cheer', elapsedMs: 900 })
    }
  })

  it('takes her farther down for the squat than for a hand, and never too far', () => {
    const deepest = (name: (typeof CUTE)[number]) => {
      const performer = createPerformer({ random: () => 0.5 })
      performer.step(0)
      performer.play(name, 0)
      return Math.max(...frames(performer, 10, 400).map(frame => frame.body.dip ?? 0))
    }
    expect(deepest('cheeks')).toBeCloseTo(SWAP_SINK)
    expect(deepest('crouchWatch')).toBeCloseTo(0.07)
    expect(deepest('crouchWatch')).toBeLessThanOrEqual(MAX_DIP)
  })

  it('gets up before its time when told to, with the change hidden, and leaves no art', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('crouchWatch', 0, true)
    frames(performer, 10, 3000)
    performer.end('crouchWatch', 3000)
    const down = frames(performer, 3010, 3110)
    expect(down.every(frame => frame.gesture?.name === 'crouchWatch' && frame.swapping)).toBe(true)
    expect(down.at(-1)!.body.dip).toBeCloseTo(0.07)
    expect(down.at(-1)!.values.eyeOpenL).toBe(-1)
    const after = frames(performer, 3120, 5000)
    expect(after.every(frame => frame.gesture === undefined)).toBe(true)
    expect(after.at(-1)!.body.dip ?? 0).toBe(0)
  })

  it('ends nothing but the action of that name', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('wave', 0)
    performer.step(500)
    performer.end('crouchWatch', 500)
    expect(performer.step(1000).gesture?.name).toBe('wave')
  })

  it.each(['held', 'sitting'] as const)('drops the art at once when her body is %s', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('crouchWatch', 0)
    performer.step(2000)
    performer.dropGesture(2000)
    expect(performer.step(2010).gesture).toBeUndefined()
  })
})
