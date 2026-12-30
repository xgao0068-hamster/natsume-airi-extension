import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { promisify } from 'node:util'

import { describe, expect, it, vi } from 'vitest'

import { windowSnapshotChannel } from '../../extension/body/window-scanner'
import { buildExtension } from './build'
import { installExtension } from './install'
import { parseManifestText } from './manifest'
import { closed, tempDir, writeText } from './test-support'
import type { BuildReport } from './build'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const run = promisify(execFile)
const buildOptions = {
  repoRoot,
  withoutSpeech: true,
  compileWindowHelper: async (_source: string, output: string) => {
    await writeFile(output, '', { mode: 0o755 })
  },
  signApp: async () => {},
}

// Only read from this build. tempDir() would remove it after the first test.
const itWithBuild = it.extend<{ report: BuildReport }>({
  report: [async ({}, use) => {
    const work = await mkdtemp(join(tmpdir(), 'natsume-build-'))
    try {
      const outDir = join(work, 'natsume')
      const report = await buildExtension({ ...buildOptions, outDir })
      expect(report.outDir).toBe(outDir)
      await use(report)
    }
    finally {
      await rm(work, { recursive: true, force: true })
    }
  }, { scope: 'file' }],
})

describe('the build', { timeout: 30_000 }, () => {
  itWithBuild('packages the body bundle and executable next to the main entry', async ({ report }) => {
    const { outDir } = report
    expect((await readdir(outDir)).sort()).toEqual(['body.mjs', 'capabilities.json', 'extension.airi.json', 'listen.mjs', 'main.mjs', 'natsume-bar', 'natsume-beats', 'natsume-events.app', 'natsume-input', 'natsume-keys', 'natsume-ocr', 'natsume-out-probe', 'natsume-permission', 'natsume-play', 'natsume-sense', 'natsume-tip', 'natsume-windows', 'nowplaying.js', 'settings', 'stage', 'voice.mjs', 'watch.mjs'])
    expect((await readdir(join(outDir, 'stage'))).sort()).toEqual(['index.html', 'models', 'preload.cjs', 'stage.css', 'stage.js'])
    expect(JSON.parse(await readFile(join(outDir, 'capabilities.json'), 'utf8'))).toEqual({ speech: false })
    const eventsApp = join(outDir, 'natsume-events.app', 'Contents')
    expect(await readdir(join(eventsApp, 'MacOS'))).toEqual(['natsume-events'])
    const plist = await readFile(join(eventsApp, 'Info.plist'), 'utf8')
    for (const key of ['NSRemindersFullAccessUsageDescription', 'NSCalendarsFullAccessUsageDescription', 'local.zhimo.natsume-events'])
      expect(plist).toContain(key)
    expect(report.entryFile).toBe(join(outDir, 'main.mjs'))
    const manifest = parseManifestText(await readFile(join(outDir, 'extension.airi.json'), 'utf8'))
    expect(manifest).toMatchObject({ success: true })
  })

  itWithBuild('builds the settings page with the style sheet inside it, next to its preload script', async ({ report }) => {
    const { outDir } = report
    expect((await readdir(join(outDir, 'settings'))).sort()).toEqual(['preload.cjs', 'settings.html'])
    const page = await readFile(join(outDir, 'settings', 'settings.html'), 'utf8')
    expect(page).toContain('<style>')
    expect(page).not.toContain('design/zhimo.css')
    expect(page).toContain('window.settings = {')
  })

  itWithBuild('keeps long labels inside the choice card', async ({ report }) => {
    const css = await readFile(join(report.outDir, 'stage', 'stage.css'), 'utf8')
    const button = /#choices button\s*\{([^}]*)\}/.exec(css)?.[1]
    for (const declaration of ['box-sizing: border-box;', 'min-width: 0;', 'max-width: 100%;', 'white-space: normal;', 'overflow-wrap: anywhere;'])
      expect(button).toContain(declaration)
    expect(button).not.toContain('nowrap')
  })

  itWithBuild('puts the poses next to the stage page, with every file of the suite', async ({ report }) => {
    const suite = join(report.outDir, 'stage', 'models', 'natsume', 'standing')
    expect((await readdir(suite)).sort()).toEqual(['00_front', '01_left_34', '02_left_side', '03_back', '04_right_side', '05_right_34', 'multi-angle-switch.json'])
    expect((await readdir(join(suite, '00_front'))).length).toBeGreaterThan(10)
  })

  itWithBuild('puts the carried pose, the sit pose, and the anchors next to the standing pose, with the model files of each', async ({ report }) => {
    const models = join(report.outDir, 'stage', 'models', 'natsume')
    expect((await readdir(models)).sort()).toEqual(['bigStretch', 'carry', 'cheeks', 'cheer', 'chin', 'crouch', 'curtsy', 'fall_flail', 'giggle', 'hips', 'holdTea', 'land_cushion', 'pose-anchors.json', 'readPaper', 'rubEye', 'shush', 'sit', 'standing', 'toss_up', 'wave'])
    for (const [pose, prefix] of [['carry', 'natsume_carry'], ['sit', 'natsume_sit'], ['toss_up', 'natsume_toss_up'], ['fall_flail', 'natsume_fall_flail'], ['land_cushion', 'natsume_land_cushion']] as const) {
      expect((await readdir(join(models, pose))).sort()).toEqual(['00_front', 'multi-angle-switch.json'])
      const front = await readdir(join(models, pose, '00_front'))
      expect(front).toContain(`${prefix}.model3.json`)
      expect(front).toContain(`${prefix}.moc3`)
      expect(front).toContain(`${prefix}.physics3.json`)
      expect(await readdir(join(models, pose, '00_front', `${prefix}.4096`))).toEqual(['texture_00.png'])
      // Only the runtime files of the model are in the build: no layered source file, no layer list.
      expect(front.filter(name => /\.(?:psd|py|mjs)$|^layers\.json$/.test(name))).toEqual([])
    }
  })

  // The stage page loads the Cubism Core with its own script tag, before the bundle. The repository
  // does not hold the Core, so the bundle must not carry one, and it must not fail when it is absent.
  itWithBuild('makes a stage script that reports a missing Cubism Core instead of throwing', async ({ report }) => {
    const script = await readFile(join(report.outDir, 'stage', 'stage.js'), 'utf8')

    const sent: unknown[] = []
    const sandbox: Record<string, unknown> = { TextEncoder }
    sandbox.window = sandbox
    sandbox.natsume = { send: (message: unknown) => sent.push(message), onMessage: () => {} }
    vm.createContext(sandbox)
    vm.runInContext(script, sandbox)
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sent).toEqual([{ v: 1, type: 'stage.fault', message: 'cubism-core-missing' }])
  })

  itWithBuild('has no path of this machine, no source map link, and no copy of the Cubism Core in the stage script', async ({ report }) => {
    const script = await readFile(join(report.outDir, 'stage', 'stage.js'), 'utf8')

    expect(script).not.toContain(repoRoot)
    expect(script).not.toContain('sourceMappingURL')
    // The Core defines its own namespace. The page only reads it.
    expect(script).not.toMatch(/Live2DCubismCore\s*=[^=]/)
    expect(script.length).toBeGreaterThan(100_000)
  })

  it('fails without publishing a manifest if the window helper cannot be built', async () => {
    const outDir = join(await tempDir(), 'natsume')
    const compileWindowHelper = async () => { throw new Error('swiftc missing') }
    await expect(buildExtension({ ...buildOptions, outDir, compileWindowHelper })).rejects.toThrow('swiftc missing')
    await expect(readFile(join(outDir, 'extension.airi.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not publish a default build without speech dependencies', async () => {
    const outDir = join(await tempDir(), 'natsume')
    vi.stubEnv('NATSUME_SPEECH_CACHE', undefined)
    try {
      await expect(buildExtension({ ...buildOptions, outDir, withoutSpeech: false })).rejects.toThrow('NATSUME_SPEECH_CACHE')
      await expect(readFile(join(outDir, 'extension.airi.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it.skipIf(process.platform !== 'darwin')('rejects an empty speech cache offline', async () => {
    const work = await tempDir()
    vi.stubEnv('NATSUME_SPEECH_CACHE', work)
    vi.stubEnv('NATSUME_SPEECH_DOWNLOAD', '0')
    vi.stubEnv('NATSUME_WHISPER_MODEL_DOWNLOAD', '0')
    try {
      await expect(buildExtension({ ...buildOptions, outDir: join(work, 'out'), withoutSpeech: false }))
        .rejects.toThrow('NATSUME_SPEECH_DOWNLOAD')
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it.skipIf(process.platform !== 'darwin' || !process.env.NATSUME_SPEECH_CACHE)(
    'loads both native speech helpers after an isolated install and refuses an incomplete upgrade',
    { timeout: 180_000 },
    async () => {
      const work = await tempDir()
      const outDir = join(work, 'natsume')
      await buildExtension({ repoRoot, outDir })
      expect(JSON.parse(await readFile(join(outDir, 'capabilities.json'), 'utf8'))).toEqual({ speech: true })
      const options = {
        userData: join(work, 'data'), createUserData: true, sourceDir: outDir,
        appBundle: join(work, 'unused'), coreMode: 'skip' as const, probe: closed,
      }
      const { installPath } = await installExtension(options)
      await unlink(join(outDir, 'natsume-whisper'))
      await expect(installExtension(options)).rejects.toThrow('natsume-whisper')
      // Missing arguments exercise the dynamic loader without a microphone or model.
      for (const [name, args] of [['natsume-speech', ['--sensevoice']], ['natsume-whisper', []]] as const) {
        await expect(run(join(installPath, name), args)).rejects.toMatchObject({
          code: 1, stdout: '{"error":"arguments"}\n',
        })
      }
    },
  )

  it.skipIf(process.platform !== 'darwin')('compiles an executable that only emits window geometry', async () => {
    const outDir = join(await tempDir(), 'natsume')
    await buildExtension({ repoRoot, outDir, withoutSpeech: true })
    const { stdout, stderr } = await run(join(outDir, 'natsume-windows'))
    expect(windowSnapshotChannel.parse(stdout)).toMatchObject({ ok: true })
    expect(stderr).toBe('')
  })

  itWithBuild('leaves no import that the host cannot resolve', async ({ report }) => {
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

  itWithBuild('makes an entry that the host loader accepts', async ({ report }) => {
    // The host takes the default export and checks for an id string and a setup function.
    const loaded = await import(pathToFileURL(report.entryFile).href) as { default?: { id?: unknown, setup?: unknown } }
    expect(loaded.default?.id).toBe('natsume')
    expect(typeof loaded.default?.setup).toBe('function')
  })

  itWithBuild('has no path of this machine, no source map link, and no Cubism Core in the output', async ({ report }) => {
    const output = await readFile(report.entryFile, 'utf8')
    expect(output).not.toContain(repoRoot)
    expect(output).not.toContain('sourceMappingURL')
    expect(output).not.toContain('Live2DCubismCore')
  })
})
