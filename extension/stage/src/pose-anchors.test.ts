import type { StandFit } from './placement'

import { describe, expect, it } from 'vitest'

import { canvasPointInWindow, parsePoseAnchors, poseChinInWindow, poseFit, poseGeometry } from './pose-anchors'

const json = {
  format: 'natsume-live2d-pose-anchors-v1',
  canvas: { width: 2048, height: 2800 },
  poses: {
    standing: { foot_ground_y: 2660, chin_y: 1186 },
    sit: { head_offset_px: [0, 80], seat_surface_y: 2090, shoe_bottom_y: 2702 },
    carry: { head_offset_px: [0, -50], grip_point_xy: [1046, 1160], shoe_tips_y: [2599, 2502] },
  },
}

const pivot = { x: 1024, y: 1400 }
// 0.2 window points for each canvas pixel, with the canvas center at (180, 270).
const fit: StandFit = { scale: 0.2, x: 180, y: 270 }

describe('the anchors of the poses', () => {
  it('reads the numbers of the art', () => {
    const anchors = parsePoseAnchors(json)
    expect(anchors.canvas).toEqual({ width: 2048, height: 2800 })
    expect(anchors.sit).toEqual({ headOffset: [0, 80], seatSurfaceY: 2090, shoeBottomY: 2702 })
    expect(anchors.carry).toEqual({ headOffset: [0, -50], gripPoint: [1046, 1160] })
    expect(anchors.standingFootY).toBe(2660)
    expect(anchors.standingChinY).toBe(1186)
  })

  it('reads the top of the head and the eyes, which the comic marks are placed by', () => {
    const anchors = parsePoseAnchors({ ...json, poses: { ...json.poses, standing: { foot_ground_y: 2660, chin_y: 1186, headband_top_y: 141, eye_y: 923 } } })
    expect(anchors.standingHeadTopY).toBe(141)
    expect(anchors.standingEyeY).toBe(923)
  })

  it('rejects another format, a missing pose, and a canvas without a size', () => {
    expect(() => parsePoseAnchors({ ...json, format: 'other' })).toThrow()
    expect(() => parsePoseAnchors({ ...json, poses: { standing: json.poses.standing, sit: json.poses.sit } })).toThrow()
    expect(() => parsePoseAnchors({ ...json, canvas: { width: 0, height: 2800 } })).toThrow()
    expect(() => parsePoseAnchors({ ...json, poses: { ...json.poses, sit: { ...json.poses.sit, seat_surface_y: 'x' } } })).toThrow()
  })
})

describe('a point of the canvas in the window', () => {
  it('puts the pivot at the position of the fit, and scales the rest around it', () => {
    expect(canvasPointInWindow(fit, pivot, 1024, 1400)).toEqual({ x: 180, y: 270 })
    const point = canvasPointInWindow(fit, pivot, 1224, 1600)
    expect(point.x).toBeCloseTo(220)
    expect(point.y).toBeCloseTo(310)
  })
})

describe('the fit of a pose', () => {
  it('moves a sit pose, which has its head 80 px lower, up by 80 px so the head stays', () => {
    const sit = poseFit(fit, [0, 80])
    expect(sit.scale).toBe(0.2)
    expect(sit.y).toBeCloseTo(270 - 16)
    expect(sit.x).toBe(180)
    // The head of the sit art (standing head y + 80) lands where the standing head is.
    const standingHead = canvasPointInWindow(fit, pivot, 1024, 141).y
    const sitHead = canvasPointInWindow(sit, pivot, 1024, 141 + 80).y
    expect(sitHead).toBeCloseTo(standingHead)
  })

  it('moves a carried pose, which has its head 50 px higher, down by 50 px', () => {
    const carry = poseFit(fit, [0, -50])
    expect(carry.y).toBeCloseTo(270 + 10)
    const standingHead = canvasPointInWindow(fit, pivot, 1024, 141).y
    const carryHead = canvasPointInWindow(carry, pivot, 1024, 141 - 50).y
    expect(carryHead).toBeCloseTo(standingHead)
  })

  it('moves a pose sideways when its head is offset sideways', () => {
    expect(poseFit(fit, [100, 0]).x).toBeCloseTo(180 - 20)
  })
})

describe('the places that the other layers need', () => {
  const geometry = poseGeometry(parsePoseAnchors(json), fit, pivot)

  it('puts the seat line at the seat surface of the sit art, and the soles below it', () => {
    // 270 - 16 + 0.2 * (2090 - 1400)
    expect(geometry.sit.seatY).toBeCloseTo(254 + 138)
    expect(geometry.sit.bottom).toBeCloseTo(254 + 0.2 * (2702 - 1400))
    expect(geometry.sit.bottom).toBeGreaterThan(geometry.sit.seatY)
  })

  it('keeps the legs in the window: the soles of the sit art are above the soles of the standing art', () => {
    const standingSole = canvasPointInWindow(fit, pivot, 0, 2660).y
    expect(geometry.sit.bottom).toBeLessThan(standingSole)
  })

  it('puts the grip point of the carried art in the window', () => {
    expect(geometry.grip.x).toBeCloseTo(180 + 0.2 * (1046 - 1024))
    expect(geometry.grip.y).toBeCloseTo(280 + 0.2 * (1160 - 1400))
  })
})

it('aligns the standing and sitting chin at each scale using the art anchors', () => {
  const anchors = parsePoseAnchors(json)
  for (const scale of [0.15, 0.4]) {
    const currentFit = { ...fit, scale }
    const standing = poseChinInWindow(anchors, currentFit, pivot, 'standing')
    expect(standing).toBeCloseTo(270 + scale * (1186 - 1400))
    expect(poseChinInWindow(anchors, currentFit, pivot, 'sit')).toBeCloseTo(standing!)
  }
  expect(poseChinInWindow({ ...anchors, standingChinY: undefined }, fit, pivot, 'standing')).toBeUndefined()
})
