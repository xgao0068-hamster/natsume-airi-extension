import { execFile } from 'node:child_process'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { windowSnapshotChannel } from '../../extension/body/window-scanner'
import { buildExtension } from './build'
import { parseManifestText } from './manifest'
import { tempDir, writeText } from './test-support'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const run = promisify(execFile)
const buildOptions = {
  repoRoot,
  compileWindowHelper: async (_source: string, output: string) => {
    await writeFile(output, '', { mode: 0o755 })
  },
}

describe('the build', () => {
  it('packages the body bundle and executable next to the main entry', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ ...buildOptions, outDir })
    expect((await readdir(outDir)).sort()).toEqual(['body.mjs', 'extension.airi.json', 'main.mjs', 'natsume-windows', 'stage'])
    expect((await readdir(join(outDir, 'stage'))).sort()).toEqual(['index.html', 'preload.cjs'])
    expect(report.entryFile).toBe(join(outDir, 'main.mjs'))
    const manifest = parseManifestText(await readFile(join(outDir, 'extension.airi.json'), 'utf8'))
    expect(manifest).toMatchObject({ success: true })
  })

  it('fails without publishing a manifest if the window helper cannot be built', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const compileWindowHelper = async () => { throw new Error('swiftc missing') }
    await expect(buildExtension({ repoRoot, outDir, compileWindowHelper })).rejects.toThrow('swiftc missing')
    await expect(readFile(join(outDir, 'extension.airi.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform !== 'darwin')('compiles an executable that only emits window geometry', async () => {
    const outDir = join(await tempDir(), 'natsume')
    await buildExtension({ repoRoot, outDir })
    const { stdout, stderr } = await run(join(outDir, 'natsume-windows'))
    expect(windowSnapshotChannel.parse(stdout)).toMatchObject({ ok: true })
    expect(stderr).toBe('')
  }, 30_000)

  it('leaves no import that the host cannot resolve', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ ...buildOptions, outDir })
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
    const report = await buildExtension({ ...buildOptions, outDir, entry })
    const output = await readFile(report.entryFile, 'utf8')
    expect(output).not.toMatch(/from\s*["']semver["']/)
    expect(output).not.toMatch(/require\(["']semver["']\)/)
    expect(output.length).toBeGreaterThan(10_000)
    expect(report.externalImports.filter(name => name === 'semver')).toEqual([])
  })

  it('makes an entry that the host loader accepts', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ ...buildOptions, outDir })
    // The host takes the default export and checks for an id string and a setup function.
    const loaded = await import(pathToFileURL(report.entryFile).href) as { default?: { id?: unknown, setup?: unknown } }
    expect(loaded.default?.id).toBe('natsume')
    expect(typeof loaded.default?.setup).toBe('function')
  })

  it('has no path of this machine, no source map link, and no Cubism Core in the output', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const report = await buildExtension({ ...buildOptions, outDir })
    const output = await readFile(report.entryFile, 'utf8')
    expect(output).not.toContain(repoRoot)
    expect(output).not.toContain('sourceMappingURL')
    expect(output).not.toContain('Live2DCubismCore')
  })
})
