/**
 * Reads the lines that are added to a log that is only appended to: `cmd.log` and `fail.log` of `zsh-hook.zsh`
 * and `claude.log` of `claude-hook.sh`. The port of `natsume-desktop/tail.lua`: what is in the file at the start
 * is old, half a line waits for its end, a shorter file is read from its beginning, and a file over the limit
 * is emptied after it is read.
 *
 * A line holds the name of a command or of a project. It is not logged here or by a caller.
 */
import type { ClaudeEntry, CommandEntry } from './lines'
import type { FailEntry } from './records'

import { Buffer } from 'node:buffer'
import { closeSync, mkdirSync, openSync, readSync, statSync, truncateSync, watch } from 'node:fs'
import { basename, dirname } from 'node:path'

export const LOG_LIMIT = 256 * 1024

/** At most this much is read in one go. What is older is passed over. */
const MAX_READ = 1 << 20

const record = (line: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(line)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  }
  catch {
    return undefined
  }
}

const string = (value: unknown): string => typeof value === 'string' ? value.slice(0, 500) : ''
const number = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0

export function parseCommandLine(line: string): CommandEntry | undefined {
  const value = record(line)
  return value && {
    cmd: string(value.cmd),
    hasArgs: value.hasArgs === true,
    seconds: number(value.secs),
    code: number(value.code),
    app: string(value.app),
  }
}

export function parseClaudeLine(line: string): ClaudeEntry | undefined {
  const value = record(line)
  const ev = value?.ev
  if (!value || (ev !== 'start' && ev !== 'wait' && ev !== 'done'))
    return undefined
  return {
    ev,
    ...(typeof value.t === 'number' && Number.isFinite(value.t) ? { t: value.t } : {}),
    session: string(value.session),
    project: string(value.project),
    app: string(value.app),
  }
}

export function parseFailLine(line: string): FailEntry | undefined {
  const value = record(line)
  const ev = value?.ev
  if (!value || (ev !== 'fail' && ev !== 'ok'))
    return undefined
  return {
    ev,
    cmd: string(value.cmd),
    code: typeof value.code === 'number' && Number.isFinite(value.code) ? value.code : 1,
    tty: string(value.tty),
    ...(typeof value.t === 'number' && Number.isFinite(value.t) ? { t: value.t } : {}),
  }
}

/** The part that reads. The answer reads what was added since the last call. */
export function createTail(path: string, onLine: (line: string) => void, limit = LOG_LIMIT): () => void {
  const size = (): number | undefined => {
    try {
      return statSync(path).size
    }
    catch {
      return undefined
    }
  }
  let offset = size() ?? 0
  return () => {
    const now = size()
    if (now === undefined) {
      offset = 0
      return
    }
    if (now < offset)
      offset = 0
    if (now === offset)
      return
    if (now - offset > MAX_READ)
      offset = now - MAX_READ
    try {
      const chunk = Buffer.alloc(now - offset)
      const handle = openSync(path, 'r')
      let got: number
      try {
        got = readSync(handle, chunk, 0, chunk.length, offset)
      }
      finally {
        closeSync(handle)
      }
      const data = chunk.subarray(0, got)
      const last = data.lastIndexOf(10)
      if (last < 0)
        return
      offset += last + 1
      for (const line of data.toString('utf8', 0, last).split('\n')) {
        if (line !== '')
          onLine(line)
      }
      if (offset > limit) {
        truncateSync(path)
        offset = 0
      }
    }
    catch {
      // The file went away while it was read. The next notification looks again.
    }
  }
}

/** Follows the file by the notifications of its folder. It calls `gaveUp` when the folder cannot be watched. */
export function watchLog(path: string, onLine: (line: string) => void, gaveUp: () => void): () => void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    const read = createTail(path, onLine)
    const watcher = watch(dirname(path), (_event, name) => {
      if (name === null || name === basename(path))
        read()
    })
    watcher.on('error', gaveUp)
    return () => watcher.close()
  }
  catch {
    gaveUp()
    return () => {}
  }
}
