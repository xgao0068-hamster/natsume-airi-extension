import type { LaunchPorts } from './lib/airi-launch'
import type { CreateSocket } from './lib/ask'
import type { ControlTransport } from './lib/control'
import type { RunAskDeps } from './lib/session'

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { environment, getPreferenceValues, open } from '@raycast/api'

import { DEFAULT_CHANNEL_PORT } from './lib/ask'
import { launchAiri } from './lib/airi-launch'
import { systemClock } from './lib/clock'
import { queryAiriState, SOCKET_FILE, SOCKET_FOLDER, WAKE_SOCKET_FILE, withWake } from './lib/control'
import { listens, unixSocketTransport } from './lib/control-net'
import { nodeLockFs, processIsAlive } from './lib/lock-node'
import { OFFICIAL_BUNDLE_ID, OFFICIAL_CONFIG_FILE, OFFICIAL_USER_DATA_FOLDER, resolveToken } from './lib/token'

/** The preferences of the extension. Both are optional. */
interface Preferences {
  token?: string
  port?: string
}

const SUPPORT_FOLDER = join(homedir(), 'Library', 'Application Support')

export function officialConfigPath(): string {
  return join(SUPPORT_FOLDER, OFFICIAL_USER_DATA_FOLDER, OFFICIAL_CONFIG_FILE)
}

export function controlSocketPath(): string {
  return join(SUPPORT_FOLDER, SOCKET_FOLDER, SOCKET_FILE)
}

function wakeSocketPath(): string {
  return join(SUPPORT_FOLDER, SOCKET_FOLDER, WAKE_SOCKET_FILE)
}

function channelPort(): number {
  return parsePort(getPreferenceValues<Preferences>().port)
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
  const found = await Promise.all([listens({ path: controlSocketPath() }), listens({ path: wakeSocketPath() }), listens({ port: channelPort() })])
  return found.includes(true)
}

function launchPorts(ready: () => Promise<boolean>): LaunchPorts {
  return { clock: systemClock, open: openOfficialApp, running: airiRunning, ready }
}

/** For a command on a socket: wait until her extension listens, or stopped by itself. */
export function controlLaunch(): LaunchPorts {
  return launchPorts(async () => await listens({ path: controlSocketPath() }) || await listens({ path: wakeSocketPath() }))
}

/** A port from the preferences. A value that is not a port gives the default. */
export function parsePort(value: string | undefined): number {
  const text = value?.trim() ?? ''
  if (!/^\d{1,5}$/.test(text))
    return DEFAULT_CHANNEL_PORT
  const port = Number(text)
  return port >= 1 && port <= 65_535 ? port : DEFAULT_CHANNEL_PORT
}

/** The standard WebSocket of the Node that runs the extension. */
const createSocket: CreateSocket = (url) => {
  const WebSocketClass = (globalThis as unknown as { WebSocket: new (address: string) => ReturnType<CreateSocket> }).WebSocket
  return new WebSocketClass(url)
}

export function askDeps(): RunAskDeps {
  const preferences = getPreferenceValues<Preferences>()
  return {
    clock: systemClock,
    resolveToken: () => resolveToken({
      readConfigText: () => readFile(officialConfigPath(), 'utf8'),
      preferenceToken: preferences.token,
    }),
    lock: {
      fs: nodeLockFs,
      path: join(environment.supportPath, 'ask.lock'),
      pid: process.pid,
      isAlive: processIsAlive,
    },
    channel: {
      createSocket,
      port: parsePort(preferences.port),
    },
    airiState: () => queryAiriState(controlTransport()),
    // A question goes to the channel of the app, so that is what it waits for.
    launch: (signal, onOpening) => launchAiri(launchPorts(() => listens({ port: channelPort() })), signal, onOpening),
  }
}

export function controlTransport(): ControlTransport {
  return unixSocketTransport(controlSocketPath())
}

/** For `show` only: it also reaches her when she stopped by herself. */
export function showTransport(): ControlTransport {
  return withWake(controlTransport(), unixSocketTransport(wakeSocketPath()))
}
