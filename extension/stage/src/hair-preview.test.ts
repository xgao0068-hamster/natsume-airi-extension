import { describe, expect, it } from 'vitest'

import { HAIR_PREVIEW_NAMES, hairPreviewPose, isHairPreviewName, SHAKE_MS } from './hair-preview'

describe('the poses of the preview for the hair (PRO-1245)', () => {
  it('holds each pose, and shakes the head for a while only', () => {
    expect(hairPreviewPose('left', 9000)).toMatchObject({ angleZ: -30 })
    expect(hairPreviewPose('right', 9000)).toMatchObject({ angleZ: 30 })
    expect(hairPreviewPose('down', 9000)).toMatchObject({ angleY: -20 })
    expect(hairPreviewPose('bow', 9000)).toMatchObject({ bend: 20 })
    expect(hairPreviewPose('shake', 125)!.angleX).toBeCloseTo(30)
    expect(hairPreviewPose('shake', SHAKE_MS)!.angleX).toBe(0)
    expect(hairPreviewPose('gust', 9000)).toMatchObject({ wind: 3500, lift: 0 })
    expect(hairPreviewPose('fall', 9000)).toMatchObject({ wind: 0, lift: 1 })
    expect(hairPreviewPose('off', 0)).toBeUndefined()
  })

  it('takes only its own names', () => {
    expect(HAIR_PREVIEW_NAMES.every(isHairPreviewName)).toBe(true)
    expect(isHairPreviewName('spin')).toBe(false)
    expect(isHairPreviewName(undefined)).toBe(false)
  })
})
