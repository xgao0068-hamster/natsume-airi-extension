/** The `ReleaseHost` of a real Mac. Its rules are in `release.ts` and `versions.ts`. */
import type { ReleaseHost, ReleasePaths, TestRun } from './release'
import type { RunningState } from './running'
import type { Status } from './versions'

import { execFile, spawn } from 'node:child_process'
import { open, readFile, rm, statfs } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { EXTENSION_ID } from '../../extension/shared/identity'
import { InstallError } from './install'
import { detectAiriRunning } from './running'

const WORKFLOW = 'ci.yml'
const REPLY_LIMIT = 16 * 1024 * 1024
/** How long AIRI may take to quit: this many looks, one second apart. */
const QUIT_LOOKS = 30
const ENTRY_OK = 'natsume-entry-ok'
/** Run by the Electron of the official app as plain Node. It looks for what the extension host looks for. */
const IMPORT_ENTRY = `const m = await import(process.argv[1]); const x = m.default ?? m; if (x?.id === '${EXTENSION_ID}' && typeof x.setup === 'function') console.log('${ENTRY_OK}'); process.exit(0)`
/** Asks each running AIRI to quit, as its menu does. */
const QUIT_AIRI = 'ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("ai.moeru.airi"); for (let i = 0; i < a.count; i++) a.objectAtIndex(i).terminate'

interface Finished {
  status: number
  stdout: string
  stderr: string
}

/** A program that is not there ends with status 127, as in a shell. */
function runProgram(command: string, args: string[], timeout = 30_000): Promise<Finished> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = typeof error?.code === 'number' ? error.code : error?.code === 'ENOENT' ? 127 : -1
      resolve({ status: error ? code : 0, stdout, stderr })
    })
  })
}

/** Runs one step of a build and keeps its output in a log file. */
async function step(log: string, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  const file = await open(log, 'a', 0o600)
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, { cwd, env, stdio: ['ignore', file.fd, file.fd] })
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve() : reject(new InstallError(`${command} ${args.join(' ')} 失败，日志在 ${log}`)))
    })
  }
  finally {
    await file.close()
  }
}

/** The `owner/name` of a GitHub remote. */
export function repositorySlug(remote: string): string | undefined {
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim())?.[1]
}

interface WorkflowRun {
  head_sha?: string
  status?: string
  conclusion?: string
  run_started_at?: string
  html_url: string
}

/** The newest finished run of this commit decides. A cancelled or skipped run says nothing. */
export function readTestRuns(body: string, commit: string): TestRun {
  let runs: WorkflowRun[]
  try {
    runs = (JSON.parse(body) as { workflow_runs: WorkflowRun[] }).workflow_runs
    runs = runs.filter(run => run.head_sha === commit && run.status === 'completed' && run.conclusion !== 'cancelled' && run.conclusion !== 'skipped')
  }
  catch {
    return { passed: false, reason: 'GitHub 的回答读不懂' }
  }
  const latest = runs.sort((a, b) => String(b.run_started_at).localeCompare(String(a.run_started_at)))[0]
  if (!latest)
    return { passed: false, reason: '没有跑过' }
  return latest.conclusion === 'success'
    ? { passed: true, url: latest.html_url }
    : { passed: false, reason: `最近一次没过：${latest.html_url}` }
}

/** Asks GitHub through `gh`, which has the login and takes the proxy from the environment. */
export async function lookUpTestRun(run: (command: string, args: string[]) => Promise<Finished>, slug: string, commit: string): Promise<TestRun> {
  const result = await run('gh', ['api', `repos/${slug}/actions/workflows/${WORKFLOW}/runs?head_sha=${commit}&per_page=30`])
  if (result.status === 0)
    return readTestRuns(result.stdout, commit)
  if (result.status === 127)
    return { passed: false, reason: '这台机器上没有 gh：装好后先 gh auth login' }
  // `gh` ends with 4 without a login. A login that no longer works is an HTTP 401.
  if (result.status === 4 || result.stderr.includes('HTTP 401'))
    return { passed: false, reason: 'gh 没有登录或登录失效：先 gh auth login' }
  return { passed: false, reason: `查不到 GitHub：${result.stderr.trim().split('\n')[0] || 'gh 没有回答'}` }
}

/** One line to the control socket and the answer line that is ok. `undefined` when there is none. */
export function askControl(socketPath: string, command: Record<string, unknown>, timeoutMs = 3200): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath)
    let buffer = ''
    const finish = (value?: Record<string, unknown>): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => finish(), timeoutMs)
    socket.setEncoding('utf8')
    socket.once('connect', () => socket.write(`${JSON.stringify({ v: 1, ...command })}\n`))
    socket.on('error', () => finish())
    socket.on('close', () => finish())
    socket.on('data', (data) => {
      buffer += data
      if (buffer.length > REPLY_LIMIT)
        return finish()
      const end = buffer.indexOf('\n')
      if (end < 0)
        return
      try {
        const reply = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>
        finish(reply.v === 1 && reply.ok === true ? reply : undefined)
      }
      catch {
        finish()
      }
    })
  })
}

export async function readStatus(socketPath: string): Promise<Status | undefined> {
  const reply = await askControl(socketPath, { type: 'status' })
  if (!reply || !Array.isArray(reply.parts))
    return undefined
  return {
    ...(typeof reply.folder === 'string' ? { folder: reply.folder } : {}),
    parts: reply.parts.map(String),
    speaking: reply.speaking === true,
    dictating: reply.dictating === true,
  }
}

/** `node` is the program of the official app. Without the marker, the new version is not taken. */
export async function checkEntry(node: string, entryFile: string): Promise<void> {
  const result = await new Promise<Finished>((resolve) => {
    execFile(node, ['--input-type=module', '-e', IMPORT_ENTRY, pathToFileURL(entryFile).href], { timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }, (error, stdout, stderr) => {
      resolve({ status: error ? -1 : 0, stdout, stderr })
    })
  })
  if (!result.stdout.split('\n').includes(ENTRY_OK))
    throw new InstallError(`新版的入口导入不了，没有换。${result.stderr.trim().split('\n').slice(-8).join('\n')}`)
}

/** Quits AIRI, waits until this profile is closed, and opens it again. */
export async function restartAiri(
  steps: { quit: () => Promise<void>, open: () => Promise<void>, probe: () => Promise<RunningState>, sleep: (ms: number) => Promise<void> },
): Promise<void> {
  await steps.quit()
  for (let look = 0; (await steps.probe()).state !== 'closed'; look++) {
    if (look >= QUIT_LOOKS)
      throw new InstallError('请 AIRI 退出后它还开着。请看看它有没有弹窗，自己退出再打开。')
    await steps.sleep(1000)
  }
  await steps.open()
}

export function createMacHost(paths: ReleasePaths, home: string): ReleaseHost {
  const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
  const socketPath = join(paths.supportDir, 'natsume.sock')
  /** A value of the `Info.plist` of the official app. */
  const appInfo = async (appBundle: string, key: string): Promise<string> => {
    const result = await runProgram('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, join(appBundle, 'Contents', 'Info.plist')])
    if (result.status !== 0 || !result.stdout.trim())
      throw new InstallError(`读不到 ${appBundle} 的 ${key}。`)
    return result.stdout.trim()
  }
  const defaultUserData = join(home, 'Library', 'Application Support', 'ai.moeru.airi')
  const defaultRaycastDir = join(home, '.config', 'raycast', 'extensions', 'natsume')

  return {
    now: () => new Date(),
    sleep,
    nodeVersion: process.versions.node,
    freeBytes: async (directory) => {
      const space = await statfs(directory)
      return space.bavail * space.bsize
    },
    appVersion: appBundle => appInfo(appBundle, 'CFBundleShortVersionString'),
    probe: userData => detectAiriRunning(userData),
    testRun: async (repo, commit) => {
      const slug = repositorySlug((await runProgram('git', ['-C', repo, 'remote', 'get-url', 'origin'])).stdout)
      if (!slug)
        return { passed: false, reason: '仓库的 origin 不是 GitHub 地址' }
      return lookUpTestRun(runProgram, slug, commit)
    },
    build: async (sourceDir, logDir, speechCache) => {
      // The build takes nothing large from the network by itself: the speech cache must be ready.
      const env = {
        ...process.env,
        NATSUME_SPEECH_CACHE: speechCache,
        NATSUME_SPEECH_DOWNLOAD: '0',
        NATSUME_WHISPER_MODEL_DOWNLOAD: '0',
        ELECTRON_SKIP_BINARY_DOWNLOAD: '1',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_update_notifier: 'false',
      }
      const raycast = join(sourceDir, 'raycast')
      await step(join(logDir, 'dependencies.log'), 'npm', ['ci', '--prefer-offline'], sourceDir, env)
      // `npm ci` only warns when a patch does not apply.
      await step(join(logDir, 'dependencies.log'), join(sourceDir, 'node_modules', '.bin', 'patch-package'), ['--error-on-fail'], sourceDir, env)
      await step(join(logDir, 'build.log'), 'npm', ['run', 'build'], sourceDir, env)
      await step(join(logDir, 'raycast.log'), 'npm', ['ci', '--prefer-offline'], raycast, env)
      await step(join(logDir, 'raycast.log'), join(raycast, 'node_modules', '.bin', 'ray'), ['build', '-e', 'dev', '-o', join(raycast, 'dist')], raycast, env)
    },
    installRaycast: async (projectDir, raycastDir, logFile) => {
      // Without `-o`, `ray` writes to its own extension folder and tells Raycast about it.
      const where = raycastDir === defaultRaycastDir ? [] : ['-o', raycastDir]
      await rm(logFile, { force: true })
      await step(logFile, join(projectDir, 'node_modules', '.bin', 'ray'), ['build', '-e', 'dev', ...where], projectDir, process.env)
      if (/cannot notify Raycast/i.test(await readFile(logFile, 'utf8')))
        throw new InstallError(`Raycast 没有收到更新。日志在 ${logFile}`)
    },
    checkEntry: async (appBundle, entryFile) => checkEntry(join(appBundle, 'Contents', 'MacOS', await appInfo(appBundle, 'CFBundleExecutable')), entryFile),
    status: () => readStatus(socketPath),
    swapping: async () => await askControl(socketPath, { type: 'swap' }) !== undefined,
    restartAiri: () => restartAiri({
      sleep,
      probe: () => detectAiriRunning(paths.userData),
      quit: async () => {
        await runProgram('/usr/bin/osascript', ['-l', 'JavaScript', '-e', QUIT_AIRI])
      },
      open: async () => {
        const profile = paths.userData === defaultUserData ? [] : ['--args', `--user-data-dir=${paths.userData}`]
        const result = await runProgram('/usr/bin/open', ['-g', ...(profile.length > 0 ? ['-n'] : []), '-a', paths.appBundle, ...profile])
        if (result.status !== 0)
          throw new InstallError('open 命令没能打开 AIRI。')
      },
    }),
    applySettings: async values => await askControl(socketPath, { type: 'setting-set', values }) !== undefined,
    snapshot: async () => {
      const reply = await askControl(socketPath, { type: 'snapshot' }, 10_000)
      return typeof reply?.png === 'string' ? Buffer.from(reply.png, 'base64') : undefined
    },
  }
}
