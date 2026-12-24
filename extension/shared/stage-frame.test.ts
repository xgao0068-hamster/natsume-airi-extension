import { describe, expect, it } from 'vitest'

import { FRAME_SIZE, frameIn, SIDE_ROOM, windowSizeFor } from './stage-frame'

describe('the stage window and its frame (PRO-1245)', () => {
  it('has the frame in its middle, with whole numbers at every size of the menu', () => {
    for (const scale of [0.6, 0.8, 1, 1.25, 1.5, 2]) {
      const window = windowSizeFor(scale)
      expect(window).toEqual({ width: (FRAME_SIZE.width + 2 * SIDE_ROOM) * scale, height: FRAME_SIZE.height * scale })
      expect(frameIn(window), `${scale}`).toEqual({ x: SIDE_ROOM * scale, y: 0, width: FRAME_SIZE.width * scale, height: window.height })
    }
  })

  it('finds the frame again at any size', () => {
    for (let percent = 10; percent <= 400; percent += 1) {
      const window = windowSizeFor(percent / 100)
      const frame = frameIn(window)
      expect(frame.width, `${percent}`).toBe(Math.round(FRAME_SIZE.width * percent / 100))
      expect(frame.x + frame.width / 2).toBe(window.width / 2)
    }
  })

  it('takes a window of the shape of the frame, or a narrower one, as all frame', () => {
    expect(frameIn({ width: 216, height: 312 })).toEqual({ x: 0, y: 0, width: 216, height: 312 })
    expect(frameIn({ width: 0, height: 520 })).toEqual({ x: 0, y: 0, width: 0, height: 520 })
  })
})
