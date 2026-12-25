import type { ShadowInput } from './shadow'

import { describe, expect, it } from 'vitest'

import { createDeform, deformSpecOf, IDENTITY } from './figure-motion'
import { contactShadow, createShadowFade } from './shadow'

const BODY = { x: 58, y: 54, width: 100, height: 256 }
const WINDOW = { width: 216, height: 312 }

function standing(change: Partial<ShadowInput> = {}) {
  return contactShadow({
    support: 'feet',
    onBoard: false,
    surface: 'floor',
    body: BODY,
    seatY: undefined,
    transform: IDENTITY,
    pivot: { x: 108, y: 310 },
    deform: undefined,
    window: WINDOW,
    ...change,
  })!
}

describe('the contact shadow (PRO-1256)', () => {
  it('lies under her feet, inside the window', () => {
    const shadow = standing()
    expect(shadow.x).toBeCloseTo(108, 9)
    expect(shadow.y + shadow.height / 2).toBeLessThanOrEqual(WINDOW.height + 1e-9)
    expect(shadow.y).toBeGreaterThan(300)
    expect(shadow.width).toBeGreaterThan(BODY.width / 2)
    expect(shadow.height).toBeLessThan(shadow.width / 4)
  })

  it('gets smaller and fainter the higher she is, and stays on the ground', () => {
    const rest = standing()
    const low = standing({ transform: { ...IDENTITY, y: -10 } })
    const high = standing({ transform: { ...IDENTITY, y: -40 } })
    for (const [under, over] of [[low, rest], [high, low]] as const) {
      expect(under.width).toBeLessThan(over.width)
      expect(under.opacity).toBeLessThan(over.opacity)
      expect(under.y).toBeCloseTo(over.y, 9)
    }
  })

  it('gets wider and darker as a landing presses her down', () => {
    const pressed = standing({ transform: { ...IDENTITY, dip: BODY.height * 0.075 } })
    expect(pressed.width).toBeGreaterThan(standing().width * 1.15)
    expect(pressed.opacity).toBeGreaterThan(standing().opacity)
  })

  it('goes toward the side that she leans to, less far than her weight', () => {
    const deform = createDeform(deformSpecOf('feet', BODY, undefined), 0.2)!
    const weight = deform({ x: 108, y: BODY.y + BODY.height / 3 }).x
    const shadow = standing({ deform })
    expect(shadow.x).toBeGreaterThan(108.5)
    expect(shadow.x).toBeLessThan(weight)
  })

  it('is gone when she is behind the bottom edge', () => {
    expect(standing({ transform: { ...IDENTITY, y: BODY.height * 0.3 } }).opacity).toBe(0)
  })

  it('is flatter and stronger on the edge of a window than on the bottom of the screen', () => {
    const floor = standing()
    const ledge = standing({ surface: 'ledge' })
    expect(ledge.height / ledge.width).toBeLessThan(floor.height / floor.width)
    expect(ledge.opacity).toBeGreaterThan(floor.opacity)
  })

  it('lies on the seat when she sits, and turns with the board of the swing', () => {
    const sit = { support: 'seat' as const, seatY: 200, pivot: { x: 108, y: 200 }, transform: { ...IDENTITY, angle: 0.1 } }
    expect(standing(sit)).toMatchObject({ x: 108, y: 200, angle: 0 })
    expect(standing({ ...sit, onBoard: true })).toMatchObject({ x: 108, y: 200, angle: 0.1 })
  })

  it('is not there while she is held or in the air', () => {
    for (const support of ['grip', 'air'] as const)
      expect(standing({ support })).toBeUndefined()
  })

  it('comes and goes softly', () => {
    const fade = createShadowFade()
    const wanted = standing()
    expect(fade.step(wanted, 0)).toBeUndefined()
    const coming = fade.step(wanted, 90)!
    expect(coming.opacity).toBeGreaterThan(0)
    expect(coming.opacity).toBeLessThan(wanted.opacity)
    expect(fade.moving).toBe(true)
    let now = 90
    for (; now < 1000; now += 16)
      fade.step(wanted, now)
    expect(fade.step(wanted, now)!.opacity).toBe(wanted.opacity)
    expect(fade.moving).toBe(false)
    const going = fade.step(undefined, now + 16)!
    expect(going.opacity).toBeLessThan(wanted.opacity)
    for (now += 16; now < 2000; now += 16)
      fade.step(undefined, now)
    expect(fade.step(undefined, now)).toBeUndefined()
  })
})
