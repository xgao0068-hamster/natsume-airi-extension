import type { Run } from './keys'

import { describe, expect, it } from 'vitest'

import { cleanKey, keyStored, promptKey, testKey } from './keys'

const answer = (code: number, stdout = ''): Run => async () => ({ code, stdout })

describe('the keys of the services', () => {
  it('asks only whether the entry is there, without reading the key', async () => {
    const seen: string[][] = []
    const run: Run = async (_file, args) => {
      seen.push([...args])
      return { code: 0, stdout: '' }
    }
    expect(await keyStored(run, 'deepseek')).toBe(true)
    expect(seen).toEqual([['find-generic-password', '-s', 'deepseek-api', '-a', 'hammerspoon']])
    expect(await keyStored(answer(44), 'fish')).toBe(false)
    // A locked keychain says nothing about the entry.
    expect(await keyStored(answer(36), 'fish')).toBeUndefined()
  })

  it('takes only what can be a key', () => {
    expect(cleanKey('  abc-123 \n')).toEqual({ ok: true, key: 'abc-123' })
    for (const bad of ['', 'a b', 'a"b', 'a\nadd-generic-password', 'x'.repeat(513), '密钥'])
      expect(cleanKey(bad).ok, JSON.stringify(bad).slice(0, 20)).toBe(false)
  })

  it('stores nothing when you cancel, and says so when the key cannot be read back', async () => {
    expect(await promptKey(answer(1), 'fish')).toBeUndefined()
    const run: Run = async file => ({ code: 0, stdout: file.endsWith('osascript') ? 'abc\n' : 'other\n' })
    expect(await promptKey(run, 'fish')).toMatchObject({ ok: false })
  })

  it('tests a key by the status of the answer only', async () => {
    const run = answer(0, 'abc\n')
    expect(await testKey(run, async () => 200, 'soniox')).toBe('ok')
    expect(await testKey(run, async () => 401, 'soniox')).toBe('bad')
    expect(await testKey(run, async () => { throw new Error('no network') }, 'soniox')).toBe('net')
    expect(await testKey(answer(44), async () => 200, 'soniox')).toBe('bad')
  })
})
