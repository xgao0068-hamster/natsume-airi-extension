/** The `ReleaseHost` of a real Mac. Its rules are in `release.ts` and `release-control.ts`. */
import type { Machine, QuietPaths } from './release-control'
import type { ReleaseHost, ReleasePaths, TestRun } from './release'

import { execFile, spawn } from 'node:child_process'
import { open, readFile, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

import { InstallError } from './install'
import { askControl, checkQuiet, quitWhenQuiet } from './release-control'
import { detectAiriRunning } from './running'

const WORKFLOW = 'ci.yml'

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
    // A proxy can answer with a page of its own and a good status.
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

export function createMacHost(paths: ReleasePaths, home: string): ReleaseHost {
  const machine: Machine = {
    run: (command, args) => runProgram(command, args, 10_000),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
    isPidAlive: (pid) => {
      try {
        process.kill(pid, 0)
        return true
      }
      catch (error) {
        return error instanceof Error && 'code' in error && error.code === 'EPERM'
      }
    },
    uid: process.getuid?.() ?? -1,
  }
  const socketPath = join(paths.supportDir, 'natsume.sock')
  const quietPaths: QuietPaths = { socketPath, raycastDir: paths.raycastDir, home, appBundle: paths.appBundle, userData: paths.userData }
  const defaultUserData = join(home, 'Library', 'Application Support', 'ai.moeru.airi')
  const defaultRaycastDir = join(home, '.config', 'raycast', 'extensions', 'natsume')

  return {
    now: () => new Date(),
    sleep: machine.sleep,
    nodeVersion: process.versions.node,
    freeBytes: async (directory) => {
      const space = await statfs(directory)
      return space.bavail * space.bsize
    },
    appVersion: async (appBundle) => {
      const result = await runProgram('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(appBundle, 'Contents', 'Info.plist')])
      if (result.status !== 0 || !result.stdout.trim())
        throw new InstallError(`读不到 ${appBundle} 的版本号。`)
      return result.stdout.trim()
    },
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
    checkQuiet: (_target, running) => checkQuiet(machine, quietPaths, running),
    quitWhenQuiet: () => quitWhenQuiet(machine, quietPaths),
    startAiri: async (target) => {
      const profile = target.userData === defaultUserData ? [] : ['--args', `--user-data-dir=${target.userData}`]
      const result = await runProgram('/usr/bin/open', ['-g', ...(profile.length > 0 ? ['-n'] : []), '-a', target.appBundle, ...profile])
      if (result.status !== 0)
        throw new InstallError('open 命令没能打开 AIRI。')
    },
    movedStatus: async () => {
      const reply = await askControl(socketPath, { type: 'moved-status' })
      return Array.isArray(reply?.moved) ? reply.moved.map(String) : undefined
    },
    applySettings: async values => await askControl(socketPath, { type: 'setting-set', values }) !== undefined,
    snapshot: async () => {
      const reply = await askControl(socketPath, { type: 'snapshot' }, 10_000)
      return typeof reply?.png === 'string' ? Buffer.from(reply.png, 'base64') : undefined
    },
  }
}
