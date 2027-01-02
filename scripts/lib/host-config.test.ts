import { readdir, readFile, stat, chmod } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  HostConfigError,
  readHostConfig,
  withExtensionEnabled,
  withoutExtension,
  writeHostConfig,
} from './host-config'
import { tempDir, writeText } from './test-support'

const sample = {
  enabled: ['other'],
  autoReload: ['other'],
  known: { other: { path: '/example/other/extension.airi.json', note: 'kept' } },
  futureKey: { nested: true },
}

describe('the host config', () => {
  it('reads a missing file as an empty config', async () => {
    const result = await readHostConfig(join(await tempDir(), 'extensions-v1.json'))
    expect(result).toEqual({ exists: false, config: { enabled: [], autoReload: [], known: {} } })
  })

  it('keeps keys it does not know', async () => {
    const path = join(await tempDir(), 'extensions-v1.json')
    await writeText(path, JSON.stringify(sample))
    const { config } = await readHostConfig(path)
    expect(config).toEqual(sample)
  })

  it('refuses a file that is not JSON or has the wrong shape', async () => {
    const dir = await tempDir()
    const notJson = join(dir, 'a.json')
    await writeText(notJson, '{')
    await expect(readHostConfig(notJson)).rejects.toBeInstanceOf(HostConfigError)
    for (const value of [[], { enabled: 'x', autoReload: [], known: {} }, { enabled: [], autoReload: [] }, { enabled: [], autoReload: [], known: { a: {} } }]) {
      const path = join(dir, 'b.json')
      await writeText(path, JSON.stringify(value))
      await expect(readHostConfig(path), JSON.stringify(value)).rejects.toBeInstanceOf(HostConfigError)
    }
  })

  it('enables one extension and keeps the others', () => {
    const next = withExtensionEnabled(sample, 'natsume', '/example/natsume/extension.airi.json')
    expect(next.enabled).toEqual(['other', 'natsume'])
    expect(next.autoReload).toEqual(['other', 'natsume'])
    expect(next.known.other).toEqual(sample.known.other)
    expect(next.known.natsume).toEqual({ path: '/example/natsume/extension.airi.json' })
    expect(next.futureKey).toEqual({ nested: true })
    const again = withExtensionEnabled(next, 'natsume', '/example/natsume/extension.airi.json')
    expect([again.enabled, again.autoReload]).toEqual([['other', 'natsume'], ['other', 'natsume']])
    // The input is not changed.
    expect(sample.enabled).toEqual(['other'])
  })

  it('removes the entries of one extension only', () => {
    const both = withExtensionEnabled({ ...sample, autoReload: ['other', 'natsume'] }, 'natsume', '/example/natsume/extension.airi.json')
    const { config, changed } = withoutExtension(both, 'natsume')
    expect(changed).toBe(true)
    expect(config).toEqual(sample)
    expect(withoutExtension(config, 'natsume').changed).toBe(false)
  })

  it('writes with a temporary file and leaves none behind, and keeps the mode of the old file', async () => {
    const dir = await tempDir()
    const path = join(dir, 'extensions-v1.json')
    await writeHostConfig(path, sample as never)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    await chmod(path, 0o640)
    await writeHostConfig(path, { enabled: [], autoReload: [], known: {} })
    expect((await stat(path)).mode & 0o777).toBe(0o640)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ enabled: [], autoReload: [], known: {} })
    expect(await readdir(dir)).toEqual(['extensions-v1.json'])
  })
})
