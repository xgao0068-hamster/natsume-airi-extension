import type { BodyState, Landing, PlatformWindow, Segment, SegmentOptions, World } from './physics'

import { describe, expect, it } from 'vitest'

import { advance, below, body, covered, K, push, segments, snap, velocity } from './physics'

// Size 2: the box is 236 by 282, the foot gap is 4, and the figure is 32 to 206 inside the box.
// The top edge does not take the left 90 points and the right 20 points.
const O: SegmentOptions = { k: 2, bh: 282, foot: 4, fig: { l: 16, r: 103 }, left: 90, right: 20 }
const WORLD: World = { left: 24, right: 1512 - 236 - 24, top: 34, bh: 282, floor: 982 }

function win(id: number, x: number, y: number, w: number, h: number): PlatformWindow {
  return { id, x, y, w, h, top: 34 }
}

function fly(b: BodyState, segs: Segment[]): Landing | undefined {
  let acc = 0
  for (let i = 0; i < 600; i++) {
    const r = advance(b, acc, 1 / 60, WORLD, segs)
    acc = r.acc
    if (r.landed)
      return r.landed
  }
  return undefined
}

describe('ground segments (the exposed top edges)', () => {
  it('one window: the left 90 and the right 20 are cut, and the rest is the range of the left edge of the box', () => {
    const s = segments([win(1, 100, 500, 800, 400)], O)
    expect(s).toHaveLength(1)
    expect(s[0]!.lo).toBe(100 + 90 - 32)
    expect(s[0]!.hi).toBe(100 + 800 - 20 - 206)
    expect(s[0]!.y).toBe(504)
    expect(s[0]!.id).toBe(1)
  })

  it('a back window: the part that a front window hides from the figure is cut, and both sides can still be stood on', () => {
    const front = win(1, 500, 300, 300, 600) // hides the middle of the top edge of the back window
    const back = win(2, 100, 500, 1100, 300)
    const s = segments([front, back], O)
    const mine = s.filter(x => x.id === 2)
    expect(mine).toHaveLength(2)
    expect(mine[0]!.hi).toBe(500 - 206) // the left part ends where the right side of the figure meets the front window
    expect(mine[1]!.lo).toBe(800 - 32) // the right part starts where the left side of the figure leaves the front window
  })

  it('a front window far above her head, outside the height of the figure: nothing is cut', () => {
    const front = win(1, 500, 34, 300, 100) // its bottom is 134, and her head is at 504 - 282 = 222
    const s = segments([front, win(2, 100, 504, 1100, 300)], O)
    expect(s.filter(x => x.id === 2)).toHaveLength(1)
  })

  it('no room above (the menu bar), or the exposed part is too narrow: no segment', () => {
    expect(segments([win(1, 0, 34, 1512, 948)], O)).toHaveLength(0)
    expect(segments([win(1, 100, 500, 200, 300)], O)).toHaveLength(0)
  })

  it('whether a front window hides the figure', () => {
    const wins = [win(1, 500, 300, 300, 600), win(2, 100, 500, 1100, 300)]
    // The window she stands on is at index 1. The window at index 0 is in front of it.
    expect(covered(body(250, 504, O), wins, 1)).toBe(false)
    expect(covered(body(400, 504, O), wins, 1)).toBe(true)
  })
})

describe('fall and throw', () => {
  it('fixed step: the same throw lands in the same place, whatever the timer speed', () => {
    const segs = segments([win(1, 100, 600, 1200, 300)], O)
    const a: BodyState = { x: 300, y: 400, vx: 900, vy: -1200 }
    const b: BodyState = { x: 300, y: 400, vx: 900, vy: -1200 }
    fly(a, segs)
    let acc = 0
    for (let i = 0; i < 400; i++) {
      const r = advance(b, acc, 1 / 37, WORLD, segs)
      acc = r.acc
      if (r.landed)
        break
    }
    expect(Math.abs(a.x - b.x)).toBeLessThan(0.001)
    expect(a.y).toBe(b.y)
  })

  it('released high: it falls straight down on the top edge below; out of range of every edge it lands on the Dock', () => {
    const segs = segments([win(1, 100, 500, 800, 400)], O)
    const b: BodyState = { x: 400, y: 300, vx: 0, vy: 0 }
    expect(fly(b, segs)).toBe(segs[0])
    expect(b.y).toBe(504)
    const c: BodyState = { x: 1100, y: 300, vx: 0, vy: 0 }
    expect(fly(c, segs)?.floor).toBe(true)
    expect(c.y).toBe(982)
  })

  it('a fast throw does not tunnel through the top edge (sweep)', () => {
    const segs = segments([win(1, 100, 500, 800, 400)], O)
    const b: BodyState = { x: 400, y: 470, vx: 0, vy: 2600 } // one frame is 43 points, thicker than the edge line
    expect(fly(b, segs)).toBe(segs[0])
  })

  it('thrown up: it passes through the window from below (one-way platform) and is caught on the way down; the top of the screen stops the rise', () => {
    const segs = segments([win(1, 100, 500, 800, 400)], O)
    const b: BodyState = { x: 400, y: 900, vx: 0, vy: -3500 }
    expect(fly(b, segs)).toBe(segs[0])
    const up: BodyState = { x: 400, y: 700, vx: 0, vy: -3500 }
    let acc = 0
    for (let i = 0; i < 30; i++)
      acc = advance(up, acc, 1 / 60, WORLD, []).acc
    expect(up.y - WORLD.bh).toBeGreaterThanOrEqual(WORLD.top) // it did not leave the screen
  })

  it('the landing does not bounce or slide: a hard fall never goes up, and a landing with a sideways speed stops at the landing point', () => {
    const segs = segments([win(1, 100, 500, 800, 400)], O)
    const b: BodyState = { x: 400, y: 100, vx: 0, vy: 0 }
    let acc = 0
    let landed: Landing | undefined
    let hopped = false
    for (let i = 0; i < 600; i++) {
      const r = advance(b, acc, 1 / 60, WORLD, segs)
      acc = r.acc
      landed = r.landed
      if (b.vy < 0)
        hopped = true
      if (landed)
        break
    }
    expect(hopped, 'no bounce').toBe(false)
    expect(landed).toBe(segs[0])
    expect(b.vx).toBe(0)
    expect(b.vy).toBe(0)
    // It lands on the window with a sideways speed (it flies to about 590 before it lands).
    // It stops at the landing point. It does not slide out of the right end (674) and fall.
    const c: BodyState = { x: 500, y: 480, vx: 900, vy: 100 }
    let acc2 = 0
    let landed2: Landing | undefined
    for (let i = 0; i < 600; i++) {
      const r = advance(c, acc2, 1 / 60, WORLD, segs)
      acc2 = r.acc
      landed2 = r.landed
      if (landed2)
        break
    }
    expect(landed2, 'stays on the window').toBe(segs[0])
    expect(c.vx).toBe(0)
    expect(c.x, 'stops at the landing point').toBeLessThan(674)
  })

  it('thrown sideways: it bounces off the side of the screen and does not leave', () => {
    const b: BodyState = { x: 1200, y: 600, vx: 3000, vy: -200 }
    let acc = 0
    for (let i = 0; i < 10; i++)
      acc = advance(b, acc, 1 / 60, WORLD, []).acc
    expect(b.x <= WORLD.right && b.vx <= 0, 'bounced back').toBe(true)
  })

  it('release velocity: the average of the recent trail, and a fast one is capped', () => {
    let [vx, vy] = velocity([{ x: 0, y: 0, t: 0 }, { x: 100, y: -50, t: 0.1 }])
    expect(Math.floor(vx + 0.5)).toBe(1000)
    expect(Math.floor(vy + 0.5)).toBe(-500)
    ;[vx] = velocity([{ x: 0, y: 0, t: 0 }, { x: 1000, y: 0, t: 0.1 }])
    expect(Math.floor(vx + 0.5)).toBe(K.maxV)
  })

  it('release near a top edge: it stands on it at once (24 above, 60 below); the first edge straight below is the landing shadow', () => {
    const segs = segments([win(1, 100, 500, 800, 400), win(2, 950, 700, 500, 200)], O)
    expect(snap(segs, 400, 504 + 50)).toBe(segs[0])
    expect(snap(segs, 400, 504 - 30)).toBeUndefined()
    expect(below(segs, 400, 300)?.id).toBe(1)
    expect(below(segs, 1100, 300)?.id).toBe(2)
    expect(below(segs, 400, 600)).toBeUndefined()
  })
})

describe('pushed by a window', () => {
  it('a right edge that sweeps in from the left pushes right, a left edge that sweeps in from the right pushes left; no overlap in height, or already inside: no push', () => {
    const figure = body(500, 982, O) // the figure is 532 to 706
    expect(push(figure, { x: 100, y: 700, w: 400, h: 300 }, { x: 160, y: 700, w: 400, h: 300 })).toBe(560 - 532)
    expect(push(figure, { x: 720, y: 700, w: 400, h: 300 }, { x: 690, y: 700, w: 400, h: 300 })).toBe(690 - 706)
    expect(push(figure, { x: 100, y: 100, w: 400, h: 200 }, { x: 160, y: 100, w: 400, h: 200 })).toBe(0)
    expect(push(figure, { x: 520, y: 700, w: 400, h: 300 }, { x: 540, y: 700, w: 400, h: 300 })).toBe(0)
  })
})

// The tuned numbers of the original code. This case pins them.
describe('constants', () => {
  it('keeps the tuned numbers', () => {
    expect(K.dt).toBe(1 / 60)
    expect(K.gUp).toBe(2200)
    expect(K.gDown).toBe(3200)
    expect(K.maxFall).toBe(2600)
    expect(K.maxV).toBe(3500)
    expect(K.drag).toBe(0.6)
    expect(K.bounce).toBe(0.3)
    expect(K.snapUp).toBe(24)
    expect(K.snapDown).toBe(60)
  })
})
