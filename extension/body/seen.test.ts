import { describe, expect, it } from 'vitest'

import { COVER_LAYER, inSight } from './seen'

const display = { x: 0, y: 0, w: 1440, h: 900 }
const her = { id: 7, layer: 3, x: 1000, y: 380, w: 360, h: 520 }
const row = (id: number, layer: number, box = display) => ({ id, layer, ...box })

describe('whether her window is in sight', () => {
  it('is not, when it is not in the list', () => {
    expect(inSight([row(1, 0)], her.id)).toBe(false)
  })

  it('is, over a full-screen window, and under the Dock and the menu bar', () => {
    expect(inSight([row(2, 24), row(3, 20), her, row(1, 0)], her.id)).toBe(true)
  })

  it('is not, under a window that takes the display at the layer of the screen saver or above', () => {
    expect(inSight([row(2, COVER_LAYER), her], her.id)).toBe(false)
    expect(inSight([her, row(2, COVER_LAYER)], her.id)).toBe(true)
  })

  it('is, under a small window that lies that high, as the pointer', () => {
    expect(inSight([row(2, 2_147_483_630, { x: 1170, y: 630, w: 24, h: 32 }), her], her.id)).toBe(true)
  })
})
