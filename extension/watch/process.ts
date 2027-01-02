/**
 * The entry of the watch process, an Electron utility process. It is supervised apart from the body and the
 * voice: when it fails for good, Hammerspoon takes the watchers back.
 */
import type { WatchContext } from './context'
import type { FileReader, Folders } from './folders'
import type { OrcaReply } from '../shared/orca'
import type { Scheduler } from './say'
import type { DeskItem, OsuCursor } from '../shared/desk'
import type { RunHelper } from './agenda'
import type { WatchInbound, WatchOutbound } from './messages'
import type { Helper, HelperKind } from './helpers'
import type { OsuLine, OsuRead, OsuTail } from './osu-log'
import type { NowPlaying, SenseFact, SenseMode } from './system'
import type * as ElectronModule from 'electron'

import { execFile } from 'node:child_process'
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { callOrca, orcaFiles } from '../shared/orca'
import { Japanese } from '../voice/ja'
import { createHelper } from './agenda'
import { createBeats } from './beats'
import { fileReader, screenshotDir, watchFolders } from './folders'
import { probeOutput, runHelper } from './helpers'
import { Host } from './host'
import { parseClaudeLine, parseCommandLine, watchLog } from './log-tail'
import { watchInboundChannel } from './messages'
import { createOrcaExec } from './orca-exec'
import { OSU_APPS } from './observers/osu'
import { readOsuSince, watchOsuLog } from './osu-log'
import { mergeLegacy, parseStored } from './state'
import { createMusicReader, createNowPlayingSource, fileCache, parseBattery, parseFail, streamLines, watchActivation, watchFocusFile, watchSense } from './system'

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
  /** One source of `natsume-sense`. `gaveUp`: it cannot be kept running. */
  watchSense: (mode: SenseMode, fact: (fact: SenseFact) => void, gaveUp: () => void) => () => void
  watchFocus: (changed: (on: boolean) => void, gaveUp: () => void) => () => void
  online: () => boolean
  probe: () => Promise<boolean>
  forgetSong: () => void
  nowPlaying: (netease: boolean) => Promise<NowPlaying | undefined>
  watchOsuLog: (line: (line: OsuLine) => void) => OsuTail
  /** `natsume-beats --listen`, until the answer is called. */
  listenBeats: (line: (line: string) => void, ended: () => void) => () => void
  /** The line of `natsume-beats --check`. */
  checkBeats: () => Promise<string | undefined>
  /** The lines that are added to `cmd.log`, `claude.log`, or `fail.log`. */
  watchLog: (name: 'cmd' | 'claude' | 'fail', line: (line: string) => void, gaveUp: () => void) => () => void
  /** The files of the caches that Hammerspoon shares. */
  cache: WatchContext['cache']
  /** The lines of the log of osu! since a place. */
  readOsu: (cursor: OsuCursor | undefined) => OsuRead
  /** Whether osu! runs now. */
  osuRunning: () => Promise<boolean>
  /** The folders of the downloads and of the screenshots. */
  watchFolders: (ready: (folders: Folders) => void, changed: (dir: string, name: string) => void, gaveUp: () => void) => () => void
  files: FileReader
  /** `/usr/bin/open`. */
  open: (args: string[]) => void
  /** `natsume-ocr --copy`: the number of the characters that it put on the clipboard. */
  ocr: (path: string) => Promise<number | undefined>
  /** `natsume-bar` or `natsume-keys`, until it is stopped. */
  helper: (kind: HelperKind, line: (line: string) => void, gaveUp: () => void) => Helper
  /** The line of `natsume-out-probe`. */
  probeOutput: () => Promise<string | undefined>
  /** The helper of reminders and calendar. */
  eventsHelper: RunHelper
  openLink: (link: string) => void
  /** `/usr/bin/pbcopy`. `false`: it could not. */
  copy: (text: string) => Promise<boolean>
  /** Runs `orca`, which only reads. */
  orca?: (args: string[]) => Promise<OrcaReply>
}

/** The watchers that read each source of `natsume-sense`. */
const SENSE_USERS: Readonly<Record<SenseMode, readonly DeskItem[]>> = {
  front: ['game', 'apps', 'osu', 'shell', 'claude', 'wechat', 'osuday'],
  meeting: ['meeting', 'wechat'],
  volume: ['volume', 'output'],
  theme: ['screen'],
  music: ['music'],
}

/** Joins the parts and answers the main layer. A test gives its own system. */
export function startWatch(port: WatchPort, system: WatchSystem) {
  let host: Host | undefined
  const early: WatchInbound[] = []
  let writing = Promise.resolve()
  let batteryTimer: ReturnType<typeof setInterval> | undefined
  let stopActivation: (() => void) | undefined
  let stopSources: (() => void)[] | undefined
  let osuInFront = false
  const send = (message: WatchOutbound): void => {
    if (message.type === 'desk.osu')
      osuInFront = message.screen !== 'none'
    port.postMessage(message)
  }

  let beatEpoch = 0
  let canFollow = false
  const beats = createBeats({
    time: system.time,
    listen: system.listenBeats,
    check: system.checkBeats,
    beat: beat => send({ v: 1, type: 'desk.beat', epoch: beatEpoch, ...(beat ? { beat } : {}) }),
    state: state => send({ v: 1, type: 'desk.beat-state', epoch: beatEpoch, ...state }),
  })

  const changedTrack = (): void => {
    // Clear the stage beat before the music event can start another move.
    if (!osuInFront)
      beats.forget()
  }

  const battery = (): void => {
    void system.readBattery().then((text) => {
      const reading = text === undefined ? undefined : parseBattery(text)
      if (reading)
        host?.battery(reading.percent, reading.onPower)
    }).catch(() => {})
  }

  /** Only the sources that a watcher of this run reads. */
  const sources = (items: readonly DeskItem[]): void => {
    if (stopSources)
      return
    stopSources = []
    let tail: OsuTail | undefined
    if (items.includes('osu')) {
      tail = system.watchOsuLog(line => host?.sense({ kind: 'osu', line }))
      stopSources.push(() => tail?.close())
    }
    for (const [mode, users] of Object.entries(SENSE_USERS) as [SenseMode, readonly DeskItem[]][]) {
      const wanted = users.filter(item => items.includes(item))
      if (wanted.length > 0)
        stopSources.push(system.watchSense(mode, (fact) => {
          host?.sense(fact)
          // osu! came to the front: a log or a folder that came meanwhile is picked up.
          if (fact.kind === 'front' && fact.bundle !== undefined && OSU_APPS.has(fact.bundle))
            tail?.poke()
        }, () => wanted.forEach(item => host?.lost(item))))
    }
    if (items.includes('focus'))
      stopSources.push(system.watchFocus(on => host?.sense({ kind: 'focus', on }), () => host?.lost('focus')))
    if (items.includes('shell')) {
      stopSources.push(system.watchLog('cmd', (line) => {
        const entry = parseCommandLine(line)
        if (entry)
          host?.sense({ kind: 'command', entry })
      }, () => host?.lost('shell')))
    }
    if (items.includes('claude')) {
      stopSources.push(system.watchLog('claude', (line) => {
        const entry = parseClaudeLine(line)
        if (entry)
          host?.sense({ kind: 'claude', entry })
      }, () => host?.lost('claude')))
    }
    if (items.includes('files')) {
      stopSources.push(system.watchFolders(
        folders => host?.sense({ kind: 'folders', folders }),
        (dir, name) => host?.sense({ kind: 'file', dir, name }),
        () => host?.lost('files'),
      ))
    }
    if (items.includes('notice')) {
      stopSources.push(system.watchLog('fail', (line) => {
        const entry = parseFail(line)
        if (entry)
          host?.sense({ kind: 'fail', entry })
      }, () => host?.lost('notice')))
    }
  }

  const handle = (message: WatchInbound): void => {
    if (!host) {
      early.push(message)
      return
    }
    if (message.type === 'desk.beats-allowed') {
      beatEpoch = message.epoch
      beats.allow(message.allowed)
      if (message.allowed && canFollow)
        void beats.check()
      return
    }
    if (message.type === 'desk.beats-check') {
      void beats.recheck()
      return
    }
    if (message.type === 'desk.beats') {
      beats.want(message.on)
      return
    }
    if (message.type === 'desk.beats-hold') {
      beats.hold(message.ms)
      return
    }
    host.handle(message)
    if (message.type === 'desk.sync')
      beats.sync()
    if (message.type === 'desk.start') {
      // Said once at the start, so that a missing permission shows before the first song.
      beatEpoch = message.epoch ?? 0
      beats.allow(message.beatsAllowed ?? true)
      canFollow = message.items.includes('music') || message.items.includes('osu')
      if (canFollow)
        void beats.check()
      if (message.items.includes('battery') && batteryTimer === undefined) {
        battery()
        batteryTimer = setInterval(battery, BATTERY_MS)
      }
      if (!stopActivation && (message.items.includes('sitting') || message.items.includes('meal')))
        stopActivation = system.watchActivation(() => host?.activated())
      sources(message.items)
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
    host = new Host({ time: system.time, stored, save, japanese: new Japanese(), send, changedTrack, audition: listener => beats.audition(listener), online: system.online, probe: system.probe, nowPlaying: system.nowPlaying, forgetSong: system.forgetSong, files: system.files, open: system.open, ocr: system.ocr, helper: system.helper, probeOutput: system.probeOutput, cache: system.cache, readOsu: system.readOsu, osuRunning: system.osuRunning, eventsHelper: system.eventsHelper, openLink: system.openLink, copy: system.copy, ...(system.orca ? { orca: system.orca } : {}) })
    save()
    for (const message of early.splice(0))
      handle(message)
  })()

  return {
    ready,
    stop() {
      clearInterval(heartbeat)
      clearInterval(batteryTimer)
      const closed = beats.stop()
      stopActivation?.()
      stopSources?.forEach(stop => stop())
      host?.stop()
      return closed
    },
  }
}

const run = (file: string, args: string[], timeout = 10_000): Promise<string | undefined> =>
  new Promise(resolve => execFile(file, args, { timeout }, (error, stdout) => resolve(error ? undefined : stdout)))

/** The text goes in by stdin, so it is in no list of processes. */
const copy = (text: string): Promise<boolean> => new Promise((resolve) => {
  // An application that was not started from a shell has no locale, and `pbcopy` then garbles Chinese.
  const child = execFile('/usr/bin/pbcopy', [], { timeout: 10_000, env: { ...process.env, LC_CTYPE: 'UTF-8' } }, error => resolve(!error))
  child.stdin?.on('error', () => {})
  child.stdin?.end(text)
})

/** Words of a large screenshot take a while. */
const OCR_TIMEOUT_MS = 30_000

async function electronNet(): Promise<typeof ElectronModule.net> {
  const electron = await import('electron') as unknown as { net?: typeof ElectronModule.net, default?: { net: typeof ElectronModule.net } }
  return electron.net ?? electron.default!.net
}

if (process.parentPort) {
  const file = join(homedir(), 'Library', 'Application Support', 'natsume', 'desk.json')
  const helper = fileURLToPath(new URL('./natsume-windows', import.meta.url))
  const sense = fileURLToPath(new URL('./natsume-sense', import.meta.url))
  const nowPlayingScript = fileURLToPath(new URL('./nowplaying.js', import.meta.url))
  const beatsHelper = fileURLToPath(new URL('./natsume-beats', import.meta.url))
  const ocrHelper = fileURLToPath(new URL('./natsume-ocr', import.meta.url))
  /** The logs of the hooks, as for `watch/shell.lua` and `watch/claude.lua`. */
  const caches = join(homedir(), 'Library', 'Caches', 'zhimo-natsume')
  const barHelper = fileURLToPath(new URL('./natsume-bar', import.meta.url))
  const keysHelper = fileURLToPath(new URL('./natsume-keys', import.meta.url))
  const outProbe = fileURLToPath(new URL('./natsume-out-probe', import.meta.url))
  /** Hammerspoon draws her head and writes it here. It stays for when Hammerspoon is gone. */
  const menuIcon = join(dirname(file), 'menu-icon.png')
  const osuLogs = join(homedir(), 'Library', 'Application Support', 'osu', 'logs')
  /** Built beside this file. It is an application of its own, so that macOS asks for it by its name. */
  const eventsApp = fileURLToPath(new URL('./natsume-events.app', import.meta.url))
  /** The two shortcuts of do-not-disturb write here, as for `watch/focus.lua`. */
  const focusFile = join(homedir(), 'Library', 'Caches', 'zhimo-natsume', 'focus')
  let net: typeof ElectronModule.net | undefined
  void electronNet().then(value => net = value).catch(() => {})
  const time: Scheduler = {
    now: () => Date.now() / 1000,
    after: (seconds, callback) => {
      const timer = setTimeout(callback, seconds * 1000)
      return () => clearTimeout(timer)
    },
  }
  const song = createNowPlayingSource(time, (line, ended) =>
    streamLines('/usr/bin/osascript', ['-l', 'JavaScript', nowPlayingScript, '--stream', String(process.pid)], line, ended))
  const music = createMusicReader(song, () => run('/usr/bin/pmset', ['-g', 'assertions']))
  const orca = createOrcaExec()
  const running = startWatch(process.parentPort as unknown as WatchPort, {
    time,
    readStored: () => readFile(file, 'utf8'),
    writeStored: async (text) => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(`${file}.new`, text, { mode: 0o600 })
      await rename(`${file}.new`, file)
    },
    readLegacy: (domain, key) => run('/usr/bin/defaults', ['read', domain, key]),
    readBattery: () => run('/usr/bin/pmset', ['-g', 'batt']),
    watchActivation: activated => watchActivation(helper, activated),
    watchSense: (mode, fact, gaveUp) => watchSense(sense, mode, fact, gaveUp),
    watchFocus: (changed, gaveUp) => watchFocusFile(focusFile, changed, gaveUp),
    online: () => net?.isOnline() ?? true,
    ...music,
    watchOsuLog: line => watchOsuLog(osuLogs, line),
    readOsu: cursor => readOsuSince(osuLogs, cursor),
    // It asks the system only: nothing is sent to osu!, and no permission is needed.
    osuRunning: async () => {
      const answers = await Promise.all([...OSU_APPS].map(id => run('/usr/bin/osascript', ['-e', `application id "${id}" is running`])))
      return answers.some(answer => answer?.trim() === 'true')
    },
    cache: fileCache(caches),
    eventsHelper: createHelper(eventsApp),
    openLink: link => void execFile('/usr/bin/open', [link], () => {}),
    orca: args => callOrca(orca.exec, orcaFiles(homedir()), args),
    copy,
    // The parent of this process is the application, whose own sound is left out.
    listenBeats: (line, ended) => streamLines(beatsHelper, ['--listen', String(process.pid), String(process.ppid)], line, ended, 5000),
    checkBeats: () => run(beatsHelper, ['--check']),
    watchLog: (name, line, gaveUp) => watchLog(join(caches, `${name}.log`), line, gaveUp),
    watchFolders: (ready, changed, gaveUp) => {
      const desktop = join(homedir(), 'Desktop')
      const setting = async (): Promise<string | undefined> =>
        screenshotDir(await run('/usr/bin/defaults', ['read', 'com.apple.screencapture', 'location']), homedir(), desktop)
      return watchFolders(join(homedir(), 'Downloads'), desktop, setting, ready, changed, gaveUp)
    },
    files: fileReader,
    open: args => void run('/usr/bin/open', args),
    ocr: async (path) => {
      const output = await run(ocrHelper, ['--copy', path], OCR_TIMEOUT_MS)
      const count = Number(output?.trim())
      return output !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : undefined
    },
    helper: (kind, line, gaveUp) => kind === 'keys'
      ? runHelper(keysHelper, [String(process.pid)], line, gaveUp)
      : runHelper(barHelper, [`--${kind}`, String(process.pid), menuIcon], line, gaveUp),
    probeOutput: () => probeOutput(outProbe),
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
  const stop = () => {
    song.stop()
    orca.stop()
    return running.stop()
  }
  process.once('SIGTERM', () => {
    process.off('exit', stop)
    void stop().then(() => process.exit(0))
  })
  process.once('exit', stop)
}
