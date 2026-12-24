import type { Track } from './performance-data'

import { describe, expect, it } from 'vitest'

import { ACTIONS } from './performance-data'

/** The value of a track at a share `t` of the action, on the straight line between two points. */
function at(track: Track, t: number): number {
  const index = Math.max(1, track.findIndex(point => point[0] >= t))
  const [from, a] = track[index - 1]!
  const [to, b] = track[index]!
  return to === from ? b : a + (b - a) * (t - from) / (to - from)
}

describe('the curtsy of her body, until she has the art of one (PRO-1262)', () => {
  const { curtsy, curtsyLight } = ACTIONS

  it('goes down in 0.45 s, holds 0.25 s, comes up in 0.5 s, and is over within 1.5 s', () => {
    expect(curtsy.durationMs).toBeLessThanOrEqual(1500)
    const head = curtsy.tracks.headY!
    const low = [450, 700].map(ms => at(head, ms / curtsy.durationMs))
    expect(low[0]).toBeCloseTo(low[1]!, 1)
    expect(low[0]).toBeLessThan(-0.6)
    expect(at(head, 1200 / curtsy.durationMs)).toBeCloseTo(0, 1)
  })

  it('has knees that give, a lean, a head that goes down, hands to the hem, and a skirt that is blown out', () => {
    const half = 600 / curtsy.durationMs
    expect(at(curtsy.body!.sy!, half)).toBeLessThanOrEqual(-0.08)
    expect(at(curtsy.body!.bow!, half)).toBeGreaterThan(0)
    for (const channel of ['lean', 'armL', 'armR'] as const)
      expect(at(curtsy.tracks[channel]!, half), channel).toBeGreaterThan(0)
    expect(curtsy.cues?.some(([, cue]) => (cue.swell ?? 0) > 0)).toBe(true)
  })

  it('shuts her eyes in a smile while she is down, standing, on the seat, and in the light form', () => {
    for (const { durationMs, tracks, front } of [curtsy, curtsyLight]) {
      for (const seen of [tracks, front!.tracks]) {
        for (const ms of [450, 700]) {
          expect(at(seen.eyeOpenL!, ms / durationMs)).toBeCloseTo(-1)
          expect(at(seen.eyeOpenR!, ms / durationMs)).toBeCloseTo(-1)
          expect(at(seen.eyeSmile!, ms / durationMs)).toBeCloseTo(1)
        }
      }
    }
  })

  it('opens them and smiles as she comes up', () => {
    expect(at(curtsy.tracks.eyeOpenL!, 0.75)).toBeGreaterThan(-0.5)
    expect(at(curtsy.tracks.eyeSmile!, 0.75)).toBeGreaterThan(0.5)
    expect(at(curtsy.tracks.mouthForm!, 0.75)).toBeGreaterThan(0.5)
  })

  it('keeps her height on the seat', () => {
    expect(curtsy.front?.body?.sy).toBeUndefined()
    expect(curtsy.front?.tracks.headY).toBeDefined()
  })

  it('has a light form for a quiet time, which goes less deep and leaves the skirt', () => {
    const half = 600 / curtsyLight.durationMs
    expect(at(curtsyLight.body!.sy!, half)).toBeGreaterThan(at(curtsy.body!.sy!, half))
    expect(at(curtsyLight.body!.sy!, half)).toBeLessThan(0)
    expect(curtsyLight.cues).toBeUndefined()
  })
})
