/** Small file operations of the release commands. Nothing here writes over a file that exists. */
import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { lstatOrUndefined } from './fs-util'
import { InstallError } from './install'

/** Relative path of each file and link of a folder, with what identifies its content. */
export type TreeHashes = Record<string, string>

export async function hashTree(root: string): Promise<TreeHashes> {
  const found: TreeHashes = {}
  const pending = ['']
  while (pending.length > 0) {
    const folder = pending.pop()!
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      const name = folder ? `${folder}/${entry.name}` : entry.name
      const path = join(root, name)
      if (entry.isSymbolicLink()) {
        found[name] = `link:${await readlink(path)}`
      }
      else if (entry.isDirectory()) {
        pending.push(name)
      }
      else {
        const executable = ((await lstatOrUndefined(path))!.mode & 0o111) !== 0
        found[name] = `${createHash('sha256').update(await readFile(path)).digest('hex')}${executable ? ':x' : ''}`
      }
    }
  }
  return found
}

/** The names that are missing or different in `actual`. Names that only `actual` has do not count. */
export function missingOrChanged(expected: TreeHashes, actual: TreeHashes): string[] {
  return Object.keys(expected).filter(name => actual[name] !== expected[name]).sort()
}

export async function sameTree(left: string, right: string): Promise<boolean> {
  if (!(await lstatOrUndefined(left))?.isDirectory() || !(await lstatOrUndefined(right))?.isDirectory())
    return false
  const a = await hashTree(left)
  const b = await hashTree(right)
  return missingOrChanged(a, b).length === 0 && missingOrChanged(b, a).length === 0
}

async function assertFree(path: string): Promise<void> {
  if (await lstatOrUndefined(path))
    throw new InstallError(`${path} 已经存在，为了不覆盖它，这里停下。`)
}

/** Copies a folder to a place that does not exist yet. Links stay links. */
export async function copyFolder(from: string, to: string): Promise<void> {
  await assertFree(to)
  await mkdir(dirname(to), { recursive: true })
  await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false })
}

/** Moves a file or folder to a place that does not exist yet, also across volumes. */
export async function moveAside(from: string, to: string): Promise<void> {
  await assertFree(to)
  await mkdir(dirname(to), { recursive: true })
  try {
    await rename(from, to)
  }
  catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV'))
      throw error
    await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false })
    await rm(from, { recursive: true, force: true })
  }
}

export async function assertNotLink(path: string): Promise<void> {
  if ((await lstatOrUndefined(path))?.isSymbolicLink())
    throw new InstallError(`${path} 是软链接，装机命令不会顺着它改东西。`)
}

export async function readJson<T>(path: string): Promise<T | undefined> {
  if (!await lstatOrUndefined(path))
    return undefined
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  }
  catch {
    throw new InstallError(`读不懂 ${path}。为了不覆盖它，这里停下。`)
  }
}

/** Writes with a temporary file and a rename, so a crash leaves the old file or the new one. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, path)
}
