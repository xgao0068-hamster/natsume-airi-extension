/** What the watch process reads from the system: the battery, and which application came to the front. */
import { spawn } from 'node:child_process'
import process from 'node:process'

import { LineBuffer } from '../main/line-buffer'

/** The answer of `pmset -g batt`. A Mac without a battery has none. */
export function parseBattery(text: string): { percent: number, onPower: boolean } | undefined {
  const percent = /InternalBattery[^\n]*?\s(\d{1,3})%/.exec(text)
  if (!percent)
    return undefined
  return { percent: Number(percent[1]), onPower: text.includes('\'AC Power\'') }
}

/** Whether a line of `natsume-windows --apps` says that an application came to the front. Only that is read. */
export function isActivation(line: string): boolean {
  try {
    return (JSON.parse(line) as { kind?: unknown }).kind === 'activated'
  }
  catch {
    return false
  }
}

const RETRY_MS = 1000
const MAX_FAILURES = 5

/** Calls `activated` when another application comes to the front. No name leaves this function. */
export function watchActivation(executable: string, activated: () => void): () => void {
  let stopped = false
  let failures = 0
  let kill = (): void => {}
  let retry: ReturnType<typeof setTimeout> | undefined
  const run = (): void => {
    const child = spawn(executable, ['--apps', String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] })
    const lines = new LineBuffer(4096)
    child.on('error', () => {})
    child.stdin.on('error', () => child.kill('SIGKILL'))
    kill = () => void child.kill('SIGKILL')
    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (line.kind === 'line' && isActivation(line.text))
          activated()
      }
    })
    child.once('close', () => {
      failures += 1
      if (!stopped && failures < MAX_FAILURES)
        retry = setTimeout(run, RETRY_MS)
    })
  }
  run()
  return () => {
    stopped = true
    clearTimeout(retry)
    kill()
  }
}
