import { describe, expect, it, vi } from 'vitest'

import type { WatchOutbound } from './messages'
import type { WatchSystem } from './process'

import { LEGACY_PREFIX } from './state'
import { startWatch } from './process'
import { at, fakeFiles, FakeTime, HS_FLAGS } from './test-support'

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
    forgetSong: () => {},
    nowPlaying: async () => undefined,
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
    eventsHelper: async () => ({ ok: false, error: 'launch' }),
    openLink: () => {},
    copy: async () => true,
    watchOsuLog: (line) => {
      const stop = source('osu-log', line as (fact: never) => void, () => {})
      return { poke: () => {}, close: stop }
    },
  }
  const running = startWatch({ postMessage: message => sent.push(message), on: (_event, on) => listener = on }, system)
  return { sent, written, activation, time, running, sources, checkBeats, listenBeats, batteryReads: () => batteryReads, send: (data: unknown) => listener({ data }) }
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
    w.send({ v: 1, type: 'desk.sync' })
    expect(w.sent).toContainEqual({ v: 1, type: 'desk.mark', key: 'greetDay', value: '2026-11-02' })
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
    expect([...all.sources.keys()]).toEqual(['front', 'meeting', 'volume', 'theme', 'focus'])
    all.running.stop()
    expect([...all.sources.keys()]).toEqual([])
  })

  it('gives a watcher back to Hammerspoon when its sensor cannot be kept running', async () => {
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
    // The folders are not listed yet: `files` is not said to run, so Hammerspoon keeps it.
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
    w.send({ v: 1, type: 'desk.hs', connected: true, ...HS_FLAGS, title: 'SENTINEL' })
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
