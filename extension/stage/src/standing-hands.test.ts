import type { MotionState } from './pose-motion'
import type { StandingHands } from './standing-hands'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, HAND_PARAMETERS } from '../../shared/performances'
import display from '../models/natsume/standing/00_front/natsume_front.cdi3.json'
import { createPerformer } from './performer'
import { canRaiseHands, coverLimits, writeStandingHands } from './standing-hands'

const make = (reducedMotion = false) => createPerformer({ random: () => 0.5, reducedMotion })
const second = ['lookAround', 'hairFlick', 'squirm', 'puffChest', 'hopTwice', 'stepDance'] as const
const names = ['yawning', 'sneeze', 'hiccup', 'huffStomp', 'starryEyes', 'recoil', 'jumpBack'] as const

function sample(hands: StandingHands) {
  const values: Record<string, number> = { ParamArmRSwing: 0.8, ParamArmLSwing: -0.7, ParamMouthOpenY: 0.6 }
  writeStandingHands({
    getParameterValueById: id => values[id],
    setParameterValueById: (id, value) => { values[id] = value },
  }, hands)
  return values
}

describe('standing hands', () => {
  it('holds both arms low, alternates wrists and lowers before the next action', () => {
    const player = make()
    for (let at = 0; at <= 600; at += 20)
      player.step(at, 1)
    const right = player.step(700, 1).hands!
    const left = player.step(1200, -1).hands!
    expect(right.phase).toBe(1)
    expect(left.phase).toBe(1)
    for (const side of ['L', 'R']) {
      expect(sample(right)[`ParamArm${side}Reach`]).toBeCloseTo(-0.8)
      const bank = `ParamHand${side}Bank`
      expect(sample(right)[bank] - sample(left)[bank]).toBeCloseTo(0.24)
    }
    player.play('wave', 1200)
    expect(player.step(1300, 1).hands?.phase).toBeLessThan(1)
    expect(player.step(1500, 1).hands).toBeUndefined()
    const wave = player.step(1650, 1)
    expect(wave.hands).toBeUndefined()
    expect(wave.gesture?.name).toBe('wave')
  })

  it('lowers on leaving the lively tier and has no dance hands while seated or with reduced motion', () => {
    const player = make()
    for (let at = 0; at <= 600; at += 20)
      player.step(at, 1)
    expect(player.step(650).hands?.name).toBe('stepDance')
    expect(player.step(950).hands).toBeUndefined()
    player.setStance('sit')
    expect(player.step(1000, 1).hands).toBeUndefined()
    expect(make(true).step(0, 1).hands).toBeUndefined()
  })

  it.each(['stepDance', 'hopTwice'] as const)('lets %s finish before lifting the groove arms again', (action) => {
    const player = make()
    player.play(action, 0)
    const at = ACTION_MS[action] * 0.9
    expect(player.step(at, 1).hands?.side).toBeUndefined()
    expect(player.dancing).toBe(true)
    const next = player.step(ACTION_MS[action] + 1000, 1)
    expect(player.dancing).toBe(false)
    expect(next.hands?.phase).toBeLessThan(0.3)
  })

  it('has both arms and all finger axes in the standing model', () => {
    const axes = new Set(display.Parameters.map(parameter => parameter.Id))
    for (const side of ['L', 'R'] as const) {
      for (const id of [`ParamArm${side}Shoulder`, `ParamArm${side}Elbow`, `ParamArm${side}Reach`, `ParamHand${side}Bank`, ...HAND_PARAMETERS[side]])
        expect(axes.has(id), id).toBe(true)
    }
  })

  it.each(second)('%s takes over only its own side and returns on interruption', (name) => {
    const player = make()
    player.play(name, 0)
    const at = ACTION_MS[name] * 0.5
    const hands = player.step(at).hands!
    expect(hands?.name).toBe(name)
    const values = sample(hands)
    const left = name !== 'lookAround' && name !== 'puffChest'
    const right = name !== 'hairFlick'
    expect(values.ParamArmLSwing).toBeCloseTo(left ? 0 : -0.7)
    expect(values.ParamArmRSwing).toBe(right ? 0 : 0.8)
    expect(values.ParamMouthOpenY).toBe(0.6)
    expect(values.ParamArmLReach !== undefined).toBe(left)
    expect(values.ParamArmRReach !== undefined).toBe(right)
    expect(Math.max(values.ParamArmLShoulder ?? 0, values.ParamArmRShoulder ?? 0)).toBeGreaterThan(0.15)
    player.play('wave', at)
    expect(player.step(at + 120).hands?.name).toBe(name)
    expect(player.step(at + 340).hands).toBeUndefined()
    expect(player.step(at + 450).gesture?.name).toBe('wave')
  })

  it.each(['lookAround', 'hairFlick'] as const)('%s centers at eye level on the way up and down', (name) => {
    for (const phase of [0.65, 0.9, 2.1, 2.35])
      expect(coverLimits({ name, phase })).toMatchObject({ ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 })
    expect(coverLimits({ name, phase: 1.5 })).toMatchObject({ ParamAngleX: 6, ParamAngleY: 3, ParamAngleZ: 3 })
    const values = sample({ name, phase: 1.5 })
    if (name === 'lookAround') {
      expect(values.ParamArmRReach).toBe(1)
      expect(values.ParamHandRBank).toBeGreaterThan(0.6)
    }
    else {
      expect(values.ParamArmLReach).toBeCloseTo(0.42)
      const player = make()
      player.play(name, 0)
      const kicks = Array.from({ length: 109 }, (_, i) => player.step(i * 1000 / 60))
        .filter(frame => frame.cues?.some(cue => (cue.hairKick ?? 0) < 0))
      expect(kicks).toHaveLength(1)
      expect(kicks[0].hands!.phase).toBeGreaterThan(1)
      expect(kicks[0].hands!.phase).toBeLessThan(1.6)
    }
  })

  it.each(['lookAround', 'hairFlick'] as const)('%s centers within the head speed limit, even on a fast stop', (name) => {
    for (const interrupt of [false, true]) {
      const player = createPerformer({ random: () => 0.999 })
      const axes = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']
      const values: Record<string, number> = {}
      const core = {
        getParameterValueById: (id: string) => values[id] ?? 0,
        setParameterValueById: (id: string, value: number) => { values[id] = value },
      }
      const dt = 1000 / 60
      player.play(name, 0)
      for (let i = 0; i * dt < ACTION_MS[name]; i++) {
        if (interrupt && i === Math.round(ACTION_MS[name] * 0.45 / dt))
          player.stop(i * dt)
        const { hands } = player.step(i * dt)
        const before = axes.map(core.getParameterValueById)
        // A sustained look beyond the limits of the hand pose.
        for (const id of axes)
          values[id] = 30
        player.limitPose(core, i * dt, hands && coverLimits(hands))
        for (const [k, id] of axes.entries())
          expect(Math.abs(values[id] - before[k]) * 60).toBeLessThanOrEqual(k === 2 ? 90.001 : 120.001)
      }
    }
  })

  it('keeps the two index fingers together and the chest hand on the right through either turn', () => {
    for (const name of ['squirm', 'puffChest'] as const) {
      const left = make()
      const right = createPerformer({ random: () => 0 })
      left.play(name, 0)
      right.play(name, 0)
      for (let i = 0; i <= 100; i++) {
        const ms = ACTION_MS[name] * (0.25 + i / 250)
        const a = sample(left.step(ms).hands!)
        const b = sample(right.step(ms / 0.9).hands!)
        expect(a.ParamArmRShoulder).toBeCloseTo(b.ParamArmRShoulder, 5)
        if (name === 'squirm') {
          expect(a.ParamHandRIndex).toBe(1)
          expect(a.ParamHandLIndex).toBe(1)
          expect(Math.abs(a.ParamArmLElbow - a.ParamArmRElbow)).toBeLessThan(0.002)
          expect(Math.abs(a.ParamArmLShoulder - a.ParamArmRShoulder)).toBeLessThan(0.001)
        }
        else {
          expect(a.ParamHandRShape).toBeCloseTo(0.32)
          expect(b.ParamHandLShape).toBeUndefined()
        }
      }
    }
  })

  it('raises both wrists at both jump peaks and alternates on all five footfalls in either direction', () => {
    for (const mirror of [false, true]) {
      for (const name of ['hopTwice', 'stepDance'] as const) {
        const player = createPerformer({ random: () => mirror ? 0 : 0.5 })
        player.play(name, 0)
        const samples = Array.from({ length: 500 }, (_, i) => player.step(i * 8))
        const height = (i: number) => samples[i].body[name === 'hopTwice' ? 'lift' : 'dip'] ?? 0
        const peaks = samples.filter((_, i) => i > 0 && i < samples.length - 1 && height(i) > 0.03 && height(i) > height(i - 1) && height(i) >= height(i + 1))
        expect(peaks).toHaveLength(name === 'hopTwice' ? 2 : 5)
        for (const [index, frame] of peaks.entries()) {
          const values = sample(frame.hands!)
          expect(values.ParamArmLReach).toBeCloseTo(-0.8)
          expect(values.ParamHandRBank).toBeGreaterThan(0.3)
          expect(values.ParamHandLBank).toBeLessThan(-0.3)
          if (name === 'hopTwice') {
            expect(values.ParamArmLShoulder).toBeGreaterThan(0.543)
            expect(values.ParamArmRShoulder).toBeGreaterThan(0.543)
          }
          else {
            const side = (mirror ? -1 : 1) * (index % 2 ? -1 : 1)
            expect((values.ParamArmLShoulder - values.ParamArmRShoulder) * side).toBeGreaterThan(0.07)
            expect(frame.body.shift! * side).toBeLessThan(-2)
          }
        }
      }
    }
  })

  it('keeps visible weight shifts and a deep last nod in the smallest play', () => {
    for (const name of ['stepDance', 'squirm', 'nodOff'] as const) {
      const player = createPerformer({ random: () => 0 })
      player.play(name, 0)
      const frames = Array.from({ length: 320 }, (_, i) => player.step(i * 16))
      const shifts = frames.map(frame => frame.body.shift ?? 0)
      if (name === 'nodOff') {
        // The last nod comes from the neck, with only a small knee dip.
        expect(Math.min(...frames.map(frame => frame.values.headY ?? 0))).toBeLessThan(-0.8)
        const depth = Math.max(...frames.map(frame => frame.body.dip ?? 0))
        expect(depth).toBeGreaterThan(0.025)
        expect(depth).toBeLessThan(0.035)
      }
      else
        expect(Math.max(...shifts) - Math.min(...shifts)).toBeGreaterThan(name === 'stepDance' ? 4.4 : 3.5)
    }
  })

  it.each(names)('%s reaches the authored grip and lets go', (name) => {
    const player = make()
    player.play(name, 0)
    const hands = player.step(ACTION_MS[name] * 0.54).hands
    expect(hands?.name).toBe(name)
    const values = sample(hands!)
    expect(values.ParamArmRSwing).toBe(0)
    expect(values.ParamMouthOpenY).toBe(0.6)
    for (const id of HAND_PARAMETERS.R)
      expect(values[id]).toBeDefined()
    if (name === 'huffStomp' || name === 'starryEyes') {
      expect(values.ParamHandRIndex).toBe(0)
      expect(values.ParamHandLThumb).toBe(0)
      expect(values.ParamArmLElbow).toBeGreaterThan(0.57)
    }
    else if (name === 'recoil' || name === 'jumpBack') {
      expect(values.ParamHandLSpread).toBeCloseTo(0.61)
      expect(values.ParamHandRIndex).toBeCloseTo(0.99)
      expect(values.ParamArmLShoulder).toBeGreaterThan(0.2)
    }
    else {
      expect(values.ParamArmLSwing).toBe(-0.7)
      expect(values.ParamHandLShape).toBeUndefined()
      expect(values.ParamArmRShoulder).toBeLessThan(-0.6)
      expect(coverLimits(hands!)).toMatchObject({ ParamAngleX: 6, ParamAngleY: 6, ParamAngleZ: 6 })
    }
    expect(player.step(ACTION_MS[name]).hands).toBeUndefined()
  })

  it('covers before opening the mouth and before the sneeze burst, and drops the fists on landing', () => {
    const player = make()
    player.play('yawning', 0)
    expect(player.step(600).values.mouthOpen).toBe(0)
    expect(player.step(680).hands?.phase).toBeGreaterThan(1)
    expect(player.step(1000).values.mouthOpen).toBeGreaterThan(0.7)
    expect(player.step(2150).values.mouthOpen).toBe(0)
    player.step(2800)
    player.play('sneeze', 3000)
    const burst = player.step(3000 + 0.54 * ACTION_MS.sneeze)
    expect(burst.cues?.some(cue => cue.burst)).toBe(true)
    expect(burst.hands?.phase).toBeGreaterThan(1)
    expect(burst.hands?.phase).toBeLessThan(2)
    player.step(6800)
    player.play('huffStomp', 7000)
    const elbow = (t: number) => sample(player.step(7000 + ACTION_MS.huffStomp * t).hands!).ParamArmRElbow
    expect(elbow(0.345)).toBeGreaterThan(elbow(0.43) + 0.004)
  })

  it('reverses the lift on stop and returns before another grip or a gesture, even on a tap', () => {
    const player = make()
    player.play('recoil', 0)
    const lifted = player.step(240).hands!
    player.stop(240)
    expect(player.step(240).hands).toEqual(lifted)
    expect(player.step(300).hands!.phase).toBeLessThan(lifted.phase)
    expect(player.step(500).hands).toBeUndefined()
    player.play('starryEyes', 500)
    player.step(1700)
    player.play('jumpBack', 1700)
    expect(player.step(1850).hands?.name).toBe('starryEyes')
    expect(player.step(1960).hands).toBeUndefined()
    expect(player.step(2600).hands?.name).toBe('jumpBack')
    player.play('wave', 2600, false, true, true)
    expect(player.step(2700).gesture).toBeUndefined()
    const wave = player.step(2860)
    expect(wave.hands).toBeUndefined()
    expect(wave.gesture?.name).toBe('wave')
  })

  it('finishes lowering when turning away and never picks up the grip mid-action', () => {
    const player = make()
    player.play('starryEyes', 0)
    player.step(1000)
    player.dropGesture(1000)
    expect(player.step(1120).hands?.phase).toBeLessThan(1)
    expect(player.step(1300).hands).toBeUndefined()
    expect(player.step(1800).hands).toBeUndefined()
  })

  it('cancels a queued grip when the body takes over, including a flight without its own model', () => {
    const player = make()
    player.play('starryEyes', 0)
    player.step(1000)
    player.play('jumpBack', 1000)
    player.dropGesture(1050, true)
    expect(player.step(1080).hands).toBeUndefined()
    expect(player.step(1700).hands).toBeUndefined()
  })

  it.each([...names, ...second])('%s keeps its body and face without hands outside a settled front or with reduced motion', (name) => {
    expect(canRaiseHands('standing', 0, true, false)).toBe(true)
    for (const state of ['sitting', 'held', 'air', 'landing'] as MotionState[])
      expect(canRaiseHands(state, 0, true, false)).toBe(false)
    for (const yaw of [-90, 45, 180])
      expect(canRaiseHands('standing', yaw, false, false)).toBe(false)
    expect(canRaiseHands('standing', 0, true, true)).toBe(false)
    expect(canRaiseHands('standing', 0, false, false)).toBe(false)
    for (const reduced of [false, true]) {
      const player = make(reduced)
      player.play(name, 0, false, reduced)
      const frame = player.step(ACTION_MS[name] * 0.54)
      expect(frame.hands).toBeUndefined()
      expect(Object.keys(frame.values).length).toBeGreaterThan(0)
    }
  })
})
