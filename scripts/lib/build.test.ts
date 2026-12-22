import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { buildExtension } from './build'
import { parseManifestText } from './manifest'
import { tempDir, writeText } from './test-support'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('the build', () => {
  it('makes a folder with the manifest, one entry file, and the stage files, and nothing else', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ repoRoot, outDir })
    expect((await readdir(outDir)).sort()).toEqual(['extension.airi.json', 'main.mjs', 'stage'])
    expect((await readdir(join(outDir, 'stage'))).sort()).toEqual(['index.html', 'preload.cjs'])
    expect(report.entryFile).toBe(join(outDir, 'main.mjs'))
    const manifest = parseManifestText(await readFile(join(outDir, 'extension.airi.json'), 'utf8'))
    expect(manifest).toMatchObject({ success: true })
  })

  it('leaves no import that the host cannot resolve', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ repoRoot, outDir })
    const allowed = (name: string) => name === 'electron' || name.startsWith('node:')
    expect(report.externalImports.filter(name => !allowed(name))).toEqual([])
  })

  it('bundles a package that the entry imports, so no bare import is left', async () => {
    const work = await tempDir()
    const entry = join(work, 'entry.ts')
    await writeText(entry, [
      'import semver from \'semver\'',
      'export default { id: \'natsume\', setup() { semver.valid(\'1.0.0\') } }',
    ].join('\n'))
    const outDir = join(work, 'out')
    const report = await buildExtension({ repoRoot, outDir, entry })
    const output = await readFile(report.entryFile, 'utf8')
    expect(output).not.toMatch(/from\s*["']semver["']/)
    expect(output).not.toMatch(/require\(["']semver["']\)/)
    expect(output.length).toBeGreaterThan(10_000)
    expect(report.externalImports.filter(name => name === 'semver')).toEqual([])
  })

  it('makes an entry that the host loader accepts', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ repoRoot, outDir })
    // The host takes the default export and checks for an id string and a setup function.
    const loaded = await import(pathToFileURL(report.entryFile).href) as { default?: { id?: unknown, setup?: unknown } }
    expect(loaded.default?.id).toBe('natsume')
    expect(typeof loaded.default?.setup).toBe('function')
  })

  it('has no path of this machine, no source map link, and no Cubism Core in the output', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ repoRoot, outDir })
    const output = await readFile(report.entryFile, 'utf8')
    expect(output).not.toContain(repoRoot)
    expect(output).not.toContain('sourceMappingURL')
    expect(output).not.toContain('Live2DCubismCore')
  })
})
