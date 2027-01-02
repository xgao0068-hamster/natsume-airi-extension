/**
 * The entry of the listen process, an Electron utility process. It is supervised apart from the others: when
 * it fails for good, Hammerspoon listens again. All rules are in `host.ts`; here is only what it asks of the
 * computer.
 */
import type { OutputVolume } from './wake-call'
import type { ListenSystem } from './host'
import type { ListenOutbound } from './messages'
import type * as ElectronModule from 'electron'

import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, watch, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { nativeFolder } from '../shared/native'
import { createHelper } from '../watch/agenda'
import { nodeSpawn } from './asr/process'
import { readFrom } from './asr/wav'
import { openWebSocket } from './asr/websocket'
import { startHost } from './host'
import { keepHelper } from './keep-helper'
import { createMediaControl } from './media'
import { listenInboundChannel } from './messages'
import { runPermissionProgram } from './permissions'
import { createSpawnRecorder, curlDownload, embedVoices, readDefaultInput, voiceprintFiles } from './speech-helper'
import { tipTheme } from './theme'
import { diskFiles } from './vocabulary-files'

export const HEARTBEAT_MS = 1000
const WATCH_WAIT_MS = 100
const COMMAND_TIMEOUT_MS = 60_000
/** `osascript` runs while the process waits, so well under the heartbeat of the main layer. */
const VOLUME_TIMEOUT_MS = 2000
const MEDIA_TIMEOUT_MS = 5000

export interface ListenPort {
  postMessage: (message: ListenOutbound) => void
  on: (event: 'message', listener: (event: { data: unknown }) => void) => unknown
}

/** Joins the parts and answers the main layer. A test gives its own system. */
export function startListen(port: ListenPort, system: Omit<ListenSystem, 'send'>) {
  const send = (message: ListenOutbound): void => port.postMessage(message)
  const host = startHost({ ...system, send })

  port.on('message', (event) => {
    const parsed = listenInboundChannel.parse(event.data)
    if (parsed.ok)
      host.handle(parsed.value)
  })

  send({ v: 1, type: 'listen.heartbeat' })
  const heartbeat = setInterval(() => send({ v: 1, type: 'listen.heartbeat' }), HEARTBEAT_MS)

  return {
    host,
    stop() {
      clearInterval(heartbeat)
      host.dispose()
    },
  }
}

/** The network of Chromium follows the proxy settings of the system by itself. */
async function electronNet(): Promise<typeof ElectronModule.net> {
  const electron = await import('electron') as unknown as { net?: typeof ElectronModule.net, default?: { net: typeof ElectronModule.net } }
  return electron.net ?? electron.default!.net
}

const succeeds = (file: string, args: readonly string[]): Promise<boolean> =>
  new Promise(resolve => execFile(file, [...args], { timeout: COMMAND_TIMEOUT_MS }, error => resolve(!error)))

/** The volume of the default output. It has no name of the device, so a change of device is not seen. */
const outputVolume: OutputVolume = {
  read() {
    try {
      const out = execFileSync('/usr/bin/osascript', ['-e', 'get volume settings'], { timeout: VOLUME_TIMEOUT_MS, encoding: 'utf8' })
      const volume = /output volume:(\d+)/.exec(out)
      return volume ? { uid: 'default', volume: Number(volume[1]), muted: /output muted:true/.test(out) } : undefined
    }
    catch {
      return undefined
    }
  },
  set(volume) {
    try {
      const level = Math.round(Math.max(0, Math.min(100, volume)))
      execFileSync('/usr/bin/osascript', ['-e', `set volume output volume ${level}`], { timeout: VOLUME_TIMEOUT_MS })
      return true
    }
    catch {
      return false
    }
  },
}

function watchFile(path: string, changed: () => void): () => void {
  let waiting: ReturnType<typeof setTimeout> | undefined
  try {
    // The folder: a file that is replaced in one step is another file afterwards.
    const watcher = watch(dirname(path), (_event, name) => {
      if (name !== null && name !== basename(path))
        return
      clearTimeout(waiting)
      waiting = setTimeout(changed, WATCH_WAIT_MS)
    })
    watcher.on('error', () => watcher.close())
    return () => {
      clearTimeout(waiting)
      watcher.close()
    }
  }
  catch {
    return () => {}
  }
}

/** The programs are built next to this file. */
function nodeSystem(): Omit<ListenSystem, 'send'> {
  const beside = (name: string): string => join(nativeFolder(dirname(fileURLToPath(import.meta.url))), name)
  const helpers = {
    speech: beside('natsume-speech'),
    whisper: beside('natsume-whisper'),
    tip: beside('natsume-tip'),
    keys: beside('natsume-keys'),
    permission: beside('natsume-permission'),
    sense: beside('natsume-sense'),
  }
  const mediaScript = fileURLToPath(new URL('./media-control.js', import.meta.url))
  const theme = JSON.stringify(tipTheme())
  const pid = String(process.pid)
  const time: ListenSystem['time'] = {
    now: () => Date.now() / 1000,
    after: (seconds, callback) => {
      const timer = setTimeout(callback, seconds * 1000)
      return () => clearTimeout(timer)
    },
  }
  const keep = (command: string, args: string[], onLine: (line: string) => void, retrying: (on: boolean) => void, replay = false) =>
    keepHelper({ spawn: nodeSpawn, time, command, args, onLine, retrying, replay })
  return {
    time,
    date: () => new Date(),
    home: homedir(),
    helpers,
    exists: existsSync,
    mkdir: dir => void mkdirSync(dir, { recursive: true }),
    remove: path => rmSync(path, { force: true }),
    run: runPermissionProgram,
    spawnRecorder: createSpawnRecorder(helpers.speech),
    spawnKeys: (line, retrying) => keep(helpers.keys, [pid], line, retrying, true),
    spawnTip: (line, retrying) => keep(helpers.tip, [pid, theme], line, retrying),
    watchMeetingApp: (on, retrying) => {
      const helper = keep(helpers.sense, ['--meeting-app', pid], (line) => {
        try {
          const fact = JSON.parse(line) as { kind?: unknown, open?: unknown } | null
          if (fact?.kind === 'meetingApp' && typeof fact.open === 'boolean')
            on(fact.open)
        }
        catch {
          // Not a line of the program.
        }
      }, retrying)
      return () => helper.stop()
    },
    spawn: nodeSpawn,
    openSocket: openWebSocket,
    fetch: async (url, init) => (await electronNet()).fetch(url, init),
    modelFetch: async (url, init) => {
      const response = await (await electronNet()).fetch(url, init)
      return { status: response.status, body: response.body as unknown as AsyncIterable<Uint8Array> | null }
    },
    readKey: service => new Promise(resolve => execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', service, '-a', 'hammerspoon', '-w'],
      { timeout: COMMAND_TIMEOUT_MS },
      (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined),
    )),
    files: diskFiles,
    audioFiles: {
      readFrom,
      write: (path, data) => writeFileSync(path, data),
      remove: path => rmSync(path, { force: true }),
    },
    voiceFiles: voiceprintFiles,
    embed: (model, files) => embedVoices(helpers.speech, model, files),
    download: curlDownload,
    currentDevice: () => readDefaultInput(helpers.speech),
    output: outputVolume,
    open: args => succeeds('/usr/bin/open', args),
    runShortcut: name => succeeds('/usr/bin/shortcuts', ['run', name]),
    media: createMediaControl(command => new Promise(resolve => execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', mediaScript, command],
      { timeout: MEDIA_TIMEOUT_MS },
      (error, stdout) => resolve(error ? undefined : stdout),
    ))),
    eventsHelper: createHelper(beside('natsume-events.app')),
    watchFile,
  }
}

if (process.parentPort)
  startListen(process.parentPort as unknown as ListenPort, nodeSystem())
