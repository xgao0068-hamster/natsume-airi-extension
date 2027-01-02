import type { ReleaseHost, ReleasePaths, SwitchOptions, TestRun } from './release'

import { execFile } from 'node:child_process'
import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { prepareRelease, releaseStatus, rollbackRelease, switchRelease } from './release'
import { hashTree } from './release-files'
import { fakeCore, tempDir, writeText } from './test-support'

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

/** An origin with two commits on `dev` and one beside it, and a clone of it. */
async function repositories(work: string) {
  const origin = join(work, 'origin')
  await writeText(join(origin, 'extension', 'extension.airi.json'), manifest)
  await writeText(join(origin, 'extension', 'settings', 'schema.json'), JSON.stringify({ 'voice.readChat': { label: '念出聊天回答', default: true } }))
  await writeText(join(origin, 'package.json'), JSON.stringify({ engines: { node: '>=22' } }))
  await writeText(join(origin, 'raycast', 'package.json'), JSON.stringify({ name: 'natsume', commands: [{ name: 'ask-natsume' }, { name: 'show-natsume' }] }))
  await git(origin, 'init', '--quiet', '--initial-branch=dev')
  const first = await commitVersion(origin, 'one')
  const second = await commitVersion(origin, 'two')
  await git(origin, 'switch', '--quiet', '-c', 'side')
  const aside = await commitVersion(origin, 'aside')
  await git(origin, 'switch', '--quiet', 'dev')
  const repo = join(work, 'repo')
  await run('git', ['clone', '--quiet', origin, repo])
  return { repo, first, second, aside }
}

interface Machine {
  running: boolean
  free: number
  appVersion: string
  tests: TestRun
  /** How often the passed run was looked up. */
  lookups: number
  /** Makes the Raycast step fail after it has already written something. */
  failRaycast: boolean
  busy?: string
  /** What the extension says it took over after a start. */
  movedAfterStart: string[]
  /** She stopped: she does not answer. */
  silent?: boolean
  fixedTime: boolean
  events: string[]
  applied: Array<Record<string, boolean>>
}

function fakeHost(machine: Machine): ReleaseHost {
  let ticks = 0
  let moved = ['voice', 'listen']
  return {
    now: () => new Date(NOW + (machine.fixedTime ? 0 : ++ticks * 1000)),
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
      if (machine.failRaycast) {
        await writeText(join(raycastDir, 'ask-natsume.js'), 'half written')
        throw new Error('ray failed')
      }
      await cp(join(project, 'dist'), raycastDir, { recursive: true })
    },
    checkQuiet: async () => {
      if (machine.busy)
        throw new Error(machine.busy)
    },
    quitWhenQuiet: async () => {
      machine.events.push('quit')
      machine.running = false
    },
    startAiri: async () => {
      machine.events.push('start')
      machine.running = true
      moved = machine.movedAfterStart
    },
    partsUp: async () => machine.running && !machine.silent ? moved : undefined,
    applySettings: async (values) => {
      machine.applied.push(values)
      return true
    },
    snapshot: async () => Buffer.from('png'),
  }
}

async function fixture() {
  const work = await tempDir()
  const { repo, first, second, aside } = await repositories(work)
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
    running: true,
    free: 100 * GIB,
    appVersion: '1.2.0',
    tests: { passed: true, url: 'https://example.com/run/1' },
    lookups: 0,
    failRaycast: false,
    movedAfterStart: ['voice', 'listen'],
    fixedTime: false,
    events: [],
    applied: [],
  }
  const host = fakeHost(machine)
  const warnings: string[] = []
  const log = { info: () => {}, warn: (message: string) => warnings.push(message) }
  const installPath = join(paths.userData, 'extensions', 'v1', 'natsume')
  const configPath = join(paths.userData, 'extensions-v1.json')
  const prepare = (commit: string) => prepareRelease({ repo, commit, paths, host, log, speechCache })
  const switchTo = (commit: string, extra: Partial<SwitchOptions> = {}) =>
    switchRelease({ repo, commit, paths, host, log, switches: { 'voice.readChat': 'off' }, ownerApprovedSkipTests: false, ...extra })
  const install = async (commit: string) => {
    await prepare(commit)
    return switchTo(commit)
  }
  const rollback = () => rollbackRelease({ paths, host, log })
  const main = () => readFile(join(installPath, 'main.mjs'), 'utf8')
  const record = async () => JSON.parse(await readFile(join(paths.state, 'record.json'), 'utf8')).current
  /** Everything that a switch may change. */
  const installed = async () => ({
    extension: await hashTree(installPath),
    raycast: await hashTree(paths.raycastDir),
    config: await readFile(configPath, 'utf8'),
  })
  return { work, repo, first, second, aside, paths, machine, warnings, installPath, configPath, prepare, switchTo, install, rollback, main, record, installed }
}

describe('a normal switch', () => {
  it('installs the prepared commit, records it, and checks it after the start', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    expect(f.machine.events).toEqual([])

    const entry = await f.switchTo(f.first)

    expect(await f.main()).toBe('// one\n')
    expect(f.machine.events).toEqual(['quit', 'raycast', 'start'])
    expect(entry).toMatchObject({ commit: f.first, testsSkipped: false, appVersion: '1.2.0', takeover: '各部分都起来了（2 个）', switchesApplied: true })
    expect(await readFile(entry.picture!, 'utf8')).toBe('png')
    expect(f.machine.applied).toEqual([{ 'voice.readChat': false }])
    expect(await f.record()).toEqual(entry)
    expect(JSON.parse(await readFile(f.configPath, 'utf8')).enabled).toEqual(['natsume'])
    expect(await readFile(join(f.paths.raycastDir, 'ask-natsume.js'), 'utf8')).toBe('// ask-natsume one\n')
  })

  it('keeps a copy of the replaced version and says so in status', async () => {
    const f = await fixture()
    await f.install(f.first)
    const before = await f.installed()

    const entry = await f.install(f.second)

    expect(await hashTree(join(entry.backup!, 'extension'))).toEqual(before.extension)
    expect(await hashTree(join(entry.backup!, 'raycast'))).toEqual(before.raycast)
    expect(await readFile(join(entry.backup!, 'extensions-v1.json'), 'utf8')).toBe(before.config)
    const status = await releaseStatus(f.paths)
    expect(status).toContain(`现在装的提交：${f.second}`)
    expect(status).toContain(`上一版：${f.first}`)
    expect(status).toContain(`备份在：${entry.backup}`)
    expect(status).toContain('跳过测试：否')
  })

  it('only places files when AIRI is closed, and does not open it', async () => {
    const f = await fixture()
    f.machine.running = false

    const entry = await f.install(f.first)

    expect(f.machine.events).toEqual(['raycast'])
    expect(await f.main()).toBe('// one\n')
    expect(entry.takeover).toContain('没核对')
    expect(entry.picture).toContain('没存')
    expect(entry.switchesApplied).toBe(false)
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

  it('changes nothing when now is no time for it', async () => {
    const f = await fixture()
    await f.install(f.first)
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.busy = 'osu!'
    f.machine.events.length = 0

    await expect(f.switchTo(f.second)).rejects.toThrow('osu!')

    expect(await f.installed()).toEqual(before)
    expect(f.machine.events).toEqual([])
  })

  it('stops while another command holds the lock', async () => {
    const f = await fixture()
    await mkdir(join(f.paths.state, 'lock'), { recursive: true })
    await expect(f.prepare(f.first)).rejects.toThrow('另一条装机命令')
  })
})

describe('what stops instead of writing over something', () => {
  it('does not write into a backup folder that exists', async () => {
    const f = await fixture()
    await f.install(f.first)
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.fixedTime = true
    const taken = join(f.paths.state, 'backups', `20300101T120000Z-${f.first.slice(0, 12)}`)
    await writeText(join(taken, 'keep'), 'mine')

    await expect(f.switchTo(f.second)).rejects.toThrow('备份目录已经存在')

    expect(await readdir(taken)).toEqual(['keep'])
    expect(await f.installed()).toEqual(before)
  })

  it.each(['raycastDir', 'installPath', 'config'] as const)('does not follow a link at %s', async (which) => {
    const f = await fixture()
    await f.install(f.first)
    await f.prepare(f.second)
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

describe('a switch that fails half way', () => {
  it('puts the extension, the Raycast extension, and the config back', async () => {
    const f = await fixture()
    await f.install(f.first)
    await writeFile(f.configPath, `${await readFile(f.configPath, 'utf8')}\n`)
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.failRaycast = true
    f.machine.events.length = 0

    // The Raycast step runs after the extension and the config were already changed.
    await expect(f.switchTo(f.second)).rejects.toThrow('已退回原来的版本')

    expect(await f.installed()).toEqual(before)
    expect(f.machine.events).toEqual(['quit', 'raycast', 'start'])
    expect((await f.record()).commit).toBe(f.first)
    expect(await releaseStatus(f.paths)).not.toContain('注意：上次换到一半被打断了。先运行 rollback。')
    expect(await readFile(join(f.paths.state, 'history.jsonl'), 'utf8')).toContain('"result":"failed"')
  })

  it('leaves nothing behind when the first install fails', async () => {
    const f = await fixture()
    await f.prepare(f.first)
    f.machine.failRaycast = true

    await expect(f.switchTo(f.first)).rejects.toThrow('已退回原来的版本')

    await expect(readdir(f.installPath)).rejects.toThrow('ENOENT')
    await expect(readdir(f.paths.raycastDir)).rejects.toThrow('ENOENT')
    await expect(readFile(f.configPath)).rejects.toThrow('ENOENT')
  })

  it('changes nothing when she stops before the parts are read', async () => {
    const f = await fixture()
    await f.install(f.first)
    await f.prepare(f.second)
    const before = await f.installed()
    f.machine.silent = true
    f.machine.events.length = 0

    await expect(f.switchTo(f.second)).rejects.toThrow('读不到现在起来了哪些部分')

    expect(await f.installed()).toEqual(before)
    expect(f.machine.events).toEqual([])
  })

  it('does not roll back by itself when the check after the start fails', async () => {
    const f = await fixture()
    await f.install(f.first)
    await f.prepare(f.second)
    f.machine.movedAfterStart = ['voice']

    await expect(f.switchTo(f.second)).rejects.toThrow('rollback')

    expect(await f.main()).toBe('// two\n')
    expect(await f.record()).toMatchObject({ commit: f.second, takeover: '这些部分没起来：listen' })
  })
})

describe('rollback', () => {
  it('goes back to the version before, keeps other config entries, and can install again', async () => {
    const f = await fixture()
    await f.install(f.first)
    const before = await f.installed()
    await f.install(f.second)
    const config = JSON.parse(await readFile(f.configPath, 'utf8'))
    config.enabled.push('later')
    await writeFile(f.configPath, JSON.stringify(config))

    const entry = await f.rollback()

    expect(await f.main()).toBe('// one\n')
    expect(await hashTree(f.paths.raycastDir)).toEqual(before.raycast)
    expect(JSON.parse(await readFile(f.configPath, 'utf8')).enabled).toEqual(['natsume', 'later'])
    expect(entry).toMatchObject({ commit: f.first, action: 'rollback' })
    expect(await releaseStatus(f.paths)).toContain('上一版：没有')

    await f.switchTo(f.second)
    expect(await f.main()).toBe('// two\n')
    expect(await releaseStatus(f.paths)).toContain(`上一版：${f.first}`)
  })

  it('says clearly that there is nothing to go back to', async () => {
    const f = await fixture()
    await expect(f.rollback()).rejects.toThrow('没有上一版可退回')

    await f.install(f.first)
    f.machine.events.length = 0
    await expect(f.rollback()).rejects.toThrow('之前没有夏目')
    expect(await f.main()).toBe('// one\n')
    expect(f.machine.events).toEqual([])
  })

  it('keeps the older version as the one before when the same commit is installed again', async () => {
    const f = await fixture()
    await f.install(f.first)
    await f.install(f.second)
    await f.switchTo(f.second)
    expect(await releaseStatus(f.paths)).toContain(`上一版：${f.first}`)
  })
})
