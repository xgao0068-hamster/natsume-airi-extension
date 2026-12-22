import { execFile } from 'node:child_process'
import { readdir, readlink, stat } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

import { isMissing } from './fs-util'

/** What the check found out about the AIRI app that uses one user data directory. */
export type RunningState
  = | { state: 'closed' }
    | { state: 'running', reason: string }
    | { state: 'unknown', reason: string }

export interface RunningProbeDeps {
  /** Runs `lsof -t -- <files>`. It resolves with the standard output, and with an empty string when no process holds a file. */
  listHolders: (files: string[]) => Promise<string>
  /** Returns true when a process with this id exists. */
  isPidAlive: (pid: number) => boolean
}

/**
 * Turns the end of an `lsof` run into the list of holders.
 *
 * `lsof` exits with 1 when at least one of the files has no holder, and it still
 * prints the processes that hold the others. So exit code 1 is not a failure:
 * the output, empty or not, is the answer. Any other error is a failure.
 */
export function interpretLsof(error: (Error & { code?: unknown }) | null, stdout: string): string {
  if (!error || error.code === 1)
    return stdout
  throw error
}

function defaultListHolders(files: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('lsof', ['-t', '--', ...files], { timeout: 10_000 }, (error, stdout) => {
      try {
        resolve(interpretLsof(error, stdout))
      }
      catch (failure) {
        reject(failure)
      }
    })
  })
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    // EPERM means the process exists and belongs to another user.
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  }
  catch (error) {
    if (isMissing(error))
      return false
    throw error
  }
}

/**
 * The files that the running app keeps locked in its user data directory.
 *
 * Chromium keeps the LevelDB `LOCK` files of the local storage open for as long
 * as the app runs.
 */
async function lockFiles(userData: string): Promise<string[]> {
  const candidates = [
    join(userData, 'Local Storage', 'leveldb', 'LOCK'),
    join(userData, 'Session Storage', 'LOCK'),
  ]
  try {
    for (const entry of await readdir(join(userData, 'IndexedDB')))
      candidates.push(join(userData, 'IndexedDB', entry, 'LOCK'))
  }
  catch (error) {
    if (!isMissing(error))
      throw error
  }
  const found: string[] = []
  for (const candidate of candidates) {
    if (await exists(candidate))
      found.push(candidate)
  }
  return found
}

/**
 * Finds out whether the AIRI app that uses `userData` is running.
 *
 * Two signs are checked: the `SingletonLock` link that Chromium writes
 * as `<host>-<pid>`, and a process that holds a lock file of the directory.
 * The check is per directory, so an isolated directory is not blocked by an
 * app that runs on the default one.
 *
 * When the check cannot decide, it returns `unknown`. A caller must treat that as
 * "do not change anything".
 */
export async function detectAiriRunning(userData: string, deps: Partial<RunningProbeDeps> = {}): Promise<RunningState> {
  const listHolders = deps.listHolders ?? defaultListHolders
  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive

  try {
    const target = await readlink(join(userData, 'SingletonLock'))
    const pid = Number(target.slice(target.lastIndexOf('-') + 1))
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isPidAlive(pid))
      return { state: 'running', reason: `process ${pid} holds the singleton lock` }
  }
  catch (error) {
    // No link, or not a link: look at the lock files next.
    if (!(error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'EINVAL')))
      return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }

  let files: string[]
  try {
    files = await lockFiles(userData)
  }
  catch (error) {
    return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }
  if (files.length === 0)
    return { state: 'closed' }

  try {
    const holders = (await listHolders(files)).split('\n').map(line => line.trim()).filter(Boolean)
      .filter(pid => Number(pid) !== process.pid)
    if (holders.length > 0)
      return { state: 'running', reason: `process ${holders[0]} holds a lock file` }
    return { state: 'closed' }
  }
  catch (error) {
    return { state: 'unknown', reason: `lsof failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}
