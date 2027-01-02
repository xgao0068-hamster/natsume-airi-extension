import type { ReleaseHost, ReleasePaths, SwitchOptions, TestRun } from './release'
import type { Status } from './versions'

import { execFile } from 'node:child_process'
import { cp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { prepareRelease, releaseStatus, restartRelease, rollbackRelease, switchRelease } from './release'
import { hashTree } from './release-files'
import { fakeCore, tempDir, writeText } from './test-support'
import { versionOf } from './versions'

const run = promisify(execFile)
const GIB = 1024 ** 3
const NOW = Date.UTC(2030, 0, 1, 12, 0, 0)

const manifest = JSON.stringify({
  manifestVersion: 2,
  kind: 'manifest.extension.airi.moeru.ai',
  id: 'natsume',
  version: '0.1.0',
  // A range of its own: the commands must take it from the candidate.
  engines: { airi: '>=1.0.0 <2.0.0', runtimes: ['electron'] },
  entrypoints: { electron: './main.mjs' },
  permissions: {},
})

async function git(directory: string, ...args: string[]): Promise<string> {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false']
  return (await run('git', ['-C', directory, ...identity, ...args])).stdout.trim()
}

async function commitVersion(origin: string, version: string): Promise<string> {
  await writeText(join(origin, 'version.txt'), version)
  await git(origin, 'add', '--all')
  await git(origin, 'commit', '--quiet', '-m', version)
  return git(origin, 'rev-parse', 'HEAD')
}

/** An origin with three commits on `dev` and one beside it, and a clone of it. */
async function repositories(work: string) {
  const origin = join(work, 'origin')
  await writeText(join(origin, 'extension', 'extension.airi.json'), manifest)
  await writeText(join(origin, 'extension', 'settings', 'schema.json'), JSON.stringify({ 'voice.readChat': { label: '念出聊天回答', default: true } }))
  await writeText(join(origin, 'package.json'), JSON.stringify({ engines: { node: '>=22' } }))
  await writeText(join(origin, 'raycast', 'package.json'), JSON.stringify({ name: 'natsume', commands: [{ name: 'ask-natsume' }, { name: 'show-natsume' }] }))
  await git(origin, 'init', '--quiet', '--initial-branch=dev')
  const first = await commitVersion(origin, 'one')
  const second = await commitVersion(origin, 'two')
  const third = await commitVersion(origin, 'three')
  await git(origin, 'switch', '--quiet', '-c', 'side')
  const aside = await commitVersion(origin, 'aside')
  await git(origin, 'switch', '--quiet', 'dev')
  const repo = join(work, 'repo')
  await run('git', ['clone', '--quiet', origin, repo])
  return { repo, first, second, third, aside }
}

interface Machine {
  running: boolean
  free: number
  appVersion: string
  tests: TestRun
  /** How often the passed run was looked up. */
  lookups: number
  failRaycast: boolean
  /** The import of a new version fails. */
  brokenEntry?: boolean
  /** Commits whose version the official app cannot load, and those that come up only partly. */
  cannotLoad: string[]
  comesUpPartly: string[]
  /** She stopped: she does not answer. */
  silent?: boolean
  events: string[]
  applied: Array<Record<string, boolean>>
}

/** The official app watches the manifest of an extension that it loaded, and loads what it names. */
function fakeApp(machine: Machine, installPath: string) {
  let seen: string | undefined
  let loaded: Status | undefined
  const load = async (): Promise<void> => {
    seen = await readFile(join(installPath, 'extension.airi.json'), 'utf8')
    const version = versionOf(seen)
    const folder = join(await realpath(installPath), version)
    const commit = JSON.parse(await readFile(join(folder, 'release.json'), 'utf8')).commit as string
    loaded = machine.cannotLoad.includes(commit)
      ? undefined
      : {
          // A version from before there were versions does not say where it is.
          ...(version === '.' ? {} : { folder }),
          parts: machine.comesUpPartly.includes(commit) ? ['voice'] : ['voice', 'listen'],
          speaking: false,
          dictating: false,
        }
  }
  return {
    restart: load,
    status: async (): Promise<Status | undefined> => {
      if (!machine.running || machine.silent)
        return undefined
      if (seen === undefined)
        await load()
      const answer = loaded
      // It answers once more as before: the official app waits a moment before it reloads.
      if (loaded && await readFile(join(installPath, 'extension.airi.json'), 'utf8') !== seen)
        await load()
      return answer
    },
  }
}

function fakeHost(machine: Machine, installPath: string): ReleaseHost {
  let ticks = 0
  const app = fakeApp(machine, installPath)
  return {
    now: () => new Date(NOW + ++ticks * 1000),
    sleep: async () => {},
    nodeVersion: '22.4.0',
    freeBytes: async () => machine.free,
    appVersion: async () => machine.appVersion,
    probe: async () => machine.running ? { state: 'running', reason: 'test' } : { state: 'closed' },
    testRun: async () => {
      machine.lookups++
      return machine.tests
    },
    build: async (source) => {
      const version = await readFile(join(source, 'version.txt'), 'utf8')
      const dist = join(source, 'dist', 'natsume')
      await writeText(join(dist, 'extension.airi.json'), await readFile(join(source, 'extension', 'extension.airi.json')))
      await writeText(join(dist, 'main.mjs'), `// ${version}\n`)
      await writeText(join(dist, 'capabilities.json'), '{"speech":false}')
      const raycast = join(source, 'raycast')
      await writeText(join(raycast, 'dist', 'package.json'), await readFile(join(raycast, 'package.json')))
      for (const name of ['ask-natsume', 'show-natsume'])
        await writeText(join(raycast, 'dist', `${name}.js`), `// ${name} ${version}\n`)
    },
    installRaycast: async (project, raycastDir) => {
      machine.events.push('raycast')
      if (machine.failRaycast)
        throw new Error('ray failed')
      await cp(join(project, 'dist'), raycastDir, { recursive: true })
    },
    checkEntry: async () => {
      if (machine.brokenEntry)
        throw new Error('新版的入口导入不了')
    },
    status: app.status,
    swapping: async () => {
      machine.events.push('swap')
      return true
    },
    restartAiri: async () => {
      machine.events.push('restart')
      await app.restart()
    },
    applySettings: async (values) => {
      machine.applied.push(values)
      return true
    },
    snapshot: async () => Buffer.from('png'),
  }
}

async function fixture() {
  const work = await tempDir()
  const { repo, first, second, third, aside } = await repositories(work)
  const paths: ReleasePaths = {
    state: join(work, 'state'),
    userData: join(work, 'user-data'),
    appBundle: join(work, 'AIRI.app'),
    raycastDir: join(work, 'raycast-installed'),
    supportDir: join(work, 'support'),
  }
  await mkdir(paths.userData, { recursive: true })
  await writeText(join(paths.appBundle, 'Contents', 'Resources', 'live2dcubismcore.min.js'), fakeCore())
  const speechCache = join(work, 'speech-cache')
  await mkdir(speechCache)
  const machine: Machine = {
    running: false,
    free: 100 * GIB,
    appVersion: '1.2.0',
    tests: { passed: true, url: 'https://example.com/run/1' },
    lookups: 0,
    failRaycast: false,
    cannotLoad: [],
    comesUpPartly: [],
    events: [],
    applied: [],
  }
  const installPath = join(paths.userData, 'extensions', 'v1', 'natsume')
  const configPath = join(paths.userData, 'extensions-v1.json')
  const host = fakeHost(machine, installPath)
  const warnings: string[] = []
  const log = { info: () => {}, warn: (message: string) => warnings.push(message) }
  const prepare = (commit: string) => prepareRelease({ repo, commit, paths, host, log, speechCache })
  const switchTo = (commit: string, extra: Partial<SwitchOptions> = {}) =>
    switchRelease({ repo, commit, paths, host, log, switches: { 'voice.readChat': 'off' }, ownerApprovedSkipTests: false, ...extra })
  const install = async (commit: string) => {
    await prepare(commit)
    return switchTo(commit)
  }
  /** The first install with AIRI closed, after which you open it. */
  const firstInstall = async () => {
    await install(first)
    machine.running = true
    machine.events.length = 0
  }
  const rollback = () => rollbackRelease({ paths, host, log })
  const restart = () => restartRelease({ paths, host, log })
  const manifestText = () => readFile(join(installPath, 'extension.airi.json'), 'utf8')
  const folder = async () => join(installPath, versionOf(await manifestText()))
  const main = async () => readFile(join(await folder(), 'main.mjs'), 'utf8')
  const record = async () => JSON.parse(await readFile(join(paths.state, 'record.json'), 'utf8')).current
  /** Everything that a switch may change. */
  const installed = async () => ({
    manifest: await manifestText(),
    folders: (await readdir(installPath)).sort(),
    extension: await hashTree(await folder()),
    raycast: await hashTree(paths.raycastDir),
    config: await readFile(configPath, 'utf8'),
  })
  return { work, repo, first, second, third, aside, paths, machine, warnings, installPath, configPath, prepare, switchTo, install, firstInstall, rollback, restart, folder, main, record, installed }
}

describe('the first switch, with AIRI closed', () => {
  it('puts the commit in a folder of its own, names it in the manifest, and turns on the reload', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    expect(f.machine.events).toEqual([])

    const entry = await f.switchTo(f.first)

    expect(await f.main()).toBe('// one\n')
    expect(await f.folder()).toBe(join(f.installPath, f.first))
    expect(JSON.parse(await readFile(f.configPath, 'utf8'))).toMatchObject({ enabled: ['natsume'], autoReload: ['natsume'] })
    expect(f.machine.events).toEqual(['raycast'])
    expect(entry).toMatchObject({ commit: f.first, testsSkipped: false, appVersion: '1.2.0', switchesApplied: false, picture: '没存：AIRI 没开着' })
    expect(await f.record()).toEqual(entry)
    expect(await readFile(join(f.paths.raycastDir, 'ask-natsume.js'), 'utf8')).toBe('// ask-natsume one\n')
  })
})

describe('a switch with AIRI open', () => {
  it('changes the manifest without a restart, and checks the new version', async () => {
    const f = await fixture()
    await f.firstInstall()

    const entry = await f.install(f.second)

    expect(await f.main()).toBe('// two\n')
    expect(f.machine.events).toEqual(['swap', 'raycast'])
    expect(entry.switchesApplied).toBe(true)
    expect(f.machine.applied).toEqual([{ 'voice.readChat': false }])
    expect(await readFile(entry.picture!, 'utf8')).toBe('png')
    const status = await releaseStatus(f.paths)
    expect(status).toContain(`现在装的提交：${f.second}`)
    expect(status).toContain(`上一版：${f.first}`)
    expect(status).toContain('跳过测试：否')
  })

  it('keeps only the version that runs and the one before', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.install(f.second)
    await f.install(f.third)
    expect((await readdir(f.installPath)).sort()).toEqual([f.second, f.third, 'extension.airi.json', 'previous.json'].sort())
  })

  it('installs only what is left for the commit that runs, and keeps the one before', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.install(f.second)
    f.machine.events.length = 0

    await f.switchTo(f.second)

    expect(f.machine.events).toEqual(['raycast'])
    expect(await releaseStatus(f.paths)).toContain(`上一版：${f.first}`)
  })

  it.each([
    ['nothing is installed', async (f: Awaited<ReturnType<typeof fixture>>) => {
      await rm(f.installPath, { recursive: true, force: true })
    }],
    ['she does not answer', async (f: Awaited<ReturnType<typeof fixture>>) => {
      f.machine.silent = true
    }],
    ['the official app is not told to reload her', async (f: Awaited<ReturnType<typeof fixture>>) => {
      await writeFile(f.configPath, JSON.stringify({ enabled: ['natsume'], autoReload: [], known: {} }))
    }],
  ])('asks you to quit AIRI when %s', async (_name, arrange) => {
    const f = await fixture()
    await f.firstInstall()
    await f.prepare(f.second)
    await arrange(f)

    await expect(f.switchTo(f.second)).rejects.toThrow('请自己退出 AIRI')

    expect(f.machine.events).toEqual([])
  })

  it('changes nothing when the new version cannot be imported', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.brokenEntry = true

    await expect(f.switchTo(f.second)).rejects.toThrow('导入不了')

    expect(await f.installed()).toEqual(before)
    expect(f.machine.events).toEqual([])
    expect(await readFile(join(f.paths.state, 'history.jsonl'), 'utf8')).toContain('"result":"failed"')
  })

  it('goes back without a restart when the new version comes up only partly', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.comesUpPartly = [f.second]

    await expect(f.switchTo(f.second)).rejects.toThrow('清单已经改回上一版')

    expect(await f.installed()).toEqual(before)
    expect(f.machine.events).toEqual(['swap', 'swap'])
    expect((await f.record()).commit).toBe(f.first)
  })

  it('restarts AIRI once when the official app could not load the new version', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.cannotLoad = [f.second]

    await expect(f.switchTo(f.second)).rejects.toThrow('重开了一次 AIRI')

    expect(await f.installed()).toEqual(before)
    expect(f.machine.events).toEqual(['swap', 'swap', 'restart'])
  })

  it('says to run again when only the Raycast extension fails', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.prepare(f.second)
    f.machine.failRaycast = true

    await expect(f.switchTo(f.second)).rejects.toThrow('再运行一次 switch')

    expect(await f.main()).toBe('// two\n')
    expect((await f.record()).commit).toBe(f.second)
    f.machine.failRaycast = false
    f.machine.events.length = 0
    await f.switchTo(f.second)
    expect(f.machine.events).toEqual(['raycast'])
    expect(await readFile(join(f.paths.raycastDir, 'ask-natsume.js'), 'utf8')).toBe('// ask-natsume two\n')
  })

  it('goes on from an install from before there were versions, and back to it', async () => {
    const f = await fixture()
    await writeText(join(f.installPath, 'extension.airi.json'), manifest)
    await writeText(join(f.installPath, 'main.mjs'), '// flat\n')
    await writeText(join(f.installPath, 'capabilities.json'), '{"speech":false}')
    await writeText(join(f.installPath, 'release.json'), JSON.stringify({ commit: f.first }))
    await writeText(f.configPath, JSON.stringify({ enabled: ['natsume'], autoReload: [], known: {} }))
    await f.prepare(f.first)
    await f.prepare(f.second)
    f.machine.running = true
    await expect(f.switchTo(f.second)).rejects.toThrow('请自己退出 AIRI')

    f.machine.running = false
    await f.switchTo(f.second)
    expect(await releaseStatus(f.paths)).toContain(`上一版：${f.first}`)
    f.machine.running = true
    await f.rollback()

    expect(await f.main()).toBe('// flat\n')
    expect(await releaseStatus(f.paths)).toContain(`现在装的提交：${f.first}`)
    expect(f.machine.events).not.toContain('restart')
  })
})

describe('the checks before a switch', () => {
  it('stops for a commit that is not on dev', async () => {
    const f = await fixture()
    await expect(f.prepare(f.aside)).rejects.toThrow('不在 origin/dev 上')
    await expect(releaseStatus(f.paths)).resolves.toContain('现在没有装夏目。')
  })

  it('stops for a short commit id', async () => {
    const f = await fixture()
    await expect(f.prepare(f.first.slice(0, 8))).rejects.toThrow('完整提交号')
  })

  it('stops when the official app is outside the range of the candidate', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    f.machine.appVersion = '2.0.0'
    await expect(f.switchTo(f.first)).rejects.toThrow('>=1.0.0 <2.0.0')
    await expect(f.prepare(f.second)).rejects.toThrow('>=1.0.0 <2.0.0')
    expect(f.machine.events).toEqual([])
  })

  it('stops without a passing run, and records an approved skip', async () => {
    const f = await fixture()
    f.machine.tests = { passed: false, reason: '没有跑过' }
    await f.prepare(f.first)

    await expect(f.switchTo(f.first)).rejects.toThrow('没有这个提交全套通过的记录')
    expect(f.machine.lookups).toBe(2)
    expect(f.machine.events).toEqual([])

    const entry = await f.switchTo(f.first, { ownerApprovedSkipTests: true })
    expect(entry.testsSkipped).toBe(true)
    expect(await releaseStatus(f.paths)).toContain('跳过测试：是（主人同意）')
  })

  it('installs with the pass that prepare found, when the lookup fails at switch', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    f.machine.tests = { passed: false, reason: '查不到 GitHub' }

    const entry = await f.switchTo(f.first)

    expect(f.machine.lookups).toBe(1)
    expect(entry.testsSkipped).toBe(false)
    expect(entry.testRun).toBe('https://example.com/run/1')
  })

  it('looks again at switch when prepare found no pass', async () => {
    const f = await fixture()
    f.machine.tests = { passed: false, reason: '查不到 GitHub' }
    await f.prepare(f.first)
    f.machine.tests = { passed: true, url: 'https://example.com/run/2' }

    const entry = await f.switchTo(f.first)

    expect(f.machine.lookups).toBe(2)
    expect(entry.testRun).toBe('https://example.com/run/2')
  })

  it.each([
    ['commit', 'b'.repeat(40)],
    ['url', 'https://example.com/run/9'],
    ['conclusion', 'failure'],
  ])('does not take a record whose %s was edited', async (field, value) => {
    const f = await fixture()
    await f.prepare(f.first)
    const path = join(f.paths.state, 'slots', f.first, 'passed-run.json')
    await writeText(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), [field]: value }))
    f.machine.tests = { passed: false, reason: '查不到 GitHub' }

    await expect(f.switchTo(f.first)).rejects.toThrow('查不到 GitHub')

    expect(f.machine.lookups).toBe(2)
    expect(f.warnings.join('\n')).toContain('不认')
    expect(f.machine.events).toEqual([])
  })

  it('asks for a decision on every held switch', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    await expect(f.switchTo(f.first, { switches: {} })).rejects.toThrow('voice.readChat')
    await expect(f.switchTo(f.first, { switches: { 'voice.readChat': 'on', 'no.such': 'on' } })).rejects.toThrow('no.such')
    expect(f.machine.events).toEqual([])
  })

  it('stops when a prepared file changed', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    await writeText(join(f.paths.state, 'slots', f.first, 'source', 'dist', 'natsume', 'main.mjs'), 'changed')
    await expect(f.switchTo(f.first)).rejects.toThrow('哈希对不上')
    expect(f.machine.events).toEqual([])
  })

  it('stops while another command holds the lock', async () => {
    const f = await fixture()
    await mkdir(join(f.paths.state, 'lock'), { recursive: true })
    await expect(f.prepare(f.first)).rejects.toThrow('另一条装机命令')
  })
})

describe('what stops instead of writing over something', () => {
  it.each(['raycastDir', 'installPath', 'config'] as const)('does not follow a link at %s', async (which) => {
    const f = await fixture()
    await f.install(f.first)
    await f.prepare(f.second)
    f.machine.events.length = 0
    const target = which === 'raycastDir' ? f.paths.raycastDir : which === 'installPath' ? f.installPath : f.configPath
    const elsewhere = join(f.work, 'elsewhere')
    await cp(target, elsewhere, { recursive: true })
    await rm(target, { recursive: true })
    await symlink(elsewhere, target)
    f.machine.events.length = 0

    await expect(f.switchTo(f.second)).rejects.toThrow('软链接')

    expect(f.machine.events).toEqual([])
  })

  it('stops when the disk has too little room', async () => {
    const f = await fixture()
    f.machine.free = 3 * GIB
    await expect(f.prepare(f.first)).rejects.toThrow('磁盘不够')
    f.machine.free = 100 * GIB
    await f.prepare(f.first)
    f.machine.free = GIB
    await expect(f.switchTo(f.first)).rejects.toThrow('磁盘不够')
    expect(f.machine.events).toEqual([])
  })
})

describe('rollback', () => {
  it('names the version before again with AIRI open, and can go forth again', async () => {
    const f = await fixture()
    await f.firstInstall()
    const before = await f.installed()
    await f.install(f.second)
    const config = JSON.parse(await readFile(f.configPath, 'utf8'))
    config.enabled.push('later')
    await writeFile(f.configPath, JSON.stringify(config))
    f.machine.events.length = 0

    const entry = await f.rollback()

    expect(await f.main()).toBe('// one\n')
    expect(f.machine.events).toEqual(['swap', 'raycast'])
    expect(await hashTree(f.paths.raycastDir)).toEqual(before.raycast)
    expect(JSON.parse(await readFile(f.configPath, 'utf8')).enabled).toEqual(['natsume', 'later'])
    expect(entry).toMatchObject({ commit: f.first, action: 'rollback' })
    expect(await releaseStatus(f.paths)).toContain(`上一版：${f.second}`)

    await f.rollback()
    expect(await f.main()).toBe('// two\n')
  })

  it('changes only files with AIRI closed', async () => {
    const f = await fixture()
    await f.install(f.first)
    await f.install(f.second)
    f.machine.events.length = 0
    await f.rollback()
    expect(await f.main()).toBe('// one\n')
    expect(f.machine.events).toEqual(['raycast'])
  })

  it('says clearly that there is nothing to go back to', async () => {
    const f = await fixture()
    await expect(f.rollback()).rejects.toThrow('没有上一版可退回')

    await f.install(f.first)
    f.machine.events.length = 0
    await expect(f.rollback()).rejects.toThrow('没有上一版可退回')
    expect(await f.main()).toBe('// one\n')
    expect(f.machine.events).toEqual([])
  })
})

describe('restart', () => {
  it('quits and opens AIRI when you ask, and nothing else', async () => {
    const f = await fixture()
    await f.firstInstall()
    await f.restart()
    expect(f.machine.events).toEqual(['restart'])
  })
})
