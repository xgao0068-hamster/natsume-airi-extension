import type { ClothLines, ClothState } from './cloth-field'
import type { Point } from './figure-motion'

import { describe, expect, it } from 'vitest'

import { CLOTH_LIMITS, clothLines, clothRuleOf, createClothDeform, measureCloth, NATSUME_CLOTH } from './cloth-field'
import { hairRuleOf } from './hair-field'

/** The places of the front model in a window of the design size. */
const LINES: ClothLines = { x: 108, half: 70, waist: 178, hem: 254, sole: 283, legs: 16, chin: undefined, hairSide: 0, bow: undefined }
/** A side direction: the long hair is to the right. */
const SIDE: ClothLines = { ...LINES, half: 51, legs: 14, chin: 135, hairSide: 1 }
const REST: ClothState = { puff: 0, sway: 0, hair: 0 }

const EXTREMES: ClothState[] = [-1, 1].flatMap(puff => [-9, 9].flatMap(sway => [-0.61, 0.61].map(hair => ({ puff, sway, hair }))))

function grid(step = 2): Point[] {
  const points: Point[] = []
  for (let x = 0; x <= 216; x += step) {
    for (let y = 0; y <= 312; y += step)
      points.push({ x, y })
  }
  return points
}

describe('the skirt that follows her (PRO-1256)', () => {
  it('touches no mesh at rest, or when it is off by too little to see', () => {
    expect(createClothDeform(LINES, REST, 1)).toBeUndefined()
    expect(createClothDeform(LINES, { puff: 0.01, sway: 0.1, hair: 0 }, 1)).toBeUndefined()
  })

  it('moves nothing above the waist and nothing under the soles', () => {
    for (const state of EXTREMES) {
      const deform = createClothDeform(LINES, state, 1)!
      for (const point of grid().filter(point => point.y <= LINES.waist || point.y >= LINES.sole))
        expect(deform(point)).toEqual(point)
    }
  })

  it('leaves her legs as good as still, and lifts none of them', () => {
    for (const state of EXTREMES) {
      const deform = createClothDeform(LINES, state, 1)!
      for (let y = LINES.hem; y < LINES.sole; y += 1) {
        const moved = deform({ x: LINES.x + 10, y })
        expect(moved.y).toBe(y)
        expect(Math.abs(moved.x - (LINES.x + 10))).toBeLessThanOrEqual(CLOTH_LIMITS.sway * 0.25 + 10 * CLOTH_LIMITS.flare + 1e-9)
      }
    }
  })

  it('blows the hem out and up in a fall, and presses it in and down on a landing', () => {
    const at = { x: LINES.x + 60, y: LINES.hem }
    const out = createClothDeform(LINES, { ...REST, puff: 1 }, 1)!(at)
    const pressed = createClothDeform(LINES, { ...REST, puff: -1 }, 1)!(at)
    expect(out.x).toBeGreaterThan(at.x + 4)
    expect(out.y).toBeLessThan(at.y - 3)
    expect(pressed.x).toBeLessThan(at.x - 4)
    expect(pressed.y).toBeGreaterThan(at.y + 3)
    // The other side goes the other way out.
    expect(createClothDeform(LINES, { ...REST, puff: 1 }, 1)!({ x: LINES.x - 60, y: LINES.hem }).x).toBeLessThan(LINES.x - 64)
  })

  it('moves no point farther than its limits, at the size of the window', () => {
    for (const scale of [1, 2]) {
      const lines: ClothLines = { ...SIDE, x: SIDE.x * scale, half: SIDE.half * scale, waist: SIDE.waist * scale, hem: SIDE.hem * scale, sole: SIDE.sole * scale, legs: SIDE.legs * scale, chin: SIDE.chin! * scale }
      const across = (CLOTH_LIMITS.sway + CLOTH_LIMITS.tips) * scale + lines.half * CLOTH_LIMITS.flare
      for (const state of EXTREMES) {
        const deform = createClothDeform(lines, state, scale)!
        for (const point of grid(4).map(point => ({ x: point.x * scale, y: point.y * scale }))) {
          const moved = deform(point)
          expect(Math.abs(moved.x - point.x)).toBeLessThanOrEqual(across + 1e-9)
          expect(Math.abs(moved.y - point.y)).toBeLessThanOrEqual(CLOTH_LIMITS.rise * scale + 1e-9)
        }
      }
    }
  })

  it('turns no triangle over: the map keeps a positive area everywhere', () => {
    const bowed: ClothLines = { ...LINES, bow: { x: 108, y: 165, radius: 9 } }
    for (const lines of [LINES, bowed, SIDE, { ...SIDE, hairSide: -1 as const }, { ...SIDE, hairSide: 0 as const }]) {
      for (const state of EXTREMES) {
        const deform = createClothDeform(lines, state, 1)!
        for (const point of grid(3)) {
          const h = 0.01
          const here = deform(point)
          const right = deform({ x: point.x + h, y: point.y })
          const down = deform({ x: point.x, y: point.y + h })
          const area = ((right.x - here.x) * (down.y - here.y) - (right.y - here.y) * (down.x - here.x)) / (h * h)
          expect(area).toBeGreaterThan(0.4)
        }
      }
    }
  })

  it('does not tear: points that are near stay near', () => {
    const deform = createClothDeform(SIDE, { puff: 1, sway: 9, hair: -0.61 }, 1)!
    for (const point of grid(3)) {
      const here = deform(point)
      for (const next of [{ x: point.x + 1, y: point.y }, { x: point.x, y: point.y + 1 }]) {
        const there = deform(next)
        expect(Math.hypot(there.x - here.x, there.y - here.y)).toBeLessThan(1.8)
      }
    }
  })

  it('swings the long hair of a side direction on its side only, and leaves the face and the body', () => {
    const deform = createClothDeform(SIDE, { ...REST, hair: -0.4 }, 1)!
    const tips = deform({ x: SIDE.x + 60, y: SIDE.hem })
    expect(tips.x).toBeGreaterThan(SIDE.x + 62)
    for (const point of [{ x: SIDE.x - 60, y: SIDE.hem }, { x: SIDE.x, y: 200 }, { x: SIDE.x + 60, y: SIDE.chin! - 1 }])
      expect(deform(point)).toEqual(point)
    // The front has its hair from `hair-field.ts`, so the pendulum moves nothing here.
    expect(createClothDeform(LINES, { ...REST, hair: -0.4 }, 1)).toBeUndefined()
  })

  it('lets the bow lag, and moves nothing far from it', () => {
    const bowed: ClothLines = { ...LINES, bow: { x: 108, y: 165, radius: 9 } }
    const deform = createClothDeform(bowed, { ...REST, puff: -1 }, 1)!
    expect(deform({ x: 108, y: 165 }).y).toBeCloseTo(165 + CLOTH_LIMITS.bow)
    expect(deform({ x: 108, y: 130 })).toEqual({ x: 108, y: 130 })
  })
})

describe('the measure of a model for its skirt (PRO-1256)', () => {
  function core(meshes: Record<string, number[]>) {
    const ids = Object.keys(meshes)
    return {
      getDrawableCount: () => ids.length,
      getDrawableId: (drawable: number) => ids[drawable],
      getDrawableVertices: (drawable: number) => Float32Array.from(meshes[ids[drawable]!]!),
      getDrawableOpacity: () => 1,
    }
  }
  const FRONT = {
    ArtMeshBottomwear: [-0.4, -0.5, 0.4, 0],
    ArtMeshFootwear: [-0.1, -0.7, 0.1, -0.6],
    ArtMeshFace: [-0.2, 0.2, 0.2, 0.5],
    ArtMeshBackHair: [0, -0.4, 0.6, 0.6],
  }

  const NAMES = { ...hairRuleOf('standing'), ...NATSUME_CLOTH }
  const measure = (meshes: Record<string, number[]>, yawDeg: number) => measureCloth(core(meshes), yawDeg, NAMES)

  it('has names for every pose but the sitting one', () => {
    expect(clothRuleOf('standing')).toBe(NATSUME_CLOTH)
    expect(clothRuleOf('wave')).toBe(NATSUME_CLOTH)
    expect(clothRuleOf('sit')).toBeUndefined()
  })

  it('finds the skirt and the shoes by their names', () => {
    const model = measure(FRONT, 0)!
    expect(model.half).toBeCloseTo(0.4)
    expect(model.hem).toBeCloseTo(-0.5)
    expect(model.top).toBeCloseTo(-0.09)
    expect(model.sole).toBeCloseTo(-0.7)
    expect(model.legs).toBeCloseTo(0.1)
    expect(model.chin).toBeUndefined()
    const lines = clothLines(model, { a: 200, d: -200, tx: 100, ty: 150 })
    expect(lines.hem).toBeCloseTo(250)
    expect(lines.waist).toBeLessThan(lines.hem)
  })

  it('knows the side of the long hair in a side direction, and both sides from the back', () => {
    expect(measure(FRONT, -90)!.hairSide).toBe(1)
    expect(measure(FRONT, -90)!.chin).toBeCloseTo(0.2)
    expect(measure(FRONT, 180)!.hairSide).toBe(0)
  })

  it('takes the heels of the side models with legs that walk for their shoes', () => {
    const { ArtMeshFootwear: _, ...rest } = FRONT
    const model = measure({ ...rest, ArtMeshLayer: [-0.1, -0.7, 0, -0.6], ArtMeshLayer3: [0, -0.7, 0.1, -0.6], ArtMeshLayer2: [-1, -1, 1, 0] }, 90)!
    expect(model.sole).toBeCloseTo(-0.7)
    expect(model.legs).toBeCloseTo(0.1)
  })

  it('leaves a model with no skirt or no shoes alone', () => {
    expect(measure({ ArtMeshFace: [0, 0, 1, 1] }, 0)).toBeUndefined()
    expect(measure({ ArtMeshBottomwear: [0, 0, 1, 1] }, 0)).toBeUndefined()
  })
})
