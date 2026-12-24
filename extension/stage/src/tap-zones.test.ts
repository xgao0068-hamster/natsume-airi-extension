import { describe, expect, it } from 'vitest'

import { tapZone } from './tap-zones'

describe('the part of a tap', () => {
  it.each([
    [105, 'head'],
    [170, 'face'],
    [200, 'face'],
    [210, 'body'],
    [300, 'skirt'],
    [390, 'feet'],
    [400, 'feet'],
  ] as const)('takes the height %d as %s', (y, zone) => {
    // Her head is from 100 to the chin at 200, and her soles are at 400.
    expect(tapZone(y, 100, 200, 400)).toBe(zone)
  })
})
