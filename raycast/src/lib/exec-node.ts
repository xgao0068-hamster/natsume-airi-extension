import type { Exec } from './shortcuts'

import { spawn } from 'node:child_process'

/** Runs a program with an argument list. There is no shell, and the standard input is closed. */
export const nodeExec: Exec = (file, args, options) => new Promise((resolve) => {
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false })
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let finished = false

  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGTERM')
  }, options.timeoutMs)

  function finish(code: number | null): void {
    if (finished)
      return
    finished = true
    clearTimeout(timer)
    resolve({ code, stdout, stderr, timedOut })
  }

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    if (stdout.length < options.maxBytes)
      stdout += chunk
  })
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < 4000)
      stderr += chunk
  })
  child.on('error', () => finish(null))
  child.on('close', code => finish(code))
})
