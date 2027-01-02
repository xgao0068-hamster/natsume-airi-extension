import type { ParentPort } from 'electron'
import type { BodyInbound, BodyOutbound } from '../shared'
import type { FrameOut } from './character'
import type { WindowSnapshot } from './window-scanner'

import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { boolean, integer, literal, minValue, number, pipe, strictObject } from 'valibot'

import { bodyInboundChannel, bodyOutboundChannel, PROTOCOL_VERSION } from '../shared'
import { defineChannel } from '../shared/codec'
import { nativeFolder } from '../shared/native'
import { LineBuffer } from '../main/line-buffer'
import { startAppWatch } from './app-watch'
import { createCharacter } from './character'
import { inSight } from './seen'
import { IDLE_SCAN_HZ, startWindowScanner } from './window-scanner'

type PanelUpdate = Extract<BodyInbound, { type: 'body.input-panel' }>

/** The input helper says that an application was hidden, or shown again. */
const appHiddenChannel = defineChannel(
  'app-hidden',
  strictObject({ type: literal('app-hidden'), pid: pipe(number(), integer(), minValue(1)), hidden: boolean() }),
  1024,
)

/** Connects the scan loop and heartbeat to the utility process port. A test gives its own `scan`. */
export function startBody(port: ParentPort, executable: string, scan: typeof startWindowScanner = startWindowScanner, watchApps: typeof startAppWatch = startAppWatch) {
  function send(message: BodyOutbound) {
    port.postMessage(message)
  }

  // The body uses this list locally; the parent only needs the heartbeat and body output.
  let windows: WindowSnapshot | undefined
  // The rate that the main layer asked for, and the rate that the character needs now. The scan runs at the larger.
  let configuredHz = IDLE_SCAN_HZ
  let wantedHz = IDLE_SCAN_HZ
  let scanner: ReturnType<typeof startWindowScanner> | undefined
  function applyRate() {
    scanner?.setRate(Math.max(configuredHz, wantedHz))
  }
  // Whether her window is in sight, as the main layer was told last. It is taken as in sight until a list says no.
  let ownWindowId: number | undefined
  let seen = true
  function tellSeen(next: boolean) {
    if (next === seen)
      return
    seen = next
    send({ v: PROTOCOL_VERSION, type: 'body.seen', seen })
  }
  let apps: ReturnType<typeof startAppWatch> | undefined
  function setAppWatch(on: boolean) {
    if (!on) {
      apps?.stop()
      apps = undefined
      send({ v: PROTOCOL_VERSION, type: 'body.app-watch', running: false })
      return
    }
    if (apps)
      return
    apps = watchApps({
      executable,
      opened: name => send({ v: PROTOCOL_VERSION, type: 'body.app-opened', name }),
      running: (running, observing) => send({ v: PROTOCOL_VERSION, type: 'body.app-watch', running, ...(observing === undefined ? {} : { observing }) }),
      appeared: panel => send({ v: PROTOCOL_VERSION, type: 'body.panel', x: panel.x + panel.w / 2, y: panel.y + panel.h / 2 }),
      lookNow: () => scanner?.poke(),
    })
    apps.onSnapshot(windows)
  }

  // One counter for the heartbeat and the frames: the main layer drops a frame that is not newer than the last.
  let seq = 0
  const character = createCharacter({
    now: () => performance.now() / 1000,
    after: (seconds, fn) => { setTimeout(fn, seconds * 1000) },
    every: (seconds, fn) => {
      const timer = setInterval(fn, seconds * 1000)
      return { stop: () => clearInterval(timer) }
    },
    // The body process has no log of its own. The main layer logs a fault by its size only.
    log: () => {},
    emit: (frame: FrameOut) => {
      send({ v: PROTOCOL_VERSION, type: 'body.frame', seq: seq++, ...frame })
    },
    scanRate: (hz) => {
      wantedHz = hz
      applyRate()
    },
    hint: (hint) => {
      send({ v: PROTOCOL_VERSION, type: 'body.hint', ...hint })
    },
    trip: (report) => {
      send({ v: PROTOCOL_VERSION, type: 'body.trip', ...report })
    },
    inTheWay: () => {
      send({ v: PROTOCOL_VERSION, type: 'body.in-the-way' })
    },
  })

  function heartbeat() {
    send({ v: PROTOCOL_VERSION, type: 'body.heartbeat', seq: seq++ })
  }
  const timer = setInterval(heartbeat, 250)
  heartbeat()

  let panel: ReturnType<typeof startPanel> | undefined
  let requestedPanel: PanelUpdate | undefined
  let sentPanelVisible = false
  let stopping = false
  function startPanel() {
    const inputHelper = join(dirname(executable), 'natsume-input')
    const child = spawn(inputHelper, ['--input-panel', String(process.pid), String(process.ppid)], { stdio: ['pipe', 'pipe', 'ignore'] })
    const lines = new LineBuffer(1024)
    child.on('error', () => child.kill())
    child.stdin.on('error', () => child.kill())
    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (line.kind === 'line' && line.text === '{"type":"space-change"}') {
          character.onSpaceChange()
          continue
        }
        const app = line.kind === 'line' ? appHiddenChannel.parse(line.text) : undefined
        if (app?.ok) {
          character.onAppHidden(app.value.pid, app.value.hidden)
          continue
        }
        const parsed = line.kind === 'line' ? bodyOutboundChannel.parse(line.text) : undefined
        if (parsed?.ok && (parsed.value.type === 'body.pointer' || parsed.value.type === 'body.menu-result' || parsed.value.type === 'body.scroll'))
          send(parsed.value)
      }
    })
    child.on('close', () => {
      if (!stopping)
        process.exit(1)
    })
    return child
  }

  // Electron's visibility flag includes windows on other Spaces. Reuse the
  // body's on-screen snapshots to restore input when the stage comes back.
  function syncPanel(requestChanged = false) {
    if (!requestedPanel || !panel)
      return
    const request = requestedPanel
    const visible = request.bounds !== undefined && windows?.some(window => window.id === request.windowId) === true
    if (!requestChanged && visible === sentPanelVisible)
      return
    sentPanelVisible = visible
    const update = visible ? request : { ...request, bounds: undefined, ignore: true }
    panel.stdin.write(`${JSON.stringify(update)}\n`)
  }

  scanner = scan(
    executable,
    (next, down, closed) => {
      windows = next
      apps?.onSnapshot(next)
      syncPanel()
      tellSeen(ownWindowId === undefined || inSight(next, ownWindowId))
      character.onSnapshot(next, down, closed)
    },
    (reportRestart) => {
      windows = undefined
      syncPanel()
      // Without a list nothing is known.
      tellSeen(true)
      character.windowsLost()
      if (reportRestart)
        send({ v: PROTOCOL_VERSION, type: 'body.fault', message: 'window-scan-restarting' })
    },
  )

  function receive(event: { data: unknown }) {
    const parsed = bodyInboundChannel.parse(event.data)
    if (!parsed.ok)
      return
    const message = parsed.value
    switch (message.type) {
      case 'body.app-watch':
        setAppWatch(message.on)
        return
      case 'body.menu-open':
      case 'body.activate-chat':
        panel?.stdin.write(`${JSON.stringify(message)}\n`)
        return
      case 'body.input-panel':
        panel ??= startPanel()
        requestedPanel = message
        syncPanel(true)
        return
      case 'body.configure':
        configuredHz = message.tickHz
        applyRate()
        return
      case 'body.stop':
        configuredHz = IDLE_SCAN_HZ
        applyRate()
        return
      case 'body.world':
        ownWindowId = message.ownWindowId
        character.setWorld(message)
        return
      case 'body.grab':
        character.grab(message.x, message.y, message.feetX, message.feetY)
        return
      case 'body.drag':
        character.drag(message.x, message.y, message.feetX, message.feetY)
        return
      case 'body.release':
        character.release(message.vx, message.vy, message.feetX, message.feetY, message.x, message.y)
        return
      case 'body.home':
        character.home(message.feetX, message.feetY)
        return
      case 'body.go':
        character.go(message)
        return
      case 'body.go-stop':
        character.stopTrip(message.id, message.sit)
        return
      case 'body.game':
        character.setGame(message.on)
    }
  }
  port.on('message', receive)

  return {
    get windows() { return windows },
    stop() {
      stopping = true
      apps?.stop()
      panel?.kill()
      port.off('message', receive)
      clearInterval(timer)
      character.stop()
      scanner?.stop()
    },
  }
}

if (process.parentPort) {
  const body = startBody(process.parentPort, join(nativeFolder(dirname(fileURLToPath(import.meta.url))), 'natsume-windows'))
  process.on('exit', () => body.stop())
}
