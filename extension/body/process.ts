import type { ParentPort } from 'electron'
import type { BodyOutbound } from '../shared'
import type { FrameOut } from './character'
import type { WindowSnapshot } from './window-scanner'

import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { bodyInboundChannel, PROTOCOL_VERSION } from '../shared'
import { createCharacter } from './character'
import { IDLE_SCAN_HZ, startWindowScanner } from './window-scanner'

/** Connects the scan loop and heartbeat to the utility process port. A test gives its own `scan`. */
export function startBody(port: ParentPort, executable: string, scan: typeof startWindowScanner = startWindowScanner) {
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
  })

  scanner = scan(
    executable,
    (next) => {
      windows = next
      character.onSnapshot(next)
    },
    () => {
      windows = undefined
      character.windowsLost()
      send({ v: PROTOCOL_VERSION, type: 'body.fault', message: 'window-scan-restarting' })
    },
  )

  function heartbeat() {
    send({ v: PROTOCOL_VERSION, type: 'body.heartbeat', seq: seq++ })
  }
  const timer = setInterval(heartbeat, 250)
  heartbeat()

  function receive(event: { data: unknown }) {
    const parsed = bodyInboundChannel.parse(event.data)
    if (!parsed.ok)
      return
    const message = parsed.value
    switch (message.type) {
      case 'body.configure':
        configuredHz = message.tickHz
        applyRate()
        return
      case 'body.stop':
        configuredHz = IDLE_SCAN_HZ
        applyRate()
        return
      case 'body.world':
        character.setWorld(message)
        return
      case 'body.grab':
        character.grab(message.x, message.y, message.windowX, message.windowY)
        return
      case 'body.drag':
        character.drag(message.x, message.y, message.windowX, message.windowY)
        return
      case 'body.release':
        character.release(message.vx, message.vy, message.windowX, message.windowY, message.x, message.y)
        return
      case 'body.home':
        character.home(message.windowX, message.windowY)
        return
      case 'body.game':
        character.setGame(message.on)
    }
  }
  port.on('message', receive)

  return {
    get windows() { return windows },
    stop() {
      port.off('message', receive)
      clearInterval(timer)
      character.stop()
      scanner?.stop()
    },
  }
}

if (process.parentPort) {
  const body = startBody(process.parentPort, fileURLToPath(new URL('./natsume-windows', import.meta.url)))
  process.on('exit', () => body.stop())
}
