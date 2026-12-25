/**
 * Runs git for the sync of the settings, in a child process. It never asks for a password: there is no terminal
 * prompt, no program that asks, and `ssh` runs in batch mode. Each call has a time limit.
 *
 * The error output can hold the address of the remote and local paths. It is read only to tell the kind of a
 * failure, and it is never logged.
 */
import type { Buffer } from 'node:buffer'
import type { TextMerge } from './merge'

import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

export interface GitResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface GitOptions {
  /** Text for the standard input. */
  input?: string
  /** Added to the environment. */
  env?: Readonly<Record<string, string>>
  /** A call that talks to the remote gets more time. */
  remote?: boolean
}

export type Git = (args: readonly string[], options?: GitOptions) => Promise<GitResult>

const LOCAL_MS = 20_000
const REMOTE_MS = 60_000
const MAX_BUFFER = 16 * 1024 * 1024

/** These would point git away from the folder that it is told to work in. */
const DROPPED: readonly string[] = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE']

export function gitEnvironment(base: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base }
  for (const name of DROPPED)
    delete env[name]
  // An app that was opened from the Finder has a short PATH. The credential helper can be one of Homebrew.
  env.PATH = [...new Set([...(env.PATH ?? '').split(':').filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])].join(':')
  env.LC_ALL = 'C'
  env.GIT_TERMINAL_PROMPT = '0'
  env.GCM_INTERACTIVE = 'never'
  // Set and empty: git asks nothing, and does not fall back to `core.askPass`.
  env.GIT_ASKPASS = ''
  env.SSH_ASKPASS = ''
  env.SSH_ASKPASS_REQUIRE = 'never'
  return env
}

/** `folder` is where git runs. `base` is the environment; a spec gives one that does not read the user's config. */
export function createGit(folder: string, base: Readonly<Record<string, string | undefined>> = process.env): Git {
  const env = gitEnvironment(base)
  return (args, options = {}) => new Promise((resolve) => {
    const limits = options.remote ? ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=30'] : []
    const child = execFile('git', ['-c', 'core.quotepath=false', ...limits, ...args], {
      cwd: folder,
      env: { ...env, ...options.env } as NodeJS.ProcessEnv,
      timeout: options.remote ? REMOTE_MS : LOCAL_MS,
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8',
    }, (error, stdout: string | Buffer, stderr: string | Buffer) => {
      const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0
      resolve({ code, stdout: String(stdout), stderr: String(stderr), timedOut: error?.killed === true })
    })
    // git that is gone before it reads must not take the app down.
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input ?? '')
  })
}

/** `git merge-file` over three texts. */
export function textMerge(git: Git): TextMerge {
  return async (base, mine, theirs) => {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-merge-'))
    try {
      for (const [name, text] of [['base', base], ['mine', mine], ['theirs', theirs]] as const)
        await writeFile(join(folder, name), text, { mode: 0o600 })
      const result = await git(['merge-file', '-p', join(folder, 'mine'), join(folder, 'base'), join(folder, 'theirs')])
      return result.code === 0 ? result.stdout : undefined
    }
    finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}
