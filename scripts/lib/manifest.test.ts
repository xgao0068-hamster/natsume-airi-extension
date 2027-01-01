import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import semver from 'semver'
import { describe, expect, it } from 'vitest'

import { EXTENSION_ID } from '../../extension/shared/identity'
import { parseManifest, parseManifestText } from './manifest'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const manifestText = readFileSync(join(repoRoot, 'extension', 'extension.airi.json'), 'utf8')
const baseManifest = JSON.parse(manifestText) as Record<string, unknown>

function changed(changes: Record<string, unknown>): unknown {
  return { ...baseManifest, ...changes }
}

function failedPaths(value: unknown): string[] {
  const result = parseManifest(value)
  return result.success ? [] : result.diagnostics.map(item => item.path)
}

describe('the extension manifest of this repository', () => {
  it('passes the version 2 rules of the official host', () => {
    expect(parseManifestText(manifestText)).toMatchObject({ success: true })
  })

  it('has the id of the shared identity and the version of package.json', () => {
    const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }
    expect(baseManifest.id).toBe(EXTENSION_ID)
    expect(baseManifest.version).toBe(packageJson.version)
  })

  it('declares the electron runtime and an electron entrypoint', () => {
    const parsed = parseManifestText(manifestText)
    expect(parsed.success && parsed.manifest.engines.runtimes).toEqual(['electron'])
    expect(parsed.success && parsed.manifest.entrypoints.electron).toBe('./main.mjs')
  })

  it('pins AIRI to the two tested versions, not to a wildcard', () => {
    const parsed = parseManifestText(manifestText)
    expect(parsed.success).toBe(true)
    if (!parsed.success)
      return
    const range = parsed.manifest.engines.airi
    expect(range).not.toBe('*')
    expect(semver.satisfies('0.16.2', range)).toBe(true)
    expect(semver.satisfies('0.17.3', range)).toBe(true)
    for (const other of ['0.16.1', '0.16.3', '0.17.0', '0.17.2', '0.17.4', '0.18.0'])
      expect(semver.satisfies(other, range)).toBe(false)
  })

  it('asks for no permission before the extension does anything', () => {
    const parsed = parseManifestText(manifestText)
    expect(parsed.success && parsed.manifest.permissions).toEqual({})
  })
})

describe('the manifest rules', () => {
  it('accepts the sample manifest that ships with the official app', () => {
    const sample = {
      manifestVersion: 2,
      kind: 'manifest.extension.airi.moeru.ai',
      id: 'devtools-sample-plugin',
      version: '1.0.0',
      engines: { airi: '*', runtimes: ['electron'] },
      entrypoints: { electron: './devtools-sample-plugin.mjs' },
      permissions: {
        apis: [{ key: 'proj-airi:plugin-sdk:apis:protocol:capabilities:wait', actions: ['invoke'] }],
        resources: [{ key: 'proj-airi:plugin-sdk:apis:protocol:resources:providers:list-providers', actions: ['read'] }],
        capabilities: [{ key: 'proj-airi:plugin-sdk:apis:protocol:resources:providers:list-providers', actions: ['wait'] }],
      },
    }
    expect(parseManifest(sample)).toMatchObject({ success: true })
  })

  it('rejects a manifest that is not valid JSON or not an object', () => {
    expect(parseManifestText('{')).toMatchObject({ success: false })
    expect(parseManifest(null)).toMatchObject({ success: false })
    expect(parseManifest([])).toMatchObject({ success: false })
  })

  it('rejects a field that the schema does not list', () => {
    expect(failedPaths(changed({ extra: true }))).toContain('extra')
    expect(failedPaths(changed({ engines: { airi: '0.16.2', runtimes: ['electron'], node: '>=22' } }))).toContain('engines.node')
    expect(failedPaths(changed({ permissions: { files: [] } }))).toContain('permissions.files')
  })

  it('rejects the wrong manifest version or kind', () => {
    expect(failedPaths(changed({ manifestVersion: 1 }))).toContain('manifestVersion')
    expect(failedPaths(changed({ kind: 'manifest.plugin.airi.moeru.ai' }))).toContain('kind')
  })

  it('rejects a version that is not exact', () => {
    for (const version of ['v1.0.0', '1.0', '^1.0.0', '>=1.0.0', '1.x', '', ' 1.0.0 x']) {
      expect(failedPaths(changed({ version })), version).toContain('version')
    }
    expect(parseManifest(changed({ version: '1.2.3-beta.1+build.5' }))).toMatchObject({ success: true })
  })

  it('rejects an AIRI range that is not valid', () => {
    expect(failedPaths(changed({ engines: { airi: 'latest', runtimes: ['electron'] } }))).toContain('engines.airi')
    expect(failedPaths(changed({ engines: { airi: '', runtimes: ['electron'] } }))).toContain('engines.airi')
  })

  it('rejects an id that is not file-safe', () => {
    for (const id of ['', 'Natsume', 'a/b', '-a', 'a-', 'a b', 'con', 'nul.txt', 'x'.repeat(256)]) {
      expect(failedPaths(changed({ id })), id).toContain('id')
    }
  })

  it('rejects an unknown runtime, a duplicated runtime, and an empty list', () => {
    const base = { airi: '0.16.2' }
    expect(failedPaths(changed({ engines: { ...base, runtimes: ['deno'] } }))).toContain('engines.runtimes.0')
    expect(failedPaths(changed({ engines: { ...base, runtimes: ['electron', 'electron'] } }))).toContain('engines.runtimes')
    expect(failedPaths(changed({ engines: { ...base, runtimes: [] } }))).toContain('engines.runtimes')
  })

  it('needs an entrypoint for every declared runtime', () => {
    expect(failedPaths(changed({ entrypoints: {} }))).toContain('entrypoints')
    expect(failedPaths(changed({ entrypoints: { node: './main.mjs' } }))).toContain('<root>')
    expect(parseManifest(changed({ entrypoints: { default: './main.mjs' } }))).toMatchObject({ success: true })
  })

  it('needs the permissions field', () => {
    const { permissions: _removed, ...withoutPermissions } = baseManifest
    expect(failedPaths(withoutPermissions)).toContain('permissions')
  })

  it('rejects a permission with an unknown action or no action', () => {
    expect(failedPaths(changed({ permissions: { apis: [{ key: 'k', actions: ['delete'] }] } }))).toContain('permissions.apis.0.actions.0')
    expect(failedPaths(changed({ permissions: { apis: [{ key: 'k', actions: [] }] } }))).toContain('permissions.apis.0.actions')
  })
})
