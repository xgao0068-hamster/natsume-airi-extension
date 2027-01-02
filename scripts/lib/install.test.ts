import { chmod, mkdir, readdir, readFile, readlink, rename, stat, symlink, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { installExtension, uninstallExtension } from './install'
import type { InstallOptions, Logger } from './install'
import type { RunningState } from './running'
import { closed, fakeCore, running, tempDir, undecided, writeText } from './test-support'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

interface Fixture {
  userData: string
  sourceDir: string
  appBundle: string
  warnings: string[]
  log: Logger
  options: (extra?: Partial<InstallOptions>) => InstallOptions
}

/** A user data directory, a built folder, and a fake app, all in a temporary directory. */
async function fixture(): Promise<Fixture> {
  const work = await tempDir()
  const userData = join(work, 'user-data')
  const sourceDir = join(work, 'dist', 'natsume')
  const appBundle = join(work, 'AIRI.app')
  await mkdir(userData, { recursive: true })
  await mkdir(join(appBundle, 'Contents', 'Resources'), { recursive: true })
  await writeText(join(sourceDir, 'extension.airi.json'), await readFile(join(repoRoot, 'extension', 'extension.airi.json')))
  await writeText(join(sourceDir, 'main.mjs'), 'export default { id: \'natsume\', setup() {} }\n')
  await writeText(join(sourceDir, 'capabilities.json'), '{"speech":false}')
  const warnings: string[] = []
  const log: Logger = { info: () => {}, warn: message => warnings.push(message) }
  return {
    userData,
    sourceDir,
    appBundle,
    warnings,
    log,
    options: (extra = {}) => ({ userData, sourceDir, appBundle, coreMode: 'skip', probe: closed, log, ...extra }),
  }
}

/** A probe that finds AIRI closed until the given check, and running from that check on. */
function openedAtCheck(check: number): () => Promise<RunningState> {
  let calls = 0
  return async () => (++calls >= check ? running() : closed())
}

/** What another program, such as AIRI, saves while the script runs. */
async function saveAnotherEntry(configPath: string): Promise<void> {
  const config = JSON.parse(await readFile(configPath, 'utf8').catch(() => '{"enabled":[],"autoReload":[],"known":{}}')) as typeof otherConfig
  config.enabled.push('late')
  Object.assign(config.known, { late: { path: '/example/late/extension.airi.json' } })
  await writeText(configPath, JSON.stringify(config))
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  }
  catch {
    return false
  }
}

const otherConfig = {
  enabled: ['other'],
  autoReload: ['other'],
  known: { other: { path: '/example/other/extension.airi.json' } },
  futureKey: [1, 2],
}

async function writeOtherExtension(userData: string) {
  await writeText(join(userData, 'extensions', 'v1', 'other', 'extension.airi.json'), JSON.stringify({
    manifestVersion: 2,
    kind: 'manifest.extension.airi.moeru.ai',
    id: 'other',
    version: '1.0.0',
    engines: { airi: '*', runtimes: ['electron'] },
    entrypoints: { electron: './main.mjs' },
    permissions: {},
  }))
  await writeText(join(userData, 'extensions', 'v1', 'other', 'main.mjs'), 'export default {}')
  await writeText(join(userData, 'extensions-v1.json'), JSON.stringify(otherConfig))
}

const helpers = ['natsume-speech', 'natsume-whisper', 'natsume-keys', 'natsume-tip', 'natsume-permission', 'natsume-sense']
const libraries = ['speech-libs/libsherpa-onnx-c-api.dylib', 'speech-libs/libonnxruntime.dylib']

async function withSpeech(dir: string) {
  await writeText(join(dir, 'capabilities.json'), '{"speech":true}')
  for (const name of [...helpers, ...libraries, 'listen.mjs']) {
    await writeText(join(dir, name), 'test file')
    if (helpers.includes(name))
      await chmod(join(dir, name), 0o755)
  }
  const versions = join(dir, 'whisper.framework', 'Versions')
  await writeText(join(versions, 'A', 'whisper'), 'framework binary')
  await symlink('A', join(versions, 'Current'))
  await symlink('Versions/Current/whisper', join(dir, 'whisper.framework', 'whisper'))
}

describe('speech upgrades', () => {
  it.each([...helpers, ...libraries, 'listen.mjs', 'whisper.framework/whisper', 'capabilities.json'])(
    'keeps the installed speech package and config when %s is missing',
    async (name) => {
      const f = await fixture()
      await withSpeech(f.sourceDir)
      const { versionFolder, configPath } = await installExtension(f.options())
      const before = await readFile(configPath)
      await writeText(join(f.sourceDir, 'main.mjs'), 'new version')
      await unlink(join(f.sourceDir, name))
      await expect(installExtension(f.options())).rejects.toThrow(name)
      expect(await readFile(join(versionFolder, 'main.mjs'), 'utf8')).not.toBe('new version')
      expect(await readFile(join(versionFolder, name), 'utf8')).toBeTruthy()
      expect(await readFile(configPath)).toEqual(before)
      expect(await readdir(join(f.userData, 'extensions', 'v1', '.imports'))).toEqual([])
    },
  )

  it.each([true, false])('refuses a speech-free upgrade over an installation with legacy=%s', async (legacy) => {
    const f = await fixture()
    const { versionFolder } = await installExtension(f.options())
    if (legacy) {
      await withSpeech(versionFolder)
      await unlink(join(versionFolder, 'capabilities.json'))
    }
    else {
      // A declared installation stays protected even if its helpers are already missing.
      await writeText(join(versionFolder, 'capabilities.json'), '{"speech":true}')
    }
    await writeText(join(f.sourceDir, 'main.mjs'), 'new version')
    await expect(installExtension(f.options())).rejects.toThrow('听写')
    expect(await readFile(join(versionFolder, 'main.mjs'), 'utf8')).not.toBe('new version')
  })

  it('allows a complete speech upgrade over a legacy package', async () => {
    const f = await fixture()
    await withSpeech(f.sourceDir)
    const { versionFolder } = await installExtension(f.options())
    await unlink(join(versionFolder, 'capabilities.json'))
    await writeText(join(f.sourceDir, 'main.mjs'), 'new version')
    const upgraded = await installExtension(f.options())
    expect(upgraded.replacedPrevious).toBe(true)
    expect(await readFile(join(upgraded.versionFolder, 'main.mjs'), 'utf8')).toBe('new version')
  })

  it('rejects non-executable helpers and empty libraries before first install', async () => {
    const f = await fixture()
    await withSpeech(f.sourceDir)
    const helper = join(f.sourceDir, 'natsume-speech')
    await chmod(helper, 0o644)
    await expect(installExtension(f.options())).rejects.toThrow('natsume-speech')
    await chmod(helper, 0o755)
    await writeText(join(f.sourceDir, 'speech-libs/libonnxruntime.dylib'), '')
    await expect(installExtension(f.options())).rejects.toThrow('libonnxruntime.dylib')
    expect(await readdir(f.userData)).toEqual([])
  })

  it('rejects malformed or contradictory speech declarations', async () => {
    const f = await fixture()
    await withSpeech(f.sourceDir)
    for (const text of ['{', '{"speech":"false"}', '{"speech":false}']) {
      await writeText(join(f.sourceDir, 'capabilities.json'), text)
      await expect(installExtension(f.options())).rejects.toThrow('capabilities.json')
    }
  })
})

describe('install', () => {
  it('puts the folder in extensions/v1 and enables it in extensions-v1.json', async () => {
    const f = await fixture()
    const report = await installExtension(f.options())
    expect(report.installPath).toBe(join(f.userData, 'extensions', 'v1', 'natsume'))
    expect((await readdir(report.installPath)).sort()).toEqual(['extension.airi.json', 'local'])
    expect((await readdir(report.versionFolder)).sort()).toEqual(['capabilities.json', 'extension.airi.json', 'main.mjs'])
    const manifest = JSON.parse(await readFile(join(report.installPath, 'extension.airi.json'), 'utf8')) as { entrypoints: unknown }
    expect(manifest.entrypoints).toEqual({ electron: './local/main.mjs' })
    expect(JSON.parse(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8'))).toEqual({
      enabled: ['natsume'],
      autoReload: ['natsume'],
      known: { natsume: { path: join(report.installPath, 'extension.airi.json') } },
    })
  })

  it('keeps relative framework links inside the installed copy', async () => {
    const f = await fixture()
    const framework = 'whisper.framework'
    await withSpeech(f.sourceDir)
    const { versionFolder } = await installExtension(f.options())
    await rename(f.sourceDir, `${f.sourceDir}-moved`)
    const installed = join(versionFolder, framework)
    expect(await readlink(join(installed, 'Versions', 'Current'))).toBe('A')
    expect(await readlink(join(installed, 'whisper'))).toBe('Versions/Current/whisper')
    expect(await readFile(join(installed, 'whisper'), 'utf8')).toBe('framework binary')
  })

  it('leaves no temporary file or staging folder behind', async () => {
    const f = await fixture()
    await installExtension(f.options())
    expect((await readdir(f.userData)).sort()).toEqual(['extensions', 'extensions-v1.json'])
    expect(await readdir(join(f.userData, 'extensions', 'v1', '.imports'))).toEqual([])
  })

  it('keeps the settings of other extensions, and keys it does not know', async () => {
    const f = await fixture()
    await writeOtherExtension(f.userData)
    await installExtension(f.options())
    const config = JSON.parse(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')) as typeof otherConfig
    expect(config.enabled).toEqual(['other', 'natsume'])
    expect(config.autoReload).toEqual(['other', 'natsume'])
    expect(config.known.other).toEqual(otherConfig.known.other)
    expect(config.futureKey).toEqual([1, 2])
    expect(await exists(join(f.userData, 'extensions', 'v1', 'other', 'main.mjs'))).toBe(true)
  })

  it('keeps the mode of an existing config file', async () => {
    const f = await fixture()
    await writeOtherExtension(f.userData)
    await chmod(join(f.userData, 'extensions-v1.json'), 0o640)
    await installExtension(f.options())
    expect((await stat(join(f.userData, 'extensions-v1.json'))).mode & 0o777).toBe(0o640)
  })

  it('can run again: it adds a version beside the one before and enables the id once', async () => {
    const f = await fixture()
    await installExtension(f.options())
    await writeText(join(f.sourceDir, 'main.mjs'), 'export default { id: \'natsume\', setup() { /* v2 */ } }\n')
    const report = await installExtension(f.options())
    expect(report.replacedPrevious).toBe(true)
    expect(await readFile(join(report.versionFolder, 'main.mjs'), 'utf8')).toContain('v2')
    expect((await readdir(report.installPath)).sort()).toEqual(['extension.airi.json', 'local', 'local-2', 'previous.json'])
    const config = JSON.parse(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')) as { enabled: string[] }
    expect(config.enabled).toEqual(['natsume'])
    expect(await readdir(join(f.userData, 'extensions', 'v1', '.imports'))).toEqual([])
  })

  it('refuses while AIRI is running, and changes nothing', async () => {
    const f = await fixture()
    await writeOtherExtension(f.userData)
    const before = await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')
    await expect(installExtension(f.options({ probe: running }))).rejects.toThrow('正在运行')
    expect(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')).toBe(before)
    expect(await exists(join(f.userData, 'extensions', 'v1', 'natsume'))).toBe(false)
    expect(await exists(join(f.userData, 'extensions', 'v1', '.imports'))).toBe(false)
  })

  // The check at the start is not enough: the copy of the files takes a while.
  it('refuses when AIRI is opened during a first install, and leaves nothing behind', async () => {
    const f = await fixture()
    await expect(installExtension(f.options({ probe: openedAtCheck(2) }))).rejects.toThrow('正在运行')
    expect(await readdir(f.userData)).toEqual([])
  })

  it('puts the old state back when AIRI is opened before the config is written', async () => {
    const f = await fixture()
    const { installPath, configPath } = await installExtension(f.options())
    const before = [await readFile(configPath, 'utf8'), await readFile(join(installPath, 'extension.airi.json'), 'utf8')]
    await writeText(join(f.sourceDir, 'main.mjs'), 'export default { id: \'natsume\', setup() { /* v2 */ } }\n')

    await expect(installExtension(f.options({ probe: openedAtCheck(2) }))).rejects.toThrow('正在运行')

    expect([await readFile(configPath, 'utf8'), await readFile(join(installPath, 'extension.airi.json'), 'utf8')]).toEqual(before)
    expect((await readdir(installPath)).sort()).toEqual(['extension.airi.json', 'local'])
  })

  it('writes its entry on top of the config as it is at the time of the write', async () => {
    const f = await fixture()
    await writeOtherExtension(f.userData)
    const configPath = join(f.userData, 'extensions-v1.json')

    await installExtension(f.options({ beforeConfigWrite: () => saveAnotherEntry(configPath) }))

    const config = JSON.parse(await readFile(configPath, 'utf8')) as typeof otherConfig
    expect(config.enabled).toEqual(['other', 'late', 'natsume'])
    expect(Object.keys(config.known).sort()).toEqual(['late', 'natsume', 'other'])
    expect(config.futureKey).toEqual([1, 2])
  })

  it('refuses when it cannot tell whether AIRI is running', async () => {
    const f = await fixture()
    await expect(installExtension(f.options({ probe: undecided }))).rejects.toThrow('无法确认')
    expect(await readdir(f.userData)).toEqual([])
  })

  it('refuses a config file that is not valid, and does not write over it', async () => {
    const f = await fixture()
    const path = join(f.userData, 'extensions-v1.json')
    for (const text of ['not json', '{"enabled":"natsume"}', '']) {
      await writeText(path, text)
      await expect(installExtension(f.options()), text).rejects.toThrow('extensions-v1.json')
      expect(await readFile(path, 'utf8')).toBe(text)
      expect(await exists(join(f.userData, 'extensions'))).toBe(false)
    }
  })

  it('does not create a user data directory that does not exist unless it is told to', async () => {
    const f = await fixture()
    const isolated = join(f.userData, 'isolated')
    await expect(installExtension(f.options({ userData: isolated }))).rejects.toThrow('--create-user-data')
    expect(await exists(isolated)).toBe(false)
    await installExtension(f.options({ userData: isolated, createUserData: true }))
    expect(await exists(join(isolated, 'extensions', 'v1', 'natsume', 'local', 'main.mjs'))).toBe(true)
  })

  it('puts the old state back when writing the config fails', async () => {
    const f = await fixture()
    const { installPath, configPath } = await installExtension(f.options())
    const configBefore = await readFile(configPath, 'utf8')
    const manifestBefore = await readFile(join(installPath, 'extension.airi.json'), 'utf8')
    await writeText(join(f.sourceDir, 'main.mjs'), 'export default { id: \'natsume\', setup() { /* v2 */ } }\n')

    await expect(installExtension(f.options({
      beforeConfigWrite: () => {
        throw new Error('disk full')
      },
    }))).rejects.toThrow('disk full')

    expect(await readFile(configPath, 'utf8')).toBe(configBefore)
    expect(await readFile(join(installPath, 'extension.airi.json'), 'utf8')).toBe(manifestBefore)
    expect((await readdir(installPath)).sort()).toEqual(['extension.airi.json', 'local'])
  })

  it('removes the new folder when the first install fails at the config step', async () => {
    const f = await fixture()
    await expect(installExtension(f.options({
      beforeConfigWrite: () => {
        throw new Error('disk full')
      },
    }))).rejects.toThrow('disk full')
    expect(await exists(join(f.userData, 'extensions', 'v1', 'natsume'))).toBe(false)
    expect(await exists(join(f.userData, 'extensions-v1.json'))).toBe(false)
  })

  it('does not touch a folder of the same name that is not its own', async () => {
    const f = await fixture()
    await writeText(join(f.userData, 'extensions', 'v1', 'natsume', 'readme.txt'), 'someone else')
    await expect(installExtension(f.options())).rejects.toThrow('不是 natsume 的安装')
    expect(await readFile(join(f.userData, 'extensions', 'v1', 'natsume', 'readme.txt'), 'utf8')).toBe('someone else')
  })

  it('refuses a build folder that has a symbolic link, a bad manifest, or no entry file', async () => {
    const f = await fixture()
    await symlink(join(f.sourceDir, 'main.mjs'), join(f.sourceDir, 'link.mjs'))
    await expect(installExtension(f.options())).rejects.toThrow('符号链接')

    const escaped = await fixture()
    const framework = join(escaped.sourceDir, 'whisper.framework')
    await mkdir(framework)
    await symlink('../main.mjs', join(framework, 'whisper'))
    await expect(installExtension(escaped.options())).rejects.toThrow('符号链接')

    const g = await fixture()
    await writeText(join(g.sourceDir, 'extension.airi.json'), JSON.stringify({ manifestVersion: 2 }))
    await expect(installExtension(g.options())).rejects.toThrow('清单不符合官方 v2 格式')

    const h = await fixture()
    await writeText(join(h.sourceDir, 'main.mjs'), '')
    const manifest = JSON.parse(await readFile(join(h.sourceDir, 'extension.airi.json'), 'utf8')) as { entrypoints: { electron: string } }
    manifest.entrypoints.electron = './missing.mjs'
    await writeText(join(h.sourceDir, 'extension.airi.json'), JSON.stringify(manifest))
    await expect(installExtension(h.options())).rejects.toThrow('入口文件不存在')

    for (const each of [f, escaped, g, h])
      expect(await exists(join(each.userData, 'extensions'))).toBe(false)
  })

  it('refuses an entrypoint that leaves the folder', async () => {
    const f = await fixture()
    const manifest = JSON.parse(await readFile(join(f.sourceDir, 'extension.airi.json'), 'utf8')) as { entrypoints: { electron: string } }
    manifest.entrypoints.electron = '../outside.mjs'
    await writeText(join(f.sourceDir, 'extension.airi.json'), JSON.stringify(manifest))
    await writeText(join(f.sourceDir, '..', 'outside.mjs'), '')
    await expect(installExtension(f.options())).rejects.toThrow('跑出了包目录')
  })
})

describe('install and the Cubism Core', () => {
  it('copies the Core from the app into the installed folder, never into the build folder', async () => {
    const f = await fixture()
    const core = fakeCore()
    await writeText(join(f.appBundle, 'Contents', 'Resources', 'live2dcubismcore.min.js'), core)
    const report = await installExtension(f.options({ coreMode: 'try' }))
    expect(report.core.status).toBe('installed')
    const vendor = join(report.versionFolder, 'vendor')
    expect((await readFile(join(vendor, 'live2dcubismcore.min.js'))).equals(core)).toBe(true)
    const info = JSON.parse(await readFile(join(vendor, 'cubism-core.json'), 'utf8')) as { sha256: string, bytes: number }
    expect(info.bytes).toBe(core.byteLength)
    expect(info.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(await exists(join(f.sourceDir, 'vendor'))).toBe(false)
  })

  it('installs anyway when the Core is missing, and says so clearly', async () => {
    const f = await fixture()
    const report = await installExtension(f.options({ coreMode: 'try' }))
    expect(report.core.status).toBe('not-found')
    expect(f.warnings).toHaveLength(1)
    expect(f.warnings[0]).toContain('Cubism Core')
    expect(f.warnings[0]).toContain('--app')
    expect(await exists(join(report.versionFolder, 'vendor'))).toBe(false)
  })

  it('fails and changes nothing when the Core is required and missing', async () => {
    const f = await fixture()
    await expect(installExtension(f.options({ coreMode: 'require' }))).rejects.toThrow('Cubism Core')
    expect(await exists(join(f.userData, 'extensions'))).toBe(false)
    expect(await exists(join(f.userData, 'extensions-v1.json'))).toBe(false)
  })
})

describe('uninstall', () => {
  it('removes its own folder and entries, and nothing of another extension', async () => {
    const f = await fixture()
    await writeOtherExtension(f.userData)
    await installExtension(f.options())
    const report = await uninstallExtension({ userData: f.userData, probe: closed, log: f.log })
    expect(report).toEqual({ removedFiles: true, configChanged: true })
    expect(await exists(join(f.userData, 'extensions', 'v1', 'natsume'))).toBe(false)
    expect(await exists(join(f.userData, 'extensions', 'v1', 'other', 'main.mjs'))).toBe(true)
    expect(JSON.parse(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8'))).toEqual(otherConfig)
  })

  it('removes the folders that the install made when they are empty', async () => {
    const f = await fixture()
    await installExtension(f.options())
    await uninstallExtension({ userData: f.userData, probe: closed })
    expect(await exists(join(f.userData, 'extensions'))).toBe(false)
    expect(JSON.parse(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8'))).toEqual({ enabled: [], autoReload: [], known: {} })
  })

  it('can run twice, and on a directory that has nothing to remove', async () => {
    const f = await fixture()
    await installExtension(f.options())
    await uninstallExtension({ userData: f.userData, probe: closed })
    expect(await uninstallExtension({ userData: f.userData, probe: closed })).toEqual({ removedFiles: false, configChanged: false })
    const empty = await tempDir()
    expect(await uninstallExtension({ userData: empty, probe: closed })).toEqual({ removedFiles: false, configChanged: false })
    expect(await readdir(empty)).toEqual([])
    const missing = join(empty, 'missing')
    expect(await uninstallExtension({ userData: missing, probe: closed })).toEqual({ removedFiles: false, configChanged: false })
    expect(await exists(missing)).toBe(false)
  })

  it('does not create a config file when there was none', async () => {
    const f = await fixture()
    await uninstallExtension({ userData: f.userData, probe: closed })
    expect(await exists(join(f.userData, 'extensions-v1.json'))).toBe(false)
  })

  it('refuses while AIRI is running, and changes nothing', async () => {
    const f = await fixture()
    await installExtension(f.options())
    const before = await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')
    await expect(uninstallExtension({ userData: f.userData, probe: running })).rejects.toThrow('正在运行')
    expect(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')).toBe(before)
    expect(await exists(join(f.userData, 'extensions', 'v1', 'natsume', 'local', 'main.mjs'))).toBe(true)
  })

  it('refuses when AIRI is opened before it writes, and changes nothing', async () => {
    const f = await fixture()
    await installExtension(f.options())
    const before = await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')
    await expect(uninstallExtension({ userData: f.userData, probe: openedAtCheck(2) })).rejects.toThrow('正在运行')
    expect(await readFile(join(f.userData, 'extensions-v1.json'), 'utf8')).toBe(before)
    expect(await exists(join(f.userData, 'extensions', 'v1', 'natsume', 'local', 'main.mjs'))).toBe(true)
  })

  it('removes its entries from the config as it is at the time of the write', async () => {
    const f = await fixture()
    await installExtension(f.options())
    const configPath = join(f.userData, 'extensions-v1.json')
    let calls = 0
    await uninstallExtension({
      userData: f.userData,
      // Another entry is saved during the last check before the write.
      probe: async () => {
        if (++calls === 2)
          await saveAnotherEntry(configPath)
        return closed()
      },
    })
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual({
      enabled: ['late'],
      autoReload: [],
      known: { late: { path: '/example/late/extension.airi.json' } },
    })
  })

  it('does not delete a folder of the same name that is not its own', async () => {
    const f = await fixture()
    await writeText(join(f.userData, 'extensions', 'v1', 'natsume', 'readme.txt'), 'someone else')
    await expect(uninstallExtension({ userData: f.userData, probe: closed })).rejects.toThrow('不是 natsume 的安装')
    expect(await exists(join(f.userData, 'extensions', 'v1', 'natsume', 'readme.txt'))).toBe(true)
  })

  it('removes a symbolic link of that name without touching its target', async () => {
    const f = await fixture()
    const target = join(f.userData, 'work-copy')
    await writeText(join(target, 'keep.txt'), 'keep')
    await mkdir(join(f.userData, 'extensions', 'v1'), { recursive: true })
    await symlink(target, join(f.userData, 'extensions', 'v1', 'natsume'))
    const report = await uninstallExtension({ userData: f.userData, probe: closed })
    expect(report.removedFiles).toBe(true)
    expect(await readFile(join(target, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('also removes a Core that the install copied', async () => {
    const f = await fixture()
    await writeText(join(f.appBundle, 'Contents', 'Resources', 'live2dcubismcore.min.js'), fakeCore())
    await installExtension(f.options({ coreMode: 'try' }))
    await uninstallExtension({ userData: f.userData, probe: closed })
    expect(await exists(join(f.userData, 'extensions'))).toBe(false)
  })
})
