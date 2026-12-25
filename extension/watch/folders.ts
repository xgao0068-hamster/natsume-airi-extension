/**
 * The folders that the watcher of downloads and screenshots follows: their listing, the facts of a file, and
 * the notifications of the file system. No name leaves the watch process, and none is logged.
 *
 * macOS may ask before an application reads `~/Downloads` or `~/Desktop`. So each folder is listed once
 * without blocking before anything else is done with it: the question, if there is one, does not stop the
 * process. A folder that may not be read gives the watcher back to Hammerspoon.
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync, watch } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'

export interface FileFacts {
  /** A regular file, and not a folder or something else. */
  file: boolean
  size: number
  /** The same file keeps it. A file that was deleted and made anew has another one. */
  id: string
  mtime: number
  born: number
}

export interface FileReader {
  stat: (path: string) => FileFacts | undefined
  /** A number of the content: the first and the last 64 KB. `undefined` when it cannot be read. */
  digest: (path: string) => string | undefined
}

export interface FolderListing {
  dir: string
  names: string[]
}

export interface Folders {
  /** The folder of the downloads. */
  downloads: string
  /** The folders whose new files may be screenshots. */
  shots: string[]
  /** What is in each of these folders already. */
  listings: FolderListing[]
}

const PROBE = 65_536

export const fileReader: FileReader = {
  stat(path) {
    try {
      const value = statSync(path)
      return { file: value.isFile(), size: value.size, id: `${value.dev}:${value.ino}`, mtime: value.mtimeMs / 1000, born: value.birthtimeMs / 1000 }
    }
    catch {
      return undefined
    }
  },
  digest(path) {
    try {
      const handle = openSync(path, 'r')
      try {
        const { size } = fstatSync(handle)
        const hash = createHash('sha256')
        const head = Buffer.alloc(Math.min(PROBE, size))
        hash.update(head.subarray(0, readSync(handle, head, 0, head.length, 0)))
        hash.update('\0')
        if (size > PROBE) {
          const tail = Buffer.alloc(Math.min(PROBE, size - PROBE))
          hash.update(tail.subarray(0, readSync(handle, tail, 0, tail.length, size - tail.length)))
        }
        return hash.digest('hex')
      }
      finally {
        closeSync(handle)
      }
    }
    catch {
      return undefined
    }
  },
}

/** The folder of the screenshots by the setting of the system, when it is another one that is there. */
export function screenshotDir(setting: string | undefined, home: string, desktop: string): string | undefined {
  const dir = (setting ?? '').trim().replace(/^~/, home).replace(/\/$/, '')
  return dir === '' || dir === desktop ? undefined : dir
}

/**
 * Lists the folders, then follows them. `ready` is called once, with what is there already. Screenshots are
 * looked for on the desktop and in the folder that `extra` names, when it is one. `gaveUp`: one of them may
 * not be read or followed.
 */
export function watchFolders(
  downloads: string,
  desktop: string,
  extra: () => Promise<string | undefined>,
  ready: (folders: Folders) => void,
  changed: (dir: string, name: string) => void,
  gaveUp: () => void,
): () => void {
  let stopped = false
  const watchers: Array<ReturnType<typeof watch>> = []
  const stop = (): void => {
    stopped = true
    for (const watcher of watchers.splice(0))
      watcher.close()
  }
  const fail = (): void => {
    if (stopped)
      return
    stop()
    gaveUp()
  }
  void (async () => {
    await readdir(downloads)
    await readdir(desktop)
    const shots = [desktop]
    const other = await extra()
    if (other !== undefined && (await stat(other).then(value => value.isDirectory(), () => false))) {
      await readdir(other)
      shots.push(other)
    }
    if (stopped)
      return
    const dirs = [...new Set([downloads, ...shots])]
    // The watch comes before the listing, so that no file falls between the two.
    for (const dir of dirs) {
      const watcher = watch(dir, (_event, name) => {
        if (!stopped && name !== null)
          changed(dir, name.toString())
      })
      watcher.on('error', fail)
      watchers.push(watcher)
    }
    ready({ downloads, shots, listings: dirs.map(dir => ({ dir, names: readdirSync(dir) })) })
  })().catch(fail)
  return stop
}
