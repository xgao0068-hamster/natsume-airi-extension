import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { MovedItem } from './moved'
import type { WatchInbound } from '../watch/messages'

import { pickVolume } from '../watch/observers/volume'
import { ARM_MS, Desk, POSE_TRIGGERS, wantedItems } from './desk'
import { FakeClock, MemoryLogger } from './test-support'

const dir = dirname(fileURLToPath(import.meta.url))
const moved = (...items: MovedItem[]) => new Set(items)

describe('which watchers `moved` asks for', () => {
  it('moves the meal and the return only together', () => {
    expect(wantedItems(moved('unlock', 'battery'))).toEqual(['battery'])
    expect(wantedItems(moved('meal', 'net'))).toEqual(['net'])
    expect(wantedItems(moved('net', 'meal', 'unlock'))).toEqual(['unlock', 'meal', 'net'])
    expect(wantedItems(moved('voice', 'app-open'))).toEqual([])
  })
})

describe('the actions of her lines', () => {
  it('has a trigger for every pose of the watchers', async () => {
    const watchers = join(dir, '..', 'watch', 'observers')
    const names = ['unlock', 'sitting', 'meal', 'battery', 'net', 'meeting', 'volume', 'screen', 'keys']
    const sources = await Promise.all(names.map(name => readFile(join(watchers, `${name}.ts`), 'utf8')))
    const poses = new Set(sources.join('\n').match(/'(?:wave|watch|stretch|tray|pourTea|akimbo|plugRed|plugGreen|netDown|netUp|bow|unmute|mute|screenDim|screenBright|saved|copied|pasted|undoLeft)'/g)!.map(word => word.slice(1, -1)))
    // The names of a volume gesture are put together.
    for (const to of [10, 50, 90]) {
      poses.add(pickVolume({ volume: to - 5 }, { volume: to })!)
      poses.add(pickVolume({ volume: to + 5 }, { volume: to })!)
    }
    expect([...poses].sort()).toEqual(Object.keys(POSE_TRIGGERS).sort())
  })

  it('are those that the thin shell of Hammerspoon plays for the same pose', async () => {
    const shell = await readFile(join(dir, '..', '..', 'hammerspoon', 'plugins', 'natsume', 'thin-shell.lua'), 'utf8')
    const table = (name: string) => Object.fromEntries([...new RegExp(`S\\.${name} = \\{([^}]*)\\}`).exec(shell)![1]!.matchAll(/(\w+) = "(\w+)"/g)].map(match => [match[1], match[2]]))
    // `say.lua` sends her to bed with the kind "idle", which has a table of its own.
    // Hammerspoon has no gesture for a mute of the volume.
    const played = { mute: 'hushed', ...table('FEEDBACKS'), ...table('IDLE_FEEDBACKS') }
    for (const [pose, trigger] of Object.entries(POSE_TRIGGERS))
      expect(played[pose], pose).toBe(trigger)
  })
})

describe('a sender that never asks what was taken over', () => {
  it('holds her for a while, and then lets her speak', () => {
    const clock = new FakeClock()
    const sent: WatchInbound[] = []
    let child: { onMessage: (raw: unknown) => void } | undefined
    const desk = new Desk({
      clock,
      logger: new MemoryLogger(),
      moved: moved('voice', 'battery'),
      spawn: (events) => {
        child = events
        return { send: message => sent.push(message), kill: () => {} }
      },
      voiceTaken: () => true,
      readIdle: () => ({ seconds: -1, locked: false }),
      window: () => ({ hidden: false, userHidden: false, meeting: false, dnd: false, game: false, fullscreen: false }),
      publish: () => {},
      show: () => true,
      quiet: () => {},
      meeting: () => {},
      act: () => {},
      music: () => {},
      osu: () => {},
    beat: () => {},
    beatState: () => {},
    })
    desk.start()
    const held = () => sent.filter(message => message.type === 'desk.main').at(-1)
    child!.onMessage({ v: 1, type: 'desk.running', items: ['battery'] })
    expect(desk.taken()).toEqual(['battery'])
    for (let ms = 0; ms < ARM_MS + 2000; ms += 1000) {
      clock.advance(1000)
      child!.onMessage({ v: 1, type: 'desk.heartbeat' })
      if (ms === 0)
        expect(held()).toMatchObject({ held: true })
    }
    expect(held()).toMatchObject({ held: false })
    // The idle time never goes below zero.
    expect(sent.filter(message => message.type === 'desk.tick').at(-1)).toMatchObject({ idle: 0 })
    desk.stop()
    expect(desk.taken()).toEqual([])
  })
})

describe('the displays', () => {
  it('are told to the watch process at the start and after each change', () => {
    const sent: WatchInbound[] = []
    let change: ((ids: number[]) => void) | undefined
    let watching = false
    const desk = new Desk({
      clock: new FakeClock(),
      logger: new MemoryLogger(),
      moved: moved('voice', 'output'),
      spawn: () => ({ send: message => sent.push(message), kill: () => {} }),
      voiceTaken: () => true,
      readIdle: () => ({ seconds: 0, locked: false }),
      window: () => ({ hidden: false, userHidden: false, meeting: false, dnd: false, game: false, fullscreen: false }),
      publish: () => {},
      show: () => true,
      quiet: () => {},
      meeting: () => {},
      act: () => {},
      music: () => {},
      osu: () => {},
      beat: () => {},
      beatState: () => {},
      watchScreens: (callback) => {
        watching = true
        change = callback
        callback([1])
        return () => watching = false
      },
    })
    desk.start()
    change!([1, 2])
    expect(sent.filter(message => message.type === 'desk.screens')).toEqual([
      { v: 1, type: 'desk.screens', ids: [1] },
      { v: 1, type: 'desk.screens', ids: [1, 2] },
    ])
    desk.stop()
    expect(watching).toBe(false)
  })
})
