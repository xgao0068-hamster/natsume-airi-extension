/**
 * `settings.json`, read and written with the same shape as `core/settings.lua`: only what differs from the
 * default is in the file, the description comes first, the keys keep the order of the declarations, and a key
 * that nobody here knows stays as it is.
 *
 * While the extension has the settings, it is the only writer (`core/settings.lua` sends its changes here).
 * Every write reads the file anew and changes only the keys it was asked for. The caller runs one change at a
 * time (`main/settings.ts`), so two changes cannot cross.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'
import { isDeepStrictEqual } from 'node:util'

import { checkSetting } from './check'
import { settingItem } from './schema'

export interface SettingsPath {
  /** Where the settings are written. */
  path: string
  /** Where they are read while `path` does not exist: the file under its old name. */
  read?: string
}

/** In memory only, scoped to one active settings path. */
export interface SettingsSource {
  name?: 'current' | 'legacy'
}

export type Values = Readonly<Record<string, unknown>>

export type Changed = { ok: true, values: Values } | { ok: false, why: string }

const DESCRIPTION = '夏目设置。只写和默认不一样的项，删掉一行就回到默认。设置面板（启动器「夏目设置」）改了会写这里，手改存盘也生效。'

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw error
  }
}

/** The whole file as it is. `undefined`: it cannot be read, so it must not be written either. */
export async function readSettings(file: SettingsPath, source: SettingsSource = {}): Promise<Record<string, unknown> | undefined> {
  try {
    // Once seen, the primary name cannot fall back to a stale legacy copy,
    // even if the primary was empty or its latest contents were invalid.
    let text = await readText(file.path)
    if (text !== undefined)
      source.name = 'current'
    else if (source.name !== 'current' && file.read) {
      text = await readText(file.read)
      if (text !== undefined)
        source.name = 'legacy'
    }
    if (text === undefined)
      return source.name ? undefined : {}
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  }
  catch {
    return undefined
  }
}

export function formatSettings(all: Readonly<Record<string, unknown>>): string {
  const known: string[] = []
  const unknown: string[] = []
  for (const key of Object.keys(all)) {
    if (key !== 'description')
      (settingItem(key) ? known : unknown).push(key)
  }
  known.sort((a, b) => settingItem(a)!.rank - settingItem(b)!.rank || settingItem(a)!.order - settingItem(b)!.order)
  unknown.sort()
  const lines = [`  "description": ${JSON.stringify(all.description ?? DESCRIPTION)}`]
  for (const key of [...known, ...unknown])
    lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(all[key])}`)
  return `{\n${lines.join(',\n')}\n}\n`
}

async function writeAtomic(path: string, text: string, unchanged?: () => Promise<boolean>): Promise<void> {
  // A guarded edit must never recreate a missing preferences directory.
  if (!unchanged)
    await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  try {
    await writeFile(temporary, text)
    if (unchanged && !await unchanged())
      throw new Error('Settings changed before replacement')
    await rename(temporary, path)
  }
  finally {
    await rm(temporary, { force: true })
  }
}

/** The value of each known key: what the file says when it is good, and the default otherwise. */
export function effective(all: Readonly<Record<string, unknown>>, key: string): unknown {
  const item = settingItem(key)
  if (!item)
    return all[key]
  if (!Object.hasOwn(all, key))
    return item.default
  const checked = checkSetting(item, all[key])
  return checked.ok ? checked.value : item.default
}

/**
 * Changes some keys, and takes some out. A value that is the default leaves the file. Nothing is written when
 * one value does not fit, or when the file cannot be read.
 *
 * `foreign`: a key that is not in the schema is written as it is. Hammerspoon sends such a key for a plugin of
 * its own, and it has checked the value.
 */
export async function changeSettings(file: SettingsPath, set: Values | ((current: Values) => Values | undefined), remove: readonly string[] = [], foreign = false, source?: SettingsSource): Promise<Changed> {
  const all = await readSettings(file, source)
  if (!all)
    return { ok: false, why: '读不了最新的 settings.json，请检查文件后再保存。' }
  const before = formatSettings(all)
  // Derive partial edits from the same snapshot that will be written.
  const changes = typeof set === 'function' ? set(all) : set
  if (!changes)
    return { ok: false, why: '这项设置已更新，请核对后再修改。' }
  for (const [key, value] of Object.entries(changes)) {
    const item = settingItem(key)
    if (!item) {
      if (!foreign || key === 'description')
        return { ok: false, why: '没有这一项' }
      all[key] = value
      continue
    }
    const checked = checkSetting(item, value)
    if (!checked.ok)
      return checked
    if (isDeepStrictEqual(checked.value, item.default))
      delete all[key]
    else
      all[key] = checked.value
  }
  for (const key of remove) {
    if (key !== 'description')
      delete all[key]
  }
  if (formatSettings(all) !== before) {
    try {
      // The directory or file can change while the temporary file is written.
      const name = source?.name
      await writeAtomic(file.path, formatSettings(all), source && (async () => {
        const latest = await readSettings(file, source)
        return latest !== undefined && name === source.name && formatSettings(latest) === before
      }))
      if (source)
        source.name = 'current'
    }
    catch {
      return { ok: false, why: '保存设置失败' }
    }
  }
  return { ok: true, values: all }
}
