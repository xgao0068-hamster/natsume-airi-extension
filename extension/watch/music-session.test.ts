import type { NowPlaying } from './system'

import { expect, it } from 'vitest'

import { createMusicReader, createNowPlayingSource } from './system'
import { FakeTime, rig } from './test-support'

const A = 'com.netease.163music'
const B = 'com.apple.Music'
const song = { playing: true, music: true, track: 1 }
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function delayed() {
  const asks: Array<[number, boolean]> = []
  const pending: Array<(now?: NowPlaying) => void> = []
  const t = rig({
    items: ['music'],
    nowPlaying: netease => new Promise((resolve) => {
      asks.push([t.time.now(), netease])
      pending.push(resolve)
    }),
  })
  return {
    ...t,
    open: (...apps: string[]) => t.sense({ kind: 'music', apps }),
    events: () => t.of('desk.music').map(message => message.event),
    asks,
    async answer(now?: NowPlaying) {
      pending.shift()!(now)
      await flush()
    },
  }
}

it.each([
  ['remove', [A, B], [B]],
  ['replace', [A], [B]],
  ['reopen', [A], [A]],
] as const)('discards a late answer after %s and asks once for the latest set', async (change, before, after) => {
  const t = delayed()
  const start = t.time.now()
  t.open(...before)
  t.time.advance(1)
  if (change !== 'remove')
    t.open()
  t.open(...after)
  expect(t.asks).toEqual([[start, true]])
  await t.answer(change === 'reopen' ? song : { playing: false, netease: true })
  expect(t.events()).toEqual([])
  expect(t.asks).toEqual([[start, true], [start + 1, after[0] === A]])
  await t.answer(song)
  expect(t.events()).toEqual(['start'])
  t.time.advance(3)
  expect(t.asks).toHaveLength(3)
})

it('accepts a pending answer across a reorder without an extra read', async () => {
  const t = delayed()
  const start = t.time.now()
  t.open(A, B)
  t.time.advance(1)
  t.open(B, A)
  await t.answer(song)
  expect(t.events()).toEqual(['start'])
  t.time.advance(3)
  expect(t.asks).toEqual([[start, true], [start + 4, true]])
})

it.each(['lock', 'game', 'unlock', 'exit', 'stop', 'empty', 'lost'])('handles a late answer after %s', async (change) => {
  const t = delayed()
  t.open(A)
  t.time.advance(1)
  if (change === 'lock' || change === 'unlock')
    t.system('lock')
  if (change === 'game' || change === 'exit')
    t.main({ game: true })
  if (change === 'unlock')
    t.system('unlock')
  if (change === 'exit')
    t.main()
  if (change === 'stop')
    t.host.stop()
  if (change === 'empty')
    t.open()
  if (change === 'lost')
    t.host.lost('music')
  expect(t.asks).toHaveLength(1)
  await t.answer(song)
  expect(t.events()).toEqual(change === 'lost' ? ['stop'] : [])
  if (change === 'unlock' || change === 'exit') {
    expect(t.asks[1]).toEqual([t.time.now(), true])
    await t.answer(song)
    expect(t.events()).toEqual(['start'])
  }
  else {
    t.time.advance(30)
    expect(t.asks).toHaveLength(1)
  }
})

it('ignores a stale change and resume and still confirms a pause twice', async () => {
  const t = delayed()
  t.open(A, B)
  await t.answer(song)
  t.time.advance(3)
  t.open(B)
  await t.answer({ ...song, track: 2 })
  await t.answer(undefined)
  expect(t.events()).toEqual(['start'])
  t.time.advance(1.5)
  await t.answer({ playing: false })
  expect(t.events()).toEqual(['start', 'pause'])
  t.time.advance(3)
  t.sense({ kind: 'musicNote', playing: false })
  await t.answer(song)
  expect(t.events()).toEqual(['start', 'pause'])
  await t.answer(song)
  expect(t.events()).toEqual(['start', 'pause', 'resume'])
})

it('does not replay a cached stream line after reopening', async () => {
  const lines: Array<(line: string) => void> = []
  const source = createNowPlayingSource(new FakeTime(), (line) => {
    lines.push(line)
    return () => {}
  })
  const t = rig({ items: ['music'], nowPlaying: source.read, forgetSong: source.stop })
  const open = (...apps: string[]) => t.sense({ kind: 'music', apps })
  open(A)
  lines[0]!(JSON.stringify(song))
  await flush()
  open()
  open(A)
  await flush()
  expect(t.of('desk.music').map(m => m.event)).toEqual(['start', 'stop'])
  expect(lines).toHaveLength(2)
  lines[1]!('{"playing":false}')
  await flush()
  t.time.advance(3)
  await flush()
  expect(lines).toHaveLength(2)
  expect(t.of('desk.music')).toHaveLength(2)
})

it('skips a cancelled first probe and ignores a NetEase result already in flight', async () => {
  const lines: Array<(line: string) => void> = []
  const source = createNowPlayingSource(new FakeTime(), (line) => {
    lines.push(line)
    return () => {}
  })
  const probes: Array<(answer: string) => void> = []
  const reader = createMusicReader(source, () => new Promise(resolve => probes.push(resolve)))
  const t = rig({ items: ['music'], ...reader })
  const open = (...apps: string[]) => t.sense({ kind: 'music', apps })
  open(A)
  open(A, B)
  await flush()
  expect(probes).toHaveLength(0)
  lines[1]!('{"playing":false}')
  await flush()
  expect(probes).toHaveLength(1)
  open(B)
  open()
  open(B)
  expect(lines).toHaveLength(2)
  probes[0]!('NetEase CloudMusic is playing music')
  await flush()
  expect(t.of('desk.music')).toEqual([])
  expect(lines).toHaveLength(3)
  lines[1]!(JSON.stringify(song))
  lines[2]!('{"playing":false}')
  await flush()
  expect(t.of('desk.music')).toEqual([])
  lines[2]!(JSON.stringify(song))
  t.time.advance(3)
  await flush()
  expect(t.of('desk.music').map(m => m.event)).toEqual(['start'])
  expect(probes).toHaveLength(1)
  expect(lines).toHaveLength(3)
})

it('keeps the same track across a set change and counts successive pause reports', async () => {
  const t = delayed()
  t.open(B)
  await t.answer(song)
  t.open(A, B)
  await t.answer(song)
  expect(t.events()).toEqual(['start'])
  for (let i = 0; i < 2; i++) {
    t.sense({ kind: 'musicNote', playing: false })
    await t.answer({ playing: false })
  }
  expect(t.events()).toEqual(['start', 'pause'])
})
