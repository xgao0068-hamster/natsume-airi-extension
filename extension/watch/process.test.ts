import { Accompany } from '../main/life/accompany'
import { FakeClock } from '../main/test-support'
import type { BeatEstimate } from '../shared/desk'
import { describe, expect, it, vi } from 'vitest'

import type { WatchOutbound } from './messages'
import type { WatchSystem } from './process'

import { LEGACY_PREFIX } from './state'
import { startWatch } from './process'
import { at, fakeFiles, FakeTime } from './test-support'

function world(options: { stored?: string, legacy?: Record<string, string> } = {}) {
  const sent: WatchOutbound[] = []
  let listener: (event: { data: unknown }) => void = () => {}
  const written: string[] = []
  const activation = { watching: false, activated: () => {} }
  const time = new FakeTime(at(8, 30))
  let batteryReads = 0
  const sources = new Map<string, { fact: (fact: never) => void, gaveUp: () => void }>()
  const source = (name: string, fact: (fact: never) => void, gaveUp: () => void) => {
    sources.set(name, { fact, gaveUp })
    return () => void sources.delete(name)
  }
  const listenBeats = vi.fn((_line: (line: string) => void, ended: () => void) => ended)
  const checkBeats = vi.fn(async (): Promise<string | undefined> => undefined)
  const system: WatchSystem = {
    time,
    readStored: async () => {
      if (options.stored === undefined)
        throw new Error('no file')
      return options.stored
    },
    writeStored: async (text) => { written.push(text) },
    readLegacy: async (_domain, key) => options.legacy?.[key.slice(LEGACY_PREFIX.length)],
    readBattery: async () => {
      batteryReads += 1
      return undefined
    },
    watchActivation: (activated) => {
      activation.watching = true
      activation.activated = activated
      return () => activation.watching = false
    },
    watchSense: (mode, fact, gaveUp) => source(mode, fact as (fact: never) => void, gaveUp),
    watchFocus: (changed, gaveUp) => source('focus', changed as (fact: never) => void, gaveUp),
    online: () => true,
    probe: async () => true,
    nowPlaying: () => {},
    listenBeats,
    checkBeats,
    watchLog: (name, line, gaveUp) => source(`${name}-log`, line as (fact: never) => void, gaveUp),
    watchFolders: (ready, _changed, gaveUp) => source('folders', ready as (fact: never) => void, gaveUp),
    files: fakeFiles().reader,
    open: () => {},
    ocr: async () => undefined,
    cache: { read: () => undefined, write: () => {} },
    readOsu: () => ({ lines: [], cursor: { file: '', offset: 0 }, anew: false }),
    osuRunning: async () => false,
    helper: (kind, line, gaveUp) => {
      const stop = source(kind, line as (fact: never) => void, gaveUp)
      return { send: () => {}, stop }
    },
    probeOutput: async () => undefined,
    connectHelper: () => ({ run: async () => ({ ok: false, error: 'launch' }), close: () => {} }),
    openLink: () => {},
    copy: async () => true,
    watchOsuLog: (line) => {
      const stop = source('osu-log', line as (fact: never) => void, () => {})
      return { poke: () => {}, close: stop }
    },
  }
  const running = startWatch({ postMessage: message => sent.push(message), on: (_event, on) => listener = on }, system)
  return { system, sent, written, activation, time, running, sources, checkBeats, listenBeats, batteryReads: () => batteryReads, send: (data: unknown) => listener({ data }) }
}

describe('the watch process', () => {
  it('routes a beat check through the watch channel without enabling listening', async () => {
    const w = world()
    try {
      await w.running.ready
      w.checkBeats.mockResolvedValue('{"kind":"permission","granted":true}')
      w.send({ v: 1, type: 'desk.beats-check' })
      expect(w.checkBeats).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(w.sent).toContainEqual({
        v: 1, type: 'desk.beat-state', epoch: 0, listening: false, permission: 'granted', failed: false,
      }))
    }
    finally {
      await w.running.stop()
    }
  })

  it('beats, and holds what comes before the kept days are read', async () => {
    vi.useFakeTimers()
    const w = world({ legacy: { greetDay: '2026-11-02' } })
    expect(w.sent).toEqual([{ v: 1, type: 'desk.heartbeat' }])
    w.send({ v: 1, type: 'desk.start', items: ['unlock', 'meal'] })
    await w.running.ready
    vi.advanceTimersByTime(1000)
    expect(w.sent).toContainEqual({ v: 1, type: 'desk.running', items: ['unlock', 'meal'] })
    expect(w.sent.filter(message => message.type === 'desk.heartbeat')).toHaveLength(2)
    expect(JSON.parse(w.written.at(-1)!)).toEqual({ state: { greetDay: '2026-11-02' }, config: {}, ledger: { since: at(8, 30), entries: [] } })
    w.running.stop()
    vi.useRealTimers()
  })

  it('reads the battery and the applications only for the watchers that need them', async () => {
    const without = world()
    await without.running.ready
    without.send({ v: 1, type: 'desk.start', items: ['net'] })
    expect(without.batteryReads()).toBe(0)
    expect(without.activation.watching).toBe(false)
    without.running.stop()

    const all = world()
    await all.running.ready
    all.send({ v: 1, type: 'desk.start', items: ['sitting', 'battery'] })
    expect(all.batteryReads()).toBe(1)
    expect(all.activation.watching).toBe(true)
    all.send({ v: 1, type: 'desk.system', event: 'power' })
    expect(all.batteryReads()).toBe(2)
    all.running.stop()
    expect(all.activation.watching).toBe(false)
  })

  it('runs only the sensors that a watcher of this run reads', async () => {
    const without = world()
    await without.running.ready
    without.send({ v: 1, type: 'desk.start', items: ['net', 'sitting'] })
    expect([...without.sources.keys()]).toEqual([])
    without.running.stop()

    const front = world()
    await front.running.ready
    front.send({ v: 1, type: 'desk.start', items: ['apps'] })
    expect([...front.sources.keys()]).toEqual(['front'])
    front.running.stop()

    const all = world()
    await all.running.ready
    all.send({ v: 1, type: 'desk.start', items: ['game', 'apps', 'meeting', 'volume', 'screen', 'focus'] })
    expect([...all.sources.keys()]).toEqual(['front', 'meeting', 'volume', 'theme', 'audio', 'focus'])
    all.running.stop()
    expect([...all.sources.keys()]).toEqual([])

    const music = world()
    await music.running.ready
    music.send({ v: 1, type: 'desk.start', items: ['music'] })
    expect([...music.sources.keys()]).toEqual(['music', 'audio'])
    music.running.stop()

    const wechat = world()
    await wechat.running.ready
    wechat.send({ v: 1, type: 'desk.start', items: ['wechat'] })
    expect([...wechat.sources.keys()]).toEqual(['front', 'audio'])
    wechat.running.stop()
  })

  it('gives a watcher up when its sensor cannot be kept running', async () => {
    const w = world()
    await w.running.ready
    w.send({ v: 1, type: 'desk.start', items: ['game', 'apps', 'meeting', 'focus'] })
    w.sources.get('front')!.gaveUp()
    expect(w.sent.filter(message => message.type === 'desk.running').at(-1)).toMatchObject({ items: ['meeting', 'focus'] })
    expect(w.sent).toContainEqual({ v: 1, type: 'desk.log', event: 'watcher-failed', watcher: 'game', error: 'SensorLost' })
    // A game that was on would not be left on.
    expect(w.sent).toContainEqual({ v: 1, type: 'desk.quiet', reason: 'game', on: false })
    expect(w.sent.filter(message => message.type === 'desk.state').at(-1)).toEqual({ v: 1, type: 'desk.state', meeting: false, focus: false })
    w.running.stop()
  })

  it('follows the logs and the folders only for their watchers, and gives each back alone', async () => {
    const none = world()
    await none.running.ready
    none.send({ v: 1, type: 'desk.start', items: ['net'] })
    expect([...none.sources.keys()]).toEqual([])
    none.running.stop()

    const w = world()
    await w.running.ready
    w.send({ v: 1, type: 'desk.start', items: ['shell', 'claude', 'files'] })
    expect([...w.sources.keys()].sort()).toEqual(['claude-log', 'cmd-log', 'folders', 'front'])
    // The folders are not listed yet: `files` is not said to run.
    expect(w.sent.filter(message => message.type === 'desk.running').at(-1)).toMatchObject({ items: ['shell', 'claude'] })
    ;(w.sources.get('folders')!.fact as (folders: unknown) => void)({ downloads: '/home/user/Downloads', shots: [], listings: [] })
    expect(w.sent.filter(message => message.type === 'desk.running').at(-1)).toMatchObject({ items: ['shell', 'claude', 'files'] })
    w.sources.get('cmd-log')!.gaveUp()
    w.sources.get('folders')!.gaveUp()
    expect(w.sent.filter(message => message.type === 'desk.running').at(-1)).toMatchObject({ items: ['claude'] })
    w.running.stop()
    expect([...w.sources.keys()]).toEqual([])
  })

  it('drops a message that is not of the channel', async () => {
    const w = world()
    await w.running.ready
    w.send({ v: 1, type: 'desk.start', items: ['SENTINEL'] })
    w.send({ v: 1, type: 'desk.recording', busy: false, title: 'SENTINEL' })
    expect(w.sent.filter(message => message.type !== 'desk.heartbeat')).toEqual([])
    w.running.stop()
  })
})

it('gates startup, manual checks and listening until the settings allow beats', async () => {
  const w = world()
  try {
    await w.running.ready
    w.send({ v: 1, type: 'desk.start', items: ['music'], beatsAllowed: false })
    w.send({ v: 1, type: 'desk.beats-check' })
    w.send({ v: 1, type: 'desk.beats', on: true })
    w.time.advance(2)
    expect(w.checkBeats).not.toHaveBeenCalled()
    expect(w.listenBeats).not.toHaveBeenCalled()
    w.send({ v: 1, type: 'desk.beats-allowed', allowed: true, epoch: 0 })
    expect(w.checkBeats).toHaveBeenCalledOnce()
  }
  finally {
    await w.running.stop()
  }
})

describe('song boundaries on a continuous beat stream', () => {
  it.each(['flat', 'slow', 'shift', 'rapid', 'pause-change', 'pause-same', 'gap', 'missing', 'reopen', 'osu'])('%s', async (scenario) => {
    const w = world()
    const clock = new FakeClock()
    // Use the same millisecond origin for sound timestamps and stage deadlines.
    w.time.time = 0
    const beats: Array<{ at: number, beat?: BeatEstimate }> = []
    const moves: string[] = []
    const actions: string[] = []
    const music: string[] = []
    const stage = new Accompany({
      clock, guard: (_, callback) => callback, random: () => 0.4,
      still: () => false, osuStill: () => false, sitting: () => false, inward: () => 1,
      groove: state => moves.push(state.move),
      keepBeat: beat => beats.push({ at: clock.now(), beat }),
      listenBeats: on => w.send({ v: 1, type: 'desk.beats', on }),
      perform: item => actions.push(item.action ?? ''),
      playing: vi.fn(), facing: vi.fn(), glance: vi.fn(), bubble: vi.fn(), hideBubble: vi.fn(), goHome: vi.fn(),
    })
    const flush = async () => {
      await Promise.resolve()
      await Promise.resolve()
      for (const message of w.sent.splice(0)) {
        if (message.type === 'desk.music') {
          music.push(message.event)
          stage.song(message.event)
        }
        if (message.type === 'desk.osu')
          stage.game(message)
        if (message.type === 'desk.beat')
          stage.beat(message.beat)
      }
    }
    let track: number | undefined = 1
    let playing = true
    let say: Parameters<WatchSystem['nowPlaying']>[0]
    w.system.nowPlaying = listener => say = listener
    const stop = vi.fn()
    w.listenBeats.mockImplementation((_, ended) => () => {
      stop()
      ended()
    })
    try {
      await w.running.ready
      w.send({ v: 1, type: 'desk.start', items: ['music', 'osu'] })
      const sense = (fact: object) => w.sources.get('music')!.fact(fact as never)
      const player = (open: boolean) => sense({ kind: 'music', apps: open ? ['example.player'] : [] })
      /** The script of "now playing" says a line. */
      const says = async () => {
        say!({ playing, music: true, track })
        await flush()
      }
      player(true)
      await says()
      w.time.advance(1)
      clock.advance(1000)
      const line = w.listenBeats.mock.calls[0]![0]
      line('{"kind":"permission","granted":true}')
      const feed = async (frames: number, period = 0, shift = 0, gain = 1) => {
        for (let i = 0; i < frames; i++) {
          const t = clock.now()
          const hits = [0, 20, 40, 60].map(offset => {
            const age = t + offset - shift
            return period && age % period === 0 ? gain * (age % (period * 2) ? 0.25 : 0.35) : 0
          })
          clock.advance(80)
          w.time.advance(0.08)
          line(JSON.stringify({ kind: 'sound', t, hop: 20, full: hits.map(h => 0.02 + h),
            marks: hits.map(h => [3 * h, h, 0, 0, h, 0]) }))
          await flush()
        }
      }
      await feed(150, 500, 0, 6)
      expect(beats.at(-1)?.beat?.energy).toBe('lively')
      if (scenario.startsWith('pause')) {
        playing = false
        await says()
        // The beat goes on for the three seconds that the pause takes to be told.
        await feed(38, 500, 0, 6)
        playing = true
        expect(music.at(-1)).toBe('pause')
      }
      if (scenario === 'reopen') {
        player(false)
        await flush()
        player(true)
      }
      if (scenario === 'osu') {
        w.sources.get('front')!.fact({ kind: 'front', bundle: 'sh.ppy.osu' } as never)
        await flush()
        expect(stage.inOsu).toBe(true)
      }
      const boundary = clock.now()
      const before = beats.length
      moves.length = actions.length = 0
      const same = ['gap', 'pause-same', 'missing', 'reopen'].includes(scenario)
      track = scenario === 'missing' ? undefined : same ? 1 : 2
      await says()
      if (scenario === 'rapid') {
        await feed(5, 760)
        track = 3
        await says()
      }
      const preserve = same || scenario === 'osu'
      if (!preserve) {
        expect(beats.at(-1)?.beat).toBeUndefined()
        expect(moves.filter(move => move !== 'none')).toEqual([])
        expect(actions).toContain(scenario === 'pause-change' ? 'lookUp' : 'tiltLeft')
      }
      const period = scenario === 'slow' ? 760 : scenario === 'shift' ? 500 : 0
      await feed(period ? 125 : 60, period, 240)
      const reports = beats.slice(before).filter(b => b.beat)
      if (preserve) {
        // A short break still coasts on the previous pulse.
        expect(reports[0]?.beat?.period).toBeCloseTo(500, -1)
        expect(reports[0]!.at - boundary).toBeLessThan(1500)
      }
      else {
        expect(actions.filter(action => ['spin', 'hopTwice', 'cheer', 'stepDance'].includes(action))).toEqual([])
        if (period) {
          const first = reports[0]!
          expect(first.at - boundary).toBeGreaterThanOrEqual(2500)
          expect(first.at - boundary).toBeLessThanOrEqual(5000)
          expect(first.beat?.period).toBeCloseTo(period, -1)
          expect(first.beat?.energy).toBe('quiet')
          if (scenario === 'shift')
            expect(Math.abs((first.at + first.beat!.in) % 1000 - 240)).toBeLessThan(60)
          expect(moves.some(move => move !== 'none')).toBe(true)
        }
        else {
          expect(reports).toEqual([])
          expect(moves.filter(move => move !== 'none')).toEqual([])
        }
      }
      expect(w.listenBeats).toHaveBeenCalledOnce()
      expect(stop).not.toHaveBeenCalled()
      expect(w.checkBeats).toHaveBeenCalledOnce()
    }
    finally {
      stage.dispose()
      await w.running.stop()
    }
  })
})
