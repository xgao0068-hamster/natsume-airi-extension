/**
 * The helpers that draw in the menu bar and listen for the four key combinations. They run as long as their
 * watcher does, are written to on their input, and end when that closes.
 */
import { execFile, spawn } from 'node:child_process'

import { LineBuffer } from '../main/line-buffer'

export type HelperKind = 'clock' | 'menu' | 'keys'

export interface Helper {
  /** The newest line is also given to a helper that is started again. */
  send: (line: string) => void
  stop: () => void
}

const RETRY_MS = 1000
const MAX_FAILURES = 5
const PROBE_TIMEOUT_MS = 4000

export interface HelperLimit {
  /** This many ends give it up. */
  failures: number
  /** A helper that ran this long counts anew. */
  stableMs: number
}

/**
 * Starts a helper again when it ends, and calls `gaveUp` when it ends too often. `replay`: a new one gets the
 * newest line again.
 */
export function runHelper(executable: string, args: string[], onLine: (line: string) => void, gaveUp: () => void, replay = true, limit?: HelperLimit): Helper {
  let stopped = false
  let failures = 0
  let last: string | undefined
  let write = (_line: string): void => {}
  let kill = (): void => {}
  let retry: ReturnType<typeof setTimeout> | undefined
  const run = (): void => {
    const started = Date.now()
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    const lines = new LineBuffer(4096)
    child.on('error', () => {})
    child.stdin.on('error', () => child.kill('SIGKILL'))
    write = line => void child.stdin.write(`${line}\n`)
    kill = () => void child.kill('SIGKILL')
    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (!stopped && line.kind === 'line')
          onLine(line.text)
      }
    })
    child.once('close', () => {
      if (limit && Date.now() - started >= limit.stableMs)
        failures = 0
      failures += 1
      if (stopped)
        return
      if (failures < (limit?.failures ?? MAX_FAILURES))
        retry = setTimeout(run, RETRY_MS)
      else
        gaveUp()
    })
    if (last !== undefined)
      write(last)
  }
  run()
  return {
    send(line) {
      if (replay)
        last = line
      write(line)
    },
    stop() {
      stopped = true
      clearTimeout(retry)
      kill()
    },
  }
}

/** One question to `natsume-out-probe`. CoreAudio can block it, so it is killed when it takes too long. */
export function probeOutput(executable: string): Promise<string | undefined> {
  return new Promise(resolve => execFile(executable, [], { timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL' }, (error, stdout) => resolve(error ? undefined : stdout)))
}
