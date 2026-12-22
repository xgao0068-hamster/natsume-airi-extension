import type { LockFs } from './lock'

import { open, readFile, rm } from 'node:fs/promises'

/** The lock file system on the disk. The file is only for the user. */
export const nodeLockFs: LockFs = {
  async createExclusive(path, content) {
    try {
      const handle = await open(path, 'wx', 0o600)
      try {
        await handle.writeFile(content)
      }
      finally {
        await handle.close()
      }
      return true
    }
    catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')
        return false
      throw error
    }
  },
  async read(path) {
    try {
      return await readFile(path, 'utf8')
    }
    catch {
      return undefined
    }
  },
  async remove(path) {
    await rm(path, { force: true })
  },
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    // EPERM means that the process exists and is not ours.
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}
