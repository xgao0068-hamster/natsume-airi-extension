import type { ActionName } from '../../shared/performances'
import type { Channel, ChannelValues, Track } from './performance-data'

import { describe, expect, it } from 'vitest'

import { GESTURES } from '../../shared/performances'
import { BREATHS, CALM_SPREAD, createBreath, SHIFT_CLEAR_MS, WAIST_SWAY } from './breath'
import { GESTURE_SETTLE_MS, gestureValues, handIsOut } from './gesture'
import { ACTIONS } from './performance-data'
import { BLINK_WAIT_MS, createPerformer, EYE_LEAD_MS, heldLife, HOLD_LIFE_MS, sampleAction } from './performer'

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
    const frames = record('giggle', { reducedMotion: true })
    const early = Math.max(...frames.filter(frame => frame.at < 900).map(frame => Math.abs(frame.values.gazeY ?? 0)))
    const late = Math.abs(nearest(frames, 2000).gazeY!)
    expect(late).toBeGreaterThan(early * 0.4)
    expect(late).toBeLessThan(early * 0.85)
    expect(Math.abs(nearest(frames, 2000).headY!)).toBeGreaterThan(0.04)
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

/** The lowest and the highest that the track of a channel of an action goes. */
function extreme(name: ActionName, channel: Channel): [number, number] {
  const values = Array.from({ length: ACTIONS[name].durationMs / 4 + 1 }, (_, i) => sampleAction(name, i * 4)[channel] ?? 0)
  return [Math.min(...values), Math.max(...values)]
}

describe('the reactions of the report (PRO-1285)', () => {
  // How far each went before PRO-1285: they go at least nine tenths as far.
  it.each([
    ['lookUp', 'headY', 0.99],
    ['lookUp', 'gazeY', 0.77],
    ['lookDown', 'headY', -0.99],
    ['lookDown', 'gazeY', -0.77],
    ['lookDown', 'bodyY', -0.22],
    ['tiltLeft', 'headZ', -0.935],
    ['tiltLeft', 'bodyZ', -0.275],
    ['tiltRight', 'headZ', 0.935],
    ['tiltRight', 'bodyZ', 0.275],
    ['deepBreath', 'bust', 0.9],
    ['deepBreath', 'bodyY', 0.55],
    ['deepBreath', 'bodyY', -0.25],
    ['deepBreath', 'headY', 0.4],
    ['deepBreath', 'headY', -0.25],
  ] as const)('%s: %s goes about as far as before', (name, channel, before) => {
    const [low, high] = extreme(name, channel)
    expect((before < 0 ? low : high) / before).toBeGreaterThanOrEqual(0.9)
    expect((before < 0 ? low : high) / before).toBeLessThanOrEqual(1.02)
  })

  it.each(['lookUp', 'lookDown', 'tiltLeft', 'tiltRight'] as const)('%s: the eyes are on their way while the head still winds up', (name) => {
    const early = sampleAction(name, 80)
    const gaze = early.gazeX ?? early.gazeY!
    const channel = name.startsWith('look') ? 'headY' : 'headZ'
    expect(Math.abs(gaze)).toBeGreaterThan(0.15)
    expect(Math.abs(early[channel]!)).toBeLessThan(0.1)
    // The head draws back first, the other way.
    expect(Math.sign(early[channel]!)).toBe(-Math.sign(gaze))
  })

  it('takes the finger of the hush as far as before, and the cup no farther than its limit', () => {
    const walk = (name: 'shush' | 'holdTea', parameter: string) => Array.from({ length: GESTURES[name].ms / 4 + 1 }, (_, i) =>
      gestureValues(name, i * 4).find(item => item.parameter === parameter)!.value)
    expect(Math.max(...walk('shush', 'ParamShushFinger'))).toBeGreaterThanOrEqual(0.81)
    expect(Math.max(...walk('holdTea', 'ParamTeaSip'))).toBeGreaterThanOrEqual(0.34)
    expect(Math.max(...walk('holdTea', 'ParamTeaSip'))).toBeLessThanOrEqual(GESTURES.holdTea.limits.ParamTeaSip)
  })
})

describe('the three gestures that had a tilt of the head only (PRO-1285)', () => {
  it.each(['wave', 'chin', 'hips'] as const)('%s: has eyes that go first, a body that follows, and a way back to rest', (name) => {
    const { tracks, body } = ACTIONS[name]
    for (const channel of ['gazeX', 'headZ', 'bodyZ'] as const)
      expect(tracks[channel], channel).toBeDefined()
    expect(tracks.gazeX![1]![0]).toBeLessThan(tracks.headZ![1]![0])
    for (const track of [...Object.values(tracks), ...Object.values(body!)]) {
      expect(track[0]).toEqual([0, 0])
      expect(track.at(-1)).toEqual([1, 0])
      expect(track.map(point => point[0])).toEqual([...track.map(point => point[0])].sort((a, b) => a - b))
    }
    // The head changes its mind once or twice before it comes back: it is not one hold.
    const turns = tracks.headZ!.slice(1, -1).map((point, index, all) => index === 0 ? 0 : Math.sign(point[1] - all[index - 1]![1])).filter(Boolean)
    expect(turns.filter((sign, index) => index > 0 && sign !== turns[index - 1]).length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the head of the chin on the hand inside its limit in a large play', () => {
    const [low, high] = extreme('chin', 'headZ')
    expect(Math.max(-low, high) * 30 * 1.1).toBeLessThanOrEqual(GESTURES.chin.limits.ParamAngleZ)
  })
})

describe('the idle time is livelier (PRO-1285)', () => {
  /** How long each breath took, in milliseconds, over five minutes of the breath of one `random`. */
  function breaths(random: () => number): { periods: number[], depths: number[] } {
    const breath = createBreath({ random })
    const periods: number[] = []
    const depths: number[] = []
    let last: number | undefined
    let deepest = 0
    let before = 0
    for (let at = 0; at <= 300_000; at += 20) {
      const now = breath.step(at, { face: undefined, mayShift: false })!.breath
      deepest = Math.max(deepest, now)
      if (before <= 0.1 && now > 0.1) {
        if (last !== undefined) {
          periods.push(at - last)
          depths.push(deepest)
        }
        last = at
        deepest = 0
      }
      before = now
    }
    return { periods, depths }
  }

  it('breathes a little differently every few breaths, around the calm one', () => {
    let seed = 7
    const { periods, depths } = breaths(() => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647)
    const half = CALM_SPREAD.periodMs / 2
    expect(Math.max(...periods) - Math.min(...periods)).toBeGreaterThan(100)
    expect(Math.min(...periods)).toBeGreaterThan(BREATHS.calm.periodMs - half - 60)
    expect(Math.max(...periods)).toBeLessThan(BREATHS.calm.periodMs + half + 60)
    expect(Math.max(...depths) - Math.min(...depths)).toBeGreaterThan(0.02)
    // The same number gives the calm breath of before.
    for (const period of breaths(() => 0.5).periods)
      expect(Math.abs(period - BREATHS.calm.periodMs)).toBeLessThanOrEqual(40)
  })

  it('takes her waist along when her weight goes over, and not just after her eyes moved', () => {
    const breath = createBreath({ random: () => 0.5 })
    const eyesAt = 22_000 - 100
    let started: number | undefined
    let most = 0
    let last = 0
    for (let at = 0; at <= 26_000; at += 20) {
      const frame = breath.step(at, { face: undefined, mayShift: true, eyesAt: at >= eyesAt ? eyesAt : undefined })!
      if (frame.bodyZ !== 0)
        started ??= at
      most = Math.max(most, Math.abs(frame.waist ?? 0))
      last = frame.waist ?? 0
    }
    expect(started!).toBeGreaterThanOrEqual(eyesAt + SHIFT_CLEAR_MS)
    expect(most).toBeCloseTo(WAIST_SWAY, 3)
    expect(last).toBe(0)
  })

  const shut = (values: ChannelValues) => (values.eyeOpenL ?? 0) < -0.5

  it('holds a blink of her own back a moment after a new look', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.look(0.2, 0, 1000, 600)
    performer.step(1000)
    performer.play('blink', 1000, true)
    // Without the wait it would be shut now.
    expect(shut(performer.step(1110).values)).toBe(false)
    expect(shut(performer.step(1000 + BLINK_WAIT_MS.least + BLINK_WAIT_MS.spread / 2 + 110).values)).toBe(true)
    expect(performer.eyesAt).toBeGreaterThanOrEqual(1000 + BLINK_WAIT_MS.least)
  })

  it('blinks none of her own while the face has her eyes shut', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.setFace('bliss', 0)
    performer.step(1000)
    const before = performer.eyesAt
    performer.play('blink', 1000, true)
    expect(performer.eyesAt).toBe(before)
  })
})
