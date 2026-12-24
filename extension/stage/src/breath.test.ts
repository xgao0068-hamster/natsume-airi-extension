import type { FaceName } from '../../shared/performances'
import type { BreathFrame } from './breath'

import { describe, expect, it } from 'vitest'

import { breathShape, createBreath, DOZE_AFTER_MS, writeBreath } from './breath'

const FIXED = { random: () => 0.5 }
/** With the middle of the chance, the first move of her weight comes at this time. */
const FIRST_SHIFT_MS = 22_000

/** The frames from 0 to `until`, ten a second, which is enough for a breath. */
function record(until: number, face: (at: number) => FaceName | undefined = () => undefined, options: { reducedMotion?: boolean } = {}, mayShift = (_at: number) => true) {
  const breath = createBreath({ ...FIXED, ...options })
  const frames: Array<BreathFrame & { at: number }> = []
  for (let at = 0; at <= until; at += 100)
    frames.push({ at, ...breath.step(at, { face: face(at), mayShift: mayShift(at) })! })
  return frames
}

/** How many times the chest went in between two times. */
function breaths(frames: ReturnType<typeof record>, from: number, to: number): number {
  return frames.filter((frame, index) => frame.at >= from && frame.at <= to && frame.breath > 0.2 && frames[index - 1]!.breath <= 0.2).length
}

describe('the breath (PRO-1256)', () => {
  it('goes in faster than it goes out', () => {
    expect([breathShape(0), breathShape(0.4), breathShape(1)]).toEqual([0, 1, 0])
  })

  it('is quicker and shallower when she is tense, and slower and deeper when she dozes', () => {
    const calm = record(60_000)
    const tense = record(60_000, () => 'worried')
    const sleepy = record(60_000, () => 'sleepy')
    expect(breaths(calm, 20_000, 56_000)).toBeGreaterThan(8)
    expect(breaths(calm, 20_000, 56_000)).toBeLessThan(12)
    expect(breaths(tense, 20_000, 56_000)).toBeGreaterThan(16)
    const deepest = (frames: typeof calm, from: number, to: number) => Math.max(...frames.filter(frame => frame.at >= from && frame.at < to).map(frame => frame.breath))
    expect(deepest(tense, 20_000, 40_000)).toBeLessThan(deepest(calm, 20_000, 40_000))
    expect(deepest(sleepy, 0, DOZE_AFTER_MS)).toBeLessThan(0.96)
    expect(deepest(sleepy, 20_000, 40_000)).toBeGreaterThan(0.98)
  })

  it('changes its rhythm without a jump', () => {
    const frames = record(40_000, at => (Math.floor(at / 3000) % 2 === 0 ? 'worried' : 'sleepy'))
    for (let index = 1; index < frames.length; index += 1)
      expect(Math.abs(frames[index]!.breath - frames[index - 1]!.breath)).toBeLessThan(0.2)
  })

  it('moves her weight from one foot to the other now and then', () => {
    const frames = record(50_000)
    const at = (time: number) => frames.find(frame => frame.at === time)!
    expect(at(20_000).bodyZ).toBe(0)
    const first = at(FIRST_SHIFT_MS + 2000).bodyZ
    expect(Math.abs(first)).toBeCloseTo(0.13, 6)
    expect(at(2 * FIRST_SHIFT_MS + 2000).bodyZ).toBeCloseTo(-first, 6)
  })

  it('stands straight again when she may not move her weight, and does not move it with reduced motion', () => {
    const left = record(30_000, undefined, {}, time => time < 25_000)
    expect(left.at(-1)!.bodyZ).toBe(0)
    for (const frame of record(60_000, undefined, { reducedMotion: true })) {
      expect(frame.bodyZ).toBe(0)
      expect(frame.breath).toBeLessThan(0.25)
    }
  })

  it('can be turned off', () => {
    const breath = createBreath(FIXED)
    breath.enabled = false
    expect(breath.step(0, { face: undefined, mayShift: true })).toBeUndefined()
  })

  it('replaces the breath of the art and adds to the rest, as far as the model has the parameters', () => {
    const values = new Map([['ParamBreath', 0.9], ['ParamBustY', 0.1]])
    const ids = [...values.keys()]
    writeBreath({
      getParameterIndex: id => (ids.includes(id) ? ids.indexOf(id) : ids.length),
      getParameterCount: () => ids.length,
      getParameterMaximumValue: () => 10,
      setParameterValueById: (id, value) => { values.set(id, value) },
      addParameterValueById: (id, value) => { values.set(id, values.get(id)! + value) },
    }, { breath: 0.4, bust: 0.05, bodyY: 0.1, headY: 0.1, bodyZ: 0.1, headZ: 0.1 })
    expect([...values]).toEqual([['ParamBreath', 0.4], ['ParamBustY', 0.6]])
  })

  it('moves the weight by its own parameter on art that has one, and tilts the body on other art', () => {
    const written = (ids: string[]) => {
      const values = new Map<string, number>()
      writeBreath({
        getParameterIndex: id => (ids.includes(id) ? ids.indexOf(id) : ids.length),
        getParameterCount: () => ids.length,
        getParameterMaximumValue: () => 10,
        setParameterValueById: (id, value) => values.set(id, value),
        addParameterValueById: (id, value) => values.set(id, (values.get(id) ?? 0) + value),
      }, { breath: 0, bust: 0, bodyY: 0, headY: 0, bodyZ: 0.13, headZ: -0.05, weight: 1 })
      return Object.fromEntries(values)
    }
    expect(written(['ParamBodyAngleZ', 'ParamAngleZ', 'ParamWeightShift'])).toEqual({ ParamWeightShift: 1 })
    expect(written(['ParamBodyAngleZ', 'ParamAngleZ'])).toEqual({ ParamBodyAngleZ: 1.3, ParamAngleZ: -0.5 })
  })
})
