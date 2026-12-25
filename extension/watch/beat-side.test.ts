/**
 * Which of two places half a beat apart is the beat (PRO-1346). The pieces are made up: a number is given at
 * the places where something begins.
 */
import type { Marked } from './beat-side'

import { describe, expect, it } from 'vitest'

import { Choice, compare, DOUBT_MS, MARKS, OVER_MS, straightness, SURE } from './beat-side'

const HOP = 1024 / 48
const PIECES = 375
const BEAT = 600
const [KICK, , MIDDLE, TOP] = [0, 1, 2, 3, 4, 5]

/** Eight seconds in which `begins` gives the numbers at a share of the beat, on each beat. */
function heard(begins: Array<{ share: number, mark: number, level?: number }>): Marked {
  const marks = Array.from({ length: MARKS }, () => Array.from({ length: PIECES }, () => 0))
  const newest = (PIECES - 1) * HOP
  for (let beat = 0; beat * BEAT < newest; beat++) {
    for (const item of begins) {
      const index = Math.round((beat + item.share) * BEAT / HOP)
      if (index < PIECES)
        marks[item.mark]![index] = item.level ?? 1
    }
  }
  return { marks, there: Array.from({ length: PIECES }, () => true), newest, hop: HOP }
}

describe('which of two places is the beat (PRO-1346)', () => {
  it('takes the low drum over a louder hit between the beats', () => {
    const sound = heard([{ share: 0, mark: KICK }, { share: 0.5, mark: MIDDLE, level: 3 }])
    expect(compare(sound, 0, BEAT, BEAT / 2)).toBeGreaterThan(SURE)
    expect(compare(sound, BEAT / 2, BEAT, BEAT / 2)).toBeLessThan(-SURE)
  })

  it('is not sure when both are alike', () => {
    const sound = heard([{ share: 0, mark: MIDDLE }, { share: 0.5, mark: MIDDLE }])
    expect(Math.abs(compare(sound, 0, BEAT, BEAT / 2)!)).toBeLessThan(SURE)
  })

  it('sees when the other instruments are at another place of the beat', () => {
    const straight = heard([{ share: 0, mark: MIDDLE }, { share: 0.5, mark: TOP }])
    const broken = heard([{ share: 0.79, mark: KICK, level: 2 }, { share: 0, mark: MIDDLE }, { share: 0, mark: TOP }])
    expect(straightness(straight, 0, BEAT)).toBeGreaterThan(0)
    expect(straightness(broken, 0.79 * BEAT, BEAT)).toBeLessThan(-1)
  })

  it('takes a side only after two clear answers, and moves over only when the other stays clearer', () => {
    const choice = new Choice()
    expect(choice.take(1, 0)).toBeUndefined()
    expect(choice.take(1, 500)).toBe(0)
    // The other place is the clearer one now. It is not taken at once.
    let now = 500
    let turned = 0
    while (choice.take(-2, now += 500) === 0)
      turned += 500
    expect(choice.choice).toBe(1)
    expect(turned).toBeGreaterThanOrEqual(OVER_MS)
  })

  it('gives the side up when the two stay alike, and then says nothing', () => {
    const choice = new Choice()
    choice.take(1, 0)
    choice.take(1, 500)
    let now = 500
    while (now < 500 + 3 * DOUBT_MS && choice.take(0, now += 500) !== undefined) {
      // Nothing is heard that speaks for either.
    }
    expect(choice.choice).toBeUndefined()
  })

  it('rests while the rhythm is uneven, and needs it clearly even to go on', () => {
    const choice = new Choice()
    expect(choice.uneven(0.5)).toBe(false)
    for (let i = 0; i < 20; i++)
      choice.uneven(-1)
    expect(choice.uneven(-1)).toBe(true)
    // A little less uneven is not enough.
    for (let i = 0; i < 20; i++)
      choice.uneven(-0.3)
    expect(choice.uneven(-0.3)).toBe(true)
    for (let i = 0; i < 20; i++)
      choice.uneven(0.5)
    expect(choice.uneven(0.5)).toBe(false)
  })
})
