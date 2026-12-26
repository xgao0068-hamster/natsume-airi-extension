import type { MotionState } from './pose-motion'
import type { StandingHands } from './standing-hands'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, HAND_PARAMETERS } from '../../shared/performances'
import display from '../models/natsume/standing/00_front/natsume_front.cdi3.json'
import { createPerformer } from './performer'
import { canRaiseHands, coverLimits, writeStandingHands } from './standing-hands'

const make = (reducedMotion = false) => createPerformer({ random: () => 0.5, reducedMotion })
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
  it('has both arms and all finger axes in the standing model', () => {
    const axes = new Set(display.Parameters.map(parameter => parameter.Id))
    for (const side of ['L', 'R'] as const) {
      for (const id of [`ParamArm${side}Shoulder`, `ParamArm${side}Elbow`, ...HAND_PARAMETERS[side]])
        expect(axes.has(id), id).toBe(true)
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

  it.each(names)('%s keeps its body and face without hands outside a settled front or with reduced motion', (name) => {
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
