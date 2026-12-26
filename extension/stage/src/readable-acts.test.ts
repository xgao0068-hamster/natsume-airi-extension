import { describe, expect, it } from 'vitest'

import { ACTION_MS } from '../../shared/performances'
import { gestureValues } from './gesture'
import { createGroove, DISPLAY_LEAD_MS } from './groove'
import { createSeatSwing } from './pendulum'
import { ACTIONS } from './performance-data'
import { sampleAction, sampleBody } from './performer'

const standing = ['shiver', 'recoil', 'sway', 'lookAround', 'bow', 'hairFlick', 'stretch', 'bigStretch', 'wave', 'puffChest', 'squirm', 'nodOff', 'stepDance'] as const

describe('readable actions (PRO-1436)', () => {
  it.each(['sway', 'dizzySway', 'stepDance', 'squirm', 'lookAround', 'wave', 'hiccup', 'yawning'] as const)('%s changes sides without rolling at the waist', (name) => {
    const { tracks, body } = ACTIONS[name]
    expect(tracks.headZ).toBeUndefined()
    expect(tracks.bodyZ).toBeUndefined()
    expect(body?.sway).toBeUndefined()
    expect(body?.bend).toBeUndefined()
    const shifts = body!.shift!.map(([, degrees]) => degrees)
    expect(Math.min(...shifts)).toBeLessThan(0)
    expect(Math.max(...shifts)).toBeGreaterThan(0)
  })

  it.each(standing)('%s keeps both feet planted and the head within twelve degrees', (name) => {
    for (const key of ['x', 'tilt', 'bend', 'lift', 'sink'] as const)
      expect(ACTIONS[name].body?.[key], key).toBeUndefined()
    for (const [, roll] of ACTIONS[name].tracks.headZ ?? [])
      expect(Math.abs(roll) * 30 * 1.1).toBeLessThanOrEqual(12)
  })

  it('shivers in shrinking strokes, recoils once and looks both ways', () => {
    const across = (name: typeof standing[number], t: number) => {
      const body = sampleBody(name, ACTION_MS[name] * t)
      return body.sway ?? body.shift ?? 0
    }
    const shakes = [0.17, 0.27, 0.37, 0.47, 0.57].map(t => across('shiver', t))
    for (const [i, value] of shakes.slice(1).entries())
      expect(value * shakes[i]!).toBeLessThan(-10)
    expect(Math.abs(shakes[4]!)).toBeLessThan(Math.abs(shakes[0]!))
    expect(across('recoil', 0.32)).toBeGreaterThan(9)
    for (const [name, far] of [['lookAround', 0.66], ['sway', 0.4], ['stepDance', 0.31]] as const)
      expect(across(name, 0.2) * across(name, far), name).toBeLessThan(-4)
  })

  it('leads the bow with the torso, holds it and follows it up with the chin', () => {
    const at = (t: number) => sampleAction('bow', t * ACTION_MS.bow)
    expect(at(0.22).lean).toBeGreaterThan(Math.abs(at(0.22).headY!))
    expect(at(0.52).lean).toBeGreaterThan(0.9)
    expect(at(0.8).lean).toBeLessThan(Math.abs(at(0.8).headY!))
  })

  it('reserves time for the hair to settle and the hands to gather and release', () => {
    expect(ACTION_MS.hairFlick).toBeGreaterThanOrEqual(1500)
    expect(gestureValues('wave', 340)[0]!.value).toBeLessThan(0.5)
    const reach = (t: number) => gestureValues('bigStretch', ACTION_MS.bigStretch * t)[0]!.value
    expect(reach(0.1)).toBe(0)
    expect(reach(0.5)).toBe(1)
    expect(reach(0.85)).toBeGreaterThan(0.15)
  })

  it('puts a grounded tap and alternating shoulders on the beat at nod strength', () => {
    for (const move of ['tap', 'shoulder'] as const) {
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0 })
      groove.sync({ in: 0, period: 600, size: 1, accent: 0 }, 0)
      for (let at = 0; at < 2400; at += 10) {
        const { body, values } = groove.step(at)
        expect(body.lift ?? 0).toBe(0)
        expect(body.x ?? 0).toBe(0)
        if ([1200, 1800].includes(at + DISPLAY_LEAD_MS))
          expect(Math.abs((move === 'tap' ? values.headY : body.shift) ?? 0)).toBeGreaterThan(0.45)
      }
    }
  })

  it('keeps swinging between pushes and crosses centre at most once on release', () => {
    const seat = createSeatSwing()
    seat.set(true, false, 0)
    const read = (from: number) => Array.from({ length: 90 }, (_, i) => seat.step(from + i * 40))
    const idle = read(3200)
    expect(Math.max(...idle)).toBeGreaterThan(1.5)
    expect(Math.min(...idle)).toBeLessThan(-1.5)
    seat.set(false, false, 6800)
    const tail = read(6800).filter(Boolean)
    expect(tail.filter((angle, i) => i && angle * tail[i - 1]! < 0).length).toBeLessThanOrEqual(1)
    expect(seat.active).toBe(false)
  })
})
