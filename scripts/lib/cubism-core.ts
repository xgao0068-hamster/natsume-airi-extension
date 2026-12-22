import { createHash } from 'node:crypto'
import { open, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'

import { readAsar, readAsarFile } from './asar'
import { isMissing, lstatOrUndefined } from './fs-util'

/**
 * Finds the Live2D Cubism Core in an installed AIRI app.
 *
 * The Core has its own license. This repository does not hold a copy, and it
 * does not download one. The install script takes the copy that the official
 * app already has and puts it into the extension folder on the same machine.
 */

const coreName = /^live2dcubismcore(?:\.min)?\.js$/i
const maxCoreBytes = 8 * 1024 * 1024
const minCoreBytes = 10_000
const maxDepth = 8
const maxEntries = 50_000
/** Every version of the Core has this name in its code. A file without it is not the Core. */
const marker = Buffer.from('Live2DCubismCore')

export type CubismCoreResult
  = | { found: true, bytes: Buffer, sha256: string, origin: string }
    | { found: false, reason: string, searched: string[] }

interface Candidate {
  describe: string
  read: () => Promise<Buffer>
}

async function readPlainFile(path: string): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    if (size > maxCoreBytes)
      throw new Error('The file is larger than the limit.')
    const buffer = Buffer.alloc(size)
    await handle.read(buffer, 0, size, 0)
    return buffer
  }
  finally {
    await handle.close()
  }
}

/** Walks a directory without following links. It returns the plain files and the asar archives it meets. */
async function walk(root: string): Promise<{ plain: string[], archives: string[], truncated: boolean }> {
  const plain: string[] = []
  const archives: string[] = []
  let seen = 0
  let truncated = false
  const pending: Array<{ dir: string, depth: number }> = [{ dir: root, depth: 0 }]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current)
      break
    for (const entry of await readdir(current.dir, { withFileTypes: true })) {
      seen += 1
      if (seen > maxEntries) {
        truncated = true
        return { plain, archives, truncated }
      }
      const path = join(current.dir, entry.name)
      if (entry.isSymbolicLink())
        continue
      if (entry.isDirectory()) {
        if (current.depth < maxDepth)
          pending.push({ dir: path, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile())
        continue
      if (coreName.test(entry.name))
        plain.push(path)
      else if (entry.name.endsWith('.asar'))
        archives.push(path)
    }
  }
  return { plain, archives, truncated }
}

/**
 * Looks for the Core under `<app>/Contents/Resources`: as a plain file, as a
 * file inside an `.asar` archive, and as a file that the packer left unpacked.
 */
export async function locateCubismCore(appBundle: string): Promise<CubismCoreResult> {
  const resources = join(appBundle, 'Contents', 'Resources')
  const searched: string[] = []
  const stats = await lstatOrUndefined(resources)
  if (!stats?.isDirectory())
    return { found: false, reason: 'app-not-found', searched: [] }

  let found: Awaited<ReturnType<typeof walk>>
  try {
    found = await walk(resources)
  }
  catch (error) {
    if (isMissing(error))
      return { found: false, reason: 'app-not-found', searched: [] }
    throw error
  }

  const candidates: Candidate[] = found.plain.map(path => ({
    describe: relative(appBundle, path),
    read: () => readPlainFile(path),
  }))
  for (const archivePath of found.archives) {
    searched.push(relative(appBundle, archivePath))
    try {
      const archive = await readAsar(archivePath)
      for (const file of archive.files) {
        if (coreName.test(file.path.slice(file.path.lastIndexOf('/') + 1))) {
          candidates.push({
            describe: `${relative(appBundle, archivePath)}!/${file.path}`,
            read: () => readAsarFile(archive, file, maxCoreBytes),
          })
        }
      }
    }
    catch {
      // An archive that cannot be read is listed in `searched` and skipped.
    }
  }

  for (const candidate of candidates) {
    searched.push(candidate.describe)
    let bytes: Buffer
    try {
      bytes = await candidate.read()
    }
    catch {
      continue
    }
    if (bytes.byteLength < minCoreBytes || !bytes.includes(marker))
      continue
    return {
      found: true,
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      origin: candidate.describe,
    }
  }

  return {
    found: false,
    reason: candidates.length === 0 ? 'no-file' : 'no-valid-file',
    searched,
  }
}
