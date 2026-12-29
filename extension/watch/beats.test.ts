/**
 * The beat of the sound: how a tempo and a beat are found in what begins in it, and when `natsume-beats` runs
 * at all. The sound is made up: a short thump of a low drum at each beat.
 */
import type { Tracked } from './beat-tracker'
import type { BeatState } from './beats'
import type { BeatEstimate } from '../shared/desk'

import { describe, expect, it } from 'vitest'

import { BeatTracker } from './beat-tracker'
import { createBeats, HOLD_COAST_MS, MAX_FAILURES, parseBeatLine, RETRY_SECONDS, SILENT_MS, START_MS } from './beats'
import { MusicDynamics } from './music-dynamics'
import { FakeTime } from './test-support'

const HOP = 1024 / 48

/** Four pieces from `from` on: a thump of the low end at each beat, a stronger one on every second beat. */
function piece(from: number, period: number, origin: number, accent = 0): { t: number, full: number[], marks: number[][] } {
  const full: number[] = []
  const marks: number[][] = []
  for (let i = 0; i < 4; i++) {
    const at = from + i * HOP - origin
    const beat = Math.floor(at / period)
    const into = at - beat * period
    const thump = into >= 0 && into < HOP ? 0.3 * (1 + (beat % 2 === 0 ? accent : -accent)) : 0
    full.push(0.05 + thump)
    // Kick, body, middle, top, new note, change of the notes.
    marks.push([3 * thump, thump, 0, 0, thump, 0])
  }
  return { t: from, full, marks }
}

/** What the tracker says of `seconds` of thumps. */
function track(period: number, seconds: number, accent = 0): Array<Tracked | 'none'> {
  const tracker = new BeatTracker()
  const out: Array<Tracked | 'none'> = []
  for (let t = 100_000; t < 100_000 + seconds * 1000; t += 4 * HOP) {
    const { full, marks } = piece(t, period, 100_000, accent)
    const found = tracker.push(t, HOP, full, marks)
    if (found !== undefined)
      out.push(found)
  }
  return out
}

/** How far `at` is from the nearest beat of `period`. */
const off = (at: number, period: number): number => Math.abs((((at - 100_000) % period) + period * 1.5) % period - period / 2)

describe('the tracker of the beat', () => {
  it('finds the tempo and where the beat is', () => {
    for (const period of [500, 600, 750]) {
      const found = track(period, 12).at(-1) as Tracked
      expect(Math.abs(found.period - period), String(period)).toBeLessThan(period * 0.03)
      expect(off(found.at, period), String(period)).toBeLessThan(60)
    }
  })

  it('takes every second beat when they are close', () => {
    const found = track(400, 12).at(-1) as Tracked
    expect(Math.abs(found.period - 800)).toBeLessThan(25)
  })

  it('gives the time of the stronger beat, and how much stronger it is', () => {
    const found = track(600, 12, 0.4).at(-1) as Tracked
    expect(off(found.at, 1200)).toBeLessThan(70)
    expect(found.accent).toBeGreaterThan(0.05)
  })

  it('says that there is none in a sound that does not repeat', () => {
    const tracker = new BeatTracker()
    let seed = 7
    const next = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
    const out: Array<Tracked | 'none'> = []
    for (let t = 0; t < 12_000; t += 4 * HOP) {
      const level = [0.1, 0.1, 0.1, 0.1].map(value => value + 0.002 * next())
      const marks = level.map(() => [0.002 * next(), 0.002 * next(), 0.002 * next(), 0.002 * next(), 0.002 * next(), 0])
      const found = tracker.push(t, HOP, level, marks)
      if (found !== undefined)
        out.push(found)
    }
    expect(out.at(-1)).toBe('none')
  })
})

function world(autoClose = true) {
  const time = new FakeTime()
  const runs: Array<{ line: (value: object) => void, ended: () => void, killed: boolean }> = []
  const beats: Array<BeatEstimate | undefined> = []
  const states: BeatState[] = []
  const checks = { count: 0, answer: '{"kind":"permission","granted":false}' }
  const listener = createBeats({
    time,
    listen: (onLine, ended) => {
      const run = { line: (value: object) => onLine(JSON.stringify(value)), ended, killed: false }
      runs.push(run)
      return () => {
        run.killed = true
        if (autoClose)
          ended()
      }
    },
    check: async () => {
      checks.count++
      return checks.answer
    },
    beat: beat => beats.push(beat),
    state: state => states.push(state),
  })
  /** `seconds` of thumps from the program that runs now, as time passes. */
  const play = (seconds: number, level = 1, latency?: number): void => {
    const start = time.now() * 1000
    for (let t = start; t < start + seconds * 1000; t += 4 * HOP) {
      const { full, marks } = piece(t, 500, 0)
      time.advance(4 * HOP / 1000)
      runs.at(-1)!.line({ kind: 'sound', t, hop: HOP, full: full.map(value => value * level), marks: marks.map(piece => piece.map(value => value * level)), ...(latency ? { latency } : {}) })
    }
  }
  const granted = (): void => runs.at(-1)!.line({ kind: 'permission', granted: true })
  return { time, runs, beats, states, checks, listener, play, granted }
}

describe('when the sound is listened to', () => {
  it('does not restart for 60 focus changes 150 ms apart', () => {
    const t = world()
    for (let i = 0; i < 60; i++) {
      t.listener.want(i % 2 === 0)
      t.time.advance(0.15)
    }
    t.time.advance(5)
    expect(t.runs).toHaveLength(0)
    expect(t.time.pending).toBe(0)
  })

  it('withdraws the beat at once and reuses the stream during grace', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    t.granted()
    t.play(8)
    expect(t.beats.at(-1)).toBeDefined()
    t.listener.want(false)
    expect(t.beats.at(-1)).toBeUndefined()
    const count = t.beats.length
    t.play(2.5)
    expect(t.beats).toHaveLength(count)
    t.listener.want(true)
    t.play(1)
    expect(t.beats.at(-1)).toBeDefined()
    expect(t.runs).toHaveLength(1)
    expect(t.runs[0]!.killed).toBe(false)
    t.listener.stop()
    expect(t.runs[0]!.killed).toBe(true)
    expect(t.time.pending).toBe(0)
  })

  it('waits for close before replacing a stopping stream', async () => {
    const t = world(false)
    t.listener.want(true)
    t.time.advance(1)
    t.listener.want(false)
    t.time.advance(3)
    expect(t.runs[0]!.killed).toBe(true)
    t.listener.want(true)
    t.time.advance(1)
    expect(t.runs).toHaveLength(1)
    t.runs[0]!.line({ kind: 'failed' })
    t.runs[0]!.ended()
    expect(t.runs).toHaveLength(2)
    expect(t.states.at(-1)?.failed).toBe(false)
    let stopped = false
    const closed = t.listener.stop().then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)
    t.runs[1]!.ended()
    await closed
    expect(t.time.pending).toBe(0)
  })

  it('only while it is asked for', () => {
    const t = world()
    expect(t.runs).toHaveLength(0)
    t.listener.want(true)
    t.listener.want(true)
    t.time.advance(0.9)
    expect(t.runs).toHaveLength(0)
    t.time.advance(0.1)
    expect(t.runs).toHaveLength(1)
    t.granted()
    expect(t.states.at(-1)).toEqual({ listening: true, permission: 'granted', failed: false })
    t.listener.want(false)
    t.time.advance(2.9)
    expect(t.runs[0]!.killed).toBe(false)
    t.time.advance(0.1)
    expect(t.runs[0]!.killed).toBe(true)
    expect(t.states.at(-1)).toEqual({ listening: false, permission: 'granted', failed: false })
    expect(t.time.pending).toBe(0)
  })

  it('tells the next beat as a time from now, and takes it back when it ends', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    t.granted()
    t.play(8)
    const beat = t.beats.at(-1)!
    expect(Math.abs(beat.period - 500)).toBeLessThan(15)
    expect(beat.in).toBeGreaterThanOrEqual(0)
    expect(beat.in).toBeLessThan(1100)
    t.listener.want(false)
    expect(t.beats.at(-1)).toBeUndefined()
  })

  it('says that the permission is missing, and does not start it over and over', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    t.runs[0]!.line({ kind: 'permission', granted: false })
    t.runs[0]!.ended()
    expect(t.states.at(-1)).toEqual({ listening: false, permission: 'missing', failed: false })
    t.time.advance(600)
    expect(t.runs).toHaveLength(1)
    // Asked anew, it looks again: the permission may be there now.
    t.listener.want(false)
    t.listener.want(true)
    t.time.advance(1)
    expect(t.runs).toHaveLength(2)
  })

  it('asks about the permission without starting to listen', async () => {
    const t = world()
    await t.listener.check()
    expect(t.states.at(-1)).toEqual({ listening: false, permission: 'missing', failed: false })
    expect(t.runs).toHaveLength(0)
  })

  it('ends after a few seconds of silence, or of nothing, and looks again later', () => {
    for (const silent of [true, false]) {
      const t = world()
      t.listener.want(true)
      t.time.advance(1)
      t.granted()
      t.play(2)
      if (silent)
        t.play(SILENT_MS / 1000 + 0.2, 0)
      else
        t.time.advance(SILENT_MS / 1000)
      expect(t.runs[0]!.killed, String(silent)).toBe(true)
      expect(t.states.at(-1)!.listening).toBe(false)
      t.time.advance(RETRY_SECONDS)
      expect(t.runs).toHaveLength(2)
      // Still nothing: the next look is later.
      t.time.advance((START_MS + SILENT_MS) / 1000 + RETRY_SECONDS)
      expect(t.runs).toHaveLength(2)
      t.time.advance(RETRY_SECONDS)
      expect(t.runs).toHaveLength(3)
    }
  })

  it('does not count what comes while she speaks', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    t.granted()
    t.listener.hold(60_000)
    t.play(20)
    expect(t.beats).toEqual([])
    expect(t.runs[0]!.killed).toBe(false)
  })

  it('tells the beat as late as the output device says that it is heard (PRO-1346)', () => {
    const said = (latency?: number): number => {
      const t = world()
      t.listener.want(true)
      t.time.advance(1)
      t.granted()
      t.play(8, 1, latency)
      return t.beats.at(-1)!.in
    }
    const later = (said(180) - said() + 4000) % 1000
    expect(Math.abs(later - 180)).toBeLessThan(10)
  })

  it('carries the beat on while she speaks, and not for long (PRO-1346)', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    t.granted()
    t.play(8)
    const before = t.beats.length
    t.listener.hold(60_000)
    t.play(3, 0.5)
    expect(t.beats.length).toBeGreaterThan(before)
    expect(Math.abs(t.beats.at(-1)!.period - 500)).toBeLessThan(15)
    t.play(HOLD_COAST_MS / 1000)
    expect(t.beats.at(-1)).toBeUndefined()
  })

  it('does not count speech or a brief loud passage toward two bars of new energy', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    t.granted()
    t.play(10, 0.55)
    expect(t.beats.at(-1)?.energy).toBe('quiet')
    t.listener.hold(8000)
    t.play(8, 3)
    t.play(3, 3)
    expect(t.beats.at(-1)?.energy).toBe('quiet')
    t.play(9, 3)
    expect(t.beats.at(-1)?.energy).toBe('normal')
  })

  it('gives up after a few failures, until it is asked anew', () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    for (let i = 0; i < MAX_FAILURES; i++) {
      t.runs.at(-1)!.ended()
      t.time.advance(RETRY_SECONDS)
    }
    expect(t.runs).toHaveLength(MAX_FAILURES)
    expect(t.states.at(-1)!.failed).toBe(true)
  })
})

describe('the lines of natsume-beats', () => {
  it('reads only what it knows', () => {
    expect(parseBeatLine('{"kind":"permission","granted":true}')).toEqual({ kind: 'permission', granted: true })
    const marks = '"marks":[[0.1,0,0,0,0,0]]'
    expect(parseBeatLine(`{"kind":"sound","t":1,"hop":21.3,"full":[0.2],${marks}}`)).toBeDefined()
    expect(parseBeatLine(`{"kind":"sound","t":1,"hop":21.3,"full":[],${marks}}`)).toBeUndefined()
    expect(parseBeatLine('{"kind":"sound","t":1,"hop":0,"full":[],"marks":[]}')).toBeUndefined()
    // Six numbers for each piece, or the line is not one of these.
    expect(parseBeatLine('{"kind":"sound","t":1,"hop":21.3,"full":[0.2]}')).toBeUndefined()
    expect(parseBeatLine('{"kind":"sound","t":1,"hop":21.3,"full":[0.2],"marks":[[0.1]]}')).toBeUndefined()
    expect(parseBeatLine('not json')).toBeUndefined()
    const sound = `"kind":"sound","t":1,"hop":21.3,"full":[0.2],${marks}`
    expect(parseBeatLine(`{${sound},"latency":180}`)).toMatchObject({ latency: 180 })
    // A latency that no output device has is left out.
    expect(parseBeatLine(`{${sound},"latency":5000}`)).not.toHaveProperty('latency')
  })
})

describe('normalized drum energy', () => {
  // Ten seconds of normalized low-band rise and evenly spaced bright hits.
  function section(dynamics: MusicDynamics, kick: number, density: number, volume: number) {
    const beat = { period: 500, at: 0, size: 1, accent: 0 }
    for (let i = 0; i < 500; i++) {
      const hit = Math.floor((i + 1) * density / 50) !== Math.floor(i * density / 50)
      dynamics.push(20, [volume], [[kick, 0, 0, hit ? 1 : 0, 0, 0]], beat)
    }
    return dynamics.energy
  }

  it('separates sparse, medium and dense drums independently of gain', () => {
    for (const [kick, density, tier] of [
      [0.05, 0.7, 'quiet'], [0.05, 2, 'quiet'], [0.07, 2.2, 'quiet'],
      [0.10, 2.2, 'normal'], [0.12, 1.5, 'normal'], [0.13, 2.8, 'normal'], [0.12, 3, 'normal'],
      [0.19, 4.7, 'lively'], [0.16, 4.5, 'lively'], [0.16, 3.9, 'lively'], [0.18, 3.8, 'lively'],
    ] as const) {
      for (const gain of [1, 0.5, 0.25, 0.1])
        expect(section(new MusicDynamics(), kick, density, 0.15 * gain)).toBe(tier)
    }
  })

  it('rises from a sparse verse to a heavy chorus at constant volume', () => {
    const dynamics = new MusicDynamics()
    expect(section(dynamics, 0.09, 1.6, 0.015)).toBe('quiet')
    expect(section(dynamics, 0.18, 3, 0.015)).toBe('lively')
  })
})

describe('checking the beat from settings', () => {
  it('retries once after repeated exits, even with concurrent clicks', async () => {
    const t = world()
    t.listener.want(true)
    t.time.advance(1)
    for (let i = 0; i < MAX_FAILURES; i++) {
      t.runs.at(-1)!.ended()
      t.time.advance(RETRY_SECONDS)
    }
    t.checks.answer = '{"kind":"permission","granted":true}'
    await Promise.all([t.listener.recheck(), t.listener.recheck()])
    expect(t.checks.count).toBe(1)
    expect(t.runs).toHaveLength(MAX_FAILURES + 1)
    t.runs.at(-1)!.ended()
    t.time.advance(600)
    expect(t.runs).toHaveLength(MAX_FAILURES + 1)
  })

  it('waits for the denied listener to close before resuming', async () => {
    const t = world(false)
    t.listener.want(true)
    t.time.advance(1)
    await t.listener.recheck()
    expect(t.runs[0]!.killed).toBe(true)
    t.checks.answer = '{"kind":"permission","granted":true}'
    await t.listener.recheck()
    await t.listener.recheck()
    expect(t.runs).toHaveLength(1)
    t.runs[0]!.ended()
    expect(t.runs).toHaveLength(2)
    expect(t.states.at(-1)).toMatchObject({ listening: true, permission: 'granted' })
  })

  it('cancels pending starts on denial and respects demand lost during the check', async () => {
    const t = world()
    t.listener.want(true)
    await t.listener.recheck()
    t.time.advance(600)
    expect(t.runs).toHaveLength(0)
    t.checks.answer = '{"kind":"permission","granted":true}'
    const pending = t.listener.recheck()
    t.listener.want(false)
    await pending
    await t.listener.recheck()
    t.time.advance(600)
    expect(t.runs).toHaveLength(0)
    t.listener.want(true)
    t.time.advance(1)
    await t.listener.recheck()
    expect(t.runs).toHaveLength(1)
  })
})

it('revokes during grace, ignores old permission and waits for close before resuming', async () => {
  const t = world(false)
  t.listener.want(true)
  t.time.advance(1)
  t.granted()
  const late = t.listener.recheck()
  t.listener.want(false)
  expect(t.runs[0]!.killed).toBe(false)
  t.listener.allow(false)
  expect(t.runs[0]!.killed).toBe(true)
  await t.listener.recheck()
  expect(t.checks.count).toBe(1)
  t.listener.allow(true)
  t.listener.want(true)
  await late
  expect(t.states.at(-1)?.permission).toBe('unknown')
  t.time.advance(2)
  expect(t.runs).toHaveLength(1)
  t.runs[0]!.ended()
  expect(t.runs).toHaveLength(2)
  t.runs[0]!.line({ kind: 'permission', granted: false })
  expect(t.runs[1]!.killed).toBe(false)
})

it('coalesces rapid opt-ins and never overlaps permission helpers', async () => {
  const t = world()
  const first = t.listener.check()
  for (let i = 0; i < 60; i++) {
    t.listener.allow(false)
    t.listener.want(true)
    t.listener.allow(true)
    void t.listener.check()
    t.listener.want(true)
  }
  expect(t.checks.count).toBe(1)
  t.checks.answer = '{"kind":"permission","granted":true}'
  await first
  await t.listener.check()
  expect(t.checks.count).toBe(2)
  expect(t.states.at(-1)?.permission).toBe('granted')
  t.time.advance(1)
  expect(t.runs).toHaveLength(1)
  t.listener.allow(false)
  expect(t.runs[0]!.killed).toBe(true)
  t.time.advance(600)
  expect(t.runs).toHaveLength(1)
})

it('waits for the closing listener before a new preflight and a single restart', async () => {
  const t = world(false)
  t.listener.want(true)
  t.time.advance(1)
  t.listener.allow(false)
  t.listener.allow(true)
  const checked = t.listener.check()
  t.listener.want(true)
  t.time.advance(2)
  expect(t.checks.count).toBe(0)
  expect(t.runs).toHaveLength(1)
  t.runs[0]!.ended()
  await checked
  expect(t.checks.count).toBe(1)
  expect(t.runs).toHaveLength(2)
})
