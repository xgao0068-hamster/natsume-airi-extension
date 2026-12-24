import { describe, expect, it } from 'vitest'

import { windowSizeFor } from '../../shared/stage-frame'
import { artInWindow, computeStandFit, faceRegion } from './placement'

const window = { width: 360, height: 520 }
/** A drawn area in the local space of a 2048 by 2800 canvas: a tall body with room around it. */
const art = { x: 500, y: 120, width: 1000, height: 2500 }
const pivot = { x: 1024, y: 1400 }

describe('computeStandFit', () => {
  it('puts the feet on the bottom edge and the body in the middle', () => {
    const fit = computeStandFit(window, art, pivot, { bottomPad: 0 })!
    const placed = artInWindow(fit, art, pivot)

    expect(placed.y + placed.height).toBeCloseTo(window.height, 6)
    expect(placed.x + placed.width / 2).toBeCloseTo(window.width / 2, 6)
  })

  it('keeps the gap under the feet', () => {
    const fit = computeStandFit(window, art, pivot, { bottomPad: 6 })!
    const placed = artInWindow(fit, art, pivot)

    expect(placed.y + placed.height).toBeCloseTo(window.height - 6, 6)
  })

  it('leaves room above the head for the bubble', () => {
    const fit = computeStandFit(window, art, pivot)!
    const placed = artInWindow(fit, art, pivot)

    expect(placed.y).toBeGreaterThan(window.height * 0.15)
    expect(placed.height).toBeCloseTo(window.height * 0.82, 6)
  })

  it('narrows the body to the width of the window when the body is wide', () => {
    const wide = { x: 0, y: 0, width: 2000, height: 1000 }
    const fit = computeStandFit(window, wide, { x: 1000, y: 500 })!
    const placed = artInWindow(fit, wide, { x: 1000, y: 500 })

    expect(placed.width).toBeLessThanOrEqual(window.width * 0.94 + 1e-9)
    expect(placed.x).toBeGreaterThanOrEqual(0)
  })

  it('is the same for a window that grows with the size setting, so the body scales with it', () => {
    const small = computeStandFit({ width: 360, height: 520 }, art, pivot, { bottomPad: 0 })!
    const large = computeStandFit({ width: 720, height: 1040 }, art, pivot, { bottomPad: 0 })!

    expect(large.scale).toBeCloseTo(small.scale * 2, 10)
    expect(large.x).toBeCloseTo(small.x * 2, 6)
    expect(large.y).toBeCloseTo(small.y * 2, 6)
  })

  it('gives a window with room at its sides the size of the frame, in the middle (PRO-1245)', () => {
    const wide = { x: 0, y: 0, width: 2000, height: 1000 }
    const framed = computeStandFit({ width: 216, height: 312 }, wide, { x: 1000, y: 500 })!
    const roomy = computeStandFit(windowSizeFor(0.6), wide, { x: 1000, y: 500 })!

    expect(roomy.scale).toBeCloseTo(framed.scale, 10)
    expect(roomy.x).toBeCloseTo(framed.x + 84, 10)
    expect(roomy.y).toBeCloseTo(framed.y, 10)
  })

  it('gives nothing for a drawn area or a window without size', () => {
    expect(computeStandFit(window, { x: 0, y: 0, width: 0, height: 10 }, pivot)).toBeUndefined()
    expect(computeStandFit({ width: 0, height: 520 }, art, pivot)).toBeUndefined()
    expect(computeStandFit(window, { x: 0, y: 0, width: Number.NaN, height: 10 }, pivot)).toBeUndefined()
  })
})

describe('faceRegion', () => {
  it('keeps the measured chin and room for head movement clear at every scale', () => {
    const body = { x: 18.23, y: 68.2, width: 233.54, height: 319.8 }
    const chinY = 204
    const face = faceRegion(body, chinY)
    expect(face.y + face.height).toBeGreaterThan(chinY)
    const doubleSize = { x: body.x * 2, y: body.y * 2, width: body.width * 2, height: body.height * 2 }
    const largeFace = faceRegion(doubleSize, chinY * 2)
    expect(largeFace.height).toBeCloseTo(2 * face.height)
  })
  it('is the upper part of the body and narrower than it', () => {
    const body = { x: 100, y: 40, width: 160, height: 400 }
    const face = faceRegion(body)

    expect(face.y).toBe(body.y)
    expect(face.height).toBeCloseTo(200, 6)
    expect(face.x).toBeGreaterThan(body.x)
    expect(face.x + face.width).toBeLessThan(body.x + body.width)
    expect(face.x + face.width / 2).toBeCloseTo(body.x + body.width / 2, 6)
  })
})
