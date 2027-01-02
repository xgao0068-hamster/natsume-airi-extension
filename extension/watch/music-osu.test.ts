/**
 * The watchers of music and osu!. The cases of `music_spec.lua` and `osu_spec.lua` for the parts that moved
 * are here (see `docs/hammerspoon-move-batch3.md` of the tag `hammerspoon-last`). The maps and songs are made up.
 */
import type { DeskItem } from '../shared/desk'
import type { OsuLine } from './osu-log'

import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { hashOf, parseOsuLine, watchOsuLog } from './osu-log'
import { createNowPlayingSource, parseFact, parseNowPlaying, SONG_RESTART_SECONDS, SONG_SILENT_SECONDS } from './system'
import { FakeTime, rig } from './test-support'

const APPLE_MUSIC = 'com.apple.Music'
const SPOTIFY = 'com.spotify.client'
const NETEASE = 'com.netease.163music'
const BROWSER = 'com.example.browser'
const OSU = 'sh.ppy.osu.lazer'

const front = (bundle?: string) => ({ kind: 'front' as const, ...(bundle ? { bundle } : {}) })

function music(items: DeskItem[] = ['music']) {
  const t = rig({ items })
  return {
    ...t,
    run: (seconds: number) => t.time.advance(seconds),
    open: (...apps: string[]) => t.sense({ kind: 'music', apps }),
    plays: (track: number, client = APPLE_MUSIC) => t.player.says({ playing: true, client, track }),
    silent: () => t.player.says({ playing: false }),
    /** The message of Apple Music. */
    note: (playing: boolean) => t.sense({ kind: 'musicNote', playing }),
    events: () => t.of('desk.music').map(message => message.event),
  }
}

describe('a song', () => {
  it('starts, changes, pauses, goes on, and stops with its application', () => {
    const t = music()
    t.plays(1)
    t.open(APPLE_MUSIC)
    t.run(1)
    expect(t.events()).toEqual(['start'])
    // Nothing is asked: what the script says is told at once.
    t.plays(2)
    expect(t.events()).toEqual(['start', 'change'])
    t.silent()
    t.run(4)
    t.plays(2)
    t.open()
    expect(t.events()).toEqual(['start', 'change', 'pause', 'resume', 'stop'])
    expect(t.player.listener).toBeUndefined()
  })

  it('pauses three seconds after the player said so, also when it says so again', () => {
    const t = music()
    t.plays(1)
    t.open(APPLE_MUSIC)
    t.run(1)
    t.silent()
    t.run(2)
    t.silent()
    t.run(0.5)
    expect(t.events()).toEqual(['start'])
    t.run(0.5)
    expect(t.events()).toEqual(['start', 'pause'])
  })

  it('goes on over the gap between two songs', () => {
    const t = music()
    t.plays(1)
    t.open(APPLE_MUSIC)
    t.run(1)
    t.silent()
    t.run(2.5)
    t.plays(2)
    t.run(10)
    expect(t.events()).toEqual(['start', 'change'])
  })

  it('is not a video: a music application plays it, or the system says that it is music', () => {
    const t = music()
    t.player.now = { playing: true, client: BROWSER, track: 1 }
    t.open(APPLE_MUSIC)
    t.run(10)
    expect(t.events()).toEqual([])
    t.player.says({ playing: true, client: BROWSER, music: true, track: 1 })
    expect(t.events()).toEqual(['start'])
  })

  it('runs the script only while a music application runs, and starts it once', () => {
    const t = music()
    t.run(20)
    expect(t.player.starts).toBe(0)
    t.open(SPOTIFY)
    t.open(APPLE_MUSIC, SPOTIFY)
    t.run(60)
    expect(t.player.starts).toBe(1)
    t.open()
    expect(t.player.listener).toBeUndefined()
  })

  it('starts at the message of Apple Music, also when "now playing" cannot be read', () => {
    const t = music()
    t.open(APPLE_MUSIC)
    t.run(1)
    t.note(true)
    expect(t.events()).toEqual(['start'])
    t.note(false)
    t.run(3)
    expect(t.events()).toEqual(['start', 'pause'])
  })

  it.each(['message first', 'script first'])('takes the message of Apple Music and the line of the script in either order: %s', (order) => {
    const t = music()
    t.player.now = { playing: false }
    t.open(APPLE_MUSIC)
    t.run(1)
    const both = (playing: boolean): void => {
      const line = () => t.player.says({ playing, client: APPLE_MUSIC, track: 1 })
      if (order === 'message first') {
        t.note(playing)
        t.run(0.5)
        line()
      }
      else {
        line()
        t.run(0.5)
        t.note(playing)
      }
    }
    both(true)
    expect(t.events()).toEqual(['start'])
    t.run(10)
    both(false)
    // Three seconds after the first of the two that said so, or after the message: never later than that.
    t.run(3)
    expect(t.events()).toEqual(['start', 'pause'])
    both(true)
    expect(t.events().slice(2)).toHaveLength(1)
  })

  /** What `natsume-sense --audio` says. */
  const sounding = (...output: string[]) => ({ kind: 'audio' as const, output, input: [] })

  it.each([NETEASE, `${NETEASE}.helper`])('takes NetEase by the sound that %s puts out, and pauses three seconds after it ends', (process) => {
    const t = music()
    t.open(NETEASE)
    t.run(1)
    t.sense(sounding(process))
    expect(t.events()).toEqual(['start'])
    t.sense(sounding())
    t.run(2.5)
    expect(t.events()).toEqual(['start'])
    t.run(0.5)
    expect(t.events()).toEqual(['start', 'pause'])
    t.sense(sounding(process))
    t.open()
    expect(t.events()).toEqual(['start', 'pause', 'start', 'stop'])
  })

  // Before macOS 14.2 nothing is said of the sound: NetEase is then not known to play.
  it('does not take sound for NetEase while it does not run, or from another application', () => {
    const t = music()
    t.open(SPOTIFY)
    t.run(1)
    t.sense(sounding(NETEASE))
    t.run(10)
    expect(t.events()).toEqual([])
    t.open(NETEASE)
    expect(t.events()).toEqual(['start'])
    t.sense(sounding(BROWSER, `${NETEASE}fake`))
    t.run(3)
    expect(t.events()).toEqual(['start', 'pause'])
  })

  it('reads who puts out sound and who uses the microphone, and nothing else of it', () => {
    const line = JSON.stringify({ kind: 'audio', output: [NETEASE, 7, 'x'.repeat(201)], input: Array.from({ length: 30 }, () => BROWSER), name: 'SENTINEL' })
    const fact = parseFact(line)
    expect(fact).toEqual({ kind: 'audio', output: [NETEASE], input: Array.from({ length: 20 }, () => BROWSER) })
    expect(parseFact('{"kind":"audio"}')).toEqual({ kind: 'audio', output: [], input: [] })
  })

  it.each(['lock', 'suspend', 'game'])('ends the script at once for a %s, and knows the song again after it', (away) => {
    const t = music(['game', 'music'])
    t.plays(1)
    t.open(APPLE_MUSIC)
    t.run(1)
    if (away === 'game')
      t.sense(front(OSU))
    else
      t.system(away as 'lock' | 'suspend')
    expect(t.events()).toEqual(['start', 'stop'])
    expect(t.player.listener).toBeUndefined()
    t.note(true)
    t.run(60)
    expect(t.events()).toEqual(['start', 'stop'])
    expect(t.player.listener).toBeUndefined()
    t.note(false)
    if (away === 'game')
      t.sense(front(BROWSER))
    else
      t.system('unlock')
    t.run(1)
    expect(t.events()).toEqual(['start', 'stop', 'resume'])
  })

  it('passes no title on', () => {
    const line = '{"playing":true,"client":"com.apple.Music","title":"SENTINEL","artist":"SENTINEL","track":7}'
    expect(parseNowPlaying(line)).toEqual({ playing: true, client: APPLE_MUSIC, track: 7 })
    expect(parseFact('{"kind":"musicNote","playing":true,"name":"SENTINEL"}')).toEqual({ kind: 'musicNote', playing: true })
    expect(parseNowPlaying('{}')).toBeUndefined()
    expect(parseNowPlaying('not a line')).toBeUndefined()
  })
})

/** A line of the log, `seconds` after the start of the hour. */
function logLine(seconds: number, rest: string): string {
  const two = (value: number) => String(value).padStart(2, '0')
  return `2026-11-01 13:${two(Math.floor(seconds / 60))}:${two(seconds % 60)} [verbose]: ${rest}`
}
const screenLine = (seconds: number, verb: 'entered' | 'exit from', screen: string) => logLine(seconds, `📺 OsuScreenStack#2(depth:5) ${verb} ${screen}`)
const mapLine = (seconds: number, name: string) => logLine(seconds, `Game-wide working beatmap updated to ${name}`)

const MAP = 'Example Artist - Made Up Song (mapper) [Hard]'
const OTHER = 'Example Artist - Another Song (mapper) [Easy]'

function osu() {
  const t = rig({ items: ['osu'] })
  const line = (text: string) => t.sense({ kind: 'osu', line: parseOsuLine(text)! })
  let id = 0
  let clock = 0
  const self = {
    ...t,
    line,
    osuFront: () => t.sense(front(OSU)),
    select: (name = MAP) => {
      line(screenLine(clock += 1, 'entered', 'SoloSongSelect#1'))
      line(mapLine(clock += 1, name))
    },
    /** One play of this many seconds. */
    play: (seconds: number, passed: boolean) => {
      const player = `SoloPlayer#${id += 1}`
      line(screenLine(clock += 1, 'entered', player))
      clock += seconds
      line(passed
        ? screenLine(clock, 'entered', 'SoloResultsScreen#9')
        : screenLine(clock, 'exit from', player))
    },
    cues: () => t.of('desk.osu').flatMap(message => message.cue === undefined ? [] : [message.cue]),
    screens: () => t.of('desk.osu').map(message => message.screen),
    last: () => t.of('desk.osu').at(-1)!,
  }
  return self
}

describe('the script of "now playing" that stays', () => {
  function source() {
    const time = new FakeTime()
    const started: Array<{ line: (text: string) => void, ended: () => void, killed: boolean }> = []
    const listen = createNowPlayingSource(time, (line, ended) => {
      const script = { line, ended, killed: false }
      started.push(script)
      return () => script.killed = true
    })
    const told: unknown[] = []
    const listener = (now: unknown) => void told.push(now)
    return { time, started, listen, listener, told }
  }

  it('is started once, passes on each line, and is ended without a listener', () => {
    const t = source()
    t.listen(t.listener)
    t.listen(t.listener)
    t.started[0]!.line('{"playing":true,"track":7}')
    t.started[0]!.line('{}')
    expect(t.told).toEqual([{ playing: true, track: 7 }, undefined])
    expect(t.started).toHaveLength(1)
    t.listen(undefined)
    expect(t.started[0]!.killed).toBe(true)
    expect(t.time.pending).toBe(0)
  })

  // It ends by itself after ten minutes, in the middle of a song too.
  it('is started again after it ended, and says nothing of that when it had said a line', () => {
    const t = source()
    t.listen(t.listener)
    t.started[0]!.line('{"playing":true}')
    t.started[0]!.ended()
    t.time.advance(SONG_RESTART_SECONDS)
    expect(t.started).toHaveLength(2)
    expect(t.told).toEqual([{ playing: true }])
  })

  it('says nothing is known when it ends without a line, and tries again', () => {
    const t = source()
    t.listen(t.listener)
    t.started[0]!.ended()
    expect(t.told).toEqual([undefined])
    t.time.advance(SONG_RESTART_SECONDS)
    expect(t.started).toHaveLength(2)
  })

  it('is ended when it hangs, says so, and is started again', () => {
    const t = source()
    t.listen(t.listener)
    t.started[0]!.line('{"playing":true}')
    t.time.advance(SONG_SILENT_SECONDS - 1)
    expect(t.started[0]!.killed).toBe(false)
    t.time.advance(1)
    expect(t.started[0]!.killed).toBe(true)
    expect(t.told).toEqual([{ playing: true }, undefined])
    t.time.advance(SONG_RESTART_SECONDS)
    expect(t.started).toHaveLength(2)
  })

  it('is not started again when the listener goes during the wait', () => {
    const t = source()
    t.listen(t.listener)
    t.started[0]!.ended()
    t.listen(undefined)
    t.time.advance(SONG_RESTART_SECONDS)
    expect(t.started).toHaveLength(1)
    expect(t.time.pending).toBe(0)
  })
})

describe('the log of osu!', () => {
  it('reads only the lines that it knows', () => {
    expect(parseOsuLine(mapLine(1, MAP))).toMatchObject({ ev: 'map', map: hashOf(MAP) })
    expect(JSON.stringify(parseOsuLine(mapLine(1, MAP)))).not.toContain('Made Up')
    expect(parseOsuLine(screenLine(2, 'entered', 'SoloPlayer#254'))).toMatchObject({ ev: 'enter', screen: 'SoloPlayer', id: 'SoloPlayer#254' })
    expect(parseOsuLine(screenLine(3, 'exit from', 'SoloPlayer#254'))).toMatchObject({ ev: 'exit', id: 'SoloPlayer#254' })
    expect(parseOsuLine(logLine(4, '📺 BackgroundScreenStack#3(depth:2) entered BackgroundScreenBeatmap#4'))).toBeUndefined()
    expect(parseOsuLine(logLine(5, 'Something else'))).toBeUndefined()
    expect(parseOsuLine('not a line')).toBeUndefined()
  })

  it('follows the newest file from its end, waits for a whole line, and reads a new file from its start', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-osu-'))
    const first = join(dir, '100.runtime.log')
    await writeFile(first, `${screenLine(1, 'entered', 'SoloPlayer#1')}\n`)
    const seen: OsuLine[] = []
    const tail = watchOsuLog(dir, line => seen.push(line))
    const ids = () => seen.map(line => line.ev === 'map' ? 'map' : line.id)
    const next = screenLine(2, 'entered', 'SoloPlayer#2')
    await appendFile(first, next.slice(0, 40))
    await appendFile(first, `${next.slice(40)}\n`)
    await vi.waitFor(() => expect(ids()).toEqual(['SoloPlayer#2']))
    await writeFile(join(dir, '200.runtime.log'), `${screenLine(3, 'entered', 'SoloPlayer#3')}\n`)
    await vi.waitFor(() => expect(ids()).toEqual(['SoloPlayer#2', 'SoloPlayer#3']))
    // Shorter than before: from the start again.
    await writeFile(join(dir, '200.runtime.log'), `${mapLine(4, MAP).slice(0, 20)}\n`)
    tail.poke()
    await appendFile(join(dir, '200.runtime.log'), `${screenLine(5, 'entered', 'SoloPlayer#4')}\n`)
    await vi.waitFor(() => expect(ids().at(-1)).toBe('SoloPlayer#4'))
    tail.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('takes a folder that comes later', async () => {
    const root = await mkdtemp(join(tmpdir(), 'natsume-osu-'))
    const logs = join(root, 'logs')
    const seen: OsuLine[] = []
    const tail = watchOsuLog(logs, line => seen.push(line))
    await mkdir(logs)
    await writeFile(join(logs, '100.runtime.log'), `${screenLine(1, 'entered', 'SoloPlayer#1')}\n`)
    tail.poke()
    await appendFile(join(logs, '100.runtime.log'), `${screenLine(2, 'entered', 'SoloPlayer#2')}\n`)
    await vi.waitFor(() => expect(seen).toMatchObject([{ id: 'SoloPlayer#2' }]))
    tail.close()
    await rm(root, { recursive: true, force: true })
  })
})

describe('a play of osu!', () => {
  it('tells the screen only while osu! is in front, and drops what happens else', () => {
    const t = osu()
    t.select()
    t.play(30, true)
    expect(t.cues()).toEqual([])
    t.osuFront()
    expect(t.last()).toMatchObject({ screen: 'results', move: true })
    t.sense(front(BROWSER))
    expect(t.last()).toMatchObject({ screen: 'none' })
  })

  it('tells a pass from a fail, and a long pass', () => {
    const t = osu()
    t.osuFront()
    t.select()
    t.play(60, true)
    t.select(OTHER)
    t.play(30, false)
    t.select()
    t.play(200, true)
    expect(t.cues()).toEqual(['pass', 'fail', 'pass'])
    expect(t.of('desk.osu').filter(message => message.long)).toHaveLength(1)
    expect(t.screens()).toContain('play')
  })

  it('a play under 10 seconds does not count', () => {
    const t = osu()
    t.osuFront()
    t.select()
    t.play(5, false)
    expect(t.cues()).toEqual([])
  })

  it('counts the fails of one map in a row, and makes the most of the pass after them', () => {
    const t = osu()
    t.osuFront()
    t.select()
    for (let i = 0; i < 6; i += 1)
      t.play(30, false)
    t.play(30, true)
    expect(t.cues()).toEqual(['fail', 'fail', 'failQuiet', 'failQuiet', 'failCare', 'failQuiet', 'comeback'])
  })

  it('starts to count again with another map', () => {
    const t = osu()
    t.osuFront()
    t.select()
    t.play(30, false)
    t.play(30, false)
    t.select(OTHER)
    t.play(30, false)
    t.select()
    t.play(30, false)
    expect(t.cues()).toEqual(['fail', 'fail', 'fail', 'fail'])
  })

  it('takes a play that is entered again with no results as given up', () => {
    const t = osu()
    t.osuFront()
    t.select()
    t.line(screenLine(100, 'entered', 'SoloPlayer#70'))
    t.line(screenLine(140, 'entered', 'SoloPlayer#71'))
    expect(t.cues()).toEqual(['fail'])
    expect(t.last()).toMatchObject({ screen: 'play' })
  })

  it('a replay and spectating are not a play', () => {
    const t = osu()
    t.osuFront()
    t.select()
    for (const screen of ['ReplayPlayer#1', 'SoloSpectatorPlayer#2', 'MultiSpectatorScreen#3'])
      t.line(screenLine(200, 'entered', screen))
    expect(t.screens()).not.toContain('play')
  })

  it('peeks at another map that stays, not too often, and waits after a long while', () => {
    const t = osu()
    t.osuFront()
    t.select()
    t.time.advance(2)
    expect(t.cues()).toEqual(['peek'])
    t.line(mapLine(300, OTHER))
    t.time.advance(2)
    expect(t.cues()).toEqual(['peek'])
    t.time.advance(10)
    t.line(mapLine(320, MAP))
    t.time.advance(2)
    expect(t.cues()).toEqual(['peek', 'peek'])
    t.time.advance(60)
    expect(t.cues()).toEqual(['peek', 'peek', 'wait'])
  })

  it('says whether the setting lets her move', () => {
    const t = osu()
    t.handle({ v: 1, type: 'desk.config', config: { osuMove: false } })
    t.osuFront()
    expect(t.last()).toMatchObject({ screen: 'select', move: false })
  })

  it('passes no map name on', () => {
    const t = osu()
    t.osuFront()
    t.select()
    t.play(30, true)
    expect(JSON.stringify(t.sent)).not.toContain('Made Up')
  })
})
