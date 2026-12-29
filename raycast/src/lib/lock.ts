import type { Clock } from './clock'

import { randomUUID } from 'node:crypto'

import { sleep } from './clock'
import { AskError } from './errors'

export interface Owner {
  pid: number
  nonce: string
  legacy?: boolean
  /** The owning worker closed its private marker while its host stayed alive. */
  abandoned?: boolean
}

export interface LockFs {
  /** Publish a complete owner only if the slot is empty. */
  createExclusive: (path: string, owner: Owner) => Promise<boolean>
  read: (path: string) => Promise<Owner | 'unknown' | undefined>
  /** A stale removal must be harmless even if the next owner has already arrived. */
  remove: (path: string, owner: Owner) => Promise<void>
}

export interface LockOptions {
  fs: LockFs
  path: string
  clock: Clock
  pid: number
  isAlive: (pid: number) => boolean
  /** How long to wait for the lock. */
  waitMs?: number
  pollMs?: number
  signal?: AbortSignal
  /** Called once when the lock is not free and the command starts to wait. */
  onQueued?: () => void
}

// A failed release is positive evidence that this command ended. Absence
// from a module-local set is not evidence about other workers in the host.
const failedRelease = new Map<string, string>()

function releaseOnce(fs: LockFs, path: string, owner: Owner) {
  let result: Promise<void> | undefined
  return () => result ??= fs.remove(path, owner).catch((error) => {
    failedRelease.set(path, owner.nonce)
    throw error
  })
}

function canReclaim(current: Owner, options: LockOptions) {
  if (current.pid === options.pid)
    return !current.legacy && (current.abandoned || failedRelease.get(options.path) === current.nonce)
  return !options.isAlive(current.pid)
}

/** Takes the turn before connecting and keeps it through the entire answer. */
export async function acquireLock(options: LockOptions): Promise<() => Promise<void>> {
  const { fs, path, clock, signal, pid, waitMs = 90_000, pollMs = 250 } = options
  const owner = { pid, nonce: randomUUID() }
  const deadline = clock.now() + waitMs
  let queued = false

  for (;;) {
    if (signal?.aborted)
      throw new AskError('aborted')
    if (queued && clock.now() >= deadline)
      throw new AskError('busy')

    const current = await fs.read(path)
    if (!current || (current !== 'unknown' && canReclaim(current, options))) {
      if (current)
        await fs.remove(path, current)
      if (await fs.createExclusive(path, owner)) {
        failedRelease.delete(path)
        const release = releaseOnce(fs, path, owner)
        if (!signal?.aborted && (waitMs === 0 || clock.now() < deadline))
          return release
        // A failed cleanup is recorded for retry. Preserve the reason for not sending.
        const reason = signal?.aborted ? 'aborted' : 'busy'
        await release().catch(() => {})
        throw new AskError(reason)
      }
    }

    if (signal?.aborted)
      throw new AskError('aborted')
    const remaining = deadline - clock.now()
    if (remaining <= 0)
      throw new AskError('busy')
    if (!queued) {
      queued = true
      options.onQueued?.()
    }
    await sleep(clock, Math.min(pollMs, remaining), signal)
  }
}
