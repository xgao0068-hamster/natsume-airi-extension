import type { RangeOptions, SeatOptions } from './ground'
import type { Rect } from './geometry'
import type { Segment } from './physics'

import { describe, expect, it } from 'vitest'

import { arc, easeIn, easeOut, every, follow, hopTarget, range, seat, shaker } from './ground'

// Size 2: the box is 236 by 282 and the foot gap is 4. The usable area starts at y = 34 (a menu bar with a notch).
const SCR: Rect = { x: 0, y: 34, w: 1512, h: 948 }

function seatAt(card: Rect, x: number, extra: Partial<SeatOptions> = {}) {
  return seat({ card, scr: SCR, x, k: 2, bh: 282, foot: 4, ...extra })
}

describe('seat on the top edge of a card', () => {
  it('she is in range above the card: she sits where she is', () => {
    expect(seatAt({ x: 1000, y: 500, w: 340, h: 400 }, 1050)).toEqual({ ok: true, x: 1050 })
  })

  it('she is outside the card: the figure is clamped to stay within the two sides', () => {
    // The left edge of the figure is x + 32 and the right edge is x + 206.
    expect(seatAt({ x: 1000, y: 500, w: 340, h: 400 }, 500)).toEqual({ ok: true, x: 1000 - 32 })
    expect(seatAt({ x: 1000, y: 500, w: 340, h: 400 }, 1400)).toEqual({ ok: true, x: 1000 + 340 - 206 })
  })

  it('no room above (the top of the card is less than her height below the usable area): she does not sit', () => {
    expect(seatAt({ x: 1000, y: 34 + 282 - 4 - 1, w: 340, h: 400 }, 1050)).toEqual({ ok: false, reason: 'no-room-above' })
    expect(seatAt({ x: 1000, y: 34 + 282 - 4, w: 340, h: 400 }, 1050)).toEqual({ ok: true, x: 1050 })
  })

  it('the card is narrower than the figure: she does not sit', () => {
    expect(seatAt({ x: 1000, y: 500, w: 150, h: 400 }, 1000)).toEqual({ ok: false, reason: 'card-too-narrow' })
  })

  it('an answer card: the right end first; if that covers the selection, another place; if all cover it, she does not sit', () => {
    const card = { x: 200, y: 600, w: 480, h: 300 }
    expect(seatAt(card, 100, { prefer: 'right' })).toEqual({ ok: true, x: 200 + 480 - 206 })
    // The selection is over the right half of the card: the right end is out, and the place where she is (clamped to the left end) is fine.
    expect(seatAt(card, 100, { prefer: 'right', avoid: { x: 500, y: 560, w: 300, h: 30 } })).toEqual({ ok: true, x: 200 - 32 })
    // The selection spans the whole top of the card: no place is fine.
    expect(seatAt(card, 100, { prefer: 'right', avoid: { x: 150, y: 560, w: 600, h: 30 } })).toEqual({ ok: false, reason: 'would-cover-selection' })
  })
})

describe('stand on the top edge of a window', () => {
  // Size 2: the figure is 32 to 206 (174 wide). The top edge does not take the left 90 and the right 20.
  const winOpts = (f: Rect): RangeOptions => ({ win: f, scr: SCR, k: 2, bh: 282, foot: 4 })

  it('the range: the figure is between the left edge + 90 and the right edge - 20', () => {
    const r = range(winOpts({ x: 100, y: 500, w: 800, h: 400 }))
    expect(r).toEqual({ ok: true, lo: 100 + 90 - 32, hi: 100 + 800 - 20 - 206 })
  })

  it('a window less than 110 points wider than the figure: she cannot stand', () => {
    expect(range(winOpts({ x: 100, y: 500, w: 174 + 110, h: 400 }))).toMatchObject({ ok: true, lo: 100 + 90 - 32 })
    expect(range(winOpts({ x: 100, y: 500, w: 174 + 109, h: 400 }))).toEqual({ ok: false, reason: 'window-too-narrow' })
  })

  it('a window at the menu bar (maximized): no room above', () => {
    expect(range(winOpts({ x: 0, y: 34, w: 1512, h: 948 }))).toEqual({ ok: false, reason: 'no-room-above' })
  })

  it('the window moved: she moves with it; narrower: she is clamped; too narrow to stand: no position', () => {
    expect(follow(winOpts({ x: 300, y: 500, w: 800, h: 400 }), 400)).toEqual({ ok: true, x: 700 })
    expect(follow(winOpts({ x: 300, y: 500, w: 500, h: 400 }), 400)).toEqual({ ok: true, x: 300 + 500 - 20 - 206 })
    expect(follow(winOpts({ x: 300, y: 500, w: 250, h: 400 }), 400)).toMatchObject({ ok: false })
  })

  it('dragged too hard: a speed over the limit, or two direction changes within 0.5 seconds, shake her off; a slow drag does not', () => {
    const sh = shaker(3000, 0.5, 2)
    expect(sh.feed(0, 0, 0)).toBeUndefined()
    expect(sh.feed(20, 0, 1 / 60)).toBeUndefined() // 1200 points per second
    expect(sh.feed(80, 0, 2 / 60)).toBeUndefined() // a single interval at 3600 points per second
    expect(sh.feed(140, 0, 3 / 60)).toBeUndefined() // still only 2800 across three intervals
    expect(sh.feed(200, 0, 4 / 60)).toBe('too-fast') // 3600 across three intervals
    sh.reset()
    expect(sh.feed(0, 0, 0)).toBeUndefined()
    expect(sh.feed(10, 0, 0.1)).toBeUndefined()
    expect(sh.feed(0, 0, 0.2)).toBeUndefined()
    expect(sh.feed(10, 0, 0.3)).toBe('back-and-forth')
    sh.reset()
    expect(sh.feed(0, 0, 0)).toBeUndefined()
    expect(sh.feed(10, 0, 0.1)).toBeUndefined()
    expect(sh.feed(0, 0, 0.2)).toBeUndefined()
    expect(sh.feed(10, 0, 0.9)).toBeUndefined() // the second change is too late: the first one has expired
  })

  // Relative position changes from the macOS drag captures, with no window metadata.
  const capturedDrags: { pose: string, trial: number, phaseMs: number, changes: [ms: number, x: number, y: number][] }[] = [
    {
      pose: 'standing', trial: 1, phaseMs: 0,
      changes: [[0, -19, -15], [17.308, -37, -30], [31.909, -73, -61], [48.891, -92, -76], [73.567, -128, -107], [97.881, -146, -123]],
    },
    {
      pose: 'sitting', trial: 1, phaseMs: 0,
      changes: [[0, -19, -15], [17.276, -37, -30], [33.543, -55, -46], [49.962, -92, -76], [66.585, -110, -92], [84.069, -146, -123]],
    },
    {
      pose: 'sitting', trial: 5, phaseMs: 0,
      changes: [[0, -19, -15], [19.437, -37, -30], [33.501, -73, -61], [49.884, -92, -76], [66.465, -128, -107], [81.493, -146, -123]],
    },
    {
      pose: 'sitting', trial: 6, phaseMs: 1,
      changes: [[0, -19, -15], [18.692, -37, -30], [34.876, -73, -61], [51.393, -110, -92], [66.839, -128, -107], [82.673, -146, -123]],
    },
  ]

  it.each(capturedDrags)('keeps the $pose pose on the window during captured drag $trial', ({ changes, phaseMs }) => {
    const sh = shaker()
    let next = 0
    let x = 0
    let y = 0
    // The independent recorder and the body frame timer sample at different times.
    // Replay each captured change at the next 60 Hz tick, as the body sees it.
    for (let tick = -3; tick <= 12; tick++) {
      const ms = phaseMs + tick * 1000 / 60
      while (changes[next] && changes[next]![0] <= ms) {
        const [, nextX, nextY] = changes[next++]!
        x = nextX
        y = nextY
      }
      expect(sh.feed(x, y, ms / 1000)).toBeUndefined()
    }
  })

  it('one in three: the 1st and the 4th call say something', () => {
    const say = every(3)
    expect([say(), say(), say(), say()]).toEqual([true, false, false, true])
  })
})

describe('jump between windows', () => {
  it('picks the nearest reachable top edge: another window, within 500 points sideways, within 400 up and 500 down', () => {
    const segs: Segment[] = [
      { id: 1, lo: 100, hi: 600, y: 500 }, // under her feet
      { id: 2, lo: 800, hi: 1100, y: 400 }, // to the right and a little higher
      { id: 3, lo: 1300, hi: 1500, y: 300 }, // too far
      { id: 4, lo: 0, hi: 50, y: 1050 }, // too low
    ]
    const target = hopTarget(segs, 550, 500, 1)
    expect(target?.segment.id).toBe(2)
    expect(target?.x).toBe(800)
    expect(hopTarget(segs, 200, 500, 1)).toBeUndefined() // 600 points from number 2: out of reach
  })

  it('the arc: both ends match, and the top is above the higher end by the lift', () => {
    let [x, y] = arc(0, 500, 100, 400, 0, 80)
    expect([x, y]).toEqual([0, 500])
    ;[x, y] = arc(0, 500, 100, 400, 1, 80)
    expect([x, y]).toEqual([100, 400])
    let lowest = 1e9
    for (let i = 0; i <= 100; i++) {
      const [, yy] = arc(0, 500, 100, 400, i / 100, 80)
      lowest = Math.min(lowest, yy)
    }
    expect(lowest, 'the top of the arc is above the higher end').toBeLessThan(400 - 40)
  })

  it('the easing curves match at both ends', () => {
    expect([easeOut(0), easeOut(1), easeIn(0), easeIn(1)]).toEqual([0, 1, 0, 1])
    expect(easeIn(0.5) < 0.5 && easeOut(0.5) > 0.5, 'a fall is slow first and fast later, a rise is fast first').toBe(true)
  })
})

// The cases below pin behaviour of the original code that the translation keeps on purpose. See the notes in the pull request.
describe('kept behaviours', () => {
  it('every(1) never says anything: one in one is `c % 1 === 1`, which is never true', () => {
    const say = every(1)
    expect([say(), say(), say()]).toEqual([false, false, false])
  })

  it('the top of an arc between two different heights is a little above the lift: the control point only fits equal heights exactly', () => {
    let lowest = 1e9
    for (let i = 0; i <= 1000; i++) {
      const [, yy] = arc(0, 500, 100, 400, i / 1000, 80)
      lowest = Math.min(lowest, yy)
    }
    expect(lowest).toBeLessThan(400 - 80)
    let flat = 1e9
    for (let i = 0; i <= 1000; i++) {
      const [, yy] = arc(0, 500, 100, 500, i / 1000, 80)
      flat = Math.min(flat, yy)
    }
    expect(flat).toBeCloseTo(500 - 80, 5)
  })
})
