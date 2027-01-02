/**
 * The installed folder and the change from one version to another.
 *
 * `natsume/<version>/` has one whole version each. The manifest beside them names the one that runs, so a
 * version is changed by one write of that file, and a power cut or a full disk leaves a whole version.
 * `previous.json` is the manifest of the version before. The official app watches the manifest (`autoReload`)
 * and loads what it names, so AIRI stays open.
 */
import { cp, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { MANIFEST_FILE_NAME } from '../../extension/shared/identity'
import { isMissing } from './fs-util'

/** The error messages of this module are shown to the user as they are, so they are in Chinese. */
export class InstallError extends Error {}

export const PREVIOUS_FILE = 'previous.json'
/** The file in a built folder that says which commit it is. */
export const STAMP_FILE = 'release.json'
/** Each manifest is filled with spaces to this length, so that writing one over another never needs room. */
export const MANIFEST_BYTES = 4096
/** The version of an install from before there were versions: its files are in the installed folder itself. */
export const FLAT = '.'
const LOOK_MS = 500
/** How long she is waited for while she talks or listens. */
const BUSY_LOOKS = 240
/** How long a version may take to have its parts up: 72 s, also enough after a start of AIRI. A reload takes about 1 s. */
const UP_LOOKS = 144

export interface Disk {
  /** `undefined` for a file that is not there. */
  read: (path: string) => Promise<string | undefined>
  /** Writes over a file of the same length, with one write, and waits for the disk. The file stays the same one. */
  overwrite: (path: string, text: string) => Promise<void>
  /** Writes a temporary file and renames it over the old one, both on the disk when it returns. */
  replace: (path: string, text: string) => Promise<void>
  /** Copies a folder to a place that does not exist, and waits until all of it is on the disk. */
  copy: (from: string, to: string) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
  remove: (path: string) => Promise<void>
  list: (directory: string) => Promise<string[]>
}

async function sync(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  }
  finally {
    await handle.close()
  }
}

async function syncTree(root: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory())
      await syncTree(join(root, entry.name))
    else if (entry.isFile())
      await sync(join(root, entry.name))
  }
  await sync(root)
}

export const realDisk: Disk = {
  read: async (path) => {
    try {
      return await readFile(path, 'utf8')
    }
    catch (error) {
      if (isMissing(error))
        return undefined
      throw error
    }
  },
  overwrite: async (path, text) => {
    const bytes = Buffer.from(text)
    const handle = await open(path, 'r+')
    try {
      if ((await handle.stat()).size !== bytes.length || (await handle.write(bytes, 0, bytes.length, 0)).bytesWritten !== bytes.length)
        throw new InstallError(`没能改写 ${path}。`)
      await handle.sync()
    }
    finally {
      await handle.close()
    }
  },
  replace: async (path, text) => {
    const temporary = `${path}.tmp`
    const handle = await open(temporary, 'w', 0o600)
    try {
      await handle.writeFile(text)
      await handle.sync()
    }
    finally {
      await handle.close()
    }
    await rename(temporary, path)
    await sync(dirname(path))
  },
  copy: async (from, to) => {
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true })
    await syncTree(to)
  },
  rename: async (from, to) => {
    await rename(from, to)
    await sync(dirname(to))
  },
  remove: path => rm(path, { recursive: true, force: true }),
  list: directory => readdir(directory).catch(() => []),
}

export function fillManifest(text: string): string {
  const short = text.trimEnd()
  const spaces = MANIFEST_BYTES - Buffer.byteLength(short) - 1
  if (spaces < 0)
    throw new InstallError(`清单超过 ${MANIFEST_BYTES} 字节。`)
  return `${short}${' '.repeat(spaces)}\n`
}

/** The folder of the version that a manifest names. */
export function versionOf(manifest: string): string {
  const { entrypoints } = JSON.parse(manifest) as { entrypoints: { electron?: string, default?: string } }
  return /^\.\/([^/]+)\/[^/]+$/.exec(entrypoints.electron ?? entrypoints.default ?? '')?.[1] ?? FLAT
}

/** The manifest of the installed folder that names the version in `folder`, made from the one that came with it. */
export async function manifestFor(disk: Disk, folder: string, version: string): Promise<string> {
  const own = JSON.parse((await disk.read(join(folder, MANIFEST_FILE_NAME)))!) as { entrypoints: object }
  return fillManifest(JSON.stringify({ ...own, entrypoints: { electron: `./${version}/main.mjs` } }, null, 2))
}

/** The versions that the manifest and `previous.json` name. */
export async function versions(disk: Disk, installPath: string): Promise<{ current?: string, previous?: string }> {
  const named = async (file: string): Promise<string | undefined> => {
    const text = await disk.read(join(installPath, file))
    return text === undefined ? undefined : versionOf(text)
  }
  return { current: await named(MANIFEST_FILE_NAME), previous: await named(PREVIOUS_FILE) }
}

/** A folder name for a new version that is neither the one that runs nor the one before. */
export async function freeName(disk: Disk, installPath: string, base: string): Promise<string> {
  const { current, previous } = await versions(disk, installPath)
  let name = base
  for (let n = 2; name === current || name === previous; n++)
    name = `${base}-${n}`
  return name
}

/** Copies a version into its folder. It has its name only when it is whole. */
export async function placeVersion(disk: Disk, installPath: string, name: string, source: string, finish: (folder: string) => Promise<void> = async () => {}): Promise<string> {
  const folder = join(installPath, name)
  const temporary = `${folder}.tmp`
  // What an earlier run left here is named by no manifest.
  await disk.remove(temporary)
  await disk.remove(folder)
  try {
    await disk.copy(source, temporary)
    await finish(temporary)
    await disk.rename(temporary, folder)
  }
  catch (error) {
    await disk.remove(temporary)
    throw error
  }
  return folder
}

/** Only the version that runs and the one before stay. An install from before keeps all: its files are not in one folder. */
export async function prune(disk: Disk, installPath: string): Promise<void> {
  const { current, previous } = await versions(disk, installPath)
  if (current === FLAT || previous === FLAT)
    return
  const keep = [MANIFEST_FILE_NAME, PREVIOUS_FILE, 'native', current, previous]
  for (const name of await disk.list(installPath)) {
    if (!keep.includes(name))
      await disk.remove(join(installPath, name))
  }
}

/** The commit of a built or installed version folder. */
export async function stampOf(disk: Disk, folder: string): Promise<string | undefined> {
  try {
    return (JSON.parse((await disk.read(join(folder, STAMP_FILE)))!) as { commit?: string }).commit
  }
  catch {
    return undefined
  }
}

/**
 * Keeps the manifest that ran until now as the one to go back to, and removes older versions. The same commit
 * again keeps the one that was there before.
 */
export async function keepPrevious(disk: Disk, installPath: string, before: string, folder: string): Promise<void> {
  const stamp = await stampOf(disk, folder)
  if (stamp === undefined || stamp !== await stampOf(disk, join(installPath, versionOf(before))))
    await disk.replace(join(installPath, PREVIOUS_FILE), fillManifest(before))
  await prune(disk, installPath)
}

/** What the version that runs says of itself. A version from before there were versions has no `folder`. */
export interface Status {
  folder?: string
  parts: string[]
  speaking: boolean
  dictating: boolean
}

export interface Control {
  /** `undefined` when nothing answers. */
  status: () => Promise<Status | undefined>
  /** Tells the version that runs that the next one follows. `false` when it does not take it. */
  swapping: () => Promise<boolean>
  /** Quits AIRI and opens it again. */
  restartAiri: () => Promise<void>
  sleep: (ms: number) => Promise<void>
}

/** Waits until the named version answers with all of `parts` up. */
export async function waitUp(control: Control, installPath: string, version: string, parts: string[]): Promise<boolean> {
  for (let look = 0; look < UP_LOOKS; look++) {
    const status = await control.status()
    if (status && (status.folder ?? installPath) === join(installPath, version) && parts.every(part => status.parts.includes(part)))
      return true
    await control.sleep(LOOK_MS)
  }
  return false
}

/**
 * Changes the version that runs, with AIRI open. She is not changed in the middle of a sentence. When the new one
 * does not come up, the manifest goes back. The official app watches only an extension that it could load, so
 * after one that it could not load, AIRI is opened again, once.
 *
 * `installPath` is a real path, as the extension says its own.
 */
export async function swapRunning(disk: Disk, control: Control, installPath: string, next: string): Promise<void> {
  const manifest = join(installPath, MANIFEST_FILE_NAME)
  let status = await control.status()
  for (let look = 0; status?.speaking || status?.dictating; look++) {
    if (look >= BUSY_LOOKS)
      throw new InstallError('她一直在说话或听写，这次没有换。')
    await control.sleep(LOOK_MS)
    status = await control.status()
  }
  const parts = status?.parts ?? []
  const before = (await disk.read(manifest))!
  const [old, version] = [versionOf(before), versionOf(next)]
  // A version from before does not adopt a window that is left hidden, so it is shown on the way to it.
  if (version !== FLAT && !await control.swapping())
    throw new InstallError('扩展没有收下换版消息，这次没有换。')
  await disk.overwrite(manifest, next)
  if (await waitUp(control, installPath, version, parts))
    return
  if (old !== FLAT)
    await control.swapping()
  await disk.overwrite(manifest, before)
  if (await waitUp(control, installPath, old, parts))
    throw new InstallError('新版没起来。清单已经改回上一版，她回来了。')
  await control.restartAiri()
  if (await waitUp(control, installPath, old, parts))
    throw new InstallError('新版没起来。清单改回后官方没有再装，已经重开了一次 AIRI，上一版回来了。')
  throw new InstallError('新版没起来。清单已经改回上一版并重开了 AIRI，她还是没回话，请看 AIRI 的日志。')
}

/**
 * With AIRI open: changes to a version that is already in its folder. A version that `check` refuses, or that
 * does not come up, is removed again.
 */
export async function changeRunning(disk: Disk, control: Control, installPath: string, version: string, check: (entryFile: string) => Promise<void>): Promise<void> {
  const folder = join(installPath, version)
  const before = (await disk.read(join(installPath, MANIFEST_FILE_NAME)))!
  try {
    await check(join(folder, 'main.mjs'))
    await swapRunning(disk, control, installPath, await manifestFor(disk, folder, version))
  }
  catch (error) {
    // Not when the manifest could not be put back.
    if ((await versions(disk, installPath)).current !== version)
      await disk.remove(folder)
    throw error
  }
  await keepPrevious(disk, installPath, before, folder)
}

/**
 * Names the version before in the manifest again. Nothing is copied: it is still there. `control` is given when
 * AIRI is open.
 */
export async function changeBack(disk: Disk, control: Control | undefined, installPath: string): Promise<void> {
  const manifest = join(installPath, MANIFEST_FILE_NAME)
  const text = (await disk.read(join(installPath, PREVIOUS_FILE)))!
  const before = (await disk.read(manifest))!
  if (control)
    await swapRunning(disk, control, installPath, text)
  else
    await disk.replace(manifest, text)
  await disk.replace(join(installPath, PREVIOUS_FILE), fillManifest(before))
}
