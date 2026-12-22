import { mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { detectAiriRunning, interpretLsof } from './running'
import { tempDir, writeText } from './test-support'

describe('the check for a running AIRI', () => {
  it('says closed for a directory with no lock file', async () => {
    const userData = await tempDir()
    const listHolders = async () => {
      throw new Error('lsof must not run when there is no file to ask about')
    }
    expect(await detectAiriRunning(userData, { listHolders })).toEqual({ state: 'closed' })
    expect(await detectAiriRunning(join(userData, 'missing'), { listHolders })).toEqual({ state: 'closed' })
  })

  it('says running when a process holds a lock file, and asks about the files that exist', async () => {
    const userData = await tempDir()
    const local = join(userData, 'Local Storage', 'leveldb', 'LOCK')
    const indexed = join(userData, 'IndexedDB', 'app_example_0.indexeddb.leveldb', 'LOCK')
    await writeText(local, '')
    await writeText(indexed, '')
    let asked: string[] = []
    const state = await detectAiriRunning(userData, {
      listHolders: async (files) => {
        asked = files
        return '4242\n'
      },
    })
    expect(state).toMatchObject({ state: 'running' })
    expect(asked.sort()).toEqual([indexed, local].sort())
  })

  it('says closed when no process holds the lock files', async () => {
    const userData = await tempDir()
    await writeText(join(userData, 'Local Storage', 'leveldb', 'LOCK'), '')
    expect(await detectAiriRunning(userData, { listHolders: async () => '' })).toEqual({ state: 'closed' })
  })

  it('says unknown when lsof fails, so that nothing is changed', async () => {
    const userData = await tempDir()
    await writeText(join(userData, 'Local Storage', 'leveldb', 'LOCK'), '')
    const state = await detectAiriRunning(userData, {
      listHolders: async () => {
        throw new Error('spawn lsof ENOENT')
      },
    })
    expect(state).toMatchObject({ state: 'unknown' })
  })

  it('reads the singleton lock link: a live process means running, a dead one does not', async () => {
    const userData = await tempDir()
    await mkdir(userData, { recursive: true })
    await symlink('example-host-4242', join(userData, 'SingletonLock'))
    expect(await detectAiriRunning(userData, { isPidAlive: pid => pid === 4242 })).toMatchObject({ state: 'running' })
    expect(await detectAiriRunning(userData, { isPidAlive: () => false })).toEqual({ state: 'closed' })
  })
})

describe('the reading of an lsof result', () => {
  it('treats exit code 1 with output as the list of holders, because one free file makes lsof exit 1', () => {
    const exitOne = Object.assign(new Error('exit 1'), { code: 1 })
    expect(interpretLsof(exitOne, '4242\n')).toBe('4242\n')
    expect(interpretLsof(exitOne, '')).toBe('')
    expect(interpretLsof(null, '7\n')).toBe('7\n')
  })

  it('treats any other error as a failure', () => {
    expect(() => interpretLsof(Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT' }), '')).toThrow('ENOENT')
    expect(() => interpretLsof(Object.assign(new Error('exit 2'), { code: 2 }), '')).toThrow('exit 2')
  })
})
