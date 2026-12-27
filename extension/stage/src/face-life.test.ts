import { describe, expect, it } from 'vitest'

import { BRIDGE_MS, bridgeLook, bridgeWeight, createEyelid, createFaceWeights, createGazeJump, facePartOf, SHIMMER_MS, shimmerAt } from './face-life'
import { FACES } from './performance-data'
import { createPerformer, sampleAction } from './performer'

const FIXED = { random: () => 0.5 }

/** Steps a performer at 60 frames a second from `from` to `to` and returns the last frame. */
function run(performer: ReturnType<typeof createPerformer>, from: number, to: number) {
  let frame = performer.step(from)
  for (let at = from + 16; at <= to; at += 16)
    frame = performer.step(at)
  return frame
}

function weights(until: number, holdMs = 0) {
  const face = createFaceWeights(holdMs)
  for (let at = 0; at <= until; at += 16)
    face.step(1, at, 16)
  return face
}

describe('the parts of a face (PRO-1256)', () => {
  it('knows which part a channel belongs to', () => {
    expect((['browY', 'eyeOpenL', 'gazeX', 'ballForm', 'mouthForm', 'jaw', 'cheek', 'headY', 'lean'] as const).map(facePartOf))
      .toEqual(['brow', 'eye', 'eye', 'eye', 'mouth', 'mouth', 'blush', 'rest', 'rest'])
  })

  it('moves the brows before the eyes, and the mouth after them', () => {
    const face = weights(150)
    expect(face.weight('brow')).toBeGreaterThan(face.weight('eye'))
    expect(face.weight('eye')).toBeGreaterThan(face.weight('mouth'))
  })

  it('goes a little past the face and settles on it', () => {
    const face = createFaceWeights()
    let most = 0
    for (let at = 0; at <= 2000; at += 16) {
      face.step(1, at, 16)
      most = Math.max(most, face.weight('brow'))
    }
    expect(most).toBeGreaterThan(1.02)
    expect(most).toBeLessThan(1.1)
    expect(face.weight('brow')).toBeCloseTo(1, 2)
    expect(face.settled()).toBe(true)
  })

  it('brings a blush up slowly and takes it back slowly', () => {
    const face = weights(448)
    expect(face.weight('blush')).toBeGreaterThan(0.3)
    expect(face.weight('blush')).toBeLessThan(0.7)
    for (let at = 464; at <= 2000; at += 16)
      face.step(1, at, 16)
    for (let at = 2016; at <= 2600; at += 16)
      face.step(0, at, 16)
    expect(face.weight('blush')).toBeGreaterThan(0.3)
    expect(face.weight('brow')).toBeLessThan(0.05)
  })

  it('waits for the face in between before it starts', () => {
    expect(weights(80, 90).weight('brow')).toBe(0)
    expect(weights(200, 90).weight('brow')).toBeGreaterThan(0)
  })

  it('has a face in between that comes and goes', () => {
    expect([bridgeWeight(0), bridgeWeight(BRIDGE_MS / 2), bridgeWeight(BRIDGE_MS)]).toEqual([0, 1, 0])
    expect(bridgeLook('smile', 'angry').eyeOpenL).toBeLessThan(0)
  })
})

describe('the eyes (PRO-1256)', () => {
  it('jumps most of the way at once and adjusts after it', () => {
    const gaze = createGazeJump()
    let at = { x: 0, y: 0 }
    for (let step = 0; step < 5; step += 1)
      at = gaze.step({ x: 1, y: 0 }, 16)
    expect(at.x).toBeGreaterThan(0.75)
    expect(at.x).toBeLessThan(0.9)
    for (let step = 0; step < 100; step += 1)
      at = gaze.step({ x: 1, y: 0 }, 16)
    expect(at.x).toBeCloseTo(1, 2)
  })

  it('shuts an eye at once and opens it slowly', () => {
    const lid = createEyelid()
    expect(lid.step(1, 0)).toBe(1)
    expect(lid.step(0, 16)).toBe(0)
    expect(lid.step(1, 32)).toBeCloseTo(16 / 140, 6)
    expect(lid.step(1, 172)).toBe(1)
  })

  it('trembles for a moment when something moves her much', () => {
    expect(Math.abs(shimmerAt('startled', 27.5))).toBeGreaterThan(0.05)
    expect(shimmerAt('startled', SHIMMER_MS)).toBe(0)
    expect(shimmerAt('smile', 27.5)).toBe(0)
  })

  it('makes the pupils smaller when the eyes go wide, and larger in delight', () => {
    expect(FACES.surprised.channels.ballForm).toBeLessThan(0)
    expect(FACES.startled.channels.ballForm).toBeLessThan(0)
    expect(FACES.expectant.channels.ballForm).toBeGreaterThan(0)
  })
})

describe('the lashes of turned eyes (PRO-1498)', () => {
  it.each([-90, -45, 45, 90])('keeps the shut lash through a yawn and a blink at %i degrees', (yaw) => {
    const lid = createEyelid(yaw)
    const yawn = 1 + sampleAction('yawning', 1400).eyeOpenL!
    expect(yawn).toBeCloseTo(0.05)
    expect(lid.step(1, 0)).toBe(1)
    expect(lid.step(yawn, 16)).toBe(0)
    for (const [i, open] of [0, 0.02, 0.06, 0.1, yawn, 0].entries())
      expect(lid.step(open, 32 + i * 16)).toBe(0)
    // Opening still advances during the shut frames, even at high frame rates.
    for (let ms = 4; ms <= 140; ms += 4) {
      const open = lid.step(1, 112 + ms)
      expect(open === 0 || open >= 0.12).toBe(true)
      if (ms >= 24)
        expect(open).toBeCloseTo(ms / 140)
    }
  })

  it('does not flicker when the opening drifts around the change of lashes', () => {
    const lid = createEyelid(45)
    const openings = [0.2, 0.13, 0.11, 0.13, 0.12, 0.15, 0.13]
    expect(openings.map((value, i) => lid.step(value, i * 16))).toEqual([0.2, 0.13, 0, 0, 0, 0.15, 0.13])
  })

  it('keeps the independent front lashes on the original curve', () => {
    const lid = createEyelid(0)
    const openings = [1, 0.12, 0.05, 0, 0.06, 0.1]
    expect(openings.map((value, i) => lid.step(value, i * 16))).toEqual(openings)
  })
})

describe('the performer and the face (PRO-1256)', () => {
  it('shows the brows, then the eyes, then the mouth', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace('angry', 0)
    const { values } = run(performer, 16, 80)
    const { browY, eyeForm } = FACES.angry.channels
    expect(values.browY! / browY!).toBeGreaterThan((values.eyeForm ?? 0) / eyeForm! + 0.2)
    expect(Math.abs(values.mouthForm ?? 0)).toBe(0)
  })

  it('blushes slowly, after the rest of the face is there', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace('shy', 0, { holdMs: 60_000 })
    const early = run(performer, 16, 300).values
    expect(early.cheek).toBeLessThan(0.5)
    expect(early.browAngle!).toBeGreaterThan(FACES.shy.channels.browAngle! * 0.8)
    run(performer, 304, 2000)
    performer.stop(2000)
    expect(run(performer, 2016, 2600).values.cheek).toBeGreaterThan(0.2)
  })

  it('goes through a face in between, and not straight from one to the other', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace('smile', 0, { holdMs: 60_000 })
    run(performer, 16, 1000)
    performer.setFace('angry', 1000)
    let lowest = 0
    for (let at = 1016; at <= 1300; at += 4)
      lowest = Math.min(lowest, performer.step(at).values.eyeOpenL ?? 0)
    // Both faces narrow the eyes less than this.
    expect(lowest).toBeLessThan(-0.24)
  })

  it('jumps with the eyes to where she looks', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.look(1, 0, 0, 1000)
    expect(run(performer, 16, 80).values.gazeX).toBeGreaterThan(0.65)
  })

  it('blinks twice now and then', () => {
    const performer = createPerformer({ random: () => 0.05 })
    performer.step(0)
    performer.play('blink', 0)
    expect(performer.step(104).values.eyeOpenL).toBeLessThan(-0.9)
    performer.step(200)
    performer.step(300)
    expect(performer.step(364).values.eyeOpenL).toBeLessThan(-0.9)
  })

  it.each(['reduced motion', 'the preview'] as const)('keeps the parts of a face together with %s', (how) => {
    const performer = createPerformer({ ...FIXED, reducedMotion: how === 'reduced motion' })
    if (how === 'the preview')
      performer.setStyle({ face: false })
    performer.step(0)
    performer.setFace('angry', 0)
    const { values } = run(performer, 16, 80)
    expect(values.browY! / FACES.angry.channels.browY!).toBeCloseTo(values.mouthForm! / FACES.angry.channels.mouthForm!, 9)
  })
})
