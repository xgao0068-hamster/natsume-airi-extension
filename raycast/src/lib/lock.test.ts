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
    fs.files.set(PATH, { pid: 999, nonce: 'old' })
    const release = await acquireLock(options(clock, fs, { pid: 101, isAlive: pid => pid !== 999 }))
    expect(fs.files.get(PATH)?.pid).toBe(101)
    await release()
  })

  it.each([100, 101])('never steals a live turn from PID %i, even after two minutes', async (pid) => {
    const clock = new ManualClock()
    const fs = new MemoryLockFs()
    fs.files.set(PATH, { pid, nonce: 'other-command' })
    clock.advance(130_000)
    let queued = 0
    const waiting = acquireLock(options(clock, fs, { onQueued: () => queued++ })).catch(error => error)
    await clock.advanceAsync(89_999, 250)
    expect(clock.pendingTimers).toBe(1)
    expect(queued).toBe(1)
    clock.advance(1)
    expect(await waiting).toMatchObject({ code: 'busy' })
    expect(fs.files.get(PATH)?.nonce).toBe('other-command')
    expect(clock.pendingTimers).toBe(0)
  })

  it('drops a turn if publication finishes after cancellation or the queue deadline', async () => {
    for (const cancel of [true, false]) {
      const clock = new ManualClock()
      const fs = new MemoryLockFs()
      const controller = new AbortController()
      const publish = fs.createExclusive.bind(fs)
      fs.createExclusive = async (...args) => {
        const created = await publish(...args)
        if (cancel)
          controller.abort()
        else
          clock.advance(90_000)
        return created
      }
      await expect(acquireLock(options(clock, fs, { signal: controller.signal })))
        .rejects.toMatchObject({ code: cancel ? 'aborted' : 'busy' })
      expect(fs.files.size).toBe(0)
      expect(clock.pendingTimers).toBe(0)
    }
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
    const release = await acquireLock(options(clock, fs, { pid: 100 }))
    fs.files.set(PATH, { pid: 101, nonce: 'theirs' })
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
    expect(clock.pendingTimers).toBe(0)
    await waiting
    await flushPromises()
    expect((error as { code?: string }).code).toBe('aborted')
  })
})
