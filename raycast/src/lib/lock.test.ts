import { describe, expect, it } from 'vitest'

import { acquireLock } from './lock'
import { ManualClock, MemoryLockFs, flushPromises } from './test-support'

const PATH = '/support/ask.lock'

function options(clock: ManualClock, fs: MemoryLockFs, extra: Partial<Parameters<typeof acquireLock>[0]> = {}) {
  return { fs, path: PATH, clock, pid: 100, isAlive: () => true, ...extra }
}

describe('acquireLock', () => {
  it('takes a free lock and gives it back', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    const release = await acquireLock(options(clock, fs))
    expect(fs.files.has(PATH)).toBe(true)
    await release()
    expect(fs.files.has(PATH)).toBe(false)
  })

  it('makes the second question wait until the first gives the lock back', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    const first = await acquireLock(options(clock, fs, { pid: 100 }))
    let queued = false
    let second: (() => Promise<void>) | undefined
    const waiting = acquireLock(options(clock, fs, { pid: 101, onQueued: () => { queued = true } })).then((release) => {
      second = release
    })
    await clock.advanceAsync(1000, 50)
    expect(queued).toBe(true)
    expect(second).toBeUndefined()
    await first()
    await clock.advanceAsync(500, 50)
    await waiting
    expect(second).toBeDefined()
    await second?.()
    expect(fs.files.size).toBe(0)
  })

  it('says "busy" when the wait is over', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    await acquireLock(options(clock, fs, { pid: 100 }))
    let error: unknown
    const waiting = acquireLock(options(clock, fs, { pid: 101, waitMs: 1000 })).catch((caught) => {
      error = caught
    })
    await clock.advanceAsync(1500, 50)
    await waiting
    expect((error as { code?: string }).code).toBe('busy')
  })

  it('takes over the lock of a process that is gone', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    fs.files.set(PATH, JSON.stringify({ pid: 999, at: 0, nonce: 'old' }))
    const release = await acquireLock(options(clock, fs, { pid: 101, isAlive: pid => pid !== 999 }))
    expect(JSON.parse(fs.files.get(PATH) ?? '{}').pid).toBe(101)
    await release()
  })

  it('takes over a lock that is older than the stale time, and a file that is not ours', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    fs.files.set(PATH, JSON.stringify({ pid: 100, at: 0, nonce: 'old' }))
    clock.advance(130_000)
    const release = await acquireLock(options(clock, fs, { pid: 101, staleMs: 120_000 }))
    expect(JSON.parse(fs.files.get(PATH) ?? '{}').pid).toBe(101)
    await release()
    fs.files.set(PATH, 'garbage')
    const again = await acquireLock(options(clock, fs, { pid: 102 }))
    expect(JSON.parse(fs.files.get(PATH) ?? '{}').pid).toBe(102)
    await again()
  })

  it('takes over a lock of this process that it does not hold (a command closed in the middle)', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    fs.files.set(PATH, JSON.stringify({ pid: 100, at: clock.now(), nonce: 'ghost' }))
    const release = await acquireLock(options(clock, fs, { pid: 100 }))
    expect(JSON.parse(fs.files.get(PATH) ?? '{}').nonce).not.toBe('ghost')
    await release()
  })

  it('makes a second question of the same process wait for the first one that it holds', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    const first = await acquireLock(options(clock, fs, { pid: 100 }))
    let second: (() => Promise<void>) | undefined
    const waiting = acquireLock(options(clock, fs, { pid: 100 })).then((release) => {
      second = release
    })
    await clock.advanceAsync(1000, 50)
    expect(second).toBeUndefined()
    await first()
    await clock.advanceAsync(500, 50)
    await waiting
    expect(second).toBeDefined()
    await second?.()
  })

  it('does not remove a lock that another question took over in the meantime', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    const release = await acquireLock(options(clock, fs, { pid: 100, makeNonce: () => 'mine' }))
    fs.files.set(PATH, JSON.stringify({ pid: 101, at: clock.now(), nonce: 'theirs' }))
    await release()
    expect(fs.files.has(PATH)).toBe(true)
  })

  it('stops waiting when the signal aborts', async () => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    await acquireLock(options(clock, fs, { pid: 100 }))
    const controller = new AbortController()
    let error: unknown
    const waiting = acquireLock(options(clock, fs, { pid: 101, signal: controller.signal })).catch((caught) => {
      error = caught
    })
    await clock.advanceAsync(300, 50)
    controller.abort()
    await clock.advanceAsync(300, 50)
    await waiting
    await flushPromises()
    expect((error as { code?: string }).code).toBe('aborted')
  })
})
