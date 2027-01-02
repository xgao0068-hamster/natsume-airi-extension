/**
 * Keeps one helper of listening running. `runHelper` of the watch process gives a program up after some ends.
 * Here it never does: you would have to open AIRI again.
 */
import type { Helper } from '../watch/helpers'
import type { Scheduler } from '../watch/say'
import type { Child, Spawn } from './asr/process'

import { RETRY_SECONDS } from './mic'

/** A helper that ran this long counts anew. */
export const STABLE_SECONDS = 30

export interface KeepOptions {
  spawn: Spawn
  time: Scheduler
  command: string
  args: readonly string[]
  onLine: (line: string) => void
  /** `true`: it ended, and is started again after a while. `false`: the new one wrote its first line. */
  retrying: (on: boolean) => void
  /** A new one gets the newest line again. */
  replay?: boolean
}

export function keepHelper({ spawn, time, command, args, onLine, retrying, replay = false }: KeepOptions): Helper {
  let stopped = false
  let down = false
  let failures = 0
  let last: string | undefined
  let child: Child
  let cancel: (() => void) | undefined
  const run = (): void => {
    const started = time.now()
    child = spawn(command, args)
    child.onLine((line) => {
      if (stopped)
        return
      if (down) {
        down = false
        retrying(false)
      }
      onLine(line)
    })
    child.onExit(() => {
      if (stopped)
        return
      if (time.now() - started >= STABLE_SECONDS)
        failures = 0
      failures += 1
      down = true
      cancel = time.after(RETRY_SECONDS[Math.min(failures, RETRY_SECONDS.length) - 1]!, run)
      retrying(true)
    })
    if (last !== undefined)
      child.write(`${last}\n`)
  }
  run()
  return {
    send(line) {
      if (replay)
        last = line
      child.write(`${line}\n`)
    },
    stop() {
      stopped = true
      cancel?.()
      child.kill()
    },
  }
}
