import { describe, expect, it } from 'vitest'

import { applyResolution, canvasResolution, watchResolution } from './resolution'

/** A screen whose ratio can change. A query tells its listeners when it starts or stops to match. */
function screen(start: number) {
  let ratio = start
  const queries: { query: string, listeners: Set<() => void> }[] = []
  return {
    source: {
      devicePixelRatio: () => ratio,
      matchMedia: (query: string) => {
        const listeners = new Set<() => void>()
        queries.push({ query, listeners })
        return {
          addEventListener: (_type: 'change', listener: () => void) => void listeners.add(listener),
          removeEventListener: (_type: 'change', listener: () => void) => void listeners.delete(listener),
        }
      },
    },
    /** Changes the ratio without an event. */
    set: (next: number) => {
      ratio = next
    },
    /** Changes the ratio, and tells the queries whose answer changed. */
    move(next: number) {
      const before = ratio
      ratio = next
      for (const { query, listeners } of queries) {
        const matches = (value: number) => query === `(resolution: ${value}dppx)`
        if (matches(before) !== matches(next))
          [...listeners].forEach(listener => listener())
      }
    },
    listeners: () => queries.reduce((count, item) => count + item.listeners.size, 0),
  }
}

/** A renderer that sizes its canvas as Pixi 6.5.10 does with `autoDensity`. */
function renderer(resolution: number) {
  return {
    resolution,
    resizes: 0,
    view: { width: 216 * resolution, height: 312 * resolution, style: { width: '216px', height: '312px' } },
    resize(width: number, height: number) {
      this.resizes += 1
      this.view.width = Math.round(width * this.resolution)
      this.view.height = Math.round(height * this.resolution)
      this.view.style = { width: `${this.view.width / this.resolution}px`, height: `${this.view.height / this.resolution}px` }
    },
  }
}

/** The watcher on a screen, with the values that it gave. */
function watched(start: number) {
  const display = screen(start)
  const seen: number[] = []
  const watch = watchResolution(display.source, resolution => seen.push(resolution))
  return { display, seen, watch }
}

const SIZE = { width: 216, height: 312 }

describe('the resolution of the canvas', () => {
  it('is twice as fine as the screen, up to 4', () => {
    expect([1, 1.5, 2, 3, 0].map(canvasResolution)).toEqual([2, 3, 4, 4, 2])
  })

  it('gives a new backing size when only the ratio changed, and keeps the CSS size', () => {
    const target = renderer(1)
    expect(applyResolution(target, 2, SIZE)).toBe(true)
    expect(target.view).toEqual({ width: 432, height: 624, style: { width: '216px', height: '312px' } })
    expect(applyResolution(target, 1, SIZE)).toBe(true)
    expect(target.view).toEqual({ width: 216, height: 312, style: { width: '216px', height: '312px' } })
  })

  it('leaves the canvas when the resolution is the same', () => {
    const target = renderer(2)
    expect(applyResolution(target, 2, SIZE)).toBe(false)
    expect(target.resizes).toBe(0)
  })
})

describe('the watch of the screen ratio', () => {
  it.each([[1, 2], [2, 1]])('tells a change from %d to %d', (from, to) => {
    const { display, seen } = watched(from)
    display.move(to)
    expect(seen).toEqual([from * 2, to * 2])
  })

  it('tells every change of many, with one listener at a time', () => {
    const { display, seen } = watched(1)
    for (const ratio of [2, 1, 2, 1, 2]) {
      display.move(ratio)
      expect(display.listeners()).toBe(1)
    }
    expect(seen).toEqual([2, 4, 2, 4, 2, 4])
  })

  it('tells nothing while the ratio stays', () => {
    const { display, seen, watch } = watched(2)
    watch.check()
    display.move(2)
    expect(seen).toEqual([4])
  })

  it('still hears the next change after one above the limit', () => {
    const { display, seen } = watched(2)
    display.move(3)
    display.move(1)
    expect(seen).toEqual([4, 4, 2])
  })

  it('finds on a check a change that no event told, and listens at the new ratio', () => {
    const { display, seen, watch } = watched(1)
    display.set(2)
    watch.check()
    display.move(1)
    expect(seen).toEqual([2, 4, 2])
  })

  it('tells nothing after it is disposed, and keeps no listener', () => {
    const { display, seen, watch } = watched(1)
    watch.dispose()
    display.move(2)
    watch.check()
    expect(seen).toEqual([2])
    expect(display.listeners()).toBe(0)
  })
})
