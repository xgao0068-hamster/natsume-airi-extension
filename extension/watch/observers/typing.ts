/**
 * The rhythm of your typing. The port of the count of the keys in `notice.lua` and `watch/notice.lua`. The
 * helper `natsume-keys` says each second only how many keys went down and how many of them delete. Much
 * deleting for some minutes is a weak sign that you are stuck. It says nothing by itself: `notice` reads it.
 *
 * It needs "Input Monitoring". Without it the helper says so, the item does not count as taken, and
 * Hammerspoon goes on counting. Nothing asks for the permission. The counts are in memory only.
 */
import type { Helper } from '../helpers'
import type { WatchContext, Watcher } from '../context'

/** A rest of this long between two keys, and less than `AWAY`, is a long pause. */
export const PAUSE_SECONDS = 30
export const AWAY_SECONDS = 300
/** The minutes that are looked at. */
export const SPAN_MINUTES = 10
/** Fewer keys than this in the span tell nothing. */
export const MIN_KEYS = 120
/** A minute in which this part of the keys deletes is typing and deleting. */
export const CHURN = 0.25
export const CHURN_MINUTES = 4
/** Minutes that are older than this are thrown away. */
const KEPT_MINUTES = 15

interface Bucket { keys: number, deletes: number, pauses: number }
export interface Typing {
  /** One for each minute, by the number of the minute. */
  buckets: Map<number, Bucket>
  last?: number
  /** Your usual part of deleting. It follows you slowly. */
  base: number
  /** The newest minute that is in `base`. */
  folded?: number
}

export const newTyping = (): Typing => ({ buckets: new Map(), base: 0.1 })

/** `keys` keys went down at `now`, `deletes` of them delete. */
export function typed(state: Typing, now: number, keys: number, deletes: number): void {
  const minute = Math.floor(now / 60)
  const bucket = state.buckets.get(minute) ?? { keys: 0, deletes: 0, pauses: 0 }
  state.buckets.set(minute, bucket)
  bucket.keys += keys
  bucket.deletes += deletes
  if (state.last !== undefined && now - state.last >= PAUSE_SECONDS && now - state.last < AWAY_SECONDS)
    bucket.pauses += 1
  state.last = now
}

/** Whether you look stuck. The minutes that are over go into your usual part of deleting. */
export function typingEval(state: Typing, now: number): { stuck: boolean, keys: number, ratio: number, churn: number, pauses: number } {
  const current = Math.floor(now / 60)
  for (const [minute, bucket] of [...state.buckets].sort((a, b) => a[0] - b[0])) {
    if (minute < current - KEPT_MINUTES)
      state.buckets.delete(minute)
    else if (minute < current && (state.folded === undefined || minute > state.folded) && bucket.keys >= 20)
      state.base = state.base * 0.97 + (bucket.deletes / bucket.keys) * 0.03
  }
  state.folded = current - 1
  let keys = 0
  let deletes = 0
  let churn = 0
  let pauses = 0
  for (let minute = current - SPAN_MINUTES + 1; minute <= current; minute += 1) {
    const bucket = state.buckets.get(minute)
    if (!bucket)
      continue
    keys += bucket.keys
    deletes += bucket.deletes
    pauses += bucket.pauses
    if (bucket.keys >= 10 && bucket.deletes / bucket.keys >= CHURN)
      churn += 1
  }
  const ratio = keys > 0 ? deletes / keys : 0
  const stuck = keys >= MIN_KEYS && ratio >= Math.max(0.2, state.base * 2) && churn >= CHURN_MINUTES
  return { stuck, keys, ratio, churn, pauses }
}

export type TypingLine = { permission: boolean } | { keys: number, deletes: number }

export function parseTypingLine(line: string): TypingLine | undefined {
  let value: { permission?: unknown, typed?: { n?: unknown, del?: unknown } } | null
  try {
    value = JSON.parse(line) as typeof value
  }
  catch {
    return undefined
  }
  if (typeof value?.permission === 'boolean')
    return { permission: value.permission }
  const keys = value?.typed?.n
  const deletes = value?.typed?.del
  if (typeof keys !== 'number' || typeof deletes !== 'number' || !Number.isInteger(keys) || !Number.isInteger(deletes))
    return undefined
  return keys > 0 && keys <= 1000 && deletes >= 0 && deletes <= keys ? { keys, deletes } : undefined
}

export function createTyping(ctx: WatchContext): Watcher {
  let helper: Helper | undefined
  /** Whether somebody counts as it should: the helper here, or nobody when it is switched off. */
  let ready = true
  let typing = newTyping()
  let stuck = false
  const on = (): boolean => ctx.config().notice && ctx.config().noticeTyping
  const setReady = (next: boolean): void => {
    if (next === ready)
      return
    ready = next
    ctx.readyChanged()
  }
  const setStuck = (next: boolean): void => {
    if (next === stuck)
      return
    stuck = next
    // Only that it changed. No count goes into the log.
    ctx.agenda.log('notice', { kind: 'typing', why: next ? 'stuck' : 'fine' })
    ctx.own({ stuck })
  }

  const heard = (line: string): void => {
    const event = parseTypingLine(line)
    if (!event)
      return
    if ('permission' in event) {
      setReady(event.permission)
      if (!event.permission)
        ctx.log('typing', 'no-permission')
      return
    }
    // What you press in a game is no typing.
    if (on() && !ctx.flags().game)
      typed(typing, ctx.time.now(), event.keys, event.deletes)
  }

  const sync = (): void => {
    if (on()) {
      if (!helper) {
        // Not taken until the helper says that it may listen.
        setReady(false)
        helper = ctx.helper('keys', heard)
        helper.send('count on')
      }
      return
    }
    helper?.stop()
    helper = undefined
    typing = newTyping()
    setStuck(false)
    // Switched off: nobody counts, here or there.
    setReady(true)
  }

  sync()
  return {
    ready: () => ready,
    configured: sync,
    tick() {
      if (on())
        setStuck(typingEval(typing, ctx.time.now()).stuck)
    },
    stop: () => helper?.stop(),
  }
}
