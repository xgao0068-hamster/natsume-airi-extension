/**
 * How well she keeps the beat of a song, end to end: the sound, the tracker, the main layer, and the stage
 * (PRO-1346). The songs are made up (`beat-synth.ts`). On the code before PRO-1346 every one of these fails:
 * the 90th percentile of the landings was 80 to 750 ms from a beat, and she moved to sounds with no beat.
 * The strummed songs and the broken rhythm also fail on its first version, which went by loudness alone: there
 * she landed between the beats, or moved although no place of the beat was it.
 */
import { describe, expect, it } from 'vitest'

import { ON_BEAT_MS, parseBeats, readWav, runSound, scoreRun } from './beat-meter'
import { BEAT_CASES, makeSong, NO_BEAT_CASES } from './beat-synth'

/** A minute of sound is made and played in a second or two. */
const SONG_TIMEOUT_MS = 30_000

describe('she lands on the beat of a song', () => {
  it.each(BEAT_CASES.map(item => [item.name, item] as const))('%s', (_name, item) => {
    const song = item.make()
    const score = scoreRun(runSound(song.samples, { hold: item.hold }), song.beats, song.sections)
    expect(score.landings).toBeGreaterThan(15)
    expect(score.p90).toBeLessThanOrEqual(ON_BEAT_MS)
    expect(score.locked).toBeGreaterThanOrEqual(0.85)
    expect(score.lockAfter).toBeLessThanOrEqual(5)
    expect(score.blind).toBeLessThan(0.5)
  }, SONG_TIMEOUT_MS)

  it('also when the output device is late and the lines are marked late', () => {
    const song = makeSong([{ seconds: 40, bpm: 100, style: 'drums' }], { seed: 501 })
    const run = runSound(song.samples, { latencyMs: 180, jitterMs: 30 })
    expect(scoreRun(run, song.beats, song.sections, 180).p90).toBeLessThanOrEqual(ON_BEAT_MS)
  }, SONG_TIMEOUT_MS)
})

describe('she does not move to a sound with no beat', () => {
  it.each(NO_BEAT_CASES.map(item => [item.name, item] as const))('%s', (_name, item) => {
    const score = scoreRun(runSound(item.make().samples), [], [])
    expect(score.told).toBe(0)
    expect(score.moved).toBe(0)
  }, SONG_TIMEOUT_MS)
})

describe('the files that the gauge reads', () => {
  it('reads a WAV file of 16 bits, and mixes two channels to one', () => {
    const data = new DataView(new ArrayBuffer(44 + 8))
    const text = (at: number, value: string): void => [...value].forEach((char, i) => data.setUint8(at + i, char.charCodeAt(0)))
    text(0, 'RIFF')
    data.setUint32(4, 44, true)
    text(8, 'WAVE')
    text(12, 'fmt ')
    data.setUint32(16, 16, true)
    data.setUint16(20, 1, true)
    data.setUint16(22, 2, true)
    data.setUint32(24, 48_000, true)
    data.setUint32(28, 192_000, true)
    data.setUint16(32, 4, true)
    data.setUint16(34, 16, true)
    text(36, 'data')
    data.setUint32(40, 8, true)
    ;[16_384, 0, -16_384, -16_384].forEach((value, i) => data.setInt16(44 + i * 2, value, true))
    expect([...readWav(new Uint8Array(data.buffer))]).toEqual([0.25, -0.5])
    expect(() => readWav(new Uint8Array(10))).toThrow()
  })

  it('reads beats as one time per line, and finds the parts with a beat', () => {
    const { beats, sections } = parseBeats('0.5\n1.0\t1.0\tbeat\n1.5\n2.0\n\n9.0\n9.5\n10.0\n')
    expect(beats).toEqual([0.5, 1, 1.5, 2, 9, 9.5, 10])
    expect(sections).toEqual([[0.5, 2], [9, 10]])
  })
})

describe('energy heard through the watch process', () => {
  const part = (bpm: number, style: 'drums' | 'floor', drums: number) =>
    makeSong([{ seconds: 24, bpm, style }], { drums }).samples

  function changes(samples: Float32Array) {
    const levels = runSound(samples).told.filter(item => item.beat).map(item => item.beat!.energy)
    return levels.filter((level, i) => i === 0 || levels[i - 1] !== level)
  }

  it('keeps a soft slow song quiet, a steady song normal and dense heavy drums lively', () => {
    expect(changes(part(72, 'drums', 0.4))).toEqual(['quiet'])
    expect(changes(part(100, 'drums', 1))).toEqual(['normal'])
    expect(changes(part(160, 'floor', 1.5))).toEqual(['lively'])
  }, SONG_TIMEOUT_MS)

  it('changes twice for verse, chorus and verse at the same tempo', () => {
    const verse = part(120, 'drums', 0.5)
    const chorus = part(120, 'floor', 1.6)
    const song = new Float32Array(3 * verse.length)
    song.set(verse)
    song.set(chorus, verse.length)
    song.set(verse, 2 * verse.length)
    const timeline = (gain: number) => {
      const heard = runSound(song.map(value => gain * value)).told.filter(item => item.beat?.energy)
      return heard.filter((item, i) => item.beat!.energy !== heard[i - 1]?.beat?.energy)
        .map(item => ({ at: item.at, energy: item.beat!.energy }))
    }
    const full = timeline(1)
    expect(full.map(item => item.energy)).toEqual(['normal', 'lively', 'normal'])
    for (const gain of [0.5, 0.25, 0.1])
      expect(timeline(gain)).toEqual(full)
  }, SONG_TIMEOUT_MS)

  it('ignores volume jumps every second over the same drums', () => {
    const song = part(100, 'drums', 1).map((value, i) => value * (Math.floor(i / 48_000) % 2 ? 0.25 : 1.65))
    expect(changes(song)).toEqual(['normal'])
  }, SONG_TIMEOUT_MS)
})
