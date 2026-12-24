import type { ActionName } from '../../shared/performances'
import type { Channel, ChannelValues, Track } from './performance-data'

import { describe, expect, it } from 'vitest'

import { GESTURE_SETTLE_MS, gestureValues, handIsOut } from './gesture'
import { ACTIONS } from './performance-data'
import { createPerformer, EYE_LEAD_MS, heldLife, HOLD_LIFE_MS } from './performer'

/** The frames of one play, one every 4 ms. Reduced motion leaves only the tracks, with no drift. */
function record(name: ActionName, options: { random?: number, reducedMotion?: boolean, until?: number } = {}) {
  const performer = createPerformer({ random: () => options.random ?? 0.5, reducedMotion: options.reducedMotion })
  performer.step(0)
  performer.play(name, 0)
  const frames: Array<{ at: number, values: ChannelValues, gesture?: { elapsedMs: number, size?: number } }> = []
  for (let at = 4; at <= (options.until ?? ACTIONS[name].durationMs); at += 4)
    frames.push({ at, ...performer.step(at) })
  return frames
}

function startOf(frames: ReturnType<typeof record>, channel: Channel): number {
  return frames.find(frame => Math.abs(frame.values[channel] ?? 0) > 0)!.at
}

function nearest(frames: ReturnType<typeof record>, at: number) {
  return frames.find(frame => frame.at >= at)!.values
}

describe('the eyes go before the head in a reaction (PRO-1285)', () => {
  it('leaves with the eyes, then the head about 80 ms later, then the body', () => {
    const frames = record('giggle', { reducedMotion: true })
    expect(startOf(frames, 'gazeY')).toBeLessThanOrEqual(16)
    expect(startOf(frames, 'headY')).toBeGreaterThanOrEqual(EYE_LEAD_MS)
    expect(startOf(frames, 'headY')).toBeLessThanOrEqual(EYE_LEAD_MS + 16)
    expect(startOf(frames, 'bodyZ')).toBeGreaterThan(startOf(frames, 'headZ'))
  })

  it('brings the eyes back a little once the head has arrived', () => {
    const frames = record('shush', { reducedMotion: true })
    const early = Math.max(...frames.filter(frame => frame.at < 900).map(frame => Math.abs(frame.values.gazeX ?? 0)))
    const late = Math.abs(nearest(frames, 2000).gazeX!)
    expect(late).toBeGreaterThan(early * 0.4)
    expect(late).toBeLessThan(early * 0.85)
    expect(Math.abs(nearest(frames, 2000).headZ!)).toBeGreaterThan(0.04)
  })

  it('leaves the gaze of an action that has one, and the eyes of a rhythm or a jolt', () => {
    expect(record('lookUp', { reducedMotion: true }).every(frame => !frame.values.gazeX)).toBe(true)
    for (const name of ['nod', 'shake', 'flinch', 'crouch'] as const)
      expect(record(name, { reducedMotion: true }).every(frame => !frame.values.gazeX && !frame.values.gazeY), name).toBe(true)
  })
})

describe('her waist and weight answer a tilt of the head (PRO-1285)', () => {
  it('tilts the body a little against the head, where the action says nothing of the body', () => {
    expect(ACTIONS.giggle.tracks.bodyZ).toBeUndefined()
    const at = nearest(record('giggle', { reducedMotion: true }), 750)
    expect(at.headZ!).toBeGreaterThan(0)
    expect(at.bodyZ!).toBeLessThan(0)
    expect(Math.abs(at.bodyZ!)).toBeLessThan(at.headZ!)
  })

  it('keeps her feet where they are in the moves of the three gestures', () => {
    for (const name of ['wave', 'chin', 'hips'] as const)
      expect(Object.keys(ACTIONS[name].body ?? {}).sort(), name).toEqual(['bend', 'sy'])
  })
})

describe('a part that stays is not still (PRO-1285)', () => {
  const held: Track = [[0, 0], [0.1, 0.8], [0.9, 0.8], [1, 0]]

  it('drifts and comes back once, slowly, and is at rest where the stay begins and ends', () => {
    const values = Array.from({ length: 4001 }, (_, ms) => heldLife(held, ms / 4000, 4000))
    expect(heldLife(held, 0.1, 4000)).toBe(0)
    expect(heldLife(held, 0.9, 4000)).toBe(0)
    expect(Math.max(...values)).toBeGreaterThan(0.01)
    expect(Math.min(...values)).toBeLessThan(-0.01)
    // Never more than this share of the range in a second.
    for (let ms = 1; ms < values.length; ms += 1)
      expect(Math.abs(values[ms]! - values[ms - 1]!) * 1000, `at ${ms}`).toBeLessThan(0.4)
  })

  it('leaves a short stay and a move alone', () => {
    const short = (HOLD_LIFE_MS - 100) / 4000
    expect(heldLife([[0, 0], [0.2, 0.8], [0.2 + short, 0.8], [1, 0]], 0.2 + short / 2, 4000)).toBe(0)
    expect(heldLife([[0, 0], [0.5, 0.8], [1, 0]], 0.3, 4000)).toBe(0)
  })

  it('moves a held head in a play, without a jerk', () => {
    const frames = record('shush').filter(frame => frame.at >= 1200 && frame.at <= 2500)
    for (const channel of ['headY', 'headZ'] as const) {
      const values = frames.map(frame => frame.values[channel] ?? 0)
      expect(Math.max(...values) - Math.min(...values), channel).toBeGreaterThan(0.01)
      for (let index = 1; index < values.length; index += 1)
        expect(Math.abs(values[index]! - values[index - 1]!) * 250, channel).toBeLessThan(0.6)
    }
  })
})

describe('no two plays of a hand alike (PRO-1285)', () => {
  it('moves the hand a little less in a small play, and never farther than the art', () => {
    const sizeAt = (random: number) => record('wave', { random, until: 100 }).at(-1)!.gesture!.size
    expect(sizeAt(0)).toBeCloseTo(0.9, 6)
    expect(sizeAt(0.999)).toBeUndefined()
    const value = (size: number) => gestureValues('wave', 340, false, 0, size)[0]!.value
    expect(value(0.9)).toBeCloseTo(value(1) * 0.9, 6)
    const sip = (size: number) => gestureValues('holdTea', 2400, false, 0, size).find(item => item.parameter === 'ParamTeaSip')!.value
    expect(sip(1.1)).toBeLessThanOrEqual(0.35)
  })
})

describe('one gesture changes into another (PRO-1285)', () => {
  /** A wave whose hand is out, and a chin that is asked for after it. */
  function change(urgent = false) {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('wave', 0)
    performer.step(960)
    performer.play('chin', 960, false, true, urgent)
    return performer
  }

  const hand = (gesture: { elapsedMs: number, size?: number }) => gestureValues('wave', gesture.elapsedMs, false, 0, gesture.size)[0]!.value

  it('lets the hand of the old one come back first, and then changes', () => {
    expect(handIsOut('wave', 960)).toBe(true)
    const performer = change()
    let before = 0.78
    for (let at = 976; at < 960 + GESTURE_SETTLE_MS; at += 16) {
      const { gesture } = performer.step(at)
      expect(gesture!.name).toBe('wave')
      expect(hand(gesture!)).toBeLessThanOrEqual(before)
      before = hand(gesture!)
    }
    expect(before).toBeLessThan(0.1)
    const next = performer.step(960 + GESTURE_SETTLE_MS)
    expect(next.gesture).toEqual({ name: 'chin', elapsedMs: 0 })
  })

  it('changes at once for your hand, and for a hand that is at rest already', () => {
    expect(change(true).step(976).gesture?.name).toBe('chin')
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('hips', 0)
    performer.step(1000)
    performer.play('chin', 1000)
    expect(performer.step(1016).gesture?.name).toBe('chin')
  })

  it.each([
    ['she is picked up', (performer: ReturnType<typeof createPerformer>) => performer.setStance('carry')],
    ['the gesture is dropped', (performer: ReturnType<typeof createPerformer>) => performer.dropGesture(990)],
    ['all stops', (performer: ReturnType<typeof createPerformer>) => performer.stop(990)],
    ['another action comes', (performer: ReturnType<typeof createPerformer>) => performer.play('nod', 990)],
  ])('forgets the gesture that waits when %s', (_, interrupt) => {
    const performer = change()
    interrupt(performer)
    for (let at = 1000; at <= 1400; at += 16)
      expect(performer.step(at).gesture?.name).not.toBe('chin')
  })
})
