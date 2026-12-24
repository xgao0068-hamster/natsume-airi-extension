import type { Track } from './performance-data'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, ACTION_NAMES } from '../../shared/performances'
import { MOTION_GROUPS } from './performance-data'
import { sampleAction, sampleBody } from './performer'
import { ACTION_TEMPO, falling, rising, stepKind, stepProgress, TEMPOS } from './tempo'

const HELD: Track = [[0, 0], [0.25, 0.55], [0.35, 0.5], [0.75, 0.5], [1, 0]]
const WOUND: Track = [[0, 0], [0.1, -0.3], [0.3, 0.55], [1, 0]]

describe('the speed curves of the actions (PRO-1256)', () => {
  it('are named for every action', () => {
    expect(Object.keys(ACTION_TEMPO).sort()).toEqual([...ACTION_NAMES].sort())
  })

  it('know a wind-up, a strike, and the way back', () => {
    expect([1, 2, 4].map(index => stepKind(HELD, index))).toEqual(['strike', 'settle', 'settle'])
    expect([1, 2, 3].map(index => stepKind(WOUND, index))).toEqual(['windUp', 'strike', 'settle'])
  })

  it('never go back, and go from the start to the end', () => {
    const curves = [rising, falling, ...Object.values(TEMPOS).flatMap(tempo => [tempo.windUp, tempo.strike, tempo.settle])]
    for (const curve of curves) {
      expect(curve(0)).toBeCloseTo(0, 9)
      expect(curve(1)).toBeCloseTo(1, 9)
      for (let step = 1; step <= 100; step += 1)
        expect(curve(step / 100)).toBeGreaterThanOrEqual(curve((step - 1) / 100) - 1e-9)
    }
  })

  it.each(['soft', 'snap'] as const)('%s: starts slowly, holds a beat after the strike, and ends softly', (name) => {
    const tempo = TEMPOS[name]
    expect(stepProgress(tempo, HELD, 1, 0.2)).toBeLessThan(0.1)
    expect(stepProgress(tempo, HELD, 1, 1 - tempo.beat)).toBe(1)
    expect(stepProgress(tempo, HELD, 1, 1 - tempo.beat / 2)).toBe(1)
    // The way back is more than half done at half of its time, and the rest of it is slow.
    expect(stepProgress(tempo, HELD, 4, 0.5)).toBeGreaterThan(0.6)
    expect(1 - stepProgress(tempo, HELD, 4, 0.9)).toBeLessThan(0.02)
  })

  it('move no point of a track: the rhythm is only between them', () => {
    for (const name of ACTION_NAMES) {
      for (const at of [0, ACTION_MS[name]]) {
        expect(sampleAction(name, at)).toEqual(sampleAction(name, at, false, true))
        expect(sampleBody(name, at)).toEqual(sampleBody(name, at, false, true))
      }
    }
    expect(sampleAction('nod', 150).headY).not.toBeCloseTo(sampleAction('nod', 150, false, true).headY!, 2)
  })

  it('leaves the ground fast and comes down faster and faster', () => {
    // The lift of the hop goes up from 0.18 to 0.31 of it, and down until 0.44.
    expect(sampleBody('hop', 0.245 * ACTION_MS.hop).lift).toBeCloseTo(0.0825, 4)
    expect(sampleBody('hop', 0.375 * ACTION_MS.hop).lift).toBeCloseTo(0.0825, 4)
  })

  it('brings the head first, then the chest, the hips, and the arms', () => {
    const { head, body, hips, arm } = MOTION_GROUPS
    expect([head.lagMs, body.lagMs, hips.lagMs, arm.lagMs]).toEqual([0, 55, 90, 145])
  })
})
