import type { StreakInput } from './speed-lines'

import { describe, expect, it } from 'vitest'

import { BURST_STREAK_MS, createSpeedLines, STREAK_SPEED, TURN_STREAK_MS } from './speed-lines'

const QUIET: StreakInput = { nowMs: 0, velocity: { x: 0, y: 0 }, turned: false, burst: false, body: { x: 40, y: 50, width: 140, height: 256 }, mouth: { x: 108, y: 120 }, scale: 1 }

describe('the speed lines (PRO-1256)', () => {
  it('are none while nothing is fast', () => {
    expect(createSpeedLines().step(QUIET)).toEqual([])
    expect(createSpeedLines().step({ ...QUIET, velocity: { x: STREAK_SPEED, y: 0 } })).toEqual([])
  })

  it('trail behind a throw, longer and stronger when it is faster, and go when it stops', () => {
    const lines = createSpeedLines()
    const slow = lines.step({ ...QUIET, velocity: { x: 1200, y: 0 } })
    const fast = lines.step({ ...QUIET, velocity: { x: 3000, y: 0 } })
    for (const streak of fast)
      expect(streak.to.x).toBeLessThan(streak.from.x)
    const length = (streaks: typeof fast) => streaks[0]!.from.x - streaks[0]!.to.x
    expect(length(fast)).toBeGreaterThan(length(slow))
    expect(fast[0]!.alpha).toBeGreaterThan(slow[0]!.alpha)
    expect(lines.step({ ...QUIET, nowMs: 16 })).toEqual([])
  })

  it('stay only a few frames for a turn and for a sneeze', () => {
    for (const [cue, lasts] of [[{ turned: true }, TURN_STREAK_MS], [{ burst: true }, BURST_STREAK_MS]] as const) {
      const lines = createSpeedLines()
      expect(lines.step({ ...QUIET, ...cue }).length).toBeGreaterThan(0)
      expect(lines.step({ ...QUIET, nowMs: lasts - 1 }).length).toBeGreaterThan(0)
      expect(lines.step({ ...QUIET, nowMs: lasts })).toEqual([])
      expect(lasts).toBeLessThanOrEqual(120)
    }
  })

  it('can be taken away at once', () => {
    const lines = createSpeedLines()
    lines.step({ ...QUIET, turned: true, burst: true })
    lines.clear()
    expect(lines.step({ ...QUIET, nowMs: 16 })).toEqual([])
  })
})
