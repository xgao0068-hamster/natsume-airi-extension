/**
 * A small gesture at ⌘S, ⌘Z, ⌘C, and ⌘V. The port of `watch/keys.lua`. The helper `natsume-keys` listens
 * and says only which of the four it was: nothing else that you type leaves it.
 *
 * It needs "Input Monitoring". Without it the helper says so, the item does not count as taken, and
 * Hammerspoon goes on listening. Nothing asks for the permission.
 */
import type { Helper } from '../helpers'
import type { WatchContext, Watcher } from '../context'

/** A moment after the key, so that what the application does is seen first. */
export const KEY_SECONDS = 0.3

/** The gesture of each key, and the kind that has its own minute. ⌘C waits for `copied`. */
const ACTS: Readonly<Record<string, readonly [kind: string, pose: string]>> = {
  s: ['save', 'saved'],
  // The extension has one gesture for undo, whichever side she is on.
  z: ['undo', 'undoLeft'],
  v: ['paste', 'pasted'],
}

export type KeyLine = { permission: boolean } | { key: 's' | 'z' | 'c' | 'v' | 'copied' }

export function parseKeyLine(line: string): KeyLine | undefined {
  let value: { permission?: unknown, key?: unknown } | null
  try {
    value = JSON.parse(line) as typeof value
  }
  catch {
    return undefined
  }
  if (typeof value?.permission === 'boolean')
    return { permission: value.permission }
  const key = value?.key
  return key === 's' || key === 'z' || key === 'c' || key === 'v' || key === 'copied' ? { key } : undefined
}

export function createKeys(ctx: WatchContext): Watcher {
  let helper: Helper | undefined
  /** Whether somebody listens as it should: the helper here, or nobody when it is switched off. */
  let ready = true
  const setReady = (on: boolean): void => {
    if (on === ready)
      return
    ready = on
    ctx.readyChanged()
  }
  /** At the press of ⌘C: the launcher or another of your things was open, so that copy is not yours to see. */
  let busyCopy = false

  const heard = (line: string): void => {
    const event = parseKeyLine(line)
    if (!event)
      return
    if ('permission' in event) {
      setReady(event.permission)
      if (!event.permission)
        ctx.log('keys', 'no-permission')
      return
    }
    if (event.key === 'c') {
      busyCopy = ctx.flags().busy === true
      return
    }
    if (event.key === 'copied') {
      // The helper says it only when the clipboard changed, 0.4 seconds after the key.
      if (!busyCopy)
        ctx.act('copy', 'copied')
      return
    }
    const [kind, pose] = ACTS[event.key]!
    ctx.time.after(KEY_SECONDS, () => ctx.act(kind, pose))
  }

  const sync = (): void => {
    if (ctx.config().keys) {
      if (!helper) {
        // Not taken until the helper says that it may listen.
        setReady(false)
        helper = ctx.helper('keys', heard)
      }
      return
    }
    helper?.stop()
    helper = undefined
    // Switched off: nobody listens, here or there.
    setReady(true)
  }

  sync()
  return { ready: () => ready, configured: sync, stop: () => helper?.stop() }
}
