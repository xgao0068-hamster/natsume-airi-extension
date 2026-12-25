/**
 * Runs one program of the system for the settings window: `security`, `osascript`, `open`, and `plutil`.
 * A key of the keychain goes in over the standard input only, never on the command line.
 */
import type { Run } from './keys'

import { execFile } from 'node:child_process'

export const runProgram: Run = (file, args, input) => new Promise((resolve) => {
  const child = execFile(file, [...args], { timeout: 120_000 }, (error, stdout) => {
    const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0
    resolve({ code, stdout: String(stdout) })
  })
  // A program that is gone before it reads must not take the app down.
  child.stdin?.on('error', () => undefined)
  child.stdin?.end(input ?? '')
})
