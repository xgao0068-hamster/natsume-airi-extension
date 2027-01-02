import { describe, expect, it } from 'vitest'

import { loadPlacement } from './placement-store'
import { screenAt, ScreenSizes, screenSpots } from './screen-size'

const bounds = { x: 0, y: 0, width: 1440, height: 900 }
const right = { x: 1440, y: 0, width: 1920, height: 1080 }
const read = (text: string) => async () => text

describe('the key of a display', () => {
  it('stays with the model of a display, whatever its number and resolution', () => {
    const before = screenSpots([{ id: 1, internal: true, label: 'Built-in', bounds }, { id: 7, label: 'Panel A', bounds: right }])
    const after = screenSpots([{ id: 3, internal: true, label: '', bounds }, { id: 9, label: 'Panel A', bounds }])
    expect(before.map(spot => spot.key)).toEqual(['internal', 'name:Panel A'])
    expect(after.map(spot => spot.key)).toEqual(['internal', 'name:Panel A'])
  })

  it('goes by the number for two of one model, and for a display without a name', () => {
    const spots = screenSpots([{ id: 7, label: 'Panel A', bounds }, { id: 8, label: 'Panel A', bounds: right }, { id: 9, bounds }])
    expect(spots.map(spot => spot.key)).toEqual(['id:7', 'id:8', 'id:9'])
  })

  it('is the one of the display that has the feet, which a new size does not move', () => {
    const spots = screenSpots([{ id: 1, internal: true, bounds }, { id: 7, label: 'Panel A', bounds: { x: 0, y: -1080, width: 1920, height: 1080 } }])
    // The bottom is the Dock edge of the lower display, and most of a large window is on the upper one.
    expect(screenAt(spots, { x: 100, y: -700, width: 400, height: 1600 })).toBe('internal')
    expect(screenAt(spots, { x: 100, y: -500, width: 400, height: 500 })).toBe('name:Panel A')
    expect(screenAt(spots, { x: 5000, y: 0, width: 400, height: 500 })).toBeUndefined()
  })
})

describe('the size of each display', () => {
  it('keeps the size of now on a display that was never seen, and takes its own on one that was', () => {
    const sizes = new ScreenSizes()
    expect(sizes.arrive('a', 1)).toBeUndefined()
    expect(sizes.arrive('b', 1)).toBeUndefined()
    sizes.record('b', 1.6)
    expect(sizes.arrive('a', 1.6)).toBe(1)
    expect(sizes.arrive('b', 1)).toBe(1.6)
    expect(sizes.arrive('b', 1.6)).toBeUndefined()
  })

  it('comes back as it was written', async () => {
    const sizes = new ScreenSizes()
    sizes.record('a', 0.8)
    sizes.record('b', 1.5)
    const text = sizes.take()!
    expect(text).toBe('{"v":1,"current":"b","screens":[{"screen":"a","scale":0.8},{"screen":"b","scale":1.5}]}\n')
    expect(sizes.take()).toBeUndefined()
    sizes.failed()
    expect(sizes.take()).toBe(text)
    const again = new ScreenSizes()
    await again.load(read(text))
    expect(again.take()).toBeUndefined()
    // On another display than last time: its own size.
    expect(again.arrive('a', 1.5)).toBe(0.8)
  })

  it('takes the size of placement.json on the display of last time, as an older version may have changed it', async () => {
    const sizes = new ScreenSizes()
    await sizes.load(read('{"v":1,"current":"a","screens":[{"screen":"a","scale":1}]}\n'))
    expect(sizes.arrive('a', 2)).toBeUndefined()
    expect(sizes.take()).toContain('{"screen":"a","scale":2}')
  })

  it('takes a file that is missing or wrong for none', async () => {
    for (const text of ['', '{', '{"v":2,"screens":[]}', '{"v":1,"screens":[{"screen":"a","scale":9}]}', `{"v":1,"screens":[],"pad":"${'x'.repeat(9000)}"}`]) {
      const sizes = new ScreenSizes()
      await sizes.load(read(text))
      expect(sizes.take()).toBeUndefined()
    }
    const sizes = new ScreenSizes()
    await sizes.load(async () => {
      throw new Error('missing')
    })
    expect(sizes.arrive('a', 1)).toBeUndefined()
  })

  it('keeps the sixteen displays that were seen last', async () => {
    const sizes = new ScreenSizes()
    for (let i = 0; i < 20; i += 1)
      sizes.record(`screen ${i}`, 1)
    const text = sizes.take()!
    expect((JSON.parse(text) as { screens: unknown[] }).screens).toHaveLength(16)
    expect(text).not.toContain('"screen 3"')
    const again = new ScreenSizes()
    await again.load(read(text))
    expect(again.take()).toBeUndefined()
  })

  it('leaves placement.json in the format that an older version reads', async () => {
    expect(await loadPlacement('/p', read('{"v":1,"scale":1.04,"dockX":120.5,"dockY":380}\n'))).toEqual({ scale: 1.04, dockX: 120.5, dockY: 380 })
  })
})
