import { randomUUID } from 'node:crypto'
import { lstat, mkdir, opendir, readFile, readlink, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { EXTENSION_ID, MANIFEST_FILE_NAME } from '../../extension/shared/identity'
import { locateCubismCore } from './cubism-core'
import { isMissing, lstatOrUndefined } from './fs-util'
import { HostConfigError, readHostConfig, withExtensionEnabled, withoutExtension, writeHostConfig } from './host-config'
import { formatDiagnostics, parseManifestText, resolveEntrypoint } from './manifest'
import { detectAiriRunning } from './running'
import { capabilitiesFile, checkSpeechFiles, declaredSpeech, hasSpeechHelper } from './speech-package'
import { freeName, InstallError, keepPrevious, manifestFor, placeVersion, realDisk, stampOf, versions } from './versions'
import type { RunningState } from './running'

export { InstallError }

export interface Logger {
  info: (message: string) => void
  warn: (message: string) => void
}

export type CoreMode = 'try' | 'require' | 'skip'

export interface InstallOptions {
  /** The AIRI user data directory. */
  userData: string
  /** The built extension folder, with `extension.airi.json` in it. */
  sourceDir: string
  /** The installed AIRI app, where the Cubism Core comes from. */
  appBundle: string
  /** `try`: warn when the Core is missing. `require`: fail. `skip`: do not look. */
  coreMode?: CoreMode
  /** Create the user data directory when it does not exist. */
  createUserData?: boolean
  probe?: (userData: string) => Promise<RunningState>
  log?: Logger
  /** Throws when the new version cannot be loaded, before the manifest names it. */
  checkEntry?: (entryFile: string) => Promise<void>
  /** Runs just before the config file is written. Tests use it to inject a failure. */
  beforeConfigWrite?: () => Promise<void> | void
}

export interface UninstallOptions {
  userData: string
  probe?: (userData: string) => Promise<RunningState>
  log?: Logger
}

export type CoreStatus
  = | { status: 'installed', origin: string }
    | { status: 'not-found', searched: string[] }
    | { status: 'skipped' }

export interface InstallReport {
  extensionId: string
  version: string
  installPath: string
  /** The folder of the new version in it. */
  versionFolder: string
  configPath: string
  replacedPrevious: boolean
  core: CoreStatus
}

export interface UninstallReport {
  removedFiles: boolean
  configChanged: boolean
}

const silent: Logger = { info: () => {}, warn: () => {} }

const limits = Object.freeze({ entries: 10_000, manifestBytes: 1024 * 1024, totalBytes: 512 * 1024 * 1024 })

/** The paths that the AIRI host uses under one user data directory. */
export function hostPaths(userData: string) {
  const root = join(userData, 'extensions', 'v1')
  return {
    root,
    importsDir: join(root, '.imports'),
    installPath: join(root, EXTENSION_ID),
    configPath: join(userData, 'extensions-v1.json'),
  }
}

async function assertAiriClosed(userData: string, probe: InstallOptions['probe']): Promise<void> {
  const state = await (probe ?? detectAiriRunning)(userData)
  if (state.state === 'running')
    throw new InstallError('AIRI 正在运行。请先在菜单栏完全退出 AIRI，再重新运行这条命令。AIRI 开着时不能改启用状态。')
  if (state.state === 'unknown')
    throw new InstallError(`无法确认 AIRI 是否已退出（${state.reason}）。为了不丢设置，这次什么都没有改。请确认 AIRI 已退出后重试。`)
}

/** Removes the folders of the list that are empty. The list goes from the inner folder to the outer one. */
async function removeEmptyDirectories(directories: string[]): Promise<void> {
  for (const directory of directories)
    await rmdir(directory).catch(() => {})
}

async function assertUserDataDirectory(userData: string, create: boolean): Promise<void> {
  const stats = await lstatOrUndefined(userData)
  if (stats?.isDirectory())
    return
  if (stats)
    throw new InstallError(`用户数据路径不是目录：${userData}`)
  if (!create)
    throw new InstallError(`用户数据目录不存在：${userData}。如果这是新建的隔离目录，请加上 --create-user-data。`)
  await mkdir(userData, { recursive: true })
}

function isContained(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

/**
 * Checks the manifest, entrypoints and size. The local installer also accepts
 * relative links contained in the bundled macOS Whisper framework.
 */
export async function inspectExtensionFolder(sourceDir: string) {
  const sourceStats = await lstatOrUndefined(sourceDir)
  if (!sourceStats?.isDirectory())
    throw new InstallError(`找不到构建产物：${sourceDir}。请先运行 npm run build。`)
  const base = await realpath(sourceDir)
  const whisperFramework = join(base, 'whisper.framework')

  const manifestPath = join(base, MANIFEST_FILE_NAME)
  const manifestStats = await lstatOrUndefined(manifestPath)
  if (!manifestStats?.isFile())
    throw new InstallError(`构建产物里没有 ${MANIFEST_FILE_NAME}：${sourceDir}`)
  if (manifestStats.size > limits.manifestBytes)
    throw new InstallError('清单文件超过 1 MiB。')

  let entries = 0
  let totalBytes = 0
  const pending = [base]
  while (pending.length > 0) {
    const dir = pending.pop()
    if (!dir)
      break
    for await (const entry of await opendir(dir)) {
      entries += 1
      if (entries > limits.entries)
        throw new InstallError('构建产物的文件数超过 10000。')
      const path = join(dir, entry.name)
      const stats = await lstat(path)
      if (stats.isSymbolicLink()) {
        if (path !== whisperFramework && isContained(whisperFramework, path)) {
          const target = await readlink(path)
          if (!isAbsolute(target) && isContained(whisperFramework, resolve(dir, target))) {
            const realTarget = await realpath(path).catch(() => undefined)
            if (realTarget && isContained(whisperFramework, realTarget))
              continue
          }
        }
        throw new InstallError(`构建产物里有不受支持的符号链接：${relative(base, path)}`)
      }
      if (stats.isDirectory()) {
        pending.push(path)
        continue
      }
      if (!stats.isFile())
        throw new InstallError(`构建产物里只能有文件和目录：${relative(base, path)}`)
      totalBytes += stats.size
      if (totalBytes > limits.totalBytes)
        throw new InstallError('构建产物超过 512 MiB。')
    }
  }

  const parsed = parseManifestText(await readFile(manifestPath, 'utf8'))
  if (!parsed.success)
    throw new InstallError(`清单不符合官方 v2 格式：${formatDiagnostics(parsed.diagnostics)}`)
  const { manifest } = parsed
  if (manifest.id !== EXTENSION_ID)
    throw new InstallError(`清单的 id 是 ${manifest.id}，这个脚本只装 ${EXTENSION_ID}。`)

  for (const entrypoint of Object.values(manifest.entrypoints)) {
    if (!entrypoint)
      continue
    if (isAbsolute(entrypoint))
      throw new InstallError(`入口必须是包内的相对路径：${entrypoint}`)
    const resolved = resolve(base, entrypoint)
    if (!isContained(base, resolved))
      throw new InstallError(`入口跑出了包目录：${entrypoint}`)
    const stats = await lstatOrUndefined(resolved)
    if (!stats?.isFile() || await realpath(resolved) !== resolved)
      throw new InstallError(`入口文件不存在：${entrypoint}`)
  }
  if (!resolveEntrypoint(manifest, 'electron'))
    throw new InstallError('清单没有 electron 入口。')

  const speech = await declaredSpeech(base)
  if (speech === undefined)
    throw new InstallError(`缺少语音能力清单 ${capabilitiesFile}，请重新构建。`)
  await checkSpeechFiles(base, speech)
  return { manifest, base, speech }
}

/** Reads the id of an installed folder. It returns `undefined` when the folder has no valid manifest. */
async function readInstalledId(directory: string): Promise<string | undefined> {
  try {
    const parsed = parseManifestText(await readFile(join(directory, MANIFEST_FILE_NAME), 'utf8'))
    return parsed.success ? parsed.manifest.id : undefined
  }
  catch (error) {
    if (isMissing(error))
      return undefined
    throw error
  }
}

async function readConfigOrExplain(configPath: string) {
  try {
    return await readHostConfig(configPath)
  }
  catch (error) {
    if (error instanceof HostConfigError) {
      throw new InstallError(
        `AIRI 的启用状态文件 extensions-v1.json 的内容不符合格式（${error.message}）。`
        + '为了不覆盖它，这次什么都没有改。请先让 AIRI 自己处理这个文件，或备份后删掉它。',
      )
    }
    throw error
  }
}

export interface AddVersionOptions {
  installPath: string
  sourceDir: string
  appBundle: string
  coreMode: CoreMode
  log: Logger
}

/**
 * Copies a built folder into a folder of its own in `installPath`, with the Cubism Core. No manifest names it
 * yet, so the app may run.
 */
export async function addVersion({ installPath, sourceDir, appBundle, coreMode, log }: AddVersionOptions) {
  const { manifest, base, speech } = await inspectExtensionFolder(sourceDir)
  const { current } = await versions(realDisk, installPath)
  // Legacy packages have no declaration. Protect them without reading personal settings.
  if (!speech && current && (await hasSpeechHelper(join(installPath, current)) || await declaredSpeech(join(installPath, current))))
    throw new InstallError('当前安装含听写组件，不能用无语音包覆盖。请构建完整语音包。')

  let core: CoreStatus = { status: 'skipped' }
  let coreBytes: Buffer | undefined
  let coreSha256 = ''
  if (coreMode !== 'skip') {
    const located = await locateCubismCore(appBundle)
    if (located.found) {
      coreBytes = located.bytes
      coreSha256 = located.sha256
      core = { status: 'installed', origin: located.origin }
    }
    else {
      core = { status: 'not-found', searched: located.searched }
      const message = `在 ${appBundle} 里没有找到 Live2D Cubism Core。`
        + (located.searched.length > 0 ? `已检查：${located.searched.join('、')}。` : '')
        + '如果官方应用不在默认位置，用 --app 指定它。'
      if (coreMode === 'require')
        throw new InstallError(message)
      log.warn(`${message}扩展会先装上，但后面要画夏目时需要它，到时要再装一次。`)
    }
  }

  const name = await freeName(realDisk, installPath, await stampOf(realDisk, base) ?? 'local')
  const folder = await placeVersion(realDisk, installPath, name, base, async (staging) => {
    // Verify the actual copy, including framework links and modes.
    if ((await inspectExtensionFolder(staging)).speech !== speech)
      throw new InstallError('复制过程中语音能力清单发生变化，请重新安装。')
    if (coreBytes) {
      const vendor = join(staging, 'vendor')
      await mkdir(vendor)
      await writeFile(join(vendor, 'live2dcubismcore.min.js'), coreBytes, { flag: 'wx', mode: 0o644, flush: true })
      await writeFile(join(vendor, 'cubism-core.json'), JSON.stringify({ source: 'airi-app', sha256: coreSha256, bytes: coreBytes.byteLength }), { flag: 'wx', mode: 0o644, flush: true })
    }
  })
  return { name, folder, manifest, core }
}

/** Installs the extension and enables it, with AIRI closed. It changes nothing when anything fails. */
export async function installExtension(options: InstallOptions): Promise<InstallReport> {
  const log = options.log ?? silent
  const paths = hostPaths(options.userData)

  await assertAiriClosed(options.userData, options.probe)
  await inspectExtensionFolder(options.sourceDir)
  await assertUserDataDirectory(options.userData, options.createUserData ?? false)

  // Read the config first: a file that is not valid stops the install before any file is written.
  await readConfigOrExplain(paths.configPath)

  const destinationStats = await lstatOrUndefined(paths.installPath)
  if (destinationStats) {
    if (destinationStats.isSymbolicLink() || !destinationStats.isDirectory())
      throw new InstallError(`${paths.installPath} 已经存在，而且不是普通目录。请先运行卸载命令。`)
    if (await readInstalledId(paths.installPath) !== EXTENSION_ID)
      throw new InstallError(`${paths.installPath} 里不是 ${EXTENSION_ID} 的安装，脚本不会动它。`)
  }

  // The folders that this run makes. A run that fails removes them again.
  const made: string[] = []
  for (const directory of [paths.importsDir, paths.root, dirname(paths.root)]) {
    if (!await lstatOrUndefined(directory))
      made.push(directory)
  }
  await mkdir(paths.importsDir, { recursive: true })
  // A first install is put together aside and moved in whole.
  const build = destinationStats ? paths.installPath : join(paths.importsDir, randomUUID())
  const manifestPath = join(build, MANIFEST_FILE_NAME)
  const before = await realDisk.read(manifestPath)
  let added: Awaited<ReturnType<typeof addVersion>> | undefined
  let written = false
  try {
    added = await addVersion({ installPath: build, sourceDir: options.sourceDir, appBundle: options.appBundle, coreMode: options.coreMode ?? 'try', log })
    await options.checkEntry?.(join(added.folder, 'main.mjs'))
    await realDisk.replace(manifestPath, await manifestFor(realDisk, added.folder, added.name))
    written = true
    if (!destinationStats)
      await rename(build, paths.installPath)

    await options.beforeConfigWrite?.()
    await assertAiriClosed(options.userData, options.probe)
    // Read the file again: the entry of this extension goes on top of what is in it now.
    const { config } = await readConfigOrExplain(paths.configPath)
    await writeHostConfig(paths.configPath, withExtensionEnabled(config, added.manifest.id, join(paths.installPath, MANIFEST_FILE_NAME)))
  }
  catch (error) {
    if (destinationStats) {
      if (written && before !== undefined)
        await realDisk.replace(manifestPath, before)
      if (added)
        await rm(added.folder, { recursive: true, force: true })
    }
    else {
      await rm(build, { recursive: true, force: true })
      if (written)
        await rm(paths.installPath, { recursive: true, force: true })
    }
    await removeEmptyDirectories(made)
    throw error
  }
  const installed = join(paths.installPath, added.name)
  if (before !== undefined)
    await keepPrevious(realDisk, paths.installPath, before, installed)

  return {
    extensionId: added.manifest.id,
    version: added.manifest.version,
    installPath: paths.installPath,
    versionFolder: installed,
    configPath: paths.configPath,
    replacedPrevious: before !== undefined,
    core: added.core,
  }
}

/**
 * Removes the extension and its entries in `extensions-v1.json`. It touches only
 * its own folder and its own entries, and it can run again after a failure.
 */
export async function uninstallExtension(options: UninstallOptions): Promise<UninstallReport> {
  const paths = hostPaths(options.userData)
  const userDataStats = await lstatOrUndefined(options.userData)
  if (!userDataStats)
    return { removedFiles: false, configChanged: false }

  await assertAiriClosed(options.userData, options.probe)

  // A file that is not valid stops the uninstall here.
  await readConfigOrExplain(paths.configPath)

  const destinationStats = await lstatOrUndefined(paths.installPath)
  if (destinationStats && !destinationStats.isSymbolicLink()) {
    if (!destinationStats.isDirectory())
      throw new InstallError(`${paths.installPath} 不是目录，脚本不会动它。`)
    if (await readInstalledId(paths.installPath) !== EXTENSION_ID)
      throw new InstallError(`${paths.installPath} 里不是 ${EXTENSION_ID} 的安装，脚本不会动它。`)
  }

  // AIRI may have been opened since the first check. The config is read again, so that only the
  // entries of this extension change in what is in the file now.
  await assertAiriClosed(options.userData, options.probe)
  const { exists, config } = await readConfigOrExplain(paths.configPath)

  // Disable first. If the removal of the files fails, the extension is off and the command can run again.
  let configChanged = false
  if (exists) {
    const next = withoutExtension(config, EXTENSION_ID)
    if (next.changed) {
      await writeHostConfig(paths.configPath, next.config)
      configChanged = true
    }
  }

  let removedFiles = false
  if (destinationStats) {
    if (destinationStats.isSymbolicLink())
      await unlink(paths.installPath)
    else
      await rm(paths.installPath, { recursive: true })
    removedFiles = true
  }
  // Remove the folders that the install made, but only when they are empty.
  await removeEmptyDirectories([paths.importsDir, paths.root, dirname(paths.root)])
  return { removedFiles, configChanged }
}
