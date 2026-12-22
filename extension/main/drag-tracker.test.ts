import { describe, expect, it } from 'vitest'

import { DragTracker } from './drag-tracker'

describe('drag tracker', () => {
  it('keeps the distance between the pointer and the window corner', () => {
    const drag = new DragTracker()
    drag.start({ x: 1100, y: 600 }, { x: 1000, y: 500 }, 0)
    expect(drag.active).toBe(true)
    expect(drag.move({ x: 1150, y: 640 }, 16)).toEqual({ x: 1050, y: 540 })
    expect(drag.move({ x: 900, y: 600 }, 32)).toEqual({ x: 800, y: 500 })
  })

  it('gives the speed of the pointer at the release, in points per second', () => {
    const drag = new DragTracker()
    drag.start({ x: 0, y: 0 }, { x: 0, y: 0 }, 0)
    drag.move({ x: 10, y: 0 }, 50)
    const release = drag.end({ x: 30, y: -10 }, 100)
    // 30 points in 100 ms, and -10 points in 100 ms.
    expect(release?.velocity).toEqual({ x: 300, y: -100 })
    expect(release?.position).toEqual({ x: 30, y: -10 })
    expect(drag.active).toBe(false)
  })

  it('uses only the last 100 ms, so a pause before the release means no throw', () => {
    const drag = new DragTracker()
    drag.start({ x: 0, y: 0 }, { x: 0, y: 0 }, 0)
    drag.move({ x: 500, y: 0 }, 50)
    const release = drag.end({ x: 500, y: 0 }, 1000)
    expect(release?.velocity).toEqual({ x: 0, y: 0 })
  })

  it('keeps the speed inside the limit of the body message', () => {
    const drag = new DragTracker()
    drag.start({ x: 0, y: 0 }, { x: 0, y: 0 }, 0)
    const release = drag.end({ x: 1_000_000, y: -1_000_000 }, 1)
    expect(release?.velocity).toEqual({ x: 100_000, y: -100_000 })
  })

  it('does nothing when no drag runs', () => {
    const drag = new DragTracker()
    expect(drag.move({ x: 1, y: 1 }, 1)).toBeUndefined()
    expect(drag.end({ x: 1, y: 1 }, 1)).toBeUndefined()
  })

  it('forgets a drag that is cancelled', () => {
    const drag = new DragTracker()
    drag.start({ x: 0, y: 0 }, { x: 0, y: 0 }, 0)
    drag.cancel()
    expect(drag.active).toBe(false)
    expect(drag.move({ x: 1, y: 1 }, 1)).toBeUndefined()
  })
})
