/**
 * Opens the official app when a command that calls her finds it not running. The ports come from the caller, so
 * this has no Raycast and no socket of its own.
 *
 * Only AIRI that does not run is opened. When AIRI runs and the extension stopped, nothing is opened: `show`
 * goes to the wake socket as before.
 */
import type { Clock } from './clock'
import type { ControlCommand, ControlTransport } from './control'

import { sleep } from './clock'
import { sendControl } from './control'
import { ControlError } from './errors'

export const LAUNCH_LIMITS = Object.freeze({ waitMs: 20_000, pollMs: 500 })

export interface LaunchPorts {
  clock: Clock
  /** Opens the official app. */
  open: () => Promise<void>
  /** Something of AIRI answers: the app runs. It sends nothing. */
  running: () => Promise<boolean>
  /** What the caller needs is there. It sends nothing. */
  ready: () => Promise<boolean>
}

/**
 * Opens AIRI when it does not run, and waits until `ready`, at most `waitMs`. It gives back the time by which the
 * wait ends when it opened the app, and `undefined` when it opened nothing. It does not fail: what the caller does
 * next tells what is wrong.
 */
export async function launchAiri(ports: LaunchPorts, signal?: AbortSignal, onOpening?: () => void): Promise<number | undefined> {
  if (await ports.running() || signal?.aborted)
    return undefined
  onOpening?.()
  try {
    await ports.open()
  }
  catch {
    return undefined
  }
  const deadline = ports.clock.now() + LAUNCH_LIMITS.waitMs
  while (!signal?.aborted && ports.clock.now() < deadline && !await ports.ready())
    await sleep(ports.clock, LAUNCH_LIMITS.pollMs, signal)
  return deadline
}

/**
 * Sends a command that calls her. With AIRI not running, it opens the app, waits for the control socket, and sends
 * the command again. A `not-ready` answer means that her window is still to come, and only `show` and
 * `open-settings` take this path: both may be sent again. The reply is the one of `sendControl`.
 */
export async function sendCalling(command: ControlCommand, transport: ControlTransport, ports: LaunchPorts): Promise<string> {
  try {
    return await sendControl(command, transport)
  }
  catch (first) {
    if (!(first instanceof ControlError) || first.code !== 'not-running')
      throw first
    const deadline = await launchAiri(ports)
    if (deadline === undefined)
      throw first
    for (;;) {
      try {
        return await sendControl(command, transport)
      }
      catch (error) {
        const early = error instanceof ControlError && error.code === 'rejected' && error.message === 'not-ready'
        if (!early || ports.clock.now() >= deadline)
          throw error
        await sleep(ports.clock, LAUNCH_LIMITS.pollMs)
      }
    }
  }
}
