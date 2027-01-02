import type { LaunchPorts } from './lib/airi-launch'
import type { ControlTransport } from './lib/control'
import type { RunAskDeps } from './lib/session'

import { homedir } from 'node:os'
import { join } from 'node:path'

import { open } from '@raycast/api'

import { callForAsk, DEFAULT_CHANNEL_PORT, OFFICIAL_BUNDLE_ID, OFFICIAL_USER_DATA_FOLDER } from './lib/airi-launch'
import { systemClock } from './lib/clock'
import { sendControl, showCommand, SOCKET_FILE, SOCKET_FOLDER, WAKE_SOCKET_FILE, withWake } from './lib/control'
import { listens, unixAskConnect, unixSocketTransport } from './lib/control-net'

const SUPPORT_FOLDER = join(homedir(), 'Library', 'Application Support')

export function controlSocketPath(): string {
  return join(SUPPORT_FOLDER, SOCKET_FOLDER, SOCKET_FILE)
}

function wakeSocketPath(): string {
  return join(SUPPORT_FOLDER, SOCKET_FOLDER, WAKE_SOCKET_FILE)
}

/**
 * The official app is named by its bundle id: an older application with a like name may be on the Mac. `open`
 * of Raycast needs a target, and that is the data folder of the app.
 */
export async function openOfficialApp(): Promise<void> {
  await open(join(SUPPORT_FOLDER, OFFICIAL_USER_DATA_FOLDER), OFFICIAL_BUNDLE_ID)
}

/** AIRI runs when one of its doors is open: our socket, the wake socket, or the channel of the app. */
async function airiRunning(): Promise<boolean> {
  const found = await Promise.all([listens({ path: controlSocketPath() }), listens({ path: wakeSocketPath() }), listens({ port: DEFAULT_CHANNEL_PORT })])
  return found.includes(true)
}

function launchPorts(ready: () => Promise<boolean>): LaunchPorts {
  return { clock: systemClock, open: openOfficialApp, running: airiRunning, ready }
}

/** For a command on a socket: wait until her extension listens, or stopped by itself. */
export function controlLaunch(): LaunchPorts {
  return launchPorts(async () => await listens({ path: controlSocketPath() }) || await listens({ path: wakeSocketPath() }))
}

export function askDeps(): RunAskDeps {
  return {
    clock: systemClock,
    connect: unixAskConnect(controlSocketPath()),
    // A question goes to her, so that is what it waits for.
    launch: (signal, onOpening) => callForAsk({
      ...controlLaunch(),
      listening: () => listens({ path: controlSocketPath() }),
      wake: async () => {
        await sendControl(showCommand(), unixSocketTransport(wakeSocketPath()))
      },
    }, signal, onOpening),
  }
}

export function controlTransport(): ControlTransport {
  return unixSocketTransport(controlSocketPath())
}

/** For `show` only: it also reaches her when she stopped by herself. */
export function showTransport(): ControlTransport {
  return withWake(controlTransport(), unixSocketTransport(wakeSocketPath()))
}
