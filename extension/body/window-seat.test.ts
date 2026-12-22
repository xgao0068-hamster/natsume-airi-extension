import type { Rect } from './geometry'
import type { SeatTarget, SeatWindow } from './window-seat'

import { describe, expect, it } from 'vitest'

import { confirm, target, velocity, viewport } from './window-seat'

// These four cases are the last section of the ground spec of the original code. They test the rules
// of dropping her on the edge of a window by hand.
describe('drop by hand', () => {
  it('at the top of the screen and within 104 points: the board below the window; at 105 points: sit on the window edge; when there is no room below: no seat', () => {
    const scr = { x: 0, y: 30, w: 800, h: 600 }
    const w: SeatWindow = { id: 1, x: 50, y: 30, w: 620, h: 510, stand: true }
    const pick = (head: number, feet: number) => target([w], scr, 1, 340, head, feet)
    const n = pick(36, 170)
    expect(n?.below).toBe(true)
    expect(n?.y).toBe(143)
    expect(pick(52, 187)?.below).toBe(true)
    expect(pick(53, 188)).toBeUndefined()
    w.y = 134
    expect(pick(133, 268)?.below).toBe(true)
    w.y = 135
    expect(pick(37, 180)?.below).toBe(false)
    w.y = 30
    w.h = 160
    expect(pick(35, 170)).toBeUndefined()
  })

  it('a borderless full-screen window uses the physical screen, and a plain maximized window still uses the usable area', () => {
    const full: Rect = { x: -1512, y: 0, w: 1512, h: 982 }
    const work: Rect = { x: -1512, y: 34, w: 1512, h: 948 }
    const screen = { frame: work, fullFrame: full }
    let rect = viewport(screen, [{ id: 1, ...work }])
    expect(rect.y).toBe(34)
    expect(rect.fullscreen).toBe(false)
    rect = viewport(screen, [{ id: 2, ...full }])
    expect(rect.y).toBe(0)
    expect(rect.fullscreen).toBe(true)
    const win: SeatWindow = { id: 3, ...full, stand: true }
    const seat = target([win], rect, 1, -600, 5, 146)
    expect(seat?.below).toBe(true)
    expect(seat?.y).toBe(113)
  })

  it('the board has room on both sides; a front window that hides the board or the window edge stops the trigger', () => {
    const scr = { x: -600, y: 0, w: 800, h: 640 }
    const w: SeatWindow = { id: 1, x: -700, y: 0, w: 750, h: 500, stand: true }
    const cover: SeatWindow = { id: 2, x: -230, y: 110, w: 100, h: 90 }
    expect(target([cover, w], scr, 1, -179, 9, 144)).toBeUndefined()
    expect(target([cover, w], scr, 1, -529, 9, 144)?.id).toBe(1)
    expect(target([cover, w], scr, 1, -562, 9, 144)).toBeUndefined()
  })

  it('the hint is sure after 150 ms; leaving, moving more than 8 points, or another window starts the wait again', () => {
    const win = { id: 1, pid: 9, y: 113, below: true, spanLo: 0, spanHi: 400 } as SeatTarget
    const pointer = { x: 200, y: 10 }
    let n = confirm(undefined, win, pointer, 0)
    expect(confirm(n, win, pointer, 0.149)?.ready).toBe(false)
    expect(confirm(n, win, { x: 208, y: 10 }, 0.15)?.ready).toBe(true)
    n = confirm(n, win, { x: 209, y: 10 }, 0.16)
    expect(n?.ready).toBe(false)
    expect(confirm(n, undefined, pointer, 0.32)).toBeUndefined()
    const other = { id: 2, pid: 9, y: 113, below: true, spanLo: 0, spanHi: 400 } as SeatTarget
    expect(confirm(n, other, pointer, 0.33)?.ready).toBe(false)
    const trail = [{ x: 0, y: 0, t: 0.01 }, { x: 6, y: 0, t: 0.03 }]
    expect(velocity(trail, 0.03)[0]).toBeGreaterThan(140)
    expect(velocity(trail, 0.18)[0]).toBe(0)
  })
})

describe('kept behaviours', () => {
  it('the board distance limit is 22 points and is not scaled by the size, while the edge limit (60 * k) is', () => {
    const scr = { x: 0, y: 30, w: 4000, h: 3000 }
    // k = 2: the board is picked when the head is within 22 points of the top edge, however large k is.
    const board: SeatWindow = { id: 1, x: 50, y: 30, w: 2000, h: 1500, stand: true }
    expect(target([board], scr, 2, 500, 30 + 22, 400, undefined, true)?.below).toBe(true)
    expect(target([board], scr, 2, 500, 30 + 23, 400, undefined, true)).toBeUndefined()
    // The edge is picked when the foot is within 60 * k = 120 points of the top edge.
    const edge: SeatWindow = { id: 1, x: 50, y: 700, w: 2000, h: 1500, stand: true }
    expect(target([edge], scr, 2, 500, 0, 700 + 120, undefined, false)?.below).toBe(false)
    expect(target([edge], scr, 2, 500, 0, 700 + 121, undefined, false)).toBeUndefined()
  })

  it('while she stays on her own desktop, a full-screen viewport gives no seat', () => {
    const full = { x: 0, y: 0, w: 800, h: 600, fullscreen: true }
    const w: SeatWindow = { id: 1, x: 0, y: 0, w: 800, h: 600, stand: true }
    expect(target([w], full, 1, 400, 5, 146)?.below).toBe(true)
    expect(target([w], full, 1, 400, 5, 146, undefined, undefined, { stayActive: true })).toBeUndefined()
  })
})
