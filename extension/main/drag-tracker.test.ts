import { describe, expect, it } from 'vitest'

import { DragTracker, GRIP_GLIDE_MS, STILL_POINTER_SPEED, withSway } from './drag-tracker'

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

  it('puts the grip point of the window under the pointer after the glide, whatever was pressed', () => {
    const drag = new DragTracker()
    // Pressed at the feet: 100 points right and 400 points below the corner. The collar is at (180, 280).
    drag.start({ x: 1100, y: 900 }, { x: 1000, y: 500 }, 0, { x: 180, y: 280 })
    const done = drag.move({ x: 1200, y: 950 }, GRIP_GLIDE_MS)
    expect(done).toEqual({ x: 1200 - 180, y: 950 - 280 })
    // It stays there for the rest of the drag.
    expect(drag.move({ x: 1300, y: 960 }, GRIP_GLIDE_MS * 5)).toEqual({ x: 1300 - 180, y: 960 - 280 })
  })

  it('glides to the grip point and does not jump: the first move is still near the pressed place', () => {
    const drag = new DragTracker()
    drag.start({ x: 1100, y: 900 }, { x: 1000, y: 500 }, 0, { x: 180, y: 280 })
    const first = drag.move({ x: 1100, y: 900 }, 1)
    expect(first?.x).toBeCloseTo(1000, -1)
    expect(first?.y).toBeCloseTo(500, -1)
    const middle = drag.move({ x: 1100, y: 900 }, GRIP_GLIDE_MS / 2)
    // The window ends at y = 620 (900 - 280). In the middle of the glide it is past half way (ease out), and not there yet.
    expect(middle?.y).toBeGreaterThan(560)
    expect(middle?.y).toBeLessThan(620)
  })

  it('keeps the distance of the grab when it has no grip point', () => {
    const drag = new DragTracker()
    drag.start({ x: 1100, y: 900 }, { x: 1000, y: 500 }, 0)
    expect(drag.move({ x: 1110, y: 910 }, 500)).toEqual({ x: 1010, y: 510 })
  })

  it('ignores a grip point that is not a number', () => {
    const drag = new DragTracker()
    drag.start({ x: 1100, y: 900 }, { x: 1000, y: 500 }, 0, { x: Number.NaN, y: 1 })
    expect(drag.move({ x: 1110, y: 910 }, 500)).toEqual({ x: 1010, y: 510 })
  })

  it('gives the speed of the pointer during the drag, and zero when it is still', () => {
    const drag = new DragTracker()
    drag.start({ x: 0, y: 0 }, { x: 0, y: 0 }, 0)
    drag.move({ x: 20, y: 0 }, 50)
    drag.move({ x: 40, y: 0 }, 100)
    expect(drag.speed(100)).toEqual({ x: 400, y: 0 })
    expect(drag.speed(1000)).toEqual({ x: 0, y: 0 })
    expect(new DragTracker().speed(0)).toEqual({ x: 0, y: 0 })
  })
})

describe('the swing of her body in a release (PRO-1246)', () => {
  it('adds the swing to the pointer, and takes no speed away from a throw', () => {
    expect(withSway({ x: 900, y: -200 }, { vx: 300, vy: -50 }, 400)).toEqual({ x: 1200, y: -250 })
    expect(withSway({ x: 900, y: 0 }, { vx: -300, vy: 0 }, 400)).toEqual({ x: 900, y: 0 })
  })

  it('moves her a little under a still pointer, and does not throw her', () => {
    expect(withSway({ x: 0, y: 0 }, { vx: 250, vy: 0 }, 400)).toEqual({ x: 250, y: 0 })
    const most = withSway({ x: STILL_POINTER_SPEED / 2, y: 0 }, { vx: 900, vy: 300 }, 400)
    expect(Math.hypot(most.x, most.y)).toBeLessThan(400)
  })

  it('is the pointer alone without a swing', () => {
    expect(withSway({ x: 10, y: 20 }, undefined, 400)).toEqual({ x: 10, y: 20 })
  })
})
