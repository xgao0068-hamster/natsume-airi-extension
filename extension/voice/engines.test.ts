import type { Http, HttpRequest, HttpResult } from './engines'

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { classifyHttpError, fishEngine, keychainKey, sovitsEngine } from './engines'

const SOUND = new Uint8Array(100).fill(1)
const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'natsume-voice-'))
  dirs.push(dir)
  return dir
}

function fish(answers: HttpResult[], key: () => string | undefined = () => 'sentinel-key') {
  const requests: HttpRequest[] = []
  const clock = { time: 0 }
  const http: Http = async (request) => {
    requests.push(request)
    return answers.shift() ?? { kind: 'response', status: 200, body: SOUND }
  }
  const engine = fishEngine({ http, readKey: async () => key(), now: () => clock.time, timeoutMs: () => 8000 })
  return { engine, requests, clock }
}

describe('Fish Audio', () => {
  it('asks with the voice of voice.lua and keeps the sound under its name, with no part file left', async () => {
    const dir = await folder()
    const f = fish([])
    expect(await f.engine('うん。', join(dir, 'tts', 'a.wav'))).toBe(true)
    const request = f.requests[0]!
    expect(request.url).toBe('https://api.fish.audio/v1/tts')
    expect(request.headers).toMatchObject({ Authorization: 'Bearer sentinel-key', model: 's2-pro' })
    expect(JSON.parse(request.body!)).toMatchObject({ text: 'うん。', reference_id: 'bb5ff9037afe421b8ecf7e762792813f', temperature: 0.3, top_p: 0.5, format: 'wav', sample_rate: 44100 })
    expect(request.timeoutMs).toBe(8000)
    expect(await readdir(join(dir, 'tts'))).toEqual(['a.wav'])
    expect((await readFile(join(dir, 'tts', 'a.wav'))).byteLength).toBe(100)
  })

  it('asks nothing without a key', async () => {
    const f = fish([], () => undefined)
    expect(await f.engine('うん。', '/nowhere/a.wav')).toBe(false)
    expect(f.requests).toEqual([])
  })

  it('stops asking for 60 seconds after no connection', async () => {
    const dir = await folder()
    const f = fish([{ kind: 'unreachable' }])
    expect(await f.engine('うん。', join(dir, 'a.wav'))).toBe(false)
    f.clock.time = 59_999
    expect(await f.engine('うん。', join(dir, 'a.wav'))).toBe(false)
    expect(f.requests).toHaveLength(1)
    f.clock.time = 60_000
    expect(await f.engine('うん。', join(dir, 'a.wav'))).toBe(true)
  })

  it('asks again at once with another key, and after a slow or a refused answer', async () => {
    const dir = await folder()
    let key = 'one'
    const f = fish([{ kind: 'unreachable' }, { kind: 'failed' }, { kind: 'response', status: 401, body: SOUND }], () => key)
    await f.engine('うん。', join(dir, 'a.wav'))
    key = 'two'
    expect(await f.engine('うん。', join(dir, 'a.wav'))).toBe(false)
    expect(await f.engine('うん。', join(dir, 'a.wav'))).toBe(false)
    expect(f.requests).toHaveLength(3)
  })

  it('keeps no answer that is only a header', async () => {
    const dir = await folder()
    const f = fish([{ kind: 'response', status: 200, body: new Uint8Array(44) }])
    expect(await f.engine('うん。', join(dir, 'a.wav'))).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })

  it('takes a failed connection for unreachable, and a time limit not', () => {
    expect(classifyHttpError(new Error('net::ERR_NAME_NOT_RESOLVED')).kind).toBe('unreachable')
    expect(classifyHttpError(new Error('net::ERR_CONNECTION_REFUSED')).kind).toBe('unreachable')
    expect(classifyHttpError(new Error('net::ERR_CONNECTION_TIMED_OUT')).kind).toBe('failed')
    expect(classifyHttpError(new DOMException('timeout', 'TimeoutError')).kind).toBe('failed')
  })
})

describe('the key', () => {
  it('is read with only the names of the entry on the command line', async () => {
    const commands: string[][] = []
    const read = keychainKey(async (file, args) => {
      commands.push([file, ...args])
      return 'sentinel-key\n'
    })
    expect(await read()).toBe('sentinel-key')
    expect(commands).toEqual([['/usr/bin/security', 'find-generic-password', '-s', 'fish-audio', '-a', 'hammerspoon', '-w']])
    expect(await keychainKey(async () => undefined)()).toBeUndefined()
    expect(await keychainKey(async () => '\n')()).toBeUndefined()
  })
})

describe('the local voice', () => {
  function local(installed: boolean, up: () => boolean) {
    const urls: string[] = []
    const launched: unknown[] = []
    const clock = { time: 0 }
    const engine = sovitsEngine({
      http: async (request) => {
        urls.push(new URL(request.url).pathname)
        return up() ? { kind: 'response', status: 200, body: SOUND } : { kind: 'unreachable' }
      },
      root: () => '/home/user/natsume',
      installed: async () => installed,
      launch: command => launched.push(command),
      now: () => clock.time,
    })
    return { engine, urls, launched, clock }
  }

  it('does nothing when it is not installed', async () => {
    const l = local(false, () => false)
    expect(await l.engine('うん。', '/nowhere/a.wav')).toBe(false)
    expect(l.launched).toEqual([])
  })

  it('starts the server one time, and gives the line up', async () => {
    const l = local(true, () => false)
    await l.engine('うん。', '/nowhere/a.wav')
    l.clock.time = 10_000
    await l.engine('うん。', '/nowhere/a.wav')
    expect(l.launched).toHaveLength(1)
  })

  it('sets the weights one time and then makes the sound', async () => {
    const dir = await folder()
    const l = local(true, () => true)
    expect(await l.engine('うん。', join(dir, 'a.wav'))).toBe(true)
    expect(await l.engine('はい。', join(dir, 'b.wav'))).toBe(true)
    expect(l.urls).toEqual(['/docs', '/set_gpt_weights', '/set_sovits_weights', '/tts', '/docs', '/tts'])
  })
})
