import type { FaceName } from '../../shared/performances'
import type { DrawnFaceInput, DrawnFrame } from './drawn-face'

import { describe, expect, it } from 'vitest'

import { ACT_NAMES, ACTION_MS, FACE_NAMES, FACE_SYMBOLS, resolveFaceName } from '../../shared/performances'
import { createDrawnFace, DRAWN_FACES, PUPIL_NARROW_MS, PUPIL_WIDEN_EVERY_MS, PUPIL_WIDEN_FIRST_MS, PUPIL_WIDEN_MS, pupilRound, SWAP_IN_MS, SWAP_OUT_MS } from './drawn-face'
import { BUBBLE_PERIOD_MS, bubbleRadius, piecesOf, POP_MS, pupilShape } from './drawn-face-art'
import { FACES } from './performance-data'
import { createPerformer } from './performer'

const NEW_FACES: ReadonlyArray<[FaceName, string]> = [
  ['catSmile', '猫猫笑'],
  ['catSmug', '猫猫得意'],
  ['catPlead', '猫猫求你'],
  ['catGiggle', '猫猫偷笑'],
  ['tongueOut', '吐舌头'],
  ['starEyes', '星星眼'],
  ['heartEyes', '爱心眼'],
  ['scrunch', '用力闭眼'],
  ['beanStare', '豆豆眼'],
  ['teary', '泪汪汪'],
  ['drool', '流口水'],
  ['flustered', '慌张'],
  ['snooze', '鼻涕泡'],
]

/** Plays frames of one input, 10 ms apart, and returns the last one. */
function player(options: { reducedMotion?: boolean } = {}) {
  const drawn = createDrawnFace(options)
  let nowMs = 1000
  const play = (input: Partial<DrawnFaceInput>, ms = 400, each?: (frame: DrawnFrame | undefined) => void): DrawnFrame | undefined => {
    let frame: DrawnFrame | undefined
    for (const end = nowMs + ms; nowMs < end;) {
      nowMs += 10
      frame = drawn.step({ face: undefined, canShow: true, speaking: false, ...input, nowMs })
      each?.(frame)
    }
    return frame
  }
  return { drawn, play }
}

describe('the drawn faces', () => {
  it('can each be asked for by name, with a Chinese label and features of its own', () => {
    for (const [name, label] of NEW_FACES) {
      expect(FACE_NAMES, name).toContain(name)
      expect(ACT_NAMES, name).toContain(`face.${name}`)
      expect(FACES[name].label, name).toBe(label)
      expect(FACE_SYMBOLS[name], name).toBeDefined()
      const definition = DRAWN_FACES[name]!
      expect(definition.mouth ?? definition.eyes ?? definition.extras, name).toBeDefined()
    }
    expect(Object.keys(DRAWN_FACES).sort()).toEqual([...NEW_FACES.map(([name]) => name), 'dizzy'].sort())
  })

  it('has a picture for each of its parts', () => {
    for (const definition of Object.values(DRAWN_FACES)) {
      for (const part of [definition!.mouth, definition!.eyes, ...definition!.extras ?? []]) {
        if (part)
          expect(piecesOf(part).length, part).toBeGreaterThan(0)
      }
    }
  })

  it('brings the features of the face, at their full size after the change', () => {
    for (const [name] of NEW_FACES) {
      const frame = player().play({ face: name })!
      const definition = DRAWN_FACES[name]!
      expect(frame.mouth, name).toEqual(definition.mouth ? { part: definition.mouth, size: 1 } : { size: 1 })
      expect(frame.eyes, name).toEqual(definition.eyes ? { part: definition.eyes, size: 1 } : { size: 1 })
      expect(frame.extras.map(extra => extra.part), name).toEqual(definition.extras ?? [])
    }
  })

  it('costs nothing while she has her own face', () => {
    const { drawn, play } = player()
    for (const face of [undefined, 'smile', 'sad'] as const) {
      expect(play({ face })).toBeUndefined()
      expect(drawn.moving).toBe(false)
    }
    play({ face: 'catPlead' })
    expect(drawn.moving).toBe(false)
    // Back to her own face: the drawn features go, and nothing is left to draw.
    expect(play({ face: 'smile' })).toBeUndefined()
    expect(drawn.moving).toBe(false)
  })

  it('has one mouth and one pair of eyes at a time: the one goes, and then the next comes', () => {
    const { play } = player()
    play({ face: 'beanStare' })
    const seen: DrawnFrame[] = []
    play({ face: 'catPlead' }, SWAP_OUT_MS + SWAP_IN_MS + 30, frame => seen.push(frame!))
    for (const slot of ['mouth', 'eyes'] as const) {
      const parts = seen.map(frame => frame[slot].part)
      const changed = parts.findIndex(part => part !== parts[0])
      expect(changed, slot).toBeGreaterThan(0)
      expect(parts.slice(changed).every(part => part === parts[changed]), slot).toBe(true)
      // It is gone to nothing where the next one takes its place.
      expect(seen[changed]![slot].size, slot).toBeCloseTo(0)
      expect(Math.max(...seen.map(frame => frame[slot].size)), slot).toBeGreaterThan(1)
      expect(seen.at(-1)![slot].size, slot).toBe(1)
    }
  })

  it('gives the mouth back to the speech, and takes it again after', () => {
    const { play } = player()
    play({ face: 'catSmile' })
    const talking = play({ face: 'catSmile', speaking: true })!
    expect(talking.mouth).toEqual({ size: 1 })
    expect(talking.extras.map(extra => extra.part)).toEqual(['blush'])
    expect(play({ face: 'catSmile' })!.mouth).toEqual({ part: 'cat', size: 1 })
    // A face with a mouth only is all her own while she speaks.
    play({ face: 'catSmug' })
    expect(play({ face: 'catSmug', speaking: true })).toBeUndefined()
  })

  it('has her own face in a direction that cannot show them', () => {
    const { play } = player()
    expect(play({ face: 'catPlead', canShow: false })).toBeUndefined()
    play({ face: 'catPlead' })
    expect(play({ face: 'catPlead', canShow: false })).toBeUndefined()
  })

  it('bursts the bubble when something wakes her, and not when she sleeps on', () => {
    const { drawn, play } = player()
    play({ face: 'snooze' })
    expect(play({ face: 'sleepy' })).toBeUndefined()
    play({ face: 'snooze' })
    const woken = play({ face: 'startled' }, 30)!
    expect(woken.extras.map(extra => extra.part)).toContain('pop')
    expect(drawn.moving).toBe(true)
    expect(play({ face: 'startled' }, POP_MS + SWAP_OUT_MS)).toBeUndefined()
  })

  it('grows and shrinks the bubble with a slow breath, at the low frame rate', () => {
    const sizes = [0, 0.25, 0.5, 0.75].map(share => bubbleRadius(share * BUBBLE_PERIOD_MS))
    expect(Math.max(...sizes)).toBeGreaterThan(Math.min(...sizes) * 1.5)
    const { drawn, play } = player()
    play({ face: 'snooze' })
    expect(drawn.moving).toBe(false)
  })

  it('turns the spiral eyes, and holds everything still when motion is reduced', () => {
    const turning = player()
    const first = turning.play({ face: 'dizzy' })!
    expect(turning.drawn.moving).toBe(true)
    expect(turning.play({ face: 'dizzy' })!.ms).toBeGreaterThan(first.ms)

    const still = player({ reducedMotion: true })
    const held = still.play({ face: 'dizzy' })!
    expect(still.drawn.moving).toBe(false)
    expect(still.play({ face: 'dizzy' })!.ms).toBe(held.ms)
    let most = 0
    still.play({ face: 'catSmile' }, 400, frame => most = Math.max(most, frame?.mouth.size ?? 0))
    expect(most).toBe(1)
  })
})

describe('a face that the stage is asked for by name', () => {
  // The way of `StageScene.setExpression`: the name is read, the performer takes the face, and the drawn
  // features follow it.
  it('starts to show its drawn features, however the name is written', () => {
    for (const [name] of NEW_FACES) {
      for (const written of [name, name.toLowerCase()]) {
        const face = resolveFaceName(written)
        expect(face, written).toBe(name)
        const performer = createPerformer({ random: () => 0.5 })
        performer.setFace(face === 'neutral' ? undefined : face, 1000)
        const frame = player().play({ face: performer.wantedFace(1000) })
        expect(frame, written).toBeDefined()
      }
    }
  })
})

describe('the face that the performer was asked for', () => {
  it('is that one while it is on, and none after its time or when it is weak', () => {
    const performer = createPerformer({ random: () => 0.5 })
    expect(performer.wantedFace(0)).toBeUndefined()
    performer.setFace('catSmile', 1000, { holdMs: 2000 })
    expect(performer.wantedFace(1000)).toBe('catSmile')
    expect(performer.wantedFace(3100)).toBeUndefined()
    performer.setFace('starEyes', 4000, { intensity: 0.2 })
    expect(performer.wantedFace(4000)).toBeUndefined()
  })
})

describe('an action that brings a face of its own', () => {
  const OWN = ['curtsy', 'curtsyLight', 'giggle', 'shush', 'readPaper', 'holdTea', 'bigStretch'] as const

  function asked() {
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.setFace('starEyes', 0, { holdMs: 60_000 })
    return performer
  }

  it('takes the drawn features back while it plays, and they come again after it', () => {
    for (const name of OWN) {
      const performer = asked()
      performer.play(name, 1000)
      performer.step(1016)
      expect(performer.wantedFace(1016), name).toBeUndefined()
      const after = 1000 + ACTION_MS[name] * 1.5
      performer.step(after)
      expect(performer.wantedFace(after), name).toBe('starEyes')
    }
  })

  it('gives way to a face that is asked for after it began, and other actions take nothing back', () => {
    const performer = asked()
    performer.play('giggle', 1000)
    performer.setFace('catSmile', 1500)
    performer.step(1516)
    expect(performer.wantedFace(1516)).toBe('catSmile')

    const nodding = asked()
    nodding.play('nod', 1000)
    nodding.step(1016)
    expect(nodding.wantedFace(1016)).toBe('starEyes')
  })
})

describe('the cat eyes of the cat smile', () => {
  /** The width of her iris in canvas pixels. */
  const IRIS = 141

  it('are open, with the slit in place of the crescents', () => {
    expect(DRAWN_FACES.catSmile!.eyes).toBe('slit')
    expect(FACES.catSmile.channels.eyeOpenL).toBeUndefined()
    expect(FACES.catSmile.channels.eyeOpenR).toBeUndefined()
    // The lower lids still smile.
    expect(FACES.catSmile.channels.eyeSmile).toBeGreaterThan(0)
  })

  it('have a tall pupil, no wider than about a quarter of the iris, that can be nearly round', () => {
    const slit = pupilShape(0)
    expect(slit.width * 2 / IRIS).toBeLessThanOrEqual(0.26)
    expect(slit.height * 2 / IRIS).toBeGreaterThan(0.7)
    const round = pupilShape(1)
    expect(round.width).toBeGreaterThan(slit.width)
    expect(round.height / round.width).toBeLessThan(1.3)
  })

  it('narrow from round to the slit as they appear, and widen a little now and then', () => {
    expect(pupilRound(0)).toBe(1)
    expect(pupilRound(SWAP_IN_MS)).toBe(1)
    expect(pupilRound(SWAP_IN_MS + PUPIL_NARROW_MS / 2)).toBeCloseTo(0.5)
    expect(pupilRound(SWAP_IN_MS + PUPIL_NARROW_MS)).toBe(0)
    for (const start of [PUPIL_WIDEN_FIRST_MS, PUPIL_WIDEN_FIRST_MS + PUPIL_WIDEN_EVERY_MS]) {
      expect(pupilRound(start - 10)).toBe(0)
      expect(pupilRound(start + PUPIL_WIDEN_MS / 2)).toBeGreaterThan(0.5)
      expect(pupilRound(start + PUPIL_WIDEN_MS)).toBe(0)
    }
  })

  it('need frames only while the pupil moves', () => {
    const { drawn, play } = player()
    expect(play({ face: 'catSmile' }, SWAP_OUT_MS + 30)!.pupil).toBe(1)
    expect(drawn.moving).toBe(true)
    expect(play({ face: 'catSmile' }, 600)!.pupil).toBe(0)
    expect(drawn.moving).toBe(false)
    play({ face: 'catSmile' }, PUPIL_WIDEN_FIRST_MS - 600)
    expect(drawn.moving).toBe(true)
    // Another pair of eyes has no pupil of this kind.
    expect(play({ face: 'starEyes' })!.pupil).toBeUndefined()
  })

  it('keep the slit where nothing may move', () => {
    const { drawn, play } = player({ reducedMotion: true })
    expect(play({ face: 'catSmile' }, SWAP_OUT_MS + 30)!.pupil).toBe(0)
    play({ face: 'catSmile' })
    expect(drawn.moving).toBe(false)
  })
})
