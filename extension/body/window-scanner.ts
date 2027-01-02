import type { InferOutput } from 'valibot'

import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { boolean, finite, integer, maxValue, minValue, number, pipe, strictObject } from 'valibot'

import { LineBuffer } from '../main/line-buffer'
import { boundedArray, defineChannel } from '../shared/codec'

export const IDLE_SCAN_HZ = 5
const MAX_SCAN_HZ = 60
const SCAN_TIMEOUT_MS = 750
const RETRY_MS = 200
const MAX_RETRY_MS = 5000
const STABLE_MS = 1000
const MAX_SNAPSHOT_BYTES = 128 * 1024

function coordinate(min: number) {
  return pipe(number(), finite(), minValue(min), maxValue(1_000_000))
}

const windowId = pipe(number(), integer(), minValue(1), maxValue(0xFFFFFFFF))

const windowRow = strictObject({
  id: windowId,
  pid: pipe(number(), integer(), minValue(1), maxValue(0x7FFFFFFF)),
  layer: pipe(number(), integer(), minValue(-0x80000000), maxValue(0x7FFFFFFF)),
  x: coordinate(-1_000_000),
  y: coordinate(-1_000_000),
  w: coordinate(Number.MIN_VALUE),
  h: coordinate(Number.MIN_VALUE),
})

export type WindowSnapshot = ReadonlyArray<Readonly<InferOutput<typeof windowRow>>>

export const windowSnapshotChannel = defineChannel(
  'window-snapshot',
  boundedArray(windowRow, 512),
  MAX_SNAPSHOT_BYTES,
)

/**
 * A line of `natsume-windows --stream`: the windows, whether the left button is down, and which windows of the
 * last list the system no longer knows.
 */
const windowScanChannel = defineChannel(
  'window-scan',
  strictObject({ closed: boundedArray(windowId, 512), down: boolean(), windows: boundedArray(windowRow, 512) }),
  MAX_SNAPSHOT_BYTES,
)

/**
 * Publish the first sample and changes in geometry, order or the button in the body process.
 * A fault invalidates published windows until a replacement answers twice.
 * Only sustained replies reset the retry delay, regardless of the polling rate.
 */
export function startWindowScanner(
  executable: string,
  onChange: (windows: WindowSnapshot, down: boolean, closed: readonly number[]) => void,
  onFault: (reportRestart: boolean) => void,
) {
  let hz = IDLE_SCAN_HZ
  let child: ReturnType<typeof launch> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let requestedAt = -Infinity
  let nextAt = 0
  let previousLine: string | undefined
  let stopped = false
  let retryMs = RETRY_MS
  let unavailable = false
  let restartReported = false
  // A look was asked for while one was on the way.
  let again = false

  function launch() {
    return spawn(executable, ['--stream', String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] })
  }

  function retry() {
    timer = setTimeout(start, retryMs)
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
    if (!unavailable) {
      unavailable = true
      // A brief recovery restores docking, but belongs to the same retry episode.
      const reportRestart = !restartReported
      restartReported = true
      onFault(reportRestart)
    }
  }

  function request() {
    timer = undefined
    const current = child
    if (!current?.stdin || !current.stdout || current.killed)
      return
    requestedAt = performance.now()
    nextAt += 1000 / hz
    timeout = setTimeout(() => current.kill('SIGKILL'), SCAN_TIMEOUT_MS)
    current.stdin.write('\n')
  }

  function scheduleRequest() {
    clearTimeout(timer)
    // Keep the cadence when timer callbacks are slightly late. If a scan runs
    // past the next deadline, resume from now instead of sending a burst.
    const now = performance.now()
    nextAt = Math.max(nextAt, now)
    timer = setTimeout(request, Math.ceil(nextAt - now))
  }

  /** Asks for the list now. The cadence goes on from here. */
  function lookNow() {
    again = false
    clearTimeout(timer)
    nextAt = performance.now()
    request()
  }

  function start() {
    timer = undefined
    if (stopped)
      return

    let current: ReturnType<typeof launch>
    try {
      current = launch()
    }
    catch {
      retry()
      return
    }
    let firstReplyAt: number | undefined
    let pending: { windows: WindowSnapshot, down: boolean, closed: number[] } | undefined
    const lines = new LineBuffer(MAX_SNAPSHOT_BYTES, true)
    child = current
    const finish = () => {
      if (child !== current)
        return
      child = undefined
      clearTimeout(timer)
      clearTimeout(timeout)
      timeout = undefined
      previousLine = undefined
      again = false
      retry()
    }
    current.once('close', finish)
    current.on('error', () => {
      // A failed spawn may have neither pipes nor a process to wait for.
      // Ignore its eventual close once the retry has been scheduled.
      if (current.pid === undefined)
        finish()
    })
    current.stdin?.on('error', () => current.kill('SIGKILL'))
    if (!current.stdin || !current.stdout) {
      if (current.pid !== undefined)
        current.kill('SIGKILL')
      return
    }
    current.stdout.on('data', (chunk: Buffer) => {
      if (child !== current || current.killed)
        return
      for (const event of lines.push(chunk)) {
        if (event.kind !== 'line' || timeout === undefined || (!event.text && previousLine === undefined)) {
          current.kill('SIGKILL')
          return
        }
        clearTimeout(timeout)
        timeout = undefined
        if (event.text && event.text !== previousLine) {
          const parsed = windowScanChannel.parse(event.text)
          if (!parsed.ok) {
            current.kill('SIGKILL')
            return
          }
          previousLine = event.text
          pending = parsed.value
        }
        const now = performance.now()
        const first = firstReplyAt === undefined
        firstReplyAt ??= now
        if (now - firstReplyAt >= STABLE_MS) {
          retryMs = RETRY_MS
          restartReported = false
        }
        // After a fault, wait for a second response before restoring docking.
        // An empty acknowledgement confirms the first snapshot is still current.
        if (pending && (!first || !unavailable)) {
          unavailable = false
          onChange(pending.windows, pending.down, pending.closed)
          pending = undefined
        }
        if (stopped)
          return
        if (again)
          lookNow()
        else
          scheduleRequest()
      }
    })
    nextAt = performance.now()
    request()
  }

  start()

  return {
    /** One look now, out of turn: something said that the windows may have changed. */
    poke() {
      if (stopped || !child)
        return
      if (timeout === undefined)
        lookNow()
      else
        again = true
    },
    setRate(tickHz: number) {
      const next = Math.max(IDLE_SCAN_HZ, Math.min(MAX_SCAN_HZ, tickHz))
      if (next === hz)
        return
      hz = next
      nextAt = requestedAt + 1000 / hz
      if (child && timeout === undefined)
        scheduleRequest()
    },
    stop() {
      stopped = true
      clearTimeout(timer)
      clearTimeout(timeout)
      const current = child
      child = undefined
      current?.kill('SIGKILL')
    },
  }
}
