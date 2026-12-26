import type { ActionName } from '../../shared/performances'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, ACTION_NAMES, FACE_NAMES, GROOVE_MOVES } from '../../shared/performances'
import { createBreath } from './breath'
import { limitsOf } from './gesture'
import { createGroove } from './groove'
import { pushPhysics } from './inertia'
import { createPerformer } from './performer'

const FIXED = { random: () => 0.5 }
const DT = 1000 / 60
const AXES = [
  ['headX', 'ParamAngleX', 15, 120],
  ['headY', 'ParamAngleY', 12, 120],
  ['headZ', 'ParamAngleZ', 12, 90],
] as const

function model() {
  const values: Record<string, number> = {}
  const core = {
    getParameterValueById: (id: string) => values[id] ?? 0,
    setParameterValueById: (id: string, value: number) => { values[id] = value },
  }
  const performer = createPerformer(FIXED)
  return { core, values, performer }
}

// Start each move two beats early so even a short action plays over a full beat.
const moves = GROOVE_MOVES.map((move) => {
  const groove = createGroove()
  groove.set({ move, level: 1, relax: 1 })
  return Array.from({ length: 48 + Math.ceil((Math.max(...Object.values(ACTION_MS)) + 600) / DT) }, (_, i) => {
    if (i % 48 === 0)
      groove.sync({ in: 0, period: 400, accent: 1, size: 1 }, i * DT)
    return groove.step(i * DT).values
  }).slice(48)
})

describe('the final head angles (PRO-1434)', () => {
  it.each(ACTION_NAMES)('%s with every face, beat, speech and breath', (action) => {
    for (const face of FACE_NAMES) {
      const actor = createPerformer(FIXED)
      actor.setSpeaking(true)
      actor.setFace(face, 0)
      actor.play(action, 0)
      const breath = createBreath(FIXED)
      const layers = moves.map((track, index) => ({ ...model(), track, move: GROOVE_MOVES[index], last: [0, 0, 0], speedWas: [0, 0, 0] }))
      for (let i = 0; i * DT < ACTION_MS[action] + 600; i++) {
        const now = i * DT
        const frame = actor.step(now).values
        const air = breath.step(now, { face, mayShift: true })!
        for (const { core, values, performer, track, move, last, speedWas } of layers) {
          // As in the stage, add the beat before writing the front model (+/-30 degrees), then the breath.
          for (const [key, id] of AXES) {
            const sum = (frame[key] ?? 0) + (track[i][key] ?? 0)
            values[id] = 30 * (Math.min(1, Math.max(-1, sum)) + (key === 'headY' ? air.headY : 0))
          }
          values.ParamBodyAngleZ = 0
          performer.limitPose(core, now, undefined)
          for (const [axis, [, id, most, speed]] of AXES.entries()) {
            const angle = values[id]
            const velocity = (angle - last[axis]) * 1000 / DT
            const acceleration = (velocity - speedWas[axis]) * 1000 / DT
            if (!(Math.abs(angle) <= most && Math.abs(velocity) <= speed + 1e-6 && Math.abs(acceleration) <= 2 * speed / 0.045))
              throw new Error(`${face} + ${move} at ${now} ms: ${id} ${angle} deg, ${velocity} deg/s, ${acceleration} deg/s^2`)
            speedWas[axis] = velocity
            last[axis] = angle
          }
        }
      }
    }
  })

  it('eases starts, reversals and stops at uneven frame rates and advances only once per fade frame', () => {
    const { performer, core, values } = model()
    const other = model()
    let now = 0
    let angle = 0
    let speed = 0
    let previousDt = 0
    for (let i = 0; i < 100; i++) {
      const dt = [8, 17, 33, 50][i % 4]
      values.ParamAngleZ = i < 12 ? 30 : i < 24 ? -30 : 0
      now += dt
      performer.limitPose(core, now, undefined)
      performer.limitPose(other.core, now, undefined)
      expect(other.values.ParamAngleZ).toBe(values.ParamAngleZ)
      const next = (values.ParamAngleZ - angle) * 1000 / dt
      expect(Math.abs(next)).toBeLessThanOrEqual(90)
      if (i > 0)
        expect(Math.abs(next - speed) * 2000 / (dt + previousDt)).toBeLessThanOrEqual(4000)
      speed = next
      angle = values.ParamAngleZ
      previousDt = dt
    }
    expect(angle).toBeCloseTo(0)
  })

  it('compresses large tilts progressively and respects the tighter pose, including a locked head', () => {
    const held = (z: number, pose: Parameters<typeof limitsOf>[0]) => {
      const { performer, core, values } = model()
      for (let i = 0; i < 60; i++) {
        values.ParamAngleZ = z
        values.ParamBodyAngleZ = 0
        performer.limitPose(core, i * DT, limitsOf(pose))
      }
      return values.ParamAngleZ
    }
    const middle = held(15, 'standing')
    const far = held(30, 'standing')
    expect(far).toBeGreaterThan(middle)
    expect(far).toBeLessThan(2 * middle)
    expect(held(30, 'giggle')).toBeLessThanOrEqual(6)
    expect(held(30, 'cheeks')).toBe(0)
  })

  it('lets the shoulders and hair trail the visible tilt, then restores the raw input', () => {
    const { performer, core, values } = model()
    const physics = Object.assign(core, {
      getParameterCount: () => 1,
      getParameterIndex: (id: string) => id === 'ParamAngleZ' ? 0 : -1,
      getParameterMaximumValue: () => 30,
    })
    for (let i = 0; i < 12; i++) {
      values.ParamAngleZ = 30
      values.ParamBodyAngleZ = 0
      performer.limitPose(core, i * DT, undefined)
    }
    const tilt = values.ParamAngleZ
    expect(values.ParamBodyAngleZ).toBeGreaterThan(0)
    expect(values.ParamBodyAngleZ).toBeLessThan(tilt * 0.09)
    values.ParamAngleZ = -30
    const restore = pushPhysics(physics, { side: 0, up: 0 })
    expect(values.ParamAngleZ).toBe(tilt)
    restore()
    expect(values.ParamAngleZ).toBe(-30)
  })

  function range(action: ActionName, id: string) {
    const { performer, core, values } = model()
    performer.play(action, 0)
    const angles = []
    for (let now = 0; now < ACTION_MS[action]; now += DT) {
      const frame = performer.step(now).values
      for (const [key, parameter] of AXES)
        values[parameter] = 30 * (frame[key] ?? 0)
      values.ParamBodyAngleZ = 0
      performer.limitPose(core, now, undefined)
      angles.push(values[id])
    }
    return { min: Math.min(...angles), max: Math.max(...angles) }
  }

  it.each([
    ['idle', 0], ['music', 0], ['sway', 0], ['seat', 0], ['idle', 180], ['music', 180], ['seat', 180],
  ] as const)('keeps a held puzzled tilt through %s weight transfer and its edges (face at frame %i)', (kind, start) => {
    const { core, performer, values } = model()
    const reference = model()
    const breath = createBreath(FIXED)
    const groove = createGroove()
    performer.step(0)
    reference.performer.step(0)
    // Start just before the first idle transfer at 22 seconds.
    breath.step(0, { face: undefined, mayShift: true })
    let previous = 0
    let moved = false
    let ended = false
    for (let i = 0; i < 600; i++) {
      const at = i * DT
      if (i === start) {
        for (const actor of [performer, reference.performer])
          actor.setFace('puzzled', at, { holdMs: 15000 })
      }
      if (i === 90) {
        if (kind === 'sway')
          performer.play('sway', at)
        if (kind === 'music' || kind === 'seat')
          groove.set({ move: kind === 'seat' ? 'seat' : 'sway', level: 1, relax: 0 })
      }
      if (i === 360)
        groove.set({ move: 'none', level: 0, relax: 0 })
      groove.sync({ in: 1000 - at % 1000, period: 500, accent: 0, size: 1 }, at)
      const air = breath.step(20000 + at, { face: i >= start ? 'puzzled' : undefined, mayShift: kind === 'idle' && i < 360 })
      const frame = performer.step(at)
      const shift = (air?.shift ?? 0) + (frame.body.shift ?? 0) + (groove.step(at).body.shift ?? 0)
      moved ||= Math.abs(shift) > 1
      ended ||= moved && i > 450 && !shift
      values.ParamAngleZ = (frame.values.headZ ?? 0) * 30
      reference.values.ParamAngleZ = (reference.performer.step(at).values.headZ ?? 0) * 30
      reference.performer.limitPose(reference.core, at, undefined)
      const roll = kind === 'seat' ? shift : 0
      performer.limitPose(core, at, undefined, shift ? roll : undefined)
      if (i === start && start > 0)
        expect(Math.abs(shift)).toBeGreaterThan(0.5)
      if (i > start + 70) {
        expect(reference.values.ParamAngleZ).toBeGreaterThan(6)
        expect(Math.abs(roll + values.ParamAngleZ - reference.values.ParamAngleZ)).toBeLessThanOrEqual(1)
        expect(Math.abs(roll + values.ParamAngleZ - previous)).toBeLessThan(0.5)
      }
      previous = roll + values.ParamAngleZ
    }
    expect(moved && ended).toBe(true)
  })

  it('compensates only the yaw that remains when a raised hand limits the turn', () => {
    const { performer, core, values } = model()
    for (let i = 0; i < 60; i++) {
      values.ParamBodyAngleX = 8
      values.ParamAngleZ = 0
      performer.limitPose(core, i * DT, { ParamBodyAngleX: 0 }, 0)
    }
    expect(values.ParamBodyAngleX).toBe(0)
    expect(values.ParamAngleZ).toBe(0)
  })

  it('counters the seat and model yaw without stacking body and head rolls', () => {
    const { performer, core, values } = model()
    for (let at = 0; at < 6000; at += DT) {
      const tilt = 1.7 * Math.sin(at * Math.PI / 1000)
      values.ParamBodyAngleX = 8 * Math.cos(at * Math.PI / 1000)
      values.ParamAngleZ = 12
      values.ParamBodyAngleZ = 10
      performer.limitPose(core, at, undefined, tilt)
      expect(values.ParamBodyAngleZ).toBe(0)
      if (at > 400)
        expect(Math.abs(tilt + values.ParamAngleZ - 0.23 * values.ParamBodyAngleX - 12 * Math.tanh(0.7))).toBeLessThan(0.5)
    }
  })

  it('keeps the two tilts distinct, the nod deep and the shake two-sided', () => {
    expect(range('tiltLeft', 'ParamAngleZ').min).toBeLessThanOrEqual(-8)
    expect(range('tiltRight', 'ParamAngleZ').max).toBeGreaterThanOrEqual(8)
    expect(range('nod', 'ParamAngleY').min).toBeLessThan(-7)
    const shake = range('shake', 'ParamAngleX')
    expect(shake.min).toBeLessThan(-8)
    expect(shake.max).toBeGreaterThan(8)
  })
})
