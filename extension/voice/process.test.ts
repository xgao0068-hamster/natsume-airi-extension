/** The whole voice process, with a fake network, keychain, and player. */
import type { Http } from './engines'
import type { PlayerProcess } from './player'
import type { VoiceInbound, VoiceOutbound } from './messages'

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { FakeClock } from '../main/test-support'
import { GREETING_JAPANESE } from '../shared/greetings'
import { startVoice } from './process'

const KEY = 'sentinel-key-4711'
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'natsume-process-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const clock = new FakeClock()
  const sent: VoiceOutbound[] = []
  let receive: (event: { data: unknown }) => void = () => {}
  const spawned: string[] = []
  let exit: (code: number) => void = () => {}
  let line: (text: string) => void = () => {}
  const asked: string[] = []
  const http: Http = async (request) => {
    asked.push(JSON.parse(request.body ?? '{}').text)
    return { kind: 'response', status: 200, body: new Uint8Array(100).fill(1) }
  }
  const running = startVoice({
    postMessage: message => sent.push(message),
    on: (_event, listener) => (receive = listener),
  }, {
    http,
    readKey: async () => KEY,
    spawnPlayer: (path): PlayerProcess => {
      spawned.push(path)
      return { onLine: callback => (line = callback), onExit: callback => (exit = callback), kill: () => {} }
    },
    cacheDir: dir,
    launchSovits: () => {},
    installed: async () => false,
    defaultRoot: '/home/user/natsume',
    clock,
  })
  cleanups.push(() => running.stop())
  return {
    dir,
    clock,
    voice: running.voice,
    spawned,
    asked,
    tell: (message: VoiceInbound) => receive({ data: message }),
    messages: () => sent.filter(message => message.type !== 'voice.heartbeat'),
    sent,
    started: (seconds: number) => line(`started ${seconds} builtin`),
    finished: () => exit(0),
  }
}

const say = (id: number, text: string): VoiceInbound => ({ v: 1, type: 'voice.say', id, text })

describe('the voice process', () => {
  it('makes the Japanese sound of a line, plays it, and reports the start and the end', async () => {
    const p = await setup()
    p.tell(say(1, '到点了：喝水。'))
    await vi.waitFor(() => expect(p.spawned).toHaveLength(1))
    expect(p.asked).toEqual(['時間だよ。'])
    p.started(1.5)
    p.finished()
    expect(p.messages()).toEqual([{ v: 1, type: 'voice.started', id: 1, durationMs: 1500 }, { v: 1, type: 'voice.ended', id: 1 }])
  })

  it('answers each line one time: a new line silences the one before it', async () => {
    const p = await setup()
    p.tell(say(1, '好了。'))
    p.tell(say(2, '今天天气不错。'))
    expect(p.messages()).toEqual([{ v: 1, type: 'voice.silent', id: 1 }, { v: 1, type: 'voice.silent', id: 2 }])
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(p.spawned).toEqual([])
  })

  it('waits with the sound while it is held', async () => {
    const p = await setup()
    p.tell({ v: 1, type: 'voice.hold', durationMs: 1600 })
    p.tell(say(1, '好了。'))
    await vi.waitFor(() => expect(p.clock.pending).toBeGreaterThan(0))
    expect(p.spawned).toEqual([])
    p.clock.advance(1600)
    expect(p.spawned).toHaveLength(1)
  })

  it('puts the key into no message, no cache file, and no player argument', async () => {
    const p = await setup()
    p.tell(say(1, '好了。'))
    await vi.waitFor(() => expect(p.spawned).toHaveLength(1))
    p.started(1)
    p.finished()
    expect(JSON.stringify(p.sent)).not.toContain(KEY)
    expect(p.spawned.join()).not.toContain(KEY)
    for (const name of await readdir(p.dir))
      expect(name + await readFile(join(p.dir, name), 'latin1')).not.toContain(KEY)
  })

  it('makes the sounds of the lines said often ahead of time, the sentences of the data too, and plays none', async () => {
    const p = await setup()
    await p.voice.warm()
    // One from the fixed list, one that is only in `japanese-lines.json`.
    expect(p.asked).toEqual(expect.arrayContaining(['ちょっと待って。', '休憩はおしまい。']))
    expect(p.spawned).toEqual([])
  })

  it('makes the sounds of the greetings ahead of time too (PRO-1262)', async () => {
    const p = await setup()
    await p.voice.warm()
    expect(p.asked).toEqual(expect.arrayContaining([...GREETING_JAPANESE]))
  })

  it('leaves a line that may wait only a moment without a sound when the sound is late', async () => {
    const p = await setup()
    p.tell({ v: 1, type: 'voice.say', id: 1, text: '您叫我吗？', japanese: 'お呼びですか？', waitMs: 400 })
    p.clock.advance(400)
    await vi.waitFor(() => expect(p.messages()).toEqual([{ v: 1, type: 'voice.silent', id: 1 }]))
    // The sound is made all the same, and the next time it is there at once.
    await vi.waitFor(async () => expect(await readdir(p.dir)).toHaveLength(1))
    p.tell({ v: 1, type: 'voice.say', id: 2, text: '您叫我吗？', japanese: 'お呼びですか？', waitMs: 400 })
    await vi.waitFor(() => expect(p.spawned).toHaveLength(1))
    expect(p.asked).toEqual(['お呼びですか？'])
  })

  it('beats while it runs', async () => {
    const p = await setup()
    expect(p.sent).toEqual([{ v: 1, type: 'voice.heartbeat' }])
  })
})
