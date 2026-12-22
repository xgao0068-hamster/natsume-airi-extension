import type { Clock } from './clock'

import { sleep } from './clock'
import { AskError } from './errors'

/**
 * A lock file that lets only one question wait for an answer at a time.
 *
 * Two questions that are on the channel together could get each other's answer. The second
 * command waits here until the first is done. The file has a process id and a time, and nothing
 * else. A lock of a process that is gone, a lock of this process that it does not hold (a command that
 * was closed in the middle), and one that is older than `staleMs` are taken over.
 */

export interface LockFs {
  /** Creates the file when it does not exist. It returns false when the file exists. */
  createExclusive: (path: string, content: string) => Promise<boolean>
  read: (path: string) => Promise<string | undefined>
  remove: (path: string) => Promise<void>
}

export interface LockOptions {
  fs: LockFs
  path: string
  clock: Clock
  pid: number
  isAlive: (pid: number) => boolean
  /** A lock that is older than this is taken over. It is longer than the longest wait for an answer. */
  staleMs?: number
  /** How long to wait for the lock. */
  waitMs?: number
  pollMs?: number
  signal?: AbortSignal
  /** Called once when the lock is not free and the command starts to wait. */
  onQueued?: () => void
  makeNonce?: () => string
}

/** The nonces of the locks that this process holds. A lock of this process that is not here is an orphan. */
const heldHere = new Set<string>()

function parseLock(text: string | undefined): { pid: number, at: number, nonce: string } | undefined {
  if (text === undefined)
    return undefined
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === 'object' && value !== null && 'pid' in value && 'at' in value && 'nonce' in value
      && typeof value.pid === 'number' && typeof value.at === 'number' && typeof value.nonce === 'string') {
      return { pid: value.pid, at: value.at, nonce: value.nonce }
    }
  }
  catch {
    // A file that is not ours counts as stale.
  }
  return undefined
}

/** Takes the lock. It returns the function that gives it back. */
export async function acquireLock(options: LockOptions): Promise<() => Promise<void>> {
  const { fs, path, clock } = options
  const staleMs = options.staleMs ?? 120_000
  const waitMs = options.waitMs ?? 90_000
  const pollMs = options.pollMs ?? 250
  const nonce = (options.makeNonce ?? (() => Math.random().toString(36).slice(2)))()
  const startedAt = clock.now()
  let queued = false

  for (;;) {
    if (options.signal?.aborted)
      throw new AskError('aborted')
    const content = JSON.stringify({ pid: options.pid, at: clock.now(), nonce })
    if (await fs.createExclusive(path, content)) {
      heldHere.add(nonce)
      return async () => {
        heldHere.delete(nonce)
        // Remove the file only when it is still ours.
        const current = parseLock(await fs.read(path))
        if (current?.nonce === nonce)
          await fs.remove(path)
      }
    }
    const text = await fs.read(path)
    if (text === undefined) {
      // The file went away, or it cannot be read. Try to create it again after a short wait.
      if (clock.now() - startedAt >= waitMs)
        throw new AskError('busy')
      await sleep(clock, pollMs)
      continue
    }
    const existing = parseLock(text)
    const stale = existing === undefined
      || clock.now() - existing.at > staleMs
      || (existing.pid !== options.pid && !options.isAlive(existing.pid))
      // The same process id and a lock that this process does not hold: a command that was closed in the middle.
      || (existing.pid === options.pid && !heldHere.has(existing.nonce))
    if (stale) {
      await fs.remove(path)
      continue
    }
    if (clock.now() - startedAt >= waitMs)
      throw new AskError('busy')
    if (!queued) {
      queued = true
      options.onQueued?.()
    }
    await sleep(clock, pollMs)
  }
}
