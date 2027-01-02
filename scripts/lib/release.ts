/**
 * The four release commands of a Mac: prepare a candidate commit, switch to it, show what is installed,
 * and go back to the version before. With AIRI open, a version is changed without a restart (`versions.ts`).
 *
 * Everything that asks or changes the machine outside of files goes through `ReleaseHost`, so the tests
 * run with a fake host in a temporary directory. The extension itself is placed only by `installExtension`.
 */
import type { Logger } from './install'
import type { RunningState } from './running'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import semver from 'semver'

import { EXTENSION_ID, MANIFEST_FILE_NAME } from '../../extension/shared/identity'
import { lstatOrUndefined } from './fs-util'
import { readHostConfig } from './host-config'
import { addVersion, hostPaths, inspectExtensionFolder, InstallError, installExtension } from './install'
import { locateCubismCore } from './cubism-core'
import { assertNotLink, hashTree, missingOrChanged, moveAside, readJson, writeJson } from './release-files'
import type { TreeHashes } from './release-files'
import { changeBack, changeRunning, FLAT, PREVIOUS_FILE, realDisk, STAMP_FILE, stampOf, versions, waitUp } from './versions'
import type { Control } from './versions'

const run = promisify(execFile)
const GIB = 1024 ** 3

export const PREPARE_FREE_BYTES = 4 * GIB
export const SWITCH_FREE_BYTES = 2 * GIB
export { STAMP_FILE }
/** The first version of the official app that is changed while it runs. Older ones are closed for it. */
const LIVE_APP_VERSION = '0.17.3'
const HELD_FILE = 'scripts/held-switches.json'
const OWN_HELD_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'held-switches.json')
const LOOK_MS = 2000
const PICTURE_LOOKS = 10

export interface ReleasePaths {
  /** Prepared candidates and the install record. */
  state: string
  userData: string
  appBundle: string
  /** The folder of the installed Raycast extension. */
  raycastDir: string
  /** The folder of the extension with the control socket. */
  supportDir: string
}

export type TestRun = { passed: true, url: string } | { passed: false, reason: string }

export interface ReleaseHost extends Control {
  now: () => Date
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
  /** Imports the entry of a new version as the official app would, and throws when that fails. */
  checkEntry: (appBundle: string, entryFile: string) => Promise<void>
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
  switches?: Record<string, SwitchChoice>
  switchesApplied?: boolean
  picture?: string
}

interface RecordFile {
  current?: InstallEntry
  previous?: InstallEntry
}

interface Prepared {
  commit: string
  preparedAt: string
  dist: TreeHashes
  raycast: TreeHashes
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
  pictures: join(state, 'pictures'),
  record: join(state, 'record.json'),
  history: join(state, 'history.jsonl'),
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

// --- the change ------------------------------------------------------------------------------------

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

/** The installed version: the folder that the manifest names, and its commit. */
async function installedVersion(userData: string): Promise<{ name: string, folder: string, commit: string | null } | undefined> {
  const { installPath } = hostPaths(userData)
  const name = (await versions(realDisk, installPath)).current
  if (name === undefined)
    return undefined
  const folder = join(installPath, name)
  return { name, folder, commit: await stampOf(realDisk, folder) ?? null }
}

async function isRunning(host: ReleaseHost, userData: string): Promise<boolean> {
  const state = await host.probe(userData)
  if (state.state === 'unknown')
    throw new InstallError(`无法确认 AIRI 是否开着（${state.reason}），这次什么都没有改。`)
  return state.state === 'running'
}

/**
 * AIRI stays open only when the version that runs is this installed one, and it takes the next one by itself.
 * It returns the real installed folder, as the extension names its own.
 */
async function requireLive(paths: ReleasePaths, host: ReleaseHost, appVersion: string): Promise<string> {
  const { installPath, configPath } = hostPaths(paths.userData)
  const installed = await installedVersion(paths.userData)
  const real = installed && await realpath(installPath)
  const ready = installed && installed.name !== FLAT
    && semver.gte(appVersion, LIVE_APP_VERSION)
    && (await readHostConfig(configPath)).config.autoReload.includes(EXTENSION_ID)
    && (await host.status())?.folder === join(real!, installed.name)
  if (!ready) {
    throw new InstallError('这次换版要 AIRI 先退出（第一次装、夏目现在没在运行、装着的版本还不能不退出就换，或官方 AIRI 低于 '
      + `${LIVE_APP_VERSION}）。请自己退出 AIRI 再运行一次。这次什么都没有改。`)
  }
  return real!
}

async function requireRaycastMatches(expected: TreeHashes, raycastDir: string): Promise<void> {
  // Source maps may hold the path of the folder that was built, so they are not compared.
  const wanted = Object.fromEntries(Object.entries(expected).filter(([name]) => !name.endsWith('.map')))
  const differ = missingOrChanged(wanted, await hashTree(raycastDir))
  if (differ.length > 0)
    throw new InstallError(`装好的 Raycast 扩展和准备好的对不上：${differ.slice(0, 5).join('、')}。`)
}

/** The Raycast extension of a prepared commit. The manifest does not cover it, so it is installed from its slot. */
async function placeRaycast(paths: ReleasePaths, host: ReleaseHost, commit: string): Promise<void> {
  const slot = join(stateFiles(paths.state).slots, commit)
  const prepared = await readJson<Prepared>(join(slot, 'prepared.json'))
  if (!prepared)
    throw new InstallError(`${short(commit)} 没有准备好的目录`)
  await host.installRaycast(join(slot, 'source', 'raycast'), paths.raycastDir, join(slot, 'raycast-install.log'))
  await requireRaycastMatches(prepared.raycast, paths.raycastDir)
}

// --- after the change ------------------------------------------------------------------------------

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

async function writeHistory(state: string, line: Record<string, unknown>): Promise<void> {
  await appendFile(stateFiles(state).history, `${JSON.stringify(line)}\n`, { mode: 0o600 })
}

async function readRecord(state: string): Promise<RecordFile> {
  return await readJson<RecordFile>(stateFiles(state).record) ?? {}
}

function report(log: Logger, entry: InstallEntry): void {
  log.info(`现在装的是 ${short(entry.commit)}。`)
  log.info(`她窗口的图：${entry.picture}`)
  if (entry.switches) {
    const list = Object.entries(entry.switches).map(([key, choice]) => `${key}=${choice}`).join('、')
    if (entry.switchesApplied)
      log.info(`开关已经按你的决定设好：${list}`)
    else
      log.warn(`开关没有写进设置：${list}。请打开夏目后在设置面板里自己改。`)
  }
}

/** The new version is in place. Writes it down, then does what is left: Raycast, the switches, and a picture. */
async function finishChange({ paths, host, log }: Common, entry: InstallEntry, running: boolean): Promise<InstallEntry> {
  const files = stateFiles(paths.state)
  const record = await readRecord(paths.state)
  const previous = record.current && record.current.commit !== entry.commit ? record.current : record.previous
  await writeJson(files.record, { current: entry, previous })
  await writeHistory(paths.state, { at: entry.installedAt, result: 'done', ...entry })

  let failed: string | undefined
  if (entry.commit) {
    try {
      await placeRaycast(paths, host, entry.commit)
    }
    catch (error) {
      failed = message(error)
    }
  }
  const done: InstallEntry = {
    ...entry,
    ...(entry.switches ? { switchesApplied: running && await applyChoices(host, entry.switches) } : {}),
    picture: running ? await savePicture(paths, host, entry.commit) : '没存：AIRI 没开着',
  }
  await writeJson(files.record, { current: done, previous })
  report(log, done)
  if (failed)
    throw new InstallError(`夏目已经换好，Raycast 扩展没装上：${failed}\n再运行一次 switch 只会补装它。`)
  return done
}

async function recorded<T>(options: Common, action: string, commit: string | null, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  }
  catch (error) {
    await writeHistory(options.paths.state, { at: options.host.now().toISOString(), action, commit, result: 'failed', error: message(error) })
    throw error
  }
}

// --- switch ----------------------------------------------------------------------------------------

export async function switchRelease(options: SwitchOptions): Promise<InstallEntry> {
  const { repo, commit, paths, host, log, switches } = options
  requireFullCommit(commit)
  return withLock(paths.state, async () => {
    const slot = join(stateFiles(paths.state).slots, commit)
    const prepared = await verifyPrepared(slot, commit)
    await requireOnDev(repo, commit)
    const appVersion = await requireRuntimes(repo, commit, host, paths.appBundle)
    await requireSpace(host, [paths.state, paths.userData], SWITCH_FREE_BYTES)
    const testRun = await passedRun(options, repo, slot, commit)
    if (!testRun.passed && !options.ownerApprovedSkipTests)
      throw new InstallError(`没有这个提交全套通过的记录（${testRun.reason}），没有装。只有主人同意跳过时，才加 --owner-approved-skip-tests。`)
    await requireChoices(repo, commit, switches)
    await assertTargets(paths)

    const running = await isRunning(host, paths.userData)
    const installed = await installedVersion(paths.userData)
    const source = join(slot, 'source', 'dist', 'natsume')
    // The same commit that is installed whole needs only the rest: Raycast and the switches.
    const there = installed?.commit === commit && missingOrChanged(prepared.dist, await hashTree(installed.folder)).length === 0
    const verify = async (entryFile: string): Promise<void> => {
      const differ = missingOrChanged(prepared.dist, await hashTree(dirname(entryFile)))
      if (differ.length > 0)
        throw new InstallError(`装好的扩展和准备好的对不上：${differ.slice(0, 5).join('、')}。`)
      await host.checkEntry(paths.appBundle, entryFile)
    }

    await recorded(options, 'switch', commit, async () => {
      if (there)
        return
      if (!running) {
        await installExtension({
          userData: paths.userData,
          sourceDir: source,
          appBundle: paths.appBundle,
          coreMode: 'require',
          createUserData: options.createUserData ?? false,
          probe: host.probe,
          checkEntry: verify,
          log,
        })
        return
      }
      const installPath = await requireLive(paths, host, appVersion)
      const { name } = await addVersion({ installPath, sourceDir: source, appBundle: paths.appBundle, coreMode: 'require', log })
      await changeRunning(realDisk, host, installPath, name, verify)
    })

    return finishChange(options, {
      commit,
      installedAt: host.now().toISOString(),
      action: 'switch',
      testsSkipped: !testRun.passed,
      ...(testRun.passed ? { testRun: testRun.url } : {}),
      appVersion,
      ...(Object.keys(switches).length > 0 ? { switches } : {}),
    }, running)
  })
}

// --- rollback --------------------------------------------------------------------------------------

/** Names the version before in the manifest again. Nothing is copied: it is still there. */
export async function rollbackRelease(options: Common): Promise<InstallEntry> {
  const { paths, host } = options
  return withLock(paths.state, async () => {
    await assertTargets(paths)
    const { installPath } = hostPaths(paths.userData)
    const { current, previous } = await versions(realDisk, installPath)
    if (previous === undefined || previous === current)
      throw new InstallError('没有上一版可退回。要卸载运行 npm run uninstall:extension。')
    const text = (await realDisk.read(join(installPath, PREVIOUS_FILE)))!
    const folder = join(installPath, previous)
    const commit = await stampOf(realDisk, folder) ?? null
    const { engines } = JSON.parse(text) as { engines: { airi: string } }
    const appVersion = await requireAppVersion(host, paths.appBundle, engines.airi)
    const running = await isRunning(host, paths.userData)
    await recorded(options, 'rollback', commit, async () => {
      await host.checkEntry(paths.appBundle, join(folder, 'main.mjs'))
      if (running)
        await changeBack(realDisk, host, await requireLive(paths, host, appVersion))
      else
        await changeBack(realDisk, undefined, installPath)
    })
    const record = await readRecord(paths.state)
    return finishChange(options, {
      commit,
      installedAt: host.now().toISOString(),
      action: 'rollback',
      testsSkipped: record.previous?.commit === commit ? record.previous.testsSkipped : false,
      appVersion,
    }, running)
  })
}

// --- restart ---------------------------------------------------------------------------------------

/** Quits AIRI and opens it again, now. For a new official app: you choose the time. */
export async function restartRelease({ paths, host, log }: Common): Promise<void> {
  await host.restartAiri()
  const installed = await installedVersion(paths.userData)
  const up = !!installed && await waitUp(host, await realpath(hostPaths(paths.userData).installPath), installed.name, [])
  log.info(up ? 'AIRI 已经重开，夏目回来了。' : 'AIRI 已经重开，夏目没有回话。')
}

// --- status ----------------------------------------------------------------------------------------

/** The lines of `status`. It reads only. */
export async function releaseStatus(paths: Pick<ReleasePaths, 'state' | 'userData'>): Promise<string[]> {
  const files = stateFiles(paths.state)
  const record = (await readRecord(paths.state)).current
  const installed = await installedVersion(paths.userData)
  const lines: string[] = []
  if (!installed) {
    lines.push('现在没有装夏目。')
  }
  else {
    // The manifest says what is installed. The record only adds when and how.
    const { installPath } = hostPaths(paths.userData)
    const { previous } = await versions(realDisk, installPath)
    const before = previous === undefined || previous === installed.name ? undefined : await stampOf(realDisk, join(installPath, previous)) ?? '未记录提交'
    lines.push(`现在装的提交：${installed.commit ?? '未记录'}`, `上一版：${before ?? '没有'}`)
    if (record && record.commit === installed.commit) {
      lines.push(
        `装机时间：${record.installedAt}（${record.action === 'rollback' ? '退回' : '换上'}）`,
        `跳过测试：${record.testsSkipped ? '是（主人同意）' : '否'}`,
        `官方 AIRI：${record.appVersion}`,
      )
      if (record.picture)
        lines.push(`她窗口的图：${record.picture}`)
      if (record.switches)
        lines.push(`开关：${Object.entries(record.switches).map(([key, choice]) => `${key}=${choice}`).join('、')}${record.switchesApplied ? '' : '（没有写进设置）'}`)
    }
    else {
      lines.push('注意：装机记录和装着的版本对不上（换到一半被打断过，或在别处装过）。')
    }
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
