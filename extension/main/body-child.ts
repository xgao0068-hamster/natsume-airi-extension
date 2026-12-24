import type { BodyInbound } from '../shared'
import type { ChildEvents } from './supervisor'

import process from 'node:process'

/** What is used of an Electron utility process. */
export interface UtilityChild<M = BodyInbound> {
  /** The process id. It is `undefined` before the child is spawned and after it has exited. */
  readonly pid?: number
  postMessage: (message: M) => void
  on: ((event: 'message', listener: (message: unknown) => void) => unknown)
    & ((event: 'exit', listener: (code: number) => void) => unknown)
    & ((event: 'spawn', listener: () => void) => unknown)
}

/** Ends a process at once. It does not wait for it. */
export type KillProcess = (pid: number) => void

const killNow: KillProcess = (pid) => {
  process.kill(pid, 'SIGKILL')
}

/**
 * Makes the handle of the supervisor from a utility process.
 *
 * `kill` of the utility process itself is not used. In Electron it sends SIGTERM and then waits for the
 * exit on the calling thread, up to 2 seconds on macOS. A child that is stopped or hangs does not answer
 * SIGTERM, so the main process of the official app stood still for that time. SIGKILL ends such a child
 * too, and the signal returns at once. Electron sees the exit and reaps the child by itself.
 *
 * Only the child that was started here is signalled: its own `pid`, and only while it has not exited.
 */
export function utilityChildHandle<M = BodyInbound>(child: UtilityChild<M>, events: ChildEvents, kill: KillProcess = killNow): { send: (message: M) => void, kill: () => void } {
  let wanted = false
  let exited = false

  const end = (): void => {
    const pid = child.pid
    // A number that is not a positive integer would reach a group of processes, or nothing.
    if (exited || pid === undefined || !Number.isInteger(pid) || pid <= 0)
      return
    try {
      kill(pid)
    }
    catch {
      // It is gone already.
    }
  }

  child.on('message', message => events.onMessage(message))
  child.on('exit', (code) => {
    exited = true
    events.onExit(String(code))
  })
  // A kill that came before the child was there is done now.
  child.on('spawn', () => {
    if (wanted)
      end()
  })

  return {
    send: message => child.postMessage(message),
    kill: () => {
      wanted = true
      end()
    },
  }
}
