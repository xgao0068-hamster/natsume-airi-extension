/**
 * The entry of the voice process, an Electron utility process. It is supervised apart from the body
 * process: when it fails for good, she is only quiet.
 */
import type { Http } from './engines'
import type { VoiceInbound, VoiceOutbound } from './messages'
import type { PlayerClock, PlayerProcess } from './player'
import type { Engine } from './synth'
import type * as ElectronModule from 'electron'

import { execFile, spawn } from 'node:child_process'
import { access, mkdir, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { LineBuffer } from '../main/line-buffer'
import { nativeFolder } from '../shared/native'
import { classifyHttpError, fishEngine, keychainKey, soundExists, sovitsEngine } from './engines'
import { Japanese } from './ja'
import { voiceInboundChannel } from './messages'
import { Player } from './player'
import { Synth } from './synth'
import { Voice } from './voice'

export const HEARTBEAT_MS = 1000
/** The sounds of the lines that are said often are made this long after the start. */
const WARM_DELAY_MS = 5000

export interface VoicePort {
  postMessage: (message: VoiceOutbound) => void
  on: (event: 'message', listener: (event: { data: unknown }) => void) => unknown
}

export interface VoiceSystem {
  http: Http
  readKey: () => Promise<string | undefined>
  spawnPlayer: (path: string) => PlayerProcess
  cacheDir: string
  launchSovits: (command: { python: string, args: string[], cwd: string }) => void
  installed: (path: string) => Promise<boolean>
  defaultRoot: string
  clock: PlayerClock
}

/** Joins the parts and answers the main layer. A test gives its own system. */
export function startVoice(port: VoicePort, system: VoiceSystem) {
  let engine: Engine = 'fish'
  let vary = true
  let timeoutMs = 8000
  let root = system.defaultRoot
  const send = (message: VoiceOutbound): void => port.postMessage(message)
  const japanese = new Japanese({ vary: () => vary })
  const synth = new Synth({
    cacheDir: system.cacheDir,
    engine: () => engine,
    exists: soundExists,
    fish: fishEngine({ http: system.http, readKey: system.readKey, now: system.clock.now, timeoutMs: () => timeoutMs }),
    sovits: sovitsEngine({ http: system.http, root: () => root, installed: system.installed, launch: system.launchSovits, now: system.clock.now }),
  })
  const player = new Player(system.spawnPlayer, system.clock)
  const voice = new Voice({ japanese, synth, player, clock: system.clock, send })

  port.on('message', (event) => {
    const parsed = voiceInboundChannel.parse(event.data)
    if (!parsed.ok)
      return
    const message: VoiceInbound = parsed.value
    switch (message.type) {
      case 'voice.say':
        void voice.say(message.id, message.text, message.japanese, message.waitMs)
        return
      case 'voice.stop':
        voice.stop()
        return
      case 'voice.hold':
        voice.hold(message.durationMs)
        return
      case 'voice.configure':
        engine = message.engine
        vary = message.vary
        timeoutMs = message.timeoutS * 1000
        root = message.sovitsRoot ?? system.defaultRoot
    }
  })

  send({ v: 1, type: 'voice.heartbeat' })
  const heartbeat = setInterval(() => send({ v: 1, type: 'voice.heartbeat' }), HEARTBEAT_MS)
  const warm = setTimeout(() => void voice.warm(), WARM_DELAY_MS)

  return {
    voice,
    stop() {
      clearInterval(heartbeat)
      clearTimeout(warm)
      player.stop()
    },
  }
}

/** The network of Chromium follows the proxy settings of the system by itself. */
async function electronHttp(): Promise<Http> {
  const electron = await import('electron') as unknown as { net?: typeof ElectronModule.net, default?: { net: typeof ElectronModule.net } }
  const net = electron.net ?? electron.default!.net
  return async ({ url, method, headers, body, timeoutMs }) => {
    try {
      const response = await net.fetch(url, {
        method,
        ...(headers ? { headers } : {}),
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      return { kind: 'response', status: response.status, body: new Uint8Array(await response.arrayBuffer()) }
    }
    catch (error) {
      return classifyHttpError(error)
    }
  }
}

function spawnPlayer(executable: string, path: string): PlayerProcess {
  const child = spawn(executable, [path], { stdio: ['ignore', 'pipe', 'ignore'] })
  const lines = new LineBuffer(1024)
  return {
    onLine: callback => child.stdout.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (line.kind === 'line')
          callback(line.text)
      }
    }),
    // `close` comes after the last output, also when the program could not start.
    onExit: (callback) => {
      child.on('error', () => {})
      child.on('close', code => callback(code))
    },
    kill: () => void child.kill('SIGKILL'),
  }
}

/** The server goes on after this process, so a reload of the extension does not load the models again. */
async function launchSovits(command: { python: string, args: string[], cwd: string }): Promise<void> {
  const logs = join(homedir(), 'Library', 'Logs', 'zhimo-natsume')
  await mkdir(logs, { recursive: true })
  const log = await open(join(logs, 'gpt-sovits.log'), 'a')
  try {
    const child = spawn(command.python, command.args, {
      cwd: command.cwd,
      detached: true,
      stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, PYTORCH_ENABLE_MPS_FALLBACK: '1' },
    })
    child.on('error', () => {})
    child.unref()
  }
  finally {
    await log.close()
  }
}

if (process.parentPort) {
  const port = process.parentPort as unknown as VoicePort
  const player = join(nativeFolder(dirname(fileURLToPath(import.meta.url))), 'natsume-play')
  // The process listens at once, so that the settings sent at its start are not lost. The network comes later.
  const network = electronHttp()
  network.catch(() => {})
  {
    const http: Http = async request => (await network)(request)
    const running = startVoice(port, {
      http,
      readKey: keychainKey((file, args) => new Promise(resolve =>
        execFile(file, [...args], { timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : stdout)))),
      spawnPlayer: path => spawnPlayer(player, path),
      cacheDir: join(homedir(), 'Library', 'Caches', 'zhimo-natsume', 'tts'),
      launchSovits: command => void launchSovits(command).catch(() => {}),
      installed: path => access(path).then(() => true, () => false),
      defaultRoot: join(homedir(), 'PycharmProjects', 'natsume'),
      clock: {
        now: () => performance.now(),
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
        clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
    })
    process.on('exit', () => running.stop())
  }
}
