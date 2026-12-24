/**
 * Runs `natsume-windows --apps`, which tells when an application starts or comes to the front, and feeds
 * the rule of `app-open.ts` with it and with the window list of the body. It also tells when the panel of
 * Raycast comes.
 *
 * With the accessibility permission the helper says when a window of Raycast may have come (`window`), and
 * the body looks at the window list at once. Without it the panel is seen at the next look of the body.
 */
import type { WindowSnapshot } from './window-scanner'

import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { boolean, integer, maxLength, maxValue, minValue, number, optional, picklist, pipe, strictObject, string } from 'valibot'

import { LineBuffer } from '../main/line-buffer'
import { defineChannel } from '../shared/codec'
import { createAppOpenRule, panelOnScreen, panelWindow } from './app-open'

const word = pipe(string(), maxLength(2000))
export const appEventChannel = defineChannel('app-event', strictObject({
  kind: picklist(['ready', 'launching', 'launched', 'activated', 'window']),
  bundle: optional(word),
  name: optional(word),
  /** The process of Raycast, or 0 when it does not run. */
  raycast: pipe(number(), integer(), minValue(0), maxValue(0x7FFFFFFF)),
  /** Whether the system tells the helper of the windows of Raycast. */
  observing: optional(boolean()),
}), 4096)
export type HelperEvent = Extract<ReturnType<typeof appEventChannel.parse>, { ok: true }>['value']

export interface HelperProcess {
  onData: (callback: (chunk: Buffer) => void) => void
  onClose: (callback: () => void) => void
  kill: () => void
}

export type SpawnHelper = (executable: string) => HelperProcess

const RETRY_MS = 1000
/** A second look this long after a `window` event: the panel is not always in the list at once. */
export const SECOND_LOOK_MS = 60
const MAX_FAILURES = 5

function spawnHelper(executable: string): HelperProcess {
  const child = spawn(executable, ['--apps', String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] })
  child.on('error', () => {})
  child.stdin.on('error', () => child.kill('SIGKILL'))
  return {
    onData: callback => child.stdout.on('data', callback),
    onClose: callback => child.once('close', callback),
    kill: () => void child.kill('SIGKILL'),
  }
}

export interface AppWatchOptions {
  executable: string
  opened: (name: string) => void
  /** Whether applications are watched now, and whether the system tells of the windows of Raycast. */
  running: (on: boolean, observing?: boolean) => void
  /** The panel of Raycast came. One that was there already when the watch began is not told. */
  appeared?: (panel: { x: number, y: number, w: number, h: number }) => void
  /** A window of Raycast may have come: the window list is wanted at once. */
  lookNow?: () => void
  spawn?: SpawnHelper
  now?: () => number
}

export function startAppWatch(options: AppWatchOptions) {
  let windows: WindowSnapshot | undefined
  let raycast: number | undefined
  let front: string | undefined
  let shown = false
  // Whether a window list was seen for this Raycast. The first one says what is there already.
  let primed = false
  let observing: boolean | undefined
  let secondLook: ReturnType<typeof setTimeout> | undefined
  let child: HelperProcess | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let stopped = false
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const rule = createAppOpenRule({
    now: options.now ?? (() => performance.now() / 1000),
    onScreen: () => panelOnScreen(windows, raycast),
    front: () => front,
    after: (seconds, callback) => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        callback()
      }, seconds * 1000)
      timers.add(timer)
    },
    opened: options.opened,
  })

  function look(): void {
    const panel = panelWindow(windows, raycast)
    const known = primed
    primed ||= windows !== undefined && raycast !== undefined
    if ((panel !== undefined) === shown)
      return
    shown = panel !== undefined
    if (panel && known)
      options.appeared?.(panel)
    rule.changed()
  }

  function handle(event: HelperEvent): void {
    if ((event.raycast || undefined) !== raycast) {
      raycast = event.raycast || undefined
      shown = false
      primed = false
      rule.reset()
      look()
    }
    if (event.kind === 'ready' || (event.observing !== undefined && event.observing !== observing)) {
      observing = event.observing
      options.running(true, observing)
    }
    if (event.kind === 'ready') {
      failures = 0
      front = event.bundle
      return
    }
    if (event.kind === 'window') {
      // While the panel is up, its own focus changes say nothing new.
      if (shown)
        return
      options.lookNow?.()
      clearTimeout(secondLook)
      secondLook = setTimeout(() => options.lookNow?.(), SECOND_LOOK_MS)
      return
    }
    if (event.bundle && event.name)
      rule.app({ kind: event.kind, bundle: event.bundle, name: event.name.slice(0, 200) })
    // After the rule: a panel that is seen first now belongs to the application that was in front before.
    if (event.kind === 'activated')
      front = event.bundle
  }

  function start(): void {
    retry = undefined
    if (stopped)
      return
    const current = (options.spawn ?? spawnHelper)(options.executable)
    const lines = new LineBuffer(4096)
    child = current
    current.onData((chunk) => {
      for (const line of lines.push(chunk)) {
        if (child !== current || line.kind !== 'line')
          continue
        const parsed = appEventChannel.parse(line.text)
        if (parsed.ok)
          handle(parsed.value)
      }
    })
    current.onClose(() => {
      if (child !== current)
        return
      child = undefined
      options.running(false)
      failures += 1
      if (failures < MAX_FAILURES)
        retry = setTimeout(start, RETRY_MS)
    })
  }

  start()

  return {
    /** The window list of the body changed. */
    onSnapshot(next: WindowSnapshot | undefined): void {
      windows = next
      // Without a list nothing is known. It is not the close of the panel.
      if (next)
        look()
    },
    stop(): void {
      stopped = true
      clearTimeout(retry)
      clearTimeout(secondLook)
      for (const timer of timers)
        clearTimeout(timer)
      const current = child
      child = undefined
      current?.kill()
    },
  }
}
