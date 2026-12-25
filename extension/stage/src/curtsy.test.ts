import type { Track } from './performance-data'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, CURTSY_REACH, gestureOf, GESTURES } from '../../shared/performances'
import { SMILE_CAPS } from '../../shared/smile'
import { artGoesWith, clampPose, gesturesToRelease, gestureValues, limitsOf, playedAction } from './gesture'
import { ACTIONS } from './performance-data'
import { createPerformer } from './performer'

/** The value of a track at a share `t` of the action, on the straight line between two points. */
function at(track: Track, t: number): number {
  const index = Math.max(1, track.findIndex(point => point[0] >= t))
  const [from, a] = track[index - 1]!
  const [to, b] = track[index]!
  return to === from ? b : a + (b - a) * (t - from) / (to - from)
}

describe('the curtsy of her body (PRO-1262)', () => {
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
    expect(at(curtsy.body!.dip!, half)).toBeGreaterThanOrEqual(0.08)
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
          expect(at(seen.eyeSmile!, ms / durationMs)).toBeCloseTo(SMILE_CAPS.happy.eyeSmile)
        }
      }
    }
  })

  it('opens them and smiles as she comes up', () => {
    expect(at(curtsy.tracks.eyeOpenL!, 0.75)).toBeGreaterThan(-0.5)
    expect(at(curtsy.tracks.eyeSmile!, 0.75)).toBeGreaterThan(0.3)
    expect(at(curtsy.tracks.mouthForm!, 0.75)).toBeGreaterThan(0.4)
  })

  it('goes down only a little on the seat', () => {
    expect(Math.max(...curtsy.front!.body!.dip!.map(point => point[1]))).toBeLessThan(0.02)
    expect(curtsy.front?.tracks.headY).toBeDefined()
  })

  it('has a light form for a quiet time, which goes less deep and leaves the skirt', () => {
    const half = 600 / curtsyLight.durationMs
    expect(at(curtsyLight.body!.dip!, half)).toBeLessThan(at(curtsy.body!.dip!, half))
    expect(at(curtsyLight.body!.dip!, half)).toBeGreaterThan(0)
    expect(curtsyLight.cues).toBeUndefined()
  })
})

const FORMS = ['curtsy', 'curtsyLight'] as const

/** Every frame of one curtsy, at 60 in a second, with no variation of its size and speed. */
function frames(name: typeof FORMS[number], art = true) {
  const performer = createPerformer({ random: () => 0.5 })
  performer.step(0)
  performer.play(name, 0, false, art)
  return Array.from({ length: Math.floor((ACTION_MS[name] - 1) / 16) }, (_, i) => {
    const at = (i + 1) * 16
    return { at, frame: performer.step(at) }
  })
}

describe('the art of the curtsy on her body (PRO-1262, art of PRO-1263)', () => {
  it('is one pose for both forms, which takes her hands up less far in the light one', () => {
    expect(FORMS.map(gestureOf)).toEqual(['curtsy', 'curtsy'])
    expect(CURTSY_REACH).toEqual({ curtsy: 0.85, curtsyLight: 0.3 })
    expect(GESTURES.curtsy.knees).toEqual({ parameter: 'ParamCurtsy', reach: CURTSY_REACH })
    expect(gestureOf('nod')).toBeUndefined()
  })

  it.each([['curtsy', 0.1], ['curtsyLight', 0.055]] as const)('%s: goes as low as before the mended art, or a little lower', (name, before) => {
    // In pixels of the canvas of the art. She stands 2526 high on it, and `ParamCurtsy` at 1 dips her body 56.
    const height = 2526
    const knees = Math.max(...ACTIONS[name].body!.dip!.map(point => point[1]))
    const total = knees * height + (1 - knees) * 56 * CURTSY_REACH[name]
    expect(total).toBeGreaterThanOrEqual(before * height)
    expect(total).toBeLessThanOrEqual(before * height * 1.05)
  })

  it.each(FORMS)('%s: moves her hands with her knees, from rest to its reach and back', (name) => {
    const reach = CURTSY_REACH[name]
    const deepest = Math.max(...ACTIONS[name].body!.dip!.map(point => point[1]))
    for (const { at, frame } of frames(name)) {
      expect(frame.gesture?.name, `${at}`).toBe('curtsy')
      const share = frame.gesture!.knees! / reach
      expect(share, `${at}`).toBeGreaterThanOrEqual(0)
      expect(share, `${at}`).toBeLessThanOrEqual(1)
      const knees = Math.max(0, Math.min(1, (frame.body.dip ?? 0) / deepest))
      expect(Math.abs(share - knees), `${at}`).toBeLessThan(0.05)
      if (at <= 32 || at >= 1328)
        expect(share, `${at}`).toBeLessThan(0.15)
      if (at >= 600 && at <= 700)
        expect(share, `${at}`).toBeGreaterThan(0.9)
    }
  })

  it.each(FORMS)('%s: shows at once after a click, with her head and her knees, while its art fades in', (name) => {
    // The art fades in over 150 ms (`crossfade_ms` of its manifest). Her body does not wait for the end of it.
    const { frame } = frames(name).find(({ at }) => at >= 128)!
    // 2 degrees of the head, and about 2 pt of her height.
    expect(frame.values.headY).toBeLessThan(-2 / 30)
    expect(frame.body.dip).toBeGreaterThan(0.008)
  })

  it('plays with her body alone when the art does not go with it', () => {
    const without = frames('curtsy', false)
    expect(without.every(({ frame }) => frame.gesture === undefined)).toBe(true)
    const low = without.find(({ at }) => at >= 640)!.frame
    expect(low.body.dip).toBeGreaterThan(0.08)
    expect(low.values.headY).toBeLessThan(-0.5)
  })

  it('has no art on the seat, where she plays the seated form', () => {
    expect(playedAction('curtsy', 'sitting', true)).toBe('curtsy')
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.setStance('sit')
    performer.play('curtsy', 0)
    const frame = performer.step(640)
    expect(frame.gesture).toBeUndefined()
    expect(frame.body.dip ?? 0).toBeLessThan(0.02)
  })

  it('goes on with her body when the art has to go in the middle', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('curtsy', 0)
    for (let at = 16; at <= 480; at += 16)
      performer.step(at)
    performer.dropGesture(480)
    let frame = performer.step(496)
    expect(frame.gesture).toBeUndefined()
    for (let at = 512; at <= 640; at += 16)
      frame = performer.step(at)
    expect(frame.gesture).toBeUndefined()
    expect(frame.body.dip).toBeGreaterThan(0.08)
  })

  it('goes with an action only while she stands at the front, does not walk, and the model is there', () => {
    const now = { state: 'standing' as const, front: true, walking: false, ready: true }
    expect(artGoesWith('curtsy', now)).toBe(true)
    for (const other of [{ ready: false }, { walking: true }, { front: false }, { state: 'sitting' as const }, { state: 'held' as const }, { state: 'air' as const }])
      expect(artGoesWith('curtsy', { ...now, ...other }), JSON.stringify(other)).toBe(false)
  })

  it('writes the parameter of the art, at rest while the pose only fades, and less with reduced motion', () => {
    const value = (elapsedMs: number | undefined, reduced = false) => gestureValues('curtsy', elapsedMs, reduced, 0.4)
    expect(value(600)).toEqual([{ parameter: 'ParamCurtsy', value: 0.4 }])
    expect(value(undefined)).toEqual([{ parameter: 'ParamCurtsy', value: 0 }])
    expect(value(600, true)[0]!.value).toBeCloseTo(0.14)
  })

  it('turns the head of the art by 8 degrees at the most', () => {
    const values: Record<string, number> = { ParamAngleX: 20, ParamAngleY: -22, ParamAngleZ: 9 }
    clampPose({ getParameterValueById: id => values[id] ?? 0, setParameterValueById: (id, next) => { values[id] = next } }, limitsOf('curtsy'))
    expect(values).toEqual({ ParamAngleX: 8, ParamAngleY: -8, ParamAngleZ: 8 })
  })

  it('stays loaded, so that the next call finds it', () => {
    const idle = [{ name: 'curtsy' as const, usedAt: 0 }, { name: 'wave' as const, usedAt: 0 }]
    expect(gesturesToRelease(idle, 3_600_000)).toEqual(['wave'])
    expect(gesturesToRelease(idle, 0, true)).toEqual(['wave'])
  })
})
