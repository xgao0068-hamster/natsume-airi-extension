import type { ParentPort } from 'electron'
import type { BodyOutbound } from '../shared'
import type { WindowSnapshot } from './window-scanner'

import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { bodyInboundChannel, PROTOCOL_VERSION } from '../shared'
import { IDLE_SCAN_HZ, startWindowScanner } from './window-scanner'

/** Connects the scan loop and heartbeat to the utility process port. */
export function startBody(port: ParentPort, executable: string) {
  function send(message: BodyOutbound) {
    port.postMessage(message)
  }

  // The body uses this list locally; the parent only needs the heartbeat and body output.
  let windows: WindowSnapshot | undefined
  const scanner = startWindowScanner(
    executable,
    next => { windows = next },
    () => {
      windows = undefined
      send({ v: PROTOCOL_VERSION, type: 'body.fault', message: 'window-scan-restarting' })
    },
  )

  let seq = 0
  function heartbeat() {
    send({ v: PROTOCOL_VERSION, type: 'body.heartbeat', seq: seq++ })
  }
  const timer = setInterval(heartbeat, 250)
  heartbeat()

  function receive(event: { data: unknown }) {
    const parsed = bodyInboundChannel.parse(event.data)
    if (!parsed.ok)
      return
    if (parsed.value.type === 'body.configure')
      scanner.setRate(parsed.value.tickHz)
    else if (parsed.value.type === 'body.stop')
      scanner.setRate(IDLE_SCAN_HZ)
  }
  port.on('message', receive)

  return {
    get windows() { return windows },
    stop() {
      port.off('message', receive)
      clearInterval(timer)
      scanner.stop()
    },
  }
}

if (process.parentPort) {
  const body = startBody(process.parentPort, fileURLToPath(new URL('./natsume-windows', import.meta.url)))
  process.on('exit', () => body.stop())
}
