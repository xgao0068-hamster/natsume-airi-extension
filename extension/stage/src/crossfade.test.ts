import type { Layer } from './crossfade'

import { describe, expect, it } from 'vitest'

import { isThrowSwitch, QUICK_LEAD_MS, showOnly, swapWeight, TURN_LEAD_MS, TURN_RISE_MS, turnAlignment } from './crossfade'

function setUp() {
  const layer = (visible = false): Layer => ({ visible, deltaTime: 40 })
  const [first, second, third] = [layer(true), layer(), layer()]
  const all = [first, second, third]
  const visible = () => all.filter(item => item.visible)
  const start = (incoming: Layer) => showOnly(incoming, visible())
  return { first, second, third, all, visible, start }
}

describe('solid swaps (PRO-1435)', () => {
  it.each([TURN_LEAD_MS, QUICK_LEAD_MS, 0])('cuts at full blink and dip after %i ms, then rises', (lead) => {
    expect(swapWeight(-1, lead)).toBe(0)
    expect(swapWeight(lead * 0.8, lead)).toBe(1)
    expect(swapWeight(lead, lead)).toBe(1)
    expect(swapWeight(lead + TURN_RISE_MS / 2, lead)).toBeCloseTo(0.5)
    expect(swapWeight(lead + TURN_RISE_MS, lead)).toBe(0)
  })

  it('aligns the upper body and shoes through either side and back', () => {
    for (const yaw of [-90, -45, 45, 90]) {
      const out = turnAlignment(0, yaw)
      const back = turnAlignment(yaw, 0)
      expect(out.feet * yaw).toBeGreaterThan(0)
      expect(out.upper * yaw).toBeLessThan(0)
      expect(back.feet + out.feet).toBeCloseTo(0)
      expect(back.upper + out.upper).toBeCloseTo(0)
    }
    expect(turnAlignment(0, 180).feet).toBeCloseTo(0)
  })
})

describe('a change from one model to another (PRO-1235)', () => {
  it('shows the new one and hides the old one at once', () => {
    const { first, second, start, visible } = setUp()
    start(second)
    expect(visible()).toEqual([second])
    expect(first.visible).toBe(false)
  })

  it('does not run the time of a hidden model in its first frame', () => {
    const { second, start } = setUp()
    start(second)
    expect(second.deltaTime).toBe(0)
  })

  it('has only the last one on the screen after many changes in a row', () => {
    const { all, start, visible } = setUp()
    for (let turn = 1; turn <= 40; turn += 1) {
      const next = all[(turn * 7 + Math.floor(turn / 3)) % all.length]!
      start(next)
      expect(visible()).toEqual([next])
    }
  })
})

describe('the changes of a throw (PRO-1235)', () => {
  it('are those when she is thrown, flies, is caught, and lands', () => {
    for (const [from, to] of [['held', 'air'], ['air', 'air'], ['air', 'held'], ['air', 'landing'], ['air', 'standing'], ['air', 'sitting']] as const)
      expect(isThrowSwitch(from, to), `${from} ${to}`).toBe(true)
  })

  it('are no others', () => {
    for (const [from, to] of [['standing', 'standing'], ['standing', 'held'], ['held', 'sitting'], ['sitting', 'standing']] as const)
      expect(isThrowSwitch(from, to), `${from} ${to}`).toBe(false)
  })
})
