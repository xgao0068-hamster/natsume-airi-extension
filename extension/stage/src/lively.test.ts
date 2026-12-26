import type { ActionName, FaceName } from '../../shared/performances'
import type { BodyKey, BodyValues } from './figure-motion'
import type { Channel, ChannelValues, Track } from './performance-data'

import { describe, expect, it } from 'vitest'

import { GESTURES } from '../../shared/performances'
import { BREATHS, CALM_SPREAD, createBreath, SHIFT_CLEAR_MS, WAIST_SWAY } from './breath'
import { GESTURE_SETTLE_MS, gestureValues, handIsOut, SWAP_DOWN_MS, SWAP_FADE_MS, SWAP_SINK, swapAt } from './gesture'
import { ACTIONS } from './performance-data'
import { BLINK_WAIT_MS, createPerformer, EYE_LEAD_MS, heldLife, HOLD_LIFE_MS, landing, LANDING, sampleAction } from './performer'

/** The frames of one play, one every 4 ms. Reduced motion leaves only the tracks, with no drift. */
function record(name: ActionName, options: { random?: number, reducedMotion?: boolean, until?: number } = {}) {
  const performer = createPerformer({ random: () => options.random ?? 0.5, reducedMotion: options.reducedMotion })
  performer.step(0)
  performer.play(name, 0)
  const frames: Array<{ at: number, values: ChannelValues, body: BodyValues, gesture?: { elapsedMs: number, size?: number } }> = []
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
    // Weight transfers, turns at the belt and dips move nothing at her soles. `x` would slide them.
    for (const name of ['wave', 'chin', 'hips'] as const) {
      for (const key of Object.keys(ACTIONS[name].body ?? {}))
        expect(['bend', 'sway', 'shift', 'dip'], `${name} ${key}`).toContain(key)
    }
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
  it('keeps the wave at full reach and on the art clock for every random size (PRO-1451)', () => {
    for (const random of [0, 0.5, 0.999]) {
      const frames = record('wave', { random, until: 3400 })
      for (const { at, gesture } of frames.filter(frame => frame.at % 100 === 0 && frame.at < 3400)) {
        expect(gesture?.elapsedMs).toBe(at)
        expect(gestureValues('wave', at, false, 0, gesture?.size)).toEqual(gestureValues('wave', at))
      }
      expect(frames.at(-1)!.gesture).toBeUndefined()
    }
  })

  it('moves the hand a little less in a small play, and never farther than the art', () => {
    const sizeAt = (random: number) => record('shush', { random, until: 100 }).at(-1)!.gesture!.size
    expect(sizeAt(0)).toBeCloseTo(0.9, 6)
    expect(sizeAt(0.999)).toBeUndefined()
    const value = (size: number) => gestureValues('shush', 340, false, 0, size)[0]!.value
    expect(value(0.9)).toBeCloseTo(value(1) * 0.9, 6)
  })

  it.each([
    ['holdTea', 'ParamTeaSip', 2700],
    ['giggle', 'ParamGiggleRaise', 1600],
  ] as const)('%s reaches the mouth at every size and settles before the next gesture', (name, axis, at) => {
    const lift = (ms: number, size: number, remaining = 1) =>
      gestureValues(name, ms, false, 0, size, remaining).find(item => item.parameter === axis)?.value
    for (const size of [0.9, 1, 1.1]) {
      const values = Array.from({ length: GESTURES[name].ms / 10 + 1 }, (_, i) => lift(i * 10, size)!)
      expect(Math.max(...values)).toBe(1)
      expect(lift(at, size)).toBe(1)
    }
    expect(handIsOut(name, at)).toBe(true)
    const performer = createPerformer({ random: () => 0 })
    performer.step(0)
    performer.play(name, 0)
    const now = at / 0.9
    performer.step(now)
    performer.play('chin', now)
    for (const [fraction, expected] of [[0, 1], [0.5, 0.5], [0.99, 0]] as const) {
      const gesture = performer.step(now + fraction * GESTURE_SETTLE_MS).gesture!
      expect(gesture.name).toBe(name)
      expect(lift(gesture.elapsedMs, gesture.size ?? 1, gesture.remaining)).toBeCloseTo(expected, 3)
    }
    expect(performer.step(now + GESTURE_SETTLE_MS).gesture?.name).toBe('chin')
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

  const hand = (gesture: { elapsedMs: number, size?: number, remaining?: number }) => gestureValues('wave', gesture.elapsedMs, false, 0, gesture.size, gesture.remaining)[0]!.value

  it('lets the hand of the old one come back first, and then changes', () => {
    expect(handIsOut('wave', 960)).toBe(true)
    const performer = change()
    let before = hand({ elapsedMs: 960 })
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

  it('changes at once for your hand, and waits for no hand that is at rest already', () => {
    expect(change(true).step(976).gesture?.name).toBe('chin')
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('hips', 0)
    performer.step(1000)
    performer.play('chin', 1000)
    // Only the time that she needs to get down for the change.
    expect(performer.step(1016).gesture?.name).toBe('hips')
    expect(performer.step(1000 + SWAP_DOWN_MS).gesture?.name).toBe('chin')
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

describe('a change of pose is hidden (PRO-1285)', () => {
  type Frame = ReturnType<ReturnType<typeof createPerformer>['step']> & { at: number }

  it('is down with her eyes shut for the whole of the fade, at each change of the pose', () => {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    const frames: Frame[] = []
    for (let at = 4; at <= 10_000; at += 4) {
      if (at === 100)
        performer.play('wave', at)
      if (at === 960)
        performer.play('chin', at)
      frames.push({ at, ...performer.step(at) })
    }
    const changes = frames.filter((frame, index) => index > 0 && frame.gesture?.name !== frames[index - 1]!.gesture?.name)
    expect(changes.map(frame => frame.gesture?.name)).toEqual(['wave', 'chin', undefined])
    for (const change of changes) {
      for (const frame of frames.filter(item => item.at >= change.at && item.at <= change.at + SWAP_FADE_MS)) {
        expect(frame.values.eyeOpenL, `at ${frame.at}`).toBeLessThanOrEqual(-0.95)
        expect(frame.values.eyeOpenR, `at ${frame.at}`).toBeLessThanOrEqual(-0.95)
        expect(frame.body.dip, `at ${frame.at}`).toBeGreaterThanOrEqual(SWAP_SINK - 1e-9)
        expect(frame.swapping, `at ${frame.at}`).toBe(true)
      }
    }
  })

  it('goes down, stays, and comes up, and is over', () => {
    for (let ms = SWAP_DOWN_MS; ms <= SWAP_DOWN_MS + SWAP_FADE_MS; ms += 1)
      expect(swapAt(ms), `at ${ms}`).toMatchObject({ down: 1, shut: 1, hop: 0 })
    expect(swapAt(0)).toEqual({ down: 0, shut: 0, hop: 0 })
    expect(swapAt(-1)).toBeUndefined()
    expect(swapAt(1000)).toBeUndefined()
  })

  it('does not come before the answer to your hand, or where the art does not show', () => {
    for (const [art, urgent] of [[true, true], [false, false]] as const) {
      const performer = createPerformer({ random: () => 0.5 })
      performer.step(0)
      performer.play('wave', 0, false, art, urgent)
      const first = performer.step(4)
      expect(first.gesture?.name).toBe('wave')
      expect(first.swapping).toBeUndefined()
      expect(performer.step(150).values.eyeOpenL ?? 0).toBeGreaterThan(-0.05)
    }
  })
})

describe('the three gestures have a face where none is asked for (PRO-1285)', () => {
  const most = (frames: ReturnType<typeof record>, channel: Channel, from = 0, to = Number.POSITIVE_INFINITY) =>
    Math.max(...frames.filter(frame => frame.at >= from && frame.at <= to).map(frame => frame.values[channel] ?? 0))

  it('waves with a happy face, and shuts her eyes in a smile in the middle', () => {
    const frames = record('wave')
    // Between the blinks of the two changes of pose.
    const shut = frames.filter(frame => frame.at >= 500 && frame.at <= 2500 && (frame.values.eyeOpenL ?? 0) <= -0.95)
    expect(shut.length * 4).toBeGreaterThanOrEqual(300)
    expect(shut.length * 4).toBeLessThanOrEqual(420)
    for (const frame of shut)
      expect(frame.values.eyeSmile, `at ${frame.at}`).toBeGreaterThan(0.35)
    expect(most(frames, 'eyeSmile')).toBeGreaterThanOrEqual(0.5)
    expect(most(frames, 'mouthForm')).toBeGreaterThanOrEqual(0.55)
    expect(most(frames, 'mouthOpen')).toBeGreaterThanOrEqual(0.1)
  })

  it('thinks with her eyes up, has it at about three seconds, and smiles at the end', () => {
    const frames = record('chin')
    const thinking = nearest(frames, 1500)
    expect(thinking.gazeY).toBeGreaterThan(0.45)
    expect(thinking.gazeX).toBeLessThan(-0.4)
    expect(thinking.press).toBeLessThan(-0.6)
    expect(thinking.browY ?? 0).toBeLessThan(0.1)
    expect(most(frames, 'browY', 2900, 3600)).toBeGreaterThanOrEqual(0.8)
    const after = nearest(frames, 6500)
    expect(after.mouthForm).toBeGreaterThanOrEqual(0.5)
    expect(after.eyeSmile).toBeGreaterThanOrEqual(0.3)
  })

  it('is proud with one brow up, and huffs with her chin up and her eyes shut', () => {
    const frames = record('hips')
    const proud = nearest(frames, 1000)
    expect(proud.browYL! - proud.browYR!).toBeGreaterThan(0.5)
    expect(proud.mouthForm).toBeGreaterThan(0.4)
    expect(nearest(frames, 1600).eyeOpenL).toBeLessThanOrEqual(-0.95)
    expect(most(frames, 'headY', 1400, 2000)).toBeGreaterThanOrEqual(0.35)
    expect(most(frames, 'headY', 600, 1200)).toBeLessThan(0.2)
  })

  /** The frames of a play with a face that was asked for before it. */
  function asked(name: ActionName, face: FaceName, holdMs: number) {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.setFace(face, 0, { holdMs })
    performer.play(name, 0)
    return Array.from({ length: ACTIONS[name].durationMs / 4 }, (_, i) => performer.step((i + 1) * 4).values)
  }

  it.each(['wave', 'chin', 'hips'] as const)('%s: keeps to the face that was asked for, also after that one ends', (name) => {
    for (const holdMs of [60_000, 500]) {
      // Her own face would take these far up. A face that goes may swing a little past its rest.
      for (const values of asked(name, 'sad', holdMs)) {
        for (const channel of ['mouthForm', 'browY', 'browYL', 'eyeSmile'] as const)
          expect(values[channel] ?? 0, channel).toBeLessThanOrEqual(0.1)
      }
    }
  })
})

describe('the body takes part, far enough to be seen (PRO-1285)', () => {
  const span = (name: ActionName, key: BodyKey, from = 0, to = Number.POSITIVE_INFINITY): [number, number] => {
    const values = record(name).filter(frame => frame.at >= from && frame.at <= to).map(frame => frame.body[key] ?? 0)
    return [Math.min(...values), Math.max(...values)]
  }

  it('goes down and draws up into the wave, and sways with its beats, each less than the one before', () => {
    expect(span('wave', 'dip', 0, 260)[1]).toBeGreaterThanOrEqual(0.02)
    expect(span('wave', 'dip', 260, 700)[0]).toBeLessThanOrEqual(-0.015)
    const beats = [span('wave', 'shift', 300, 650)[1], -span('wave', 'shift', 650, 1000)[0], span('wave', 'shift', 1000, 1350)[1]]
    expect(beats[0]).toBeGreaterThanOrEqual(1.7)
    expect(beats[0]).toBeLessThanOrEqual(2.3)
    expect(beats[1]).toBeLessThan(beats[0]!)
    expect(beats[2]).toBeLessThan(beats[1]!)
    const [left, right] = span('wave', 'shift')
    expect(Math.min(-left, right)).toBeGreaterThanOrEqual(1.3)
  })

  it('goes down and draws up for the hands on her hips, and then puts her weight on the other side', () => {
    expect(span('hips', 'dip')[1]).toBeGreaterThanOrEqual(0.025)
    expect(span('hips', 'dip')[0]).toBeLessThanOrEqual(-0.012)
    expect(span('hips', 'bend', 300, 1800)[0]).toBeLessThanOrEqual(-5)
    expect(span('hips', 'sway', 300, 1800)[1]).toBeGreaterThanOrEqual(4)
    expect(span('hips', 'sway', 2200, 3300)[0]).toBeLessThanOrEqual(-4)
    expect(span('hips', 'bend', 2200, 3300)[1]).toBeGreaterThanOrEqual(4)
  })

  it('sinks into the hand under her chin, and rocks once', () => {
    expect(span('chin', 'dip')[1]).toBeGreaterThanOrEqual(0.025)
    expect(span('chin', 'bend')[0]).toBeLessThanOrEqual(-4.5)
    expect(span('chin', 'bend', 4000, 4500)[1] - span('chin', 'bend', 3400, 3600)[1]).toBeGreaterThanOrEqual(1.5)
  })

  it('goes up on her toes to look up, draws herself up to breathe in, and goes down to look down', () => {
    expect(span('lookUp', 'lift')[1]).toBeGreaterThanOrEqual(0.012)
    expect(span('lookUp', 'dip')[0]).toBeLessThanOrEqual(-0.012)
    expect(span('deepBreath', 'dip')[0]).toBeLessThanOrEqual(-0.015)
    expect(span('deepBreath', 'dip')[1]).toBeGreaterThanOrEqual(0.025)
    expect(span('lookDown', 'dip')[1]).toBeGreaterThanOrEqual(0.035)
    expect(Math.max(...record('deepBreath').map(frame => frame.values.puff ?? 0))).toBeGreaterThanOrEqual(0.6)
    const up = nearest(record('lookUp'), 600)
    expect(up.eyeOpenL).toBeGreaterThanOrEqual(0.3)
    expect(up.mouthOpen).toBeGreaterThanOrEqual(0.2)
  })
})

describe('the last return of a part (PRO-1285)', () => {
  const track: Track = [[0, 0], [0.2, 0.8], [0.6, 0.8], [1, 0]]
  const back = (u: number) => landing(track, 0.6 + 0.4 * u, 2000)

  it('arrives early, goes a little past its rest, and stops there', () => {
    expect(back(LANDING.arrive)).toBeCloseTo(0, 6)
    expect(back((1 + LANDING.arrive) / 2)).toBeCloseTo(-0.8 * LANDING.past, 6)
    expect(back(1)).toBeCloseTo(0, 6)
  })

  it('leaves alone what is before it, a short return, and a part that is at its rest nearly', () => {
    expect(landing(track, 0.5, 2000)).toBeUndefined()
    expect(landing(track, 0.8, 400)).toBeUndefined()
    expect(landing([[0, 0], [0.5, 0.05], [1, 0]], 0.8, 2000)).toBeUndefined()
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

  it('takes the finger of the hush as far as before, and the cup all the way to her lips', () => {
    const walk = (name: 'shush' | 'holdTea', parameter: string) => Array.from({ length: GESTURES[name].ms / 4 + 1 }, (_, i) =>
      gestureValues(name, i * 4).find(item => item.parameter === parameter)!.value)
    expect(Math.max(...walk('shush', 'ParamShushFinger'))).toBeGreaterThanOrEqual(0.81)
    expect(Math.max(...walk('holdTea', 'ParamTeaSip'))).toBe(1)
  })
})

describe('the three gestures that had a tilt of the head only (PRO-1285)', () => {
  it.each(['wave', 'chin', 'hips'] as const)('%s: has eyes that go first, a body that follows, and a way back to rest', (name) => {
    const { tracks, body } = ACTIONS[name]
    const head = name === 'wave' ? tracks.headY! : tracks.headZ!
    const weight = name === 'wave' ? body!.shift! : tracks.bodyZ!
    expect(weight).toBeDefined()
    expect(tracks.gazeX![1]![0]).toBeLessThan(head[1]![0])
    for (const track of [...Object.values(tracks), ...Object.values(body!)]) {
      expect(track[0]).toEqual([0, 0])
      expect(track.at(-1)).toEqual([1, 0])
      expect(track.map(point => point[0])).toEqual([...track.map(point => point[0])].sort((a, b) => a - b))
    }
    // The head changes its mind once or twice before it comes back: it is not one hold.
    const turns = head.slice(1, -1).map((point, index, all) => index === 0 ? 0 : Math.sign(point[1] - all[index - 1]![1])).filter(Boolean)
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
      if (frame.shift !== 0)
        started ??= at
      most = Math.max(most, Math.abs(frame.shift))
      last = frame.shift
    }
    expect(started!).toBeGreaterThanOrEqual(eyesAt + SHIFT_CLEAR_MS)
    expect(most).toBeCloseTo(1.3 + WAIST_SWAY, 3)
    expect(Math.abs(last)).toBeCloseTo(1.3, 6)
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
    performer.setFace('sleepy', 0)
    performer.step(1000)
    const before = performer.eyesAt
    performer.play('blink', 1000, true)
    expect(performer.eyesAt).toBe(before)
  })
})
