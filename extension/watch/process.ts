/**
 * The entry of the watch process, an Electron utility process. It is supervised apart from the body and the
 * voice: when it fails for good, Hammerspoon takes the watchers back.
 */
import type { Scheduler } from './say'
import type { WatchInbound, WatchOutbound } from './messages'
import type * as ElectronModule from 'electron'

import { execFile } from 'node:child_process'
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { Japanese } from '../voice/ja'
import { Host } from './host'
import { watchInboundChannel } from './messages'
import { mergeLegacy, parseStored } from './state'
import { parseBattery, watchActivation } from './system'

export const HEARTBEAT_MS = 1000
export const BATTERY_MS = 30_000
export const PROBE_URL = 'http://captive.apple.com/hotspot-detect.html'
const PROBE_TIMEOUT_MS = 6000

export interface WatchPort {
  postMessage: (message: WatchOutbound) => void
  on: (event: 'message', listener: (event: { data: unknown }) => void) => unknown
}

export interface WatchSystem {
  time: Scheduler
  readStored: () => Promise<string | undefined>
  writeStored: (text: string) => Promise<void>
  readLegacy: (domain: string, key: string) => Promise<string | undefined>
  /** The text of `pmset -g batt`. */
  readBattery: () => Promise<string | undefined>
  watchActivation: (activated: () => void) => () => void
  online: () => boolean
  probe: () => Promise<boolean>
}

/** Joins the parts and answers the main layer. A test gives its own system. */
export function startWatch(port: WatchPort, system: WatchSystem) {
  let host: Host | undefined
  const early: WatchInbound[] = []
  let writing = Promise.resolve()
  let batteryTimer: ReturnType<typeof setInterval> | undefined
  let stopActivation: (() => void) | undefined
  const send = (message: WatchOutbound): void => port.postMessage(message)

  const battery = (): void => {
    void system.readBattery().then((text) => {
      const reading = text === undefined ? undefined : parseBattery(text)
      if (reading)
        host?.battery(reading.percent, reading.onPower)
    }).catch(() => {})
  }

  const handle = (message: WatchInbound): void => {
    if (!host) {
      early.push(message)
      return
    }
    host.handle(message)
    if (message.type === 'desk.start') {
      if (message.items.includes('battery') && batteryTimer === undefined) {
        battery()
        batteryTimer = setInterval(battery, BATTERY_MS)
      }
      if (!stopActivation && (message.items.includes('sitting') || message.items.includes('meal')))
        stopActivation = system.watchActivation(() => host?.activated())
    }
    if (message.type === 'desk.system' && message.event === 'power' && batteryTimer !== undefined)
      battery()
  }

  port.on('message', (event) => {
    const parsed = watchInboundChannel.parse(event.data)
    if (parsed.ok)
      handle(parsed.value)
  })

  send({ v: 1, type: 'desk.heartbeat' })
  const heartbeat = setInterval(() => send({ v: 1, type: 'desk.heartbeat' }), HEARTBEAT_MS)

  const ready = (async () => {
    const stored = parseStored(await system.readStored().catch(() => undefined))
    await mergeLegacy(stored, system.readLegacy)
    const save = (): void => {
      const text = JSON.stringify(stored)
      writing = writing.then(() => system.writeStored(text)).catch(() => send({ v: 1, type: 'desk.log', event: 'state-not-written' }))
    }
    host = new Host({ time: system.time, stored, save, japanese: new Japanese(), send, online: system.online, probe: system.probe })
    save()
    for (const message of early.splice(0))
      handle(message)
  })()

  return {
    ready,
    stop() {
      clearInterval(heartbeat)
      clearInterval(batteryTimer)
      stopActivation?.()
      host?.stop()
    },
  }
}

const run = (file: string, args: string[]): Promise<string | undefined> =>
  new Promise(resolve => execFile(file, args, { timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : stdout)))

async function electronNet(): Promise<typeof ElectronModule.net> {
  const electron = await import('electron') as unknown as { net?: typeof ElectronModule.net, default?: { net: typeof ElectronModule.net } }
  return electron.net ?? electron.default!.net
}

if (process.parentPort) {
  const file = join(homedir(), 'Library', 'Application Support', 'natsume', 'desk.json')
  const helper = fileURLToPath(new URL('./natsume-windows', import.meta.url))
  let net: typeof ElectronModule.net | undefined
  void electronNet().then(value => net = value).catch(() => {})
  const running = startWatch(process.parentPort as unknown as WatchPort, {
    time: {
      now: () => Date.now() / 1000,
      after: (seconds, callback) => {
        const timer = setTimeout(callback, seconds * 1000)
        return () => clearTimeout(timer)
      },
    },
    readStored: () => readFile(file, 'utf8'),
    writeStored: async (text) => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(`${file}.new`, text, { mode: 0o600 })
      await rename(`${file}.new`, file)
    },
    readLegacy: (domain, key) => run('/usr/bin/defaults', ['read', domain, key]),
    readBattery: () => run('/usr/bin/pmset', ['-g', 'batt']),
    watchActivation: activated => watchActivation(helper, activated),
    online: () => net?.isOnline() ?? true,
    probe: async () => {
      try {
        const response = await net!.fetch(PROBE_URL, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
        return response.status === 200
      }
      catch {
        return false
      }
    },
  })
  process.on('exit', () => running.stop())
}
