import type { FileHandle } from 'node:fs/promises'
import type { LockFs, Owner } from './lock'

import { fstatSync } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

function hasCode(error: unknown, ...codes: string[]) {
  return typeof error === 'object' && error !== null && 'code' in error && codes.includes(String(error.code))
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    // Permission errors and inconclusive probes do not prove that the owner exited.
    return !hasCode(error, 'ESRCH')
  }
}

type Marker = Owner & { fd?: number }

// Keep handles strongly reachable through GC, even during long pauses. Only
// the original owner object can close a handle. Disk reads create fresh objects.
const held = new Map<Owner, FileHandle>()

function marker(owner: Marker) {
  const id = `${owner.pid}-${owner.nonce}`
  return owner.fd === undefined ? id : `${id}.${owner.fd}`
}

function parseMarker(name: string): Marker | undefined {
  const match = name.match(/^([1-9]\d*)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:\.(0|[1-9]\d*))?$/)
  if (!match || Number(match[1]) > 0x7fffffff)
    return
  const fd = match[3] === undefined ? undefined : Number(match[3])
  if (fd !== undefined && fd > 0x7fffffff)
    return
  return { pid: Number(match[1]), nonce: match[2]!, fd }
}

// Worker termination closes its FileHandles. The host may already have reused
// the descriptor, so compare both identifiers without rounding large inodes.
async function abandoned(path: string, owner: Marker): Promise<boolean> {
  if (owner.pid !== process.pid || owner.fd === undefined)
    return false
  const file = await lstat(join(path, marker(owner)), { bigint: true }).catch(() => undefined)
  if (!file?.isFile() || file.size !== 0n)
    return false
  try {
    const handle = fstatSync(owner.fd, { bigint: true })
    return file.dev !== handle.dev || file.ino !== handle.ino
  }
  catch (error) {
    return hasCode(error, 'EBADF')
  }
}

function legacyOwner(text: string): Owner | 'unknown' {
  try {
    const record = JSON.parse(text)
    if (Number.isInteger(record?.pid) && record.pid > 0 && record.pid <= 0x7fffffff
      && Number.isFinite(record.at) && typeof record.nonce === 'string')
      return { pid: record.pid, nonce: record.nonce, legacy: true }
  }
  catch {
    // An older command may still be writing the file.
  }
  return 'unknown'
}

// Never recursively remove the slot. A delayed unlink names only the observed
// generation, and rmdir cannot remove a nonempty successor.
async function removeMarker(path: string, name: string) {
  try {
    await unlink(join(path, name))
  }
  catch (error) {
    if (!hasCode(error, 'ENOENT'))
      throw error
  }
  try {
    await rmdir(path)
  }
  catch (error) {
    if (!hasCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST'))
      throw error
  }
}

async function cleanInterruptedStarts(path: string) {
  const prefix = `${basename(path)}.pending-`
  for (const entry of await readdir(dirname(path), { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix))
      continue
    const id = entry.name.slice(prefix.length)
    const stage = parseMarker(id)
    if (!stage || stage.fd !== undefined || (stage.pid !== process.pid && processIsAlive(stage.pid)))
      continue
    const pending = join(dirname(path), entry.name)
    const names = await readdir(pending).catch((error) => {
      if (hasCode(error, 'ENOENT', 'EACCES', 'EPERM'))
        return undefined
      throw error
    })
    if (!names || names.length > 1)
      continue
    // If an opener is still running and unlink wins the race with its first
    // rename, it must retry. It can never publish an empty directory.
    const name = names[0] ?? 'opening'
    if (name !== 'opening') {
      const owner = parseMarker(name)
      if (!owner || owner.pid !== stage.pid || owner.nonce !== stage.nonce)
        continue
      if (stage.pid === process.pid && !await abandoned(pending, owner))
        continue
    }
    await removeMarker(pending, name)
  }
}

export const nodeLockFs: LockFs = {
  async createExclusive(path, owner) {
    await cleanInterruptedStarts(path)
    const pending = `${path}.pending-${marker(owner)}`
    await mkdir(pending, { mode: 0o700 })
    let handle: FileHandle | undefined
    let name = 'opening'
    try {
      handle = await open(join(pending, name), 'wx', 0o600)
      const sealed = marker({ ...owner, fd: handle.fd })
      await rename(join(pending, name), join(pending, sealed))
      name = sealed
      // On macOS rename publishes the whole directory in one step and cannot
      // replace a nonempty directory. The initial read is only a hint.
      await rename(pending, path)
      held.set(owner, handle)
      return true
    }
    catch (error) {
      try {
        await removeMarker(pending, name)
      }
      finally {
        await handle?.close()
      }
      if (hasCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'))
        return false
      throw error
    }
  },

  async read(path) {
    try {
      const stat = await lstat(path)
      if (stat.isFile() && stat.size <= 1024)
        return legacyOwner(await readFile(path, 'utf8'))
      if (!stat.isDirectory())
        return 'unknown'
      const names = await readdir(path)
      if (!names.length)
        return undefined
      const owner = names.length === 1 && parseMarker(names[0]!)
      if (!owner)
        return 'unknown'
      owner.abandoned = await abandoned(path, owner)
      return owner
    }
    catch (error) {
      if (hasCode(error, 'ENOENT'))
        return undefined
      if (hasCode(error, 'EISDIR', 'ENOTDIR', 'EACCES', 'EPERM'))
        return 'unknown'
      throw error
    }
  },

  async remove(path, owner) {
    if (!owner.legacy) {
      const handle = held.get(owner)
      try {
        await removeMarker(path, marker(handle ? { ...owner, fd: handle.fd } : owner))
      }
      finally {
        held.delete(owner)
        await handle?.close()
      }
      return
    }
    // Only the old format was a regular file. unlink cannot remove a newly
    // published directory, even if two commands observed the same dead PID.
    try {
      await unlink(path)
    }
    catch (error) {
      if (!hasCode(error, 'ENOENT', 'EISDIR') && !(hasCode(error, 'EPERM') && (await lstat(path)).isDirectory()))
        throw error
    }
  },
}
