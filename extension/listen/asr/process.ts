/** A child process that talks in lines. The tests give a fake one. */
import { spawn } from 'node:child_process'
import process from 'node:process'

import { LineBuffer } from '../../main/line-buffer'

export interface Child {
  /** False when the process is gone: nothing is written then. */
  write: (text: string) => boolean
  onLine: (callback: (line: string) => void) => void
  /** It comes after the last line, also when the program could not start. */
  onExit: (callback: (code: number | null) => void) => void
  kill: () => void
}

export interface SpawnOptions {
  /** Added to the environment of this process. */
  env?: Record<string, string>
  cwd?: string
}

export type Spawn = (command: string, args: readonly string[], options?: SpawnOptions) => Child

const MAX_LINE_BYTES = 1024 * 1024

export const nodeSpawn: Spawn = (command, args, options = {}) => {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  // A write to a process that just ended gives an error here instead of ending this process.
  child.stdin.on('error', () => {})
  child.on('error', () => {})
  const lines = new LineBuffer(MAX_LINE_BYTES)
  return {
    write(text) {
      if (child.exitCode !== null || child.signalCode !== null || !child.stdin.writable)
        return false
      child.stdin.write(text)
      return true
    },
    onLine: callback => child.stdout.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (line.kind === 'line')
          callback(line.text)
      }
    }),
    onExit: callback => child.on('close', code => callback(code)),
    kill: () => void child.kill('SIGKILL'),
  }
}

/** A line of a helper, or nothing when it is not a JSON object. */
export function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  }
  catch {
    return undefined
  }
}
