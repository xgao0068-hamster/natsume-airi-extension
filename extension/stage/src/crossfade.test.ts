import type { FadeFilter, FadeLayer } from './crossfade'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { crossfadeDuration, Crossfader, isThrowSwitch, QUICK_CROSSFADE_MS, QUICK_LEAD_MS, swapWeight, TURN_LEAD_MS, TURN_RISE_MS, turnAlignment } from './crossfade'
import { parseMultiAngleManifest } from './multi-angle'
import { POSE_IDS, POSES } from './pose'

function setUp() {
  const filter: FadeFilter & { destroyed: boolean } = {
    opacity: 1,
    resolution: 1,
    destroyed: false,
    destroy() {
      filter.destroyed = true
    },
  }
  const layer = (visible = false): FadeLayer => ({ visible, filters: null, deltaTime: 40 })
  const [first, second, third] = [layer(true), layer(), layer()]
  const all = [first, second, third]
  const fader = new Crossfader<FadeLayer>(filter)
  const visible = () => all.filter(item => item.visible)
  /** How solid a model is on the screen. */
  const opacity = (item: FadeLayer) => (!item.visible ? 0 : Array.isArray(item.filters) ? filter.opacity : 1)
  const start = (incoming: FadeLayer, ms = 90, resolution = 4) => fader.start(incoming, visible(), ms, resolution)
  return { filter, fader, first, second, third, all, visible, opacity, start }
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

  it.each(POSE_IDS)('%s: keeps full coverage and never draws a second silhouette at 60 Hz', (pose) => {
    const file = new URL(`../${POSES[pose].manifestPath}`, import.meta.url)
    const manifest = parseMultiAngleManifest(JSON.parse(readFileSync(file, 'utf8')))
    const { first, second, fader, opacity, start } = setUp()
    start(second, crossfadeDuration(manifest.crossfadeMs, false))
    let overlap = 0
    for (let frame = 0; frame <= 12; frame++) {
      const old = opacity(first)
      const next = opacity(second)
      expect(next + (1 - next) * old).toBe(1)
      if (old > 0 && next > 0)
        overlap++
      fader.step(1000 / 60)
    }
    expect(overlap).toBe(0)
    expect([opacity(first), opacity(second)]).toEqual([0, 1])
  })
})

describe('a change from one model to another (PRO-1235)', () => {
  it('keeps the one below solid until the new one on top is solid, and then takes it away', () => {
    const { fader, first, second, opacity, start } = setUp()
    start(second)
    expect([opacity(first), opacity(second)]).toEqual([1, 0])
    for (let at = 16; at < 90; at += 16) {
      expect(fader.step(16)).toBe(false)
      expect(opacity(first)).toBe(1)
      expect(opacity(second)).toBeGreaterThan(0)
      expect(opacity(second)).toBeLessThan(1)
    }
    expect(fader.step(16)).toBe(true)
    expect([opacity(first), opacity(second)]).toEqual([0, 1])
    expect(fader.fading).toBe(false)
  })

  it('does not run the time of a hidden model in its first frame', () => {
    const { second, start } = setUp()
    start(second)
    expect(second.deltaTime).toBe(0)
  })

  it('changes the two places when she goes back to the one before, so nothing gets see-through', () => {
    const { fader, first, second, opacity, start } = setUp()
    start(second)
    fader.step(30)
    const before = opacity(second)
    start(first)
    expect(opacity(second)).toBe(1)
    expect(opacity(first)).toBeCloseTo(1 - before)
    fader.step(90)
    expect([opacity(first), opacity(second)]).toEqual([1, 0])
  })

  it.each([[20, 'first'], [70, 'second']] as const)('keeps one solid model below a third one, after %i ms', (ms, solid) => {
    const setup = setUp()
    const { fader, third, opacity, start, visible } = setup
    start(setup.second)
    fader.step(ms)
    start(third)
    expect(visible()).toHaveLength(2)
    expect(opacity(setup[solid])).toBe(1)
    expect(opacity(third)).toBe(0)
  })

  it('leaves no filter after many changes in a row, and always has a solid model', () => {
    const { fader, all, opacity, start, visible } = setUp()
    for (let turn = 1; turn <= 40; turn += 1) {
      start(all[(turn * 7 + Math.floor(turn / 3)) % all.length]!)
      fader.step((turn * 13) % 50)
      expect(Math.max(...all.map(opacity))).toBe(1)
      expect(all.filter(item => item.filters !== null).length).toBeLessThanOrEqual(1)
    }
    fader.step(200)
    expect(all.filter(item => item.filters !== null)).toHaveLength(0)
    expect(visible()).toHaveLength(1)
  })

  it('gives the filter the resolution of the canvas, at the start and when it changes', () => {
    const { filter, fader, second, start } = setUp()
    start(second, 90, 4)
    expect(filter.resolution).toBe(4)
    fader.setResolution(2)
    expect(filter.resolution).toBe(2)
  })

  it('cuts at once when the time is 0', () => {
    const { fader, first, second, opacity, start } = setUp()
    start(second, 0)
    expect([opacity(first), opacity(second), fader.fading]).toEqual([0, 1, false])
  })

  it('takes the filter off and destroys it at the end of the stage', () => {
    const { filter, fader, second, start } = setUp()
    start(second)
    fader.dispose()
    expect(second.filters).toBeNull()
    expect(filter.destroyed).toBe(true)
  })
})

describe('the time of a change (PRO-1235)', () => {
  it('is short when she is thrown, flies, is caught, and lands', () => {
    for (const [from, to] of [['held', 'air'], ['air', 'air'], ['air', 'held'], ['air', 'landing'], ['air', 'standing'], ['air', 'sitting']] as const)
      expect(isThrowSwitch(from, to), `${from} ${to}`).toBe(true)
    expect(QUICK_CROSSFADE_MS).toBeLessThanOrEqual(80)
    expect(crossfadeDuration(90, true)).toBe(QUICK_CROSSFADE_MS)
    expect(crossfadeDuration(0, true)).toBe(0)
  })

  it('stays the usual one otherwise', () => {
    for (const [from, to] of [['standing', 'standing'], ['standing', 'held'], ['held', 'sitting'], ['sitting', 'standing']] as const)
      expect(isThrowSwitch(from, to), `${from} ${to}`).toBe(false)
    expect(crossfadeDuration(90, false)).toBe(90)
  })
})
