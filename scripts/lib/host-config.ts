import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm, stat } from 'node:fs/promises'

import { array, looseObject, record, safeParse, string } from 'valibot'

import { isMissing } from './fs-util'

/**
 * The persisted state of the AIRI extension host: `extensions-v1.json` in the
 * user data directory. The host reads three keys. This module changes only the
 * entries of one extension id and keeps everything else as it was, including
 * keys that a newer AIRI adds.
 */
export interface HostConfig {
  enabled: string[]
  autoReload: string[]
  known: Record<string, { path: string, [key: string]: unknown }>
  [key: string]: unknown
}

const hostConfigSchema = looseObject({
  enabled: array(string()),
  autoReload: array(string()),
  known: record(string(), looseObject({ path: string() })),
})

export class HostConfigError extends Error {}

export function emptyHostConfig(): HostConfig {
  return { enabled: [], autoReload: [], known: {} }
}

/**
 * Reads the config. A missing file gives `exists: false` and an empty config.
 * A file that is not valid is an error: the host would reset such a file at its
 * next start, and this tool must not hide the problem by writing over it.
 */
export async function readHostConfig(path: string): Promise<{ exists: boolean, config: HostConfig }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  }
  catch (error) {
    if (isMissing(error))
      return { exists: false, config: emptyHostConfig() }
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    throw new HostConfigError('not-json')
  }
  const result = safeParse(hostConfigSchema, value)
  if (!result.success)
    throw new HostConfigError('wrong-shape')
  return { exists: true, config: result.output as HostConfig }
}

/**
 * Marks one extension as known, enabled, and reloaded when its manifest changes, so that a new version needs no
 * restart. Entries of other extensions stay as they are.
 */
export function withExtensionEnabled(config: HostConfig, id: string, manifestPath: string): HostConfig {
  return {
    ...config,
    enabled: config.enabled.includes(id) ? [...config.enabled] : [...config.enabled, id],
    autoReload: config.autoReload.includes(id) ? [...config.autoReload] : [...config.autoReload, id],
    known: { ...config.known, [id]: { ...config.known[id], path: manifestPath } },
  }
}

/** Removes every entry of one extension. `changed` is false when there was nothing to remove. */
export function withoutExtension(config: HostConfig, id: string): { config: HostConfig, changed: boolean } {
  const known = Object.fromEntries(Object.entries(config.known).filter(([key]) => key !== id))
  const next: HostConfig = {
    ...config,
    enabled: config.enabled.filter(entry => entry !== id),
    autoReload: config.autoReload.filter(entry => entry !== id),
    known,
  }
  const changed = next.enabled.length !== config.enabled.length
    || next.autoReload.length !== config.autoReload.length
    || Object.keys(known).length !== Object.keys(config.known).length
  return { config: next, changed }
}

/**
 * Writes the config with a temporary file in the same directory and a rename,
 * so a crash leaves either the old file or the new one. The file keeps the
 * mode of the old file. A new file is private to the user.
 */
export async function writeHostConfig(path: string, config: HostConfig): Promise<void> {
  let mode = 0o600
  try {
    mode = (await stat(path)).mode & 0o777
  }
  catch (error) {
    if (!isMissing(error))
      throw error
  }
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', mode)
    try {
      await handle.writeFile(JSON.stringify(config))
      await handle.chmod(mode)
      await handle.sync()
    }
    finally {
      await handle.close()
    }
    await rename(temporary, path)
  }
  catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}
