import type { BodyState, Landing, PlatformWindow, Segment, SegmentOptions, World } from './physics'

import { describe, expect, it } from 'vitest'

import { advance, below, body, covered, FEEL, FEELS, K, push, recover, recovery, segments, snap, step, velocity } from './physics'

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

  it('the landing does not bounce: a hard fall never goes up, and a landing with a sideways speed stays on the window', () => {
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
    // The speed is gone at once. It does not slide out of the right end (674) and fall.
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
    expect(c.x, 'lands inside the edge').toBeLessThan(674)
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

describe('a hit on the top of the screen', () => {
  /** The number of steps in which the head is within 5 points of the top, and the body at the first hit. */
  function throwAtTop(vx: number) {
    const b: BodyState = { x: 600, y: 600, vx, vy: -3000 }
    let near = 0
    let before: { vx: number, vy: number } | undefined
    let after: { vx: number, vy: number } | undefined
    for (let i = 0; i < 90; i++) {
      step(b, K.dt, WORLD, [])
      if (b.y - WORLD.bh <= WORLD.top + 5)
        near++
      if (!after && b.hit?.kind === 'ceiling') {
        before = b.hit
        after = { vx: b.vx, vy: b.vy }
      }
    }
    return { near, before: before!, after: after! }
  }

  it.each([['up and left', -1500], ['up and right', 1500], ['straight up', 0]])('thrown hard %s: it comes down at once, and does not slide along the top', (_, vx) => {
    const t = throwAtTop(vx)
    expect(t.near, 'at most 2 steps at the top').toBeLessThanOrEqual(2)
    expect(t.after.vy, 'moves down after the hit').toBeGreaterThan(400)
    expect(Math.abs(t.after.vx), 'loses a part of the sideways speed').toBeLessThanOrEqual(Math.abs(t.before.vx) * (K.ceilingKeepX + 0.01))
  })

  it('leaves the hit with the velocity before it', () => {
    const b: BodyState = { x: 600, y: WORLD.top + WORLD.bh + 10, vx: 500, vy: -1200 }
    step(b, K.dt, WORLD, [])
    expect(b.hit?.kind).toBe('ceiling')
    expect(b.hit!.vy).toBeLessThan(-1100)
    expect(b.hit!.vx).toBeGreaterThan(490)
    expect(b.vy).toBeCloseTo(-b.hit!.vy * K.ceilingKeepY)
    expect(b.vx).toBeCloseTo(b.hit!.vx * K.ceilingKeepX)
  })
})

describe('the air and the walls', () => {
  it('pulls the same while rising and while falling', () => {
    const up: BodyState = { x: 600, y: 700, vx: 0, vy: -1000 }
    const down: BodyState = { x: 600, y: 500, vx: 0, vy: 500 }
    step(up, K.dt, WORLD, [])
    step(down, K.dt, WORLD, [])
    expect(up.vy - -1000).toBeCloseTo(down.vy - 500)
    expect(down.vy - 500).toBeCloseTo(K.g / 60)
  })

  it('a faster body loses a larger part of its speed to the air', () => {
    const lost = (vx: number) => {
      const b: BodyState = { x: 600, y: 700, vx, vy: 0 }
      step(b, K.dt, WORLD, [])
      return (vx - b.vx) / vx
    }
    expect(lost(3000)).toBeGreaterThan(lost(500) * 2)
  })

  it('flies the same way to the left and to the right', () => {
    const middle = (WORLD.left + WORLD.right) / 2
    const a: BodyState = { x: middle, y: 700, vx: 2000, vy: -900 }
    const b: BodyState = { x: middle, y: 700, vx: -2000, vy: -900 }
    for (let i = 0; i < 40; i++) {
      step(a, K.dt, WORLD, [])
      step(b, K.dt, WORLD, [])
      expect(a.x - middle).toBeCloseTo(middle - b.x)
      expect(a.y).toBeCloseTo(b.y)
    }
  })

  it('bounces off a wall by the speed of the hit, and a slow one holds her without shaking', () => {
    const fast: BodyState = { x: WORLD.right - 1, y: 700, vx: 1000, vy: 0 }
    step(fast, K.dt, WORLD, [])
    expect(fast.hit?.kind).toBe('wall')
    expect(fast.vx).toBeCloseTo(-fast.hit!.vx * K.wallKeep)

    const slow: BodyState = { x: WORLD.right - 0.5, y: 600, vx: 60, vy: 0 }
    for (let i = 0; i < 10; i++) {
      step(slow, K.dt, WORLD, [])
      expect(slow.x).toBeLessThanOrEqual(WORLD.right)
    }
    expect(slow.x).toBe(WORLD.right)
    expect(slow.vx).toBe(0)
    expect(slow.hit).toBeUndefined()
  })
})

describe('the recovery step after a landing', () => {
  function run(b: BodyState): number {
    let steps = 0
    while (b.recover !== undefined && steps < 60) {
      recover(b, K.dt)
      steps++
    }
    return steps
  }

  it('goes in the direction of the speed, by 0.04 of it, at most the limit of the feel', () => {
    expect(recovery(500, 500, 0, 1000)).toBeCloseTo(20)
    expect(recovery(500, -500, 0, 1000)).toBeCloseTo(-20)
    expect(recovery(500, 3000, 0, 1000)).toBe(K.recoverMax)
    expect(recovery(500, 0, 0, 1000)).toBe(0)
  })

  it('does not leave the edge', () => {
    expect(recovery(990, 3000, 0, 1000)).toBe(10)
    expect(recovery(5, -3000, 0, 1000)).toBe(-5)
  })

  it('is over in a quarter of a second', () => {
    const b: BodyState = { x: 500, y: 504, vx: 0, vy: 0, recover: 46 }
    expect(run(b)).toBeLessThanOrEqual(15)
    expect(b.x).toBeCloseTo(546)
  })

  it('a landing sets it and the hit, and clears the speed', () => {
    const segs = segments([win(1, 100, 500, 800, 400)], O)
    const b: BodyState = { x: 400, y: 500, vx: 800, vy: 600 }
    expect(step(b, K.dt, WORLD, segs)).toBe(segs[0])
    expect(b.vx).toBe(0)
    expect(b.hit?.kind).toBe('land')
    expect(b.hit!.vy).toBeGreaterThan(600)
    expect(b.recover).toBeGreaterThan(25)
    const x = b.x
    run(b)
    expect(b.x).toBeGreaterThan(x + 25)
    expect(b.x).toBeLessThanOrEqual(segs[0]!.hi)
  })
})

describe('a release near a top edge with speed', () => {
  it('does not snap: a throw keeps flying', () => {
    const segs = segments([win(1, 100, 500, 800, 400)], O)
    expect(snap(segs, 400, 504, 900)).toBeUndefined()
    expect(snap(segs, 400, 504, 200)).toBe(segs[0])
  })
})

describe('feels', () => {
  it('uses the set that `FEEL` names', () => {
    expect(FEEL).toBe('light')
    expect(K).toMatchObject(FEELS[FEEL])
  })

  it('keeps the numbers of each set', () => {
    expect(FEELS).toEqual({
      realistic: { g: 2600, ceilingKeepY: 0.35, ceilingKeepX: 0.65, wallKeep: 0.42, drag: 0.1, dragSpeed: 0.00012, recoverMax: 46 },
      light: { g: 1500, ceilingKeepY: 0.55, ceilingKeepX: 0.8, wallKeep: 0.62, drag: 0.3, dragSpeed: 0.00022, recoverMax: 60 },
      steady: { g: 3900, ceilingKeepY: 0.15, ceilingKeepX: 0.5, wallKeep: 0.2, drag: 0.1, dragSpeed: 0.0001, recoverMax: 24 },
    })
  })
})

// The numbers that every feel shares. This case pins them.
describe('constants', () => {
  it('keeps the tuned numbers', () => {
    expect(K.dt).toBe(1 / 60)
    expect(K.maxFall).toBe(2600)
    expect(K.maxV).toBe(3500)
    expect(K.snapUp).toBe(24)
    expect(K.snapDown).toBe(60)
    expect(K.snapSpeed).toBe(250)
    expect(K.wallMin).toBe(120)
  })
})
