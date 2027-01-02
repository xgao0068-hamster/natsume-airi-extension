/**
 * Runs `orca` for the watch process: a list of arguments, no shell, no input, and a limit of time and size.
 * What is still running when the process stops is ended.
 */
import type { ChildProcess } from 'node:child_process'

import type { OrcaExec } from '../shared/orca'

import { spawn } from 'node:child_process'

export function createOrcaExec(): { exec: OrcaExec, stop: () => void } {
  const running = new Set<ChildProcess>()
  const exec: OrcaExec = (file, args, options) => new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'], shell: false })
    running.add(child)
    const chunks: string[] = []
    let size = 0
    let finished = false
    const finish = (code: number | null, timedOut = false): void => {
      if (finished)
        return
      finished = true
      clearTimeout(timer)
      running.delete(child)
      resolve({ code, stdout: chunks.join(''), timedOut })
    }
    // The answer does not wait for the end: something that it started can hold the output open.
    const end = (timedOut: boolean): void => {
      child.kill('SIGKILL')
      child.stdout.destroy()
      finish(null, timedOut)
    }
    const timer = setTimeout(end, options.timeoutMs, true)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      size += chunk.length
      if (size > options.maxBytes)
        return end(false)
      chunks.push(chunk)
    })
    child.on('error', () => finish(null))
    child.on('close', code => finish(code))
  })
  return {
    exec,
    stop() {
      for (const child of running)
        child.kill('SIGKILL')
      running.clear()
    },
  }
}
