/**
 * A browser that you picked: she moves to it only while its sound has a beat that holds, and music from a music
 * application goes before it. The sounds are made up.
 */
import type { BeatEstimate, DeskItem } from '../shared/desk'
import type { Part } from '../../scripts/lib/beat-synth'
import type { NowPlaying } from './system'

import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { sliceSound } from '../../scripts/lib/beat-meter'
import { makeSong, NO_BEAT_CASES } from '../../scripts/lib/beat-synth'
import { deskConfig } from '../settings/apply'
import { FOLLOW_APPS } from '../shared/follow-apps'
import { createBeats } from './beats'
import { createSteady, GRACE_SECONDS, STEADY_SECONDS } from './browser-beat'
import { parseFact, parseNowPlaying } from './system'
import { FakeTime, rig } from './test-support'

const CHROME = 'com.google.Chrome'
const SAFARI = 'com.apple.Safari'
const APPLE_MUSIC = 'com.apple.Music'
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

describe('a beat that holds', () => {
  function steady() {
    const time = new FakeTime(100)
    const told: boolean[] = []
    const it = createSteady(time, now => told.push(now))
    /** A report of the tracker every half second. */
    const run = (seconds: number, beat: boolean): void => {
      for (let i = 0; i < seconds * 2; i++) {
        it.heard(beat)
        time.advance(0.5)
      }
    }
    return { told, run, it }
  }

  it('is one only after it was there all the time', () => {
    const t = steady()
    t.run(STEADY_SECONDS, true)
    expect(t.told).toEqual([])
    t.run(1, true)
    expect(t.told).toEqual([true])
  })

  it('starts anew after a break, and not after a moment without', () => {
    const t = steady()
    t.run(6, true)
    t.run(GRACE_SECONDS + 1, false)
    t.run(6, true)
    expect(t.told).toEqual([])
    t.run(1, false)
    t.run(3, true)
    expect(t.told).toEqual([true])
    t.run(GRACE_SECONDS + 1, false)
    expect(t.told).toEqual([true, false])
  })
})

/** What the trial of `createBeats` says of a sound, with the seconds from the start of the sound. */
function audition(samples: Float32Array) {
  const time = new FakeTime(1000)
  let line: (text: string) => void = () => {}
  let listens = 0
  const beats: Array<BeatEstimate | undefined> = []
  const heard: Array<{ steady: boolean, at: number }> = []
  const subject = createBeats({
    time,
    listen: (onLine, ended) => {
      listens += 1
      line = onLine
      return () => void setImmediate(ended)
    },
    check: async () => undefined,
    beat: beat => void beats.push(beat),
    state: () => {},
  })
  let base = 0
  subject.audition(steady => heard.push({ steady, at: time.now() - base }))
  time.advance(1)
  line(JSON.stringify({ kind: 'permission', granted: true }))
  base = time.now()
  for (const piece of sliceSound(samples)) {
    time.advance(base + (piece.t + piece.hop * piece.full.length) / 1000 - time.now())
    line(JSON.stringify({ kind: 'sound', ...piece, t: Math.round(base * 1000 + piece.t) }))
  }
  time.advance(12)
  return { heard, beats, listens }
}

const drums = (seconds: number): Part => ({ seconds, bpm: 120, style: 'floor' })
const voice = (seconds: number): Part => ({ seconds, bpm: 0, style: 'vocals' })
const sound = (parts: Part[], seed = 120): Float32Array => makeSong(parts, { seed }).samples

describe('the sound of a picked application', { timeout: 60_000 }, () => {
  it('holds with drums after more than 8 seconds, and is gone a few seconds after they end', () => {
    const t = audition(sound([drums(30)]))
    expect(t.heard.map(item => item.steady)).toEqual([true, false])
    expect(t.heard[0]!.at).toBeGreaterThan(STEADY_SECONDS)
    expect(t.heard[0]!.at).toBeLessThan(20)
    expect(t.heard[1]!.at).toBeLessThan(30 + 8)
    // The main layer did not ask, so it is told of no beat.
    expect(t.beats.filter(Boolean)).toEqual([])
  })

  it('is gone a few seconds after the drums give way to talk', () => {
    const t = audition(sound([drums(30), voice(25)]))
    expect(t.heard.map(item => item.steady)).toEqual([true, false])
    expect(t.heard[1]!.at).toBeLessThan(30 + 8)
  })

  it.each(NO_BEAT_CASES.filter(item => item.name.startsWith('vocals')))('never holds with talk: $name', ({ make }) => {
    expect(audition(make().samples).heard).toEqual([])
  })

  it('does not hold when talk and short pieces of music take turns', () => {
    const t = audition(sound([voice(12), drums(6), voice(12), drums(6), voice(12), drums(6), voice(12)]))
    expect(t.heard).toEqual([])
  })

  it('holds with talk over music that goes on', () => {
    const music = sound([drums(40)])
    const talk = sound([voice(40)], 21)
    const t = audition(music.map((value, i) => value + (talk[i] ?? 0)))
    expect(t.heard[0]?.steady).toBe(true)
  })

  it('is not listened to while she does not follow the beat', () => {
    const time = new FakeTime(1000)
    let listens = 0
    const subject = createBeats({ time, listen: () => (listens += 1, () => {}), check: async () => undefined, beat: () => {}, state: () => {} })
    subject.allow(false)
    subject.audition(() => {})
    time.advance(60)
    expect(listens).toBe(0)
    expect(time.pending).toBe(0)
  })

  it('ends the program when neither asks', () => {
    const time = new FakeTime(1000)
    let stops = 0
    const subject = createBeats({ time, listen: () => () => void (stops += 1), check: async () => undefined, beat: () => {}, state: () => {} })
    subject.audition(() => {})
    time.advance(1)
    subject.want(true)
    subject.want(false)
    time.advance(3)
    expect(stops).toBe(0)
    subject.audition(undefined)
    time.advance(3)
    expect(stops).toBe(1)
  })
})

function watch(picked: string[] = [CHROME], items: DeskItem[] = ['music']) {
  const t = rig({ items })
  const follow = (ids: string[]): void => t.handle({ v: 1, type: 'desk.config', config: { followApps: Object.fromEntries(ids.map(id => [id, 'on'])) } })
  follow(picked)
  const run = async (seconds: number): Promise<void> => {
    await flush()
    for (let left = seconds; left > 0; left -= 0.5) {
      t.time.advance(0.5)
      await flush()
    }
  }
  return {
    ...t,
    run,
    follow,
    open: (followable: string[], apps: string[] = []) => t.sense({ kind: 'music', apps, followable }),
    plays: (now: Partial<NowPlaying>) => t.player.says({ playing: true, ...now }),
    silent: () => t.player.says({ playing: false }),
    holds: (steady: boolean) => t.trial.listener!(steady),
    events: () => t.of('desk.music').map(message => message.event),
  }
}

describe('the watcher with a picked browser', () => {
  it('looks at nothing while nothing is picked', async () => {
    const t = watch([])
    t.plays({ client: CHROME })
    t.open([CHROME, SAFARI])
    await t.run(30)
    expect(t.player.starts).toBe(0)
    expect(t.trial.asks + t.trial.ends).toBe(0)
  })

  it('looks at nothing while the picked one does not run', async () => {
    const t = watch()
    t.plays({ client: SAFARI })
    t.open([SAFARI])
    await t.run(30)
    expect(t.player.starts).toBe(0)
    expect(t.trial.asks).toBe(0)
  })

  it('does not listen while the picked one plays nothing', async () => {
    const t = watch()
    t.silent()
    t.open([CHROME])
    await t.run(12)
    expect(t.player.listener).toBeDefined()
    expect(t.trial.asks).toBe(0)
  })

  it('says nothing until the beat holds, then a song, and a pause when it is gone', async () => {
    const t = watch()
    t.plays({ client: CHROME })
    t.open([CHROME])
    await t.run(12)
    expect(t.trial.listener).toBeDefined()
    expect(t.events()).toEqual([])
    t.holds(true)
    await t.run(6)
    expect(t.events()).toEqual(['start'])
    t.holds(false)
    expect(t.events()).toEqual(['start', 'pause'])
    t.holds(true)
    expect(t.events()).toEqual(['start', 'pause', 'resume'])
  })

  it('looks at Dia only when it is picked, and takes its helper by the application', async () => {
    const ADDED = 'company.thebrowser.dia'
    const picked = (id: string): string[] => Object.keys(deskConfig({ 'motion.followApps': { [id]: 'on' } }).followApps ?? {})
    const t = watch(picked(CHROME))
    t.plays({ client: 'com.example.helper', parent: ADDED })
    t.open([ADDED])
    await t.run(12)
    expect(t.player.starts).toBe(0)
    expect(t.trial.asks).toBe(0)
    t.follow(picked(ADDED))
    await t.run(4)
    expect(t.trial.listener).toBeDefined()
  })

  it('takes a helper process of a browser by its application', async () => {
    const t = watch([SAFARI])
    t.plays({ client: 'com.apple.WebKit.GPU', parent: SAFARI })
    t.open([SAFARI])
    await t.run(4)
    expect(t.trial.listener).toBeDefined()
  })

  it.each(['pause or closed tab', 'quit', 'unticked', 'meeting', 'hidden'])('stops within a few seconds: %s', async (change) => {
    const t = watch()
    t.plays({ client: CHROME })
    t.open([CHROME])
    await t.run(4)
    t.holds(true)
    if (change === 'pause or closed tab')
      t.silent()
    else if (change === 'quit')
      t.open([])
    else if (change === 'unticked')
      t.follow([])
    else
      t.main({ [change]: true })
    await t.run(6)
    expect(t.events().at(-1)).toMatch(/pause|stop/)
    expect(t.trial.listener).toBeUndefined()
  })

  it('stays over a break of the player that is shorter than three seconds, and not over a longer one', async () => {
    const t = watch()
    t.plays({ client: CHROME })
    t.open([CHROME])
    await t.run(4)
    t.holds(true)
    t.silent()
    await t.run(2.5)
    t.plays({ client: CHROME })
    await t.run(4)
    expect(t.events()).toEqual(['start'])
    t.silent()
    await t.run(3)
    expect(t.events()).toEqual(['start', 'pause'])
    expect(t.trial.listener).toBeUndefined()
  })

  // The watch process itself can see the meeting: no message of the main layer comes then.
  it('stops listening at once for a meeting that the watch process sees', async () => {
    const t = watch([CHROME], ['music', 'meeting'])
    t.plays({ client: CHROME })
    t.open([CHROME])
    await t.run(4)
    t.holds(true)
    t.handle({ v: 1, type: 'desk.event', name: 'meeting-test-on' })
    expect(t.trial.listener).toBeUndefined()
    await t.run(3)
    expect(t.events()).toEqual(['start', 'pause'])
  })

  it('goes on while another application is in front', async () => {
    const t = watch()
    t.plays({ client: CHROME })
    t.open([CHROME])
    await t.run(4)
    t.holds(true)
    t.sense({ kind: 'front', bundle: 'com.example.editor' })
    await t.run(20)
    expect(t.events()).toEqual(['start'])
  })

  it('leaves the music application first, and does not go back and forth', async () => {
    const t = watch()
    t.plays({ client: CHROME })
    t.open([CHROME], [APPLE_MUSIC])
    t.sense({ kind: 'musicNote', playing: true })
    await t.run(20)
    expect(t.events()).toEqual(['start'])
    expect(t.trial.asks).toBe(0)
  })

  it('takes a music item of a picked browser only by its beat', async () => {
    const t = watch()
    t.plays({ client: CHROME, music: true })
    t.open([CHROME], [APPLE_MUSIC])
    await t.run(6)
    expect(t.events()).toEqual([])
    expect(t.trial.listener).toBeDefined()
  })
})

describe('the settings and the sources', () => {
  it('sends only the picked apps, and none while she does not follow the beat', () => {
    const values = { 'motion.followApps': { [CHROME]: 'on', 'com.example.other': 'on' } }
    expect(deskConfig(values).followApps).toEqual({ [CHROME]: 'on' })
    expect(deskConfig({ ...values, 'motion.followBeat': false }).followApps).toEqual({})
  })

  it('reads the running apps and the parent of the player', () => {
    expect(parseFact('{"kind":"music","apps":[],"followable":["com.google.Chrome"]}')).toEqual({ kind: 'music', apps: [], followable: [CHROME] })
    expect(parseNowPlaying('{"playing":true,"client":"a.helper","parent":"com.apple.Safari"}')).toMatchObject({ parent: SAFARI })
  })

  it('offers Dia after Safari and Chrome', () => {
    expect(FOLLOW_APPS.map(app => app.name).slice(0, 3)).toEqual(['Safari', 'Chrome', 'Dia'])
  })

  it.each(['sense.swift', 'nowplaying.js'])('has the same list in %s', async (file) => {
    const text = await readFile(new URL(file, import.meta.url), 'utf8')
    for (const { id } of FOLLOW_APPS)
      expect(text).toContain(id)
  })
})
