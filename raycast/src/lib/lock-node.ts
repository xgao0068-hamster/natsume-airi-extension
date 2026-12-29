import type { LockFs, Owner } from './lock'

import { lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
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

function marker(owner: Owner) {
  return `${owner.pid}-${owner.nonce}`
}

function parseMarker(name: string): Owner | undefined {
  const match = name.match(/^([1-9]\d*)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/)
  if (match && Number(match[1]) <= 0x7fffffff)
    return { pid: Number(match[1]), nonce: match[2]! }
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
async function removeMarker(path: string, owner: Owner) {
  try {
    await unlink(join(path, marker(owner)))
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
    const owner = parseMarker(entry.name.slice(prefix.length))
    if (owner && !processIsAlive(owner.pid))
      await removeMarker(join(dirname(path), entry.name), owner)
  }
}

export const nodeLockFs: LockFs = {
  async createExclusive(path, owner) {
    await cleanInterruptedStarts(path)
    const pending = `${path}.pending-${marker(owner)}`
    await mkdir(pending, { mode: 0o700 })
    try {
      await writeFile(join(pending, marker(owner)), '', { flag: 'wx', mode: 0o600 })
      // On macOS rename publishes the whole directory in one step and cannot
      // replace a nonempty directory. The initial read is only a hint.
      await rename(pending, path)
      return true
    }
    catch (error) {
      await removeMarker(pending, owner)
      if (hasCode(error, 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'))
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
      return names.length === 1 ? parseMarker(names[0]!) ?? 'unknown' : 'unknown'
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
    if (!owner.legacy)
      return removeMarker(path, owner)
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
