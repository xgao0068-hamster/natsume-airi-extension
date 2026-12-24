import type { Affine } from './mesh-deform'

import { describe, expect, it } from 'vitest'

import { CALM_MS, createMotionMeter, createSlowGate, motionPartOf } from './motion-speed'

const AS_IS: Affine = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }

/** Points of a mesh, each moved by `by` to the right. */
const mesh = (by: number): Float32Array => Float32Array.from({ length: 18 }, (_, i) => i % 2 === 0 ? i + by : i)

describe('how far her points go in a frame (PRO-1275)', () => {
  it('says the farthest move of a followed point, in the window', () => {
    const meter = createMotionMeter()
    const model = {}
    meter.begin()
    meter.add(model, 0, mesh(0), AS_IS)
    // Nothing was seen before.
    expect(meter.farthest().far).toBe(0)
    meter.begin()
    meter.add(model, 0, mesh(0.5), { ...AS_IS, a: 1, d: 2 })
    // The points stand twice as far down: the last followed one, at 17, went that far.
    expect(meter.farthest().far).toBeCloseTo(17)
    meter.begin()
    meter.add(model, 0, mesh(2), { ...AS_IS, d: 2 })
    expect(meter.farthest().far).toBeCloseTo(1.5)
  })

  it('keeps the meshes and the models apart', () => {
    const meter = createMotionMeter()
    const [one, other] = [{}, {}]
    meter.begin()
    meter.add(one, 0, mesh(0), AS_IS)
    meter.add(other, 0, mesh(100), AS_IS)
    meter.add(one, 1, mesh(50), AS_IS)
    meter.begin()
    meter.add(one, 0, mesh(1), AS_IS)
    meter.add(other, 0, mesh(100), AS_IS)
    meter.add(one, 1, mesh(50), AS_IS)
    expect(meter.farthest().far).toBeCloseTo(1)
  })

  it('gives no speed to a mesh that was away for a frame', () => {
    const meter = createMotionMeter()
    const model = {}
    meter.begin()
    meter.add(model, 0, mesh(0), AS_IS)
    meter.begin()
    meter.begin()
    meter.add(model, 0, mesh(40), AS_IS)
    expect(meter.farthest().far).toBe(0)
  })
})

describe('her eyes and mouth apart from the rest (PRO-1275)', () => {
  it('tells the meshes of the face by their names', () => {
    expect(['ArtMeshIridesL', 'ArtMeshEyelashR2', 'ArtMeshEyebrowL', 'ArtMeshEyeCloseR', 'ArtMeshMouthOpen', 'ArtMeshToothT', 'ArtMeshTongue'].map(motionPartOf))
      .toEqual(Array.from({ length: 7 }, () => 'face'))
    expect(['ArtMeshFace', 'ArtMeshFrontHairL', 'ArtMeshEarsR', 'ArtMeshBottomwear3'].map(motionPartOf))
      .toEqual(Array.from({ length: 4 }, () => 'body'))
  })

  it('keeps a quick eyelid out of how fast her body goes, and names the fastest mesh of each', () => {
    const meter = createMotionMeter()
    const model = {}
    const frame = (body: number, face: number) => {
      meter.begin()
      meter.add(model, 3, mesh(body), AS_IS, 'body')
      meter.add(model, 7, mesh(face), AS_IS, 'face')
    }
    frame(0, 0)
    frame(0.25, 6)
    expect(meter.farthest('body')).toEqual({ far: expect.closeTo(0.25), drawable: 3 })
    expect(meter.farthest('face')).toEqual({ far: expect.closeTo(6), drawable: 7 })
    frame(0.25, 6)
    expect(meter.farthest('body')).toEqual({ far: 0, drawable: undefined })
  })
})

describe('the rest rate for what is slow (PRO-1275)', () => {
  it('takes a while of being slow, and no time of being fast', () => {
    const gate = createSlowGate()
    expect(gate.step(10, 0)).toBe(false)
    expect(gate.step(10, CALM_MS - 1)).toBe(false)
    expect(gate.step(10, CALM_MS)).toBe(true)
    expect(gate.step(200, CALM_MS + 16)).toBe(false)
    expect(gate.step(10, CALM_MS + 32)).toBe(false)
  })

  it('does not go to and fro at the edge of a pixel in a frame', () => {
    const gate = createSlowGate()
    gate.step(10, 0)
    expect(gate.step(10, CALM_MS)).toBe(true)
    // Under a pixel a frame: still slow. Between the two limits it does not become slow again either.
    expect(gate.step(58, CALM_MS + 33)).toBe(true)
    expect(gate.step(61, CALM_MS + 66)).toBe(false)
    expect(gate.step(50, CALM_MS + 99)).toBe(false)
    expect(gate.step(50, CALM_MS * 3)).toBe(false)
  })

  it('takes a swing that stands for a moment where it turns as fast', () => {
    const gate = createSlowGate()
    let slow = false
    // Peaks of 120 pixels a second, with a turn about every half second.
    for (let ms = 0; ms < 3000; ms += 16)
      slow ||= gate.step(Math.abs(Math.sin(ms / 1000 * 6)) * 120, ms)
    expect(slow).toBe(false)
  })

  it('counts a speed that is not a number as fast', () => {
    const gate = createSlowGate()
    gate.step(0, 0)
    gate.step(0, CALM_MS)
    expect(gate.step(Number.NaN, CALM_MS + 16)).toBe(false)
  })
})
