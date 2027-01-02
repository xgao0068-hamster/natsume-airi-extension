/**
 * The four release commands of a Mac: prepare a candidate commit, switch to it, show what is installed,
 * and go back to the version before.
 *
 * Everything that asks or changes the machine outside of files goes through `ReleaseHost`, so the tests
 * run with a fake host in a temporary directory. The extension itself is placed only by `installExtension`.
 */
import type { Logger } from './install'
import type { RunningState } from './running'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, chmod, copyFile, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import semver from 'semver'

import { MANIFEST_FILE_NAME } from '../../extension/shared/identity'
import { lstatOrUndefined } from './fs-util'
import { hostPaths, inspectExtensionFolder, InstallError, installExtension } from './install'
import { locateCubismCore } from './cubism-core'
import { assertNotLink, copyFolder, hashTree, missingOrChanged, moveAside, readJson, sameTree, writeJson } from './release-files'
import type { TreeHashes } from './release-files'

const run = promisify(execFile)
const GIB = 1024 ** 3

export const PREPARE_FREE_BYTES = 4 * GIB
export const SWITCH_FREE_BYTES = 2 * GIB
/** The file in a built folder that says which commit it is. */
export const STAMP_FILE = 'release.json'
const CONFIG_NAME = 'extensions-v1.json'
const HELD_FILE = 'scripts/held-switches.json'
const OWN_HELD_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'held-switches.json')
/** How long a new AIRI may take to load the extension: this many looks, this far apart. */
const TAKEOVER_LOOKS = 36
const LOOK_MS = 2000
const PICTURE_LOOKS = 10

export interface ReleasePaths {
  /** Prepared candidates, backups, and the install record. */
  state: string
  userData: string
  appBundle: string
  /** The folder of the installed Raycast extension. */
  raycastDir: string
  /** The folder of the extension with the control socket and the file `moved`. */
  supportDir: string
}

export type TestRun = { passed: true, url: string } | { passed: false, reason: string }

export interface QuietTarget {
  userData: string
  appBundle: string
}

export interface ReleaseHost {
  now: () => Date
  sleep: (ms: number) => Promise<void>
  nodeVersion: string
  freeBytes: (directory: string) => Promise<number>
  appVersion: (appBundle: string) => Promise<string>
  probe: (userData: string) => Promise<RunningState>
  /** Whether the full checks of this commit passed. A lookup that fails is not a pass. */
  testRun: (repo: string, commit: string) => Promise<TestRun>
  /** Installs the dependencies and builds `dist/natsume` and `raycast/dist` in an exported tree. */
  build: (sourceDir: string, logDir: string, speechCache: string) => Promise<void>
  /** Registers the Raycast extension of an exported tree in `raycastDir`. */
  installRaycast: (projectDir: string, raycastDir: string, logFile: string) => Promise<void>
  /** Throws when now is no time to change her. With AIRI closed only the checks outside AIRI run. */
  checkQuiet: (target: QuietTarget, running: boolean) => Promise<void>
  /** Watches a little longer, then asks AIRI to quit. Throws without asking when something starts. */
  quitWhenQuiet: (target: QuietTarget) => Promise<void>
  startAiri: (target: QuietTarget) => Promise<void>
  /** What the running extension took over. `undefined` when it does not answer. */
  movedStatus: () => Promise<string[] | undefined>
  applySettings: (values: Record<string, boolean>) => Promise<boolean>
  /** A picture of her own window, as PNG. `undefined` when the extension cannot give one. */
  snapshot: () => Promise<Buffer | undefined>
}

export type SwitchChoice = 'on' | 'off'

export interface InstallEntry {
  /** `null`: the version before this tool, whose commit nobody wrote down. */
  commit: string | null
  installedAt: string
  action: 'switch' | 'rollback'
  testsSkipped: boolean
  testRun?: string
  appVersion: string
  /** The backup of the version before this one. */
  backup?: string
  /** After a rollback: the copy of the version that was taken out. */
  replaced?: string
  switches?: Record<string, SwitchChoice>
  switchesApplied?: boolean
  takeover?: string
  picture?: string
}

interface BackupMeta {
  createdAt: string
  commit: string | null
  testsSkipped: boolean
  /** The backup of the version before the one that is saved here. */
  parent?: string
  had: { extension: boolean, raycast: boolean, hostConfig: boolean }
}

interface Prepared {
  commit: string
  preparedAt: string
  dist: TreeHashes
  raycast: TreeHashes
}

interface Pending {
  commit: string | null
  backup: string
  startedAt: string
}

interface Common {
  paths: ReleasePaths
  host: ReleaseHost
  log: Logger
}

export interface PrepareOptions extends Common {
  repo: string
  commit: string
  speechCache: string
}

export interface SwitchOptions extends Common {
  repo: string
  commit: string
  switches: Record<string, SwitchChoice>
  /** The owner agreed to install a commit without a record of passed checks. */
  ownerApprovedSkipTests: boolean
  createUserData?: boolean
}

const short = (commit: string | null | undefined): string => commit ? commit.slice(0, 12) : '未记录'
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
const stateFiles = (state: string) => ({
  slots: join(state, 'slots'),
  backups: join(state, 'backups'),
  pictures: join(state, 'pictures'),
  record: join(state, 'record.json'),
  history: join(state, 'history.jsonl'),
  pending: join(state, 'pending.json'),
  lock: join(state, 'lock'),
})

function timeStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

async function git(repo: string, args: string[]): Promise<string> {
  try {
    return (await run('git', ['-C', repo, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout
  }
  catch (error) {
    throw new InstallError(`git ${args[0]} 失败：${message(error)}`)
  }
}

function requireFullCommit(commit: string): void {
  if (!/^[0-9a-f]{40}$/.test(commit))
    throw new InstallError(`--commit 要写 40 位的完整提交号，不能是 ${commit || '空的'}。`)
}

async function requireOnDev(repo: string, commit: string): Promise<void> {
  try {
    await run('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, 'refs/remotes/origin/dev'])
  }
  catch {
    throw new InstallError(`提交 ${short(commit)} 不在 origin/dev 上，没有装。`)
  }
}

async function candidateJson<T>(repo: string, commit: string, path: string): Promise<T> {
  return JSON.parse(await git(repo, ['show', `${commit}:${path}`])) as T
}

/** The official app and Node must be in the ranges that the candidate itself declares. */
async function requireRuntimes(repo: string, commit: string, host: ReleaseHost, appBundle: string): Promise<string> {
  const manifest = await candidateJson<{ engines: { airi: string } }>(repo, commit, `extension/${MANIFEST_FILE_NAME}`)
  const appVersion = await requireAppVersion(host, appBundle, manifest.engines.airi)
  const packageJson = await candidateJson<{ engines?: { node?: string } }>(repo, commit, 'package.json')
  const node = packageJson.engines?.node ?? '*'
  if (!semver.satisfies(host.nodeVersion, node))
    throw new InstallError(`Node 是 ${host.nodeVersion}，这个提交要 ${node}。`)
  return appVersion
}

async function requireAppVersion(host: ReleaseHost, appBundle: string, range: string): Promise<string> {
  const version = await host.appVersion(appBundle)
  if (!semver.satisfies(version, range))
    throw new InstallError(`官方 AIRI 是 ${version}，这个版本的夏目只支持 ${range}，没有装。`)
  return version
}

/** The folder of a path that exists, to ask how much room its volume has. */
async function existingParent(path: string): Promise<string> {
  let current = path
  while (!await lstatOrUndefined(current))
    current = dirname(current)
  return current
}

async function requireSpace(host: ReleaseHost, directories: string[], bytes: number): Promise<void> {
  for (const directory of directories) {
    const free = await host.freeBytes(await existingParent(directory))
    if (free < bytes)
      throw new InstallError(`磁盘不够：${directory} 所在的盘只剩 ${(free / GIB).toFixed(1)} GiB，至少要 ${bytes / GIB} GiB。`)
  }
}

async function withLock<T>(state: string, work: () => Promise<T>): Promise<T> {
  await assertNotLink(state)
  await mkdir(state, { recursive: true, mode: 0o700 })
  const { lock } = stateFiles(state)
  try {
    await mkdir(lock)
  }
  catch {
    throw new InstallError(`另一条装机命令正在跑。确认没有之后（比如上次被强行中断），删掉空目录 ${lock} 再试。`)
  }
  try {
    return await work()
  }
  finally {
    await rmdir(lock).catch(() => {})
  }
}

// --- prepare ---------------------------------------------------------------------------------------

async function verifyPrepared(slot: string, commit: string): Promise<Prepared> {
  await assertNotLink(slot)
  const prepared = await readJson<Prepared>(join(slot, 'prepared.json'))
  if (!prepared || prepared.commit !== commit)
    throw new InstallError(`提交 ${short(commit)} 还没有准备好。先运行 prepare。`)
  const source = join(slot, 'source')
  const dist = await hashTree(join(source, 'dist', 'natsume'))
  const raycast = await hashTree(join(source, 'raycast', 'dist'))
  const changed = [
    ...missingOrChanged(prepared.dist, dist),
    ...missingOrChanged(dist, prepared.dist),
    ...missingOrChanged(prepared.raycast, raycast),
    ...missingOrChanged(raycast, prepared.raycast),
  ]
  if (changed.length > 0)
    throw new InstallError(`准备好的文件在准备之后变了（${changed.slice(0, 5).join('、')}），哈希对不上。删掉 ${slot} 重新 prepare。`)
  return prepared
}

async function requireRaycastCommands(projectDir: string): Promise<void> {
  const packageJson = await readJson<{ commands?: Array<{ name: string }> }>(join(projectDir, 'package.json'))
  for (const { name } of packageJson?.commands ?? []) {
    const built = await lstatOrUndefined(join(projectDir, 'dist', `${name}.js`))
    if (!built?.isFile() || built.size === 0)
      throw new InstallError(`Raycast 扩展少了命令 ${name} 的构建产物。`)
  }
  if (!packageJson?.commands?.length)
    throw new InstallError('Raycast 扩展的 package.json 里没有命令。')
}

/** Exports, builds, and hashes one commit. It does not touch the running app or what is installed. */
export async function prepareRelease(options: PrepareOptions): Promise<{ slot: string, testRun: TestRun }> {
  const { repo, commit, paths, host, log, speechCache } = options
  requireFullCommit(commit)
  return withLock(paths.state, async () => {
    await git(repo, ['fetch', '--quiet', 'origin', 'dev'])
    await requireOnDev(repo, commit)
    await requireRuntimes(repo, commit, host, paths.appBundle)
    await requireSpace(host, [paths.state], PREPARE_FREE_BYTES)
    if (!(await lstatOrUndefined(speechCache))?.isDirectory())
      throw new InstallError(`语音依赖缓存目录不存在：${speechCache}。用 --speech-cache 指定已经备好的缓存。`)
    const core = await locateCubismCore(paths.appBundle)
    if (!core.found)
      throw new InstallError(`在 ${paths.appBundle} 里没有找到 Live2D Cubism Core。`)

    const slot = join(stateFiles(paths.state).slots, commit)
    await assertNotLink(slot)
    if (await lstatOrUndefined(join(slot, 'prepared.json'))) {
      await verifyPrepared(slot, commit)
      log.info('这个提交已经准备好了，哈希核对通过。')
    }
    else {
      if (await lstatOrUndefined(slot))
        throw new InstallError(`${slot} 是上次没准备完的目录。看过日志后删掉它，再运行 prepare。`)
      try {
        await buildSlot(slot, options)
      }
      catch (error) {
        const failed = `${slot}.failed-${timeStamp(host.now())}`
        if (await lstatOrUndefined(slot))
          await moveAside(slot, failed)
        throw new InstallError(`准备失败：${message(error)}\n日志在 ${failed}。`)
      }
    }
    const testRun = await passedRun(options, repo, slot, commit)
    if (testRun.passed)
      log.info(`这个提交的全套通过：${testRun.url}`)
    else
      log.warn(`没有这个提交全套通过的记录（${testRun.reason}）。switch 会停下。`)
    return { slot, testRun }
  })
}

async function buildSlot(slot: string, { repo, commit, host, log, speechCache }: PrepareOptions): Promise<void> {
  const source = join(slot, 'source')
  await mkdir(source, { recursive: true, mode: 0o700 })
  const archive = join(slot, 'source.tar')
  await git(repo, ['archive', '--format=tar', '-o', archive, commit])
  await run('tar', ['-xf', archive, '-C', source])
  await rm(archive)

  log.info('装依赖并打包，要几分钟。')
  await host.build(source, slot, speechCache)
  const dist = join(source, 'dist', 'natsume')
  await writeFile(join(dist, STAMP_FILE), `${JSON.stringify({ commit })}\n`)
  // The checks of the installer, before anything on the machine changes.
  await inspectExtensionFolder(dist)
  await requireRaycastCommands(join(source, 'raycast'))
  const prepared: Prepared = {
    commit,
    preparedAt: host.now().toISOString(),
    dist: await hashTree(dist),
    raycast: await hashTree(join(source, 'raycast', 'dist')),
  }
  await writeJson(join(slot, 'prepared.json'), prepared)
  log.info(`打包完成。stage.js 的 SHA-256：${prepared.dist['stage/stage.js'] ?? '没有这个文件'}`)
}

// --- the passed run --------------------------------------------------------------------------------

/** Tells an edit by hand apart. It is no protection against someone who can write the file. */
const runDigest = (commit: string, url: string, conclusion: string): string =>
  createHash('sha256').update(JSON.stringify([commit, url, conclusion])).digest('hex')

/**
 * A commit that passed once has passed: the first pass is written into the slot, and a later run that
 * fails does not take it back. Without a record that fits, this asks the host.
 */
async function passedRun({ host, log }: Common, repo: string, slot: string, commit: string): Promise<TestRun> {
  const path = join(slot, 'passed-run.json')
  const saved = await readJson<{ commit: string, url: string, conclusion: string, sha256: string }>(path).catch(() => null)
  if (saved?.commit === commit && saved.conclusion === 'success' && saved.sha256 === runDigest(commit, saved.url, saved.conclusion))
    return { passed: true, url: saved.url }
  if (saved !== undefined)
    log.warn(`${path} 对不上，不认，重新查。`)
  const found = await host.testRun(repo, commit)
  if (found.passed && found.url)
    await writeJson(path, { commit, url: found.url, conclusion: 'success', sha256: runDigest(commit, found.url, 'success') })
  return found
}

// --- held switches ---------------------------------------------------------------------------------

type HeldList = Record<string, { default: boolean }>

/** The switches that are in the candidate but that the owner put aside, from this checkout and the candidate. */
async function heldSwitches(repo: string, commit: string): Promise<Array<{ key: string, label: string, default: boolean }>> {
  const own = await readJson<HeldList>(OWN_HELD_FILE) ?? {}
  const theirs = await candidateJson<HeldList>(repo, commit, HELD_FILE).catch(() => ({} as HeldList))
  const schema = await candidateJson<Record<string, { label?: string, default?: unknown }>>(repo, commit, 'extension/settings/schema.json')
  return Object.keys({ ...own, ...theirs }).flatMap((key) => {
    const item = schema[key]
    return item ? [{ key, label: item.label ?? key, default: item.default === true }] : []
  })
}

async function requireChoices(repo: string, commit: string, switches: Record<string, SwitchChoice>): Promise<void> {
  const held = await heldSwitches(repo, commit)
  const unknown = Object.keys(switches).filter(key => !held.some(item => item.key === key))
  if (unknown.length > 0)
    throw new InstallError(`这些开关不在搁置清单里：${unknown.join('、')}。`)
  const undecided = held.filter(item => !switches[item.key])
  if (undecided.length > 0) {
    const lines = undecided.map(item => `  ${item.key}（${item.label}，默认${item.default ? '开' : '关'}）：--switch ${item.key}=on 或 ${item.key}=off`)
    throw new InstallError(`这个版本里有搁置的开关，装之前要逐个决定：\n${lines.join('\n')}`)
  }
}

// --- backup and restore ----------------------------------------------------------------------------

async function stampOf(installPath: string): Promise<string | undefined> {
  return (await readJson<{ commit?: string }>(join(installPath, STAMP_FILE)).catch(() => undefined))?.commit
}

async function assertTargets(paths: ReleasePaths): Promise<void> {
  const { installPath, configPath } = hostPaths(paths.userData)
  for (const path of [installPath, configPath, paths.raycastDir]) {
    await assertNotLink(path)
  }
  for (const path of [installPath, paths.raycastDir]) {
    const stats = await lstatOrUndefined(path)
    if (stats && !stats.isDirectory())
      throw new InstallError(`${path} 不是目录，装机命令不会动它。`)
  }
}

/** Copies the installed extension and the Raycast extension into a new folder. The config comes later. */
async function makeBackup(paths: ReleasePaths, host: ReleaseHost, record: InstallEntry | undefined): Promise<{ directory: string, meta: BackupMeta }> {
  const { installPath } = hostPaths(paths.userData)
  const stamp = await stampOf(installPath)
  const commit = stamp ?? null
  const { backups } = stateFiles(paths.state)
  await assertNotLink(backups)
  await mkdir(backups, { recursive: true, mode: 0o700 })
  const directory = join(backups, `${timeStamp(host.now())}-${commit ? commit.slice(0, 12) : 'unrecorded'}`)
  try {
    await mkdir(directory, { mode: 0o700 })
  }
  catch {
    throw new InstallError(`备份目录已经存在：${directory}。为了不覆盖它，这里停下。`)
  }
  const meta: BackupMeta = {
    createdAt: host.now().toISOString(),
    commit,
    testsSkipped: record?.commit === commit ? record.testsSkipped : false,
    ...(record?.backup ? { parent: record.backup } : {}),
    had: { extension: false, raycast: false, hostConfig: false },
  }
  for (const [name, path] of [['extension', installPath], ['raycast', paths.raycastDir]] as const) {
    if (!await lstatOrUndefined(path))
      continue
    await copyFolder(path, join(directory, name))
    if (!await sameTree(path, join(directory, name)))
      throw new InstallError(`备份和原件对不上：${path}。`)
    meta.had[name] = true
  }
  await writeJson(join(directory, 'meta.json'), meta)
  return { directory, meta }
}

/** AIRI writes the config when it quits, so it is saved after that. */
async function saveConfig(paths: ReleasePaths, backup: { directory: string, meta: BackupMeta }): Promise<void> {
  const { configPath } = hostPaths(paths.userData)
  if (await lstatOrUndefined(configPath)) {
    await copyFile(configPath, join(backup.directory, CONFIG_NAME))
    backup.meta.had.hostConfig = true
  }
  await writeJson(join(backup.directory, 'meta.json'), backup.meta)
}

/** Puts one folder back as it is in the backup. What is there now goes into `failed/`, never away. */
async function restoreFolder(saved: string | undefined, target: string, aside: string): Promise<void> {
  if (saved && await sameTree(saved, target))
    return
  if (await lstatOrUndefined(target))
    await moveAside(target, aside)
  if (saved)
    await copyFolder(saved, target)
}

/** Puts back exactly what the backup holds. Only for a run during which AIRI stayed closed. */
async function restoreExactly(paths: ReleasePaths, backup: { directory: string, meta: BackupMeta }): Promise<void> {
  const { installPath, configPath } = hostPaths(paths.userData)
  const { directory, meta } = backup
  const failed = join(directory, 'failed')
  await restoreFolder(meta.had.extension ? join(directory, 'extension') : undefined, installPath, join(failed, 'extension'))
  await restoreFolder(meta.had.raycast ? join(directory, 'raycast') : undefined, paths.raycastDir, join(failed, 'raycast'))
  if (meta.had.hostConfig) {
    const temporary = `${configPath}.restore.tmp`
    await copyFile(join(directory, CONFIG_NAME), temporary)
    await chmod(temporary, (await lstatOrUndefined(join(directory, CONFIG_NAME)))!.mode & 0o777)
    await rename(temporary, configPath)
  }
  else if (await lstatOrUndefined(configPath)) {
    await moveAside(configPath, join(failed, CONFIG_NAME))
  }
}

async function requireRaycastMatches(expected: TreeHashes, raycastDir: string): Promise<void> {
  // Source maps may hold the path of the folder that was built, so they are not compared.
  const wanted = Object.fromEntries(Object.entries(expected).filter(([name]) => !name.endsWith('.map')))
  const differ = missingOrChanged(wanted, await hashTree(raycastDir))
  if (differ.length > 0)
    throw new InstallError(`装好的 Raycast 扩展和准备好的对不上：${differ.slice(0, 5).join('、')}。`)
}

// --- after AIRI is back ----------------------------------------------------------------------------

/** The items that the file `moved` asks for. */
async function requestedItems(supportDir: string): Promise<string[]> {
  const text = await readFile(join(supportDir, 'moved'), 'utf8').catch(() => '')
  return text.split('\n').map(line => line.trim()).filter(Boolean)
}

async function waitTakeover(host: ReleaseHost, expected: string[]): Promise<{ ok: boolean, text: string }> {
  let seen: string[] | undefined
  let missing = expected
  for (let look = 0; look < TAKEOVER_LOOKS; look++) {
    seen = await host.movedStatus() ?? seen
    missing = expected.filter(item => !seen?.includes(item))
    if (seen && missing.length === 0)
      return { ok: true, text: `接管项对上了（${expected.length} 项）` }
    await host.sleep(LOOK_MS)
  }
  return { ok: false, text: seen ? `接管项少了：${missing.join('、')}` : '扩展的控制口一直没有回答' }
}

async function savePicture(paths: ReleasePaths, host: ReleaseHost, commit: string | null): Promise<string> {
  try {
    for (let look = 0; look < PICTURE_LOOKS; look++) {
      const png = await host.snapshot()
      if (png) {
        const path = join(stateFiles(paths.state).pictures, `${timeStamp(host.now())}-${commit?.slice(0, 12) ?? 'unrecorded'}.png`)
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        await writeFile(path, png, { flag: 'wx', mode: 0o600 })
        return path
      }
      await host.sleep(LOOK_MS)
    }
    return '没存：扩展没有给出她窗口的画面（装的版本还不支持，或她没显示出来）'
  }
  catch (error) {
    return `没存：${message(error)}`
  }
}

async function applyChoices(host: ReleaseHost, switches: Record<string, SwitchChoice>): Promise<boolean> {
  const values = Object.fromEntries(Object.entries(switches).map(([key, choice]) => [key, choice === 'on']))
  for (let look = 0; look < PICTURE_LOOKS; look++) {
    if (await host.applySettings(values).catch(() => false))
      return true
    await host.sleep(LOOK_MS)
  }
  return false
}

// --- the change itself -----------------------------------------------------------------------------

interface Change {
  paths: ReleasePaths
  host: ReleaseHost
  log: Logger
  commit: string | null
  /** Places the new files. AIRI is closed while it runs. */
  place: () => Promise<void>
  record: InstallEntry | undefined
}

async function waitClosed(host: ReleaseHost, userData: string): Promise<void> {
  for (let look = 0; look < 25; look++) {
    if ((await host.probe(userData)).state === 'closed')
      return
    await host.sleep(1000)
  }
  throw new InstallError('请 AIRI 退出后它还开着。这次什么都没有改，请看看它有没有弹窗。')
}

/**
 * Backs up, closes AIRI when it runs, places the files, and puts everything back when that fails.
 * AIRI stays closed on return when it was closed on entry.
 */
async function changeInstalled(change: Change): Promise<{ backup: string, previousCommit: string | null, wasRunning: boolean, expected: string[] }> {
  const { paths, host, log, place, record, commit } = change
  const target: QuietTarget = { userData: paths.userData, appBundle: paths.appBundle }
  await assertTargets(paths)
  const state = await host.probe(paths.userData)
  if (state.state === 'unknown')
    throw new InstallError(`无法确认 AIRI 是否开着（${state.reason}），这次什么都没有改。`)
  const wasRunning = state.state === 'running'
  await host.checkQuiet(target, wasRunning)
  // What the old version took over is what the new one has to take over.
  const expected = (wasRunning ? await host.movedStatus() : undefined) ?? await requestedItems(paths.supportDir)
  const backup = await makeBackup(paths, host, record)
  log.info(`已备份到 ${backup.directory}`)
  if (wasRunning) {
    await host.quitWhenQuiet(target)
    await waitClosed(host, paths.userData)
  }

  const { pending } = stateFiles(paths.state)
  let touched = false
  try {
    await saveConfig(paths, backup)
    await writeJson(pending, { commit, backup: backup.directory, startedAt: host.now().toISOString() } satisfies Pending)
    touched = true
    await place()
  }
  catch (error) {
    if (touched) {
      try {
        await restoreExactly(paths, backup)
      }
      catch (restoreError) {
        throw new InstallError(`换到一半失败（${message(error)}），自动退回也失败了（${message(restoreError)}）。AIRI 先不要打开。备份在 ${backup.directory}，查明原因后运行 rollback。`)
      }
      await rm(pending, { force: true })
    }
    if (wasRunning)
      await host.startAiri(target)
    throw new InstallError(`换到一半失败，已退回原来的版本：${message(error)}`)
  }
  return { backup: backup.directory, previousCommit: backup.meta.commit, wasRunning, expected }
}

/** Starts AIRI again and checks what can only be checked with it running. It returns the entry with the results. */
async function afterChange(
  paths: ReleasePaths,
  host: ReleaseHost,
  entry: InstallEntry,
  wasRunning: boolean,
  expected: string[],
): Promise<{ entry: InstallEntry, ok: boolean }> {
  if (!wasRunning) {
    return {
      entry: { ...entry, ...(entry.switches ? { switchesApplied: false } : {}), takeover: '没核对：换的时候 AIRI 没开着', picture: '没存：AIRI 没开着' },
      ok: true,
    }
  }
  let takeover: { ok: boolean, text: string }
  try {
    await host.startAiri({ userData: paths.userData, appBundle: paths.appBundle })
    takeover = await waitTakeover(host, expected)
    // The socket is the same for every profile, so also look that it is this profile that runs.
    if (takeover.ok && (await host.probe(paths.userData)).state !== 'running')
      takeover = { ok: false, text: `AIRI 没有用 ${paths.userData} 打开` }
  }
  catch (error) {
    takeover = { ok: false, text: `AIRI 没有打开：${message(error)}` }
  }
  const applied = entry.switches ? { switchesApplied: takeover.ok && await applyChoices(host, entry.switches) } : {}
  const picture = takeover.ok ? await savePicture(paths, host, entry.commit) : '没存：接管项没对上'
  return { entry: { ...entry, ...applied, takeover: takeover.text, picture }, ok: takeover.ok }
}

async function writeHistory(state: string, line: Record<string, unknown>): Promise<void> {
  await appendFile(stateFiles(state).history, `${JSON.stringify(line)}\n`, { mode: 0o600 })
}

async function readRecord(state: string): Promise<InstallEntry | undefined> {
  return (await readJson<{ current?: InstallEntry }>(stateFiles(state).record))?.current
}

function report(log: Logger, entry: InstallEntry): void {
  log.info(`现在装的是 ${short(entry.commit)}。${entry.takeover ?? ''}`)
  log.info(`她窗口的图：${entry.picture}`)
  if (entry.switches) {
    const list = Object.entries(entry.switches).map(([key, choice]) => `${key}=${choice}`).join('、')
    if (entry.switchesApplied)
      log.info(`开关已经按你的决定设好：${list}`)
    else
      log.warn(`开关没有写进设置：${list}。请打开夏目后在设置面板里自己改。`)
  }
}

/** Saves the entry at once, then the results of the checks with AIRI running. */
async function finishChange(options: Common, entry: InstallEntry, wasRunning: boolean, expected: string[]): Promise<InstallEntry> {
  const { paths, host, log } = options
  const files = stateFiles(paths.state)
  await writeJson(files.record, { current: entry })
  await rm(files.pending, { force: true })
  const done = await afterChange(paths, host, entry, wasRunning, expected)
  await writeJson(files.record, { current: done.entry })
  await writeHistory(paths.state, { at: done.entry.installedAt, result: done.ok ? 'done' : 'check-failed', ...done.entry })
  report(log, done.entry)
  if (!done.ok)
    throw new InstallError(`文件已经换上，但换完的核对没过：${done.entry.takeover}。没有自动退回；要回上一版运行 rollback。`)
  return done.entry
}

// --- switch ----------------------------------------------------------------------------------------

export async function switchRelease(options: SwitchOptions): Promise<InstallEntry> {
  const { repo, commit, paths, host, log, switches } = options
  requireFullCommit(commit)
  return withLock(paths.state, async () => {
    if (await lstatOrUndefined(stateFiles(paths.state).pending))
      throw new InstallError('上次换到一半被打断了。先运行 rollback，再装。')
    const slot = join(stateFiles(paths.state).slots, commit)
    const prepared = await verifyPrepared(slot, commit)
    await requireOnDev(repo, commit)
    const appVersion = await requireRuntimes(repo, commit, host, paths.appBundle)
    await requireSpace(host, [paths.state, paths.userData], SWITCH_FREE_BYTES)
    const testRun = await passedRun(options, repo, slot, commit)
    if (!testRun.passed && !options.ownerApprovedSkipTests)
      throw new InstallError(`没有这个提交全套通过的记录（${testRun.reason}），没有装。只有主人同意跳过时，才加 --owner-approved-skip-tests。`)
    await requireChoices(repo, commit, switches)

    const source = join(slot, 'source')
    const record = await readRecord(paths.state)
    const { installPath } = hostPaths(paths.userData)
    const dist = join(source, 'dist', 'natsume')
    let changed: Awaited<ReturnType<typeof changeInstalled>>
    try {
      changed = await changeInstalled({
        paths,
        host,
        log,
        commit,
        record,
        place: async () => {
          await installExtension({
            userData: paths.userData,
            sourceDir: dist,
            appBundle: paths.appBundle,
            coreMode: 'require',
            createUserData: options.createUserData ?? false,
            probe: host.probe,
            log,
          })
          const differ = missingOrChanged(prepared.dist, await hashTree(installPath))
          if (differ.length > 0)
            throw new InstallError(`装好的扩展和准备好的对不上：${differ.slice(0, 5).join('、')}。`)
          await host.installRaycast(join(source, 'raycast'), paths.raycastDir, join(slot, 'raycast-install.log'))
          await requireRaycastMatches(prepared.raycast, paths.raycastDir)
        },
      })
    }
    catch (error) {
      await writeHistory(paths.state, { at: host.now().toISOString(), action: 'switch', commit, result: 'failed', error: message(error) })
      throw error
    }

    const entry: InstallEntry = {
      commit,
      installedAt: host.now().toISOString(),
      action: 'switch',
      testsSkipped: !testRun.passed,
      ...(testRun.passed ? { testRun: testRun.url } : {}),
      appVersion,
      // Installing the same commit again keeps the older version as the one to go back to.
      backup: changed.previousCommit === commit && record?.backup ? record.backup : changed.backup,
      ...(Object.keys(switches).length > 0 ? { switches } : {}),
    }
    return finishChange(options, entry, changed.wasRunning, changed.expected)
  })
}

// --- rollback --------------------------------------------------------------------------------------

export async function rollbackRelease(options: Common): Promise<InstallEntry> {
  const { paths, host, log } = options
  return withLock(paths.state, async () => {
    const files = stateFiles(paths.state)
    const record = await readRecord(paths.state)
    const pending = await readJson<Pending>(files.pending)
    const from = pending?.backup ?? record?.backup
    if (!from)
      throw new InstallError('没有上一版可退回：装机记录里没有备份。')
    const meta = await readJson<BackupMeta>(join(from, 'meta.json'))
    if (!meta)
      throw new InstallError(`没有上一版可退回：备份 ${from} 不在了。`)
    if (!meta.had.extension) {
      // Nothing to go back to. An interrupted first install must still be able to run again.
      await rm(files.pending, { force: true })
      throw new InstallError('没有上一版可退回：上次是第一次装，之前没有夏目。要卸载运行 npm run uninstall:extension。')
    }
    await assertNotLink(from)
    const saved = join(from, 'extension')
    const { manifest } = await inspectExtensionFolder(saved)
    const appVersion = await requireAppVersion(host, paths.appBundle, manifest.engines.airi)
    await requireSpace(host, [paths.state, paths.userData], SWITCH_FREE_BYTES)

    const changed = await changeInstalled({
      paths,
      host,
      log,
      commit: meta.commit,
      record,
      // AIRI has run since the backup, so only the entry of this extension goes into its config.
      place: async () => {
        await installExtension({ userData: paths.userData, sourceDir: saved, appBundle: paths.appBundle, coreMode: 'skip', probe: host.probe, log })
        await restoreFolder(meta.had.raycast ? join(from, 'raycast') : undefined, paths.raycastDir, join(from, `replaced-raycast-${timeStamp(host.now())}`))
      },
    })

    const entry: InstallEntry = {
      commit: meta.commit,
      installedAt: host.now().toISOString(),
      action: 'rollback',
      testsSkipped: meta.testsSkipped,
      appVersion,
      ...(meta.parent ? { backup: meta.parent } : {}),
      replaced: changed.backup,
    }
    return finishChange(options, entry, changed.wasRunning, changed.expected)
  })
}

// --- status ----------------------------------------------------------------------------------------

/** The lines of `status`. It reads only. */
export async function releaseStatus(paths: Pick<ReleasePaths, 'state' | 'userData'>): Promise<string[]> {
  const files = stateFiles(paths.state)
  const record = await readRecord(paths.state)
  const stamp = await stampOf(hostPaths(paths.userData).installPath)
  const installed = await lstatOrUndefined(hostPaths(paths.userData).installPath)
  const lines: string[] = []
  if (await lstatOrUndefined(files.pending))
    lines.push('注意：上次换到一半被打断了。先运行 rollback。')
  if (!installed)
    lines.push('现在没有装夏目。')
  if (!record) {
    if (installed)
      lines.push(`现在装的提交：${stamp ?? '未记录'}（这台机器上没有装机记录）`)
  }
  else {
    const previous = record.backup ? await readJson<BackupMeta>(join(record.backup, 'meta.json')) : undefined
    lines.push(
      `现在装的提交：${record.commit ?? '未记录（装机工具之前装的）'}`,
      `装机时间：${record.installedAt}（${record.action === 'rollback' ? '退回' : '换上'}）`,
      `跳过测试：${record.testsSkipped ? '是（主人同意）' : '否'}`,
      `官方 AIRI：${record.appVersion}`,
      previous?.had.extension ? `上一版：${previous.commit ?? '未记录提交'}` : '上一版：没有',
      previous?.had.extension ? `备份在：${record.backup}` : '备份在：没有可退回的备份',
    )
    if (record.takeover)
      lines.push(`换完核对：${record.takeover}`)
    if (record.picture)
      lines.push(`她窗口的图：${record.picture}`)
    if (record.switches)
      lines.push(`开关：${Object.entries(record.switches).map(([key, choice]) => `${key}=${choice}`).join('、')}${record.switchesApplied ? '' : '（没有写进设置）'}`)
    if (installed && (stamp ?? null) !== record.commit)
      lines.push(`注意：装着的文件是 ${stamp ?? '没带提交号的版本'}，和记录对不上，可能在别处装过。`)
  }
  const slots = await readdir(files.slots).catch(() => [])
  const ready: string[] = []
  for (const name of slots) {
    if (await lstatOrUndefined(join(files.slots, name, 'prepared.json')))
      ready.push(name)
  }
  lines.push(`准备好的候选：${ready.length > 0 ? ready.join('、') : '没有'}`)
  return lines
}
