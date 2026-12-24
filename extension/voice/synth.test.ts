import { describe, expect, it } from 'vitest'

import { cachePath, Synth } from './synth'
import type { Engine } from './synth'

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

function world(engine: Engine = 'fish') {
  const files = new Set<string>()
  const calls: Array<{ engine: string, text: string, done: (ok: boolean) => void }> = []
  const request = (name: string) => (text: string, out: string) => new Promise<boolean>((resolve) => {
    calls.push({
      engine: name,
      text,
      done: (ok) => {
        if (ok)
          files.add(out)
        resolve(ok)
      },
    })
  })
  const synth = new Synth({
    cacheDir: '/home/user/cache',
    engine: () => engine,
    exists: async path => files.has(path),
    fish: request('fish'),
    sovits: request('sovits'),
  })
  return { synth, calls, files, asked: () => calls.map(call => `${call.engine}:${call.text}`) }
}

describe('the cache name', () => {
  // The expected names come from `sha1sum` of the text that `voice.lua` hashes.
  it('is the one of voice.lua, so the old sounds are used again', () => {
    expect(cachePath('/c', 'fish', 'うん。')).toBe('/c/20db2b58a7ef7612a9b77a6fb531db32668e034e.wav')
    expect(cachePath('/c', 'sovits', 'うん。')).toBe('/c/4f2d21053afca13927103b3282503fb434b36d4a.wav')
  })

  it('asks no voice for a sound that is there', async () => {
    const w = world()
    w.files.add(cachePath('/home/user/cache', 'fish', 'うん。'))
    expect(await w.synth.get('うん。', true)).toBe(cachePath('/home/user/cache', 'fish', 'うん。'))
    expect(w.calls).toEqual([])
  })
})

describe('where a sound comes from', () => {
  it('takes the local voice when Fish fails', async () => {
    const w = world()
    const got = w.synth.get('うん。', true)
    await tick()
    w.calls[0]!.done(false)
    await tick()
    w.calls[1]!.done(true)
    expect(await got).toBe(cachePath('/home/user/cache', 'sovits', 'うん。'))
    expect(w.asked()).toEqual(['fish:うん。', 'sovits:うん。'])
  })

  it('never asks Fish when only the local voice is set', async () => {
    const w = world('sovits')
    const got = w.synth.get('うん。', true)
    await tick()
    w.calls[0]!.done(false)
    expect(await got).toBeUndefined()
    expect(w.asked()).toEqual(['sovits:うん。'])
  })

  it('does not send a line with a simplified Chinese character', async () => {
    const w = world()
    expect(await w.synth.get('这个', true)).toBeUndefined()
    expect(w.calls).toEqual([])
  })
})

describe('requests at once', () => {
  it('asks one time for one sentence', async () => {
    const w = world()
    const first = w.synth.get('うん。', true)
    const second = w.synth.get('うん。', true)
    await tick()
    expect(w.calls).toHaveLength(1)
    w.calls[0]!.done(true)
    expect(await first).toBe(await second)
  })

  it('runs at most two requests ahead of time, and starts a spoken one at once', async () => {
    const w = world()
    void w.synth.get('あ', false)
    void w.synth.get('い', false)
    void w.synth.get('う', false)
    await tick()
    expect(w.asked()).toEqual(['fish:あ', 'fish:い'])
    void w.synth.get('え', true)
    void w.synth.get('う', true)
    await tick()
    expect(w.asked()).toEqual(['fish:あ', 'fish:い', 'fish:え', 'fish:う'])
  })

  it('starts the next one that waits when one ends', async () => {
    const w = world()
    void w.synth.get('あ', false)
    void w.synth.get('い', false)
    void w.synth.get('う', false)
    await tick()
    w.calls[0]!.done(true)
    await tick()
    expect(w.asked()).toEqual(['fish:あ', 'fish:い', 'fish:う'])
  })

  it('asks again one time for a spoken line whose request ahead of time failed', async () => {
    const w = world('sovits')
    void w.synth.get('うん。', false)
    const spoken = w.synth.get('うん。', true)
    await tick()
    w.calls[0]!.done(false)
    await tick()
    expect(w.calls).toHaveLength(2)
    w.calls[1]!.done(false)
    expect(await spoken).toBeUndefined()
    expect(w.calls).toHaveLength(2)
  })
})
