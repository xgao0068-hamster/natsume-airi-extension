/**
 * Puts the native programs of the version that starts into the fixed folder (`shared/native.ts`). One that did
 * not change is left as it is. It runs at every start, so after a power cut or a rollback the programs are those
 * of the version that the manifest names.
 */
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, readlink, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { nativeFolder } from '../shared/native'

const isNative = (name: string): boolean => name.startsWith('natsume-') || name === 'speech-libs' || name === 'whisper.framework'

/** What tells two files, links, or folders apart. Empty for one that is not there. */
async function fingerprint(path: string): Promise<string> {
  const stats = await lstat(path).catch(() => undefined)
  if (!stats)
    return ''
  if (stats.isSymbolicLink())
    return `link:${await readlink(path)}`
  if (!stats.isDirectory())
    return `${createHash('sha256').update(await readFile(path)).digest('hex')}:${stats.mode & 0o111}`
  const names = (await readdir(path)).sort()
  return JSON.stringify(await Promise.all(names.map(async name => [name, await fingerprint(join(path, name))])))
}

export async function placeNative(scriptFolder: string): Promise<void> {
  const target = nativeFolder(scriptFolder)
  if (target === scriptFolder)
    return
  await mkdir(target, { recursive: true })
  for (const name of (await readdir(scriptFolder)).filter(isNative)) {
    const source = join(scriptFolder, name)
    const placed = join(target, name)
    if (await fingerprint(source) === await fingerprint(placed))
      continue
    const temporary = join(target, `.${name}.new`)
    await rm(temporary, { recursive: true, force: true })
    await cp(source, temporary, { recursive: true, verbatimSymlinks: true })
    // A rename takes the place of a file at once, but not of a folder that has something in it.
    if ((await lstat(source)).isDirectory())
      await rm(placed, { recursive: true, force: true })
    await rename(temporary, placed)
  }
}
