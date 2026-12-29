/** What the two watchers of the helper share: the permission, and the list that is read now and then. */
import type { AgendaEntity } from '../../shared/desk'
import type { HelperResult } from '../agenda'
import type { WatchContext } from '../context'

import { accessOf } from '../agenda'

/** The list is read this often, in seconds, as `R.config.refresh`. The permission too, while it is missing. */
export const REFRESH_SECONDS = 5 * 60
export const READ_TIMEOUT_MS = 15_000
/** The first prompt of macOS waits for you. */
export const AUTH_TIMEOUT_MS = 95_000

export function createFeed<T>(ctx: WatchContext, entity: AgendaEntity, command: string, parse: (data: Record<string, unknown>, started: number) => T[], lost: () => void) {
  let ready = false
  let items: T[] | undefined
  let waiting: Array<(items: T[] | undefined) => void> | undefined
  let readAt: number | undefined
  let checkedAt: number | undefined
  let generation = 0
  let changed = false
  let confirmedInTime = false

  const answer = (now: T[] | undefined): void => {
    const all = waiting ?? []
    waiting = undefined
    for (const done of all)
      done(now)
  }

  const setReady = (on: boolean): void => {
    if (on === ready)
      return
    ready = on
    if (!on) {
      generation += 1
      items = undefined
      readAt = undefined
      lost()
      answer(undefined)
    }
    ctx.agenda.ready(on)
  }

  const start = (): void => {
    const mine = ++generation
    const started = ctx.time.now()
    readAt = started
    confirmedInTime = false
    ctx.agenda.run([command], READ_TIMEOUT_MS, (result) => {
      if (mine !== generation)
        return
      if (result.ok) {
        confirmedInTime = ctx.time.now() - started < READ_TIMEOUT_MS / 1000
        changed = false
        items = parse(result.data, started)
        return answer(items)
      }
      ctx.agenda.log('events-read', { kind: entity, why: result.error })
      if (result.error === 'denied')
        return setReady(false)
      answer(undefined)
    })
  }

  /** Reads now. `done` gets `undefined` when the read failed, and the old list stays. */
  const read = (done?: (items: T[] | undefined) => void, staleBefore?: number): void => {
    if (!ready)
      return done?.(undefined)
    const busy = waiting !== undefined
    waiting ??= []
    if (done)
      waiting.push(done)
    // A recovery must not wait on the very request that timed out.
    if (!busy || (staleBefore !== undefined && readAt !== undefined && readAt <= staleBefore))
      start()
  }

  const heard = (result: HelperResult): void => {
    const access = result.ok ? accessOf(result.data, entity) : result.error
    ctx.agenda.log('events-access', { kind: entity, why: access })
    // A failed permission probe is not evidence that calendar access was revoked.
    if (entity === 'events' && !['full', 'denied', 'restricted', 'write', 'undetermined'].includes(access))
      return
    // On startup an explicit refusal also invalidates persisted calendar snoozes.
    if (!ready && entity === 'events' && ['denied', 'restricted', 'write'].includes(access))
      lost()
    const before = ready
    setReady(access === 'full')
    if (ready && !before)
      read()
  }

  /** Reads the state of the permission. It never asks for it. */
  const check = (): void => {
    checkedAt = ctx.time.now()
    ctx.agenda.run(['auth', '--entity', entity], READ_TIMEOUT_MS, heard)
  }

  check()

  return {
    get ready() {
      return ready
    },
    /** A failed refresh leaves items for other uses, but cannot confirm a greeting. */
    get confirmedAt() {
      return ready && confirmedInTime && !changed && !waiting ? readAt : undefined
    },
    /** Join a refresh without starting one or retrying a failure. */
    latest(done: (items: T[] | undefined) => void): void {
      if (waiting)
        waiting.push(done)
      else
        done(items)
    },
    get changedSinceRead() {
      return changed
    },
    /** A summary needs only the permission. Never request access or start a list read. */
    confirmAccess(done: (allowed: boolean) => void): void {
      ctx.agenda.run(['auth', '--entity', entity], 1000, (result) => {
        const access = result.ok ? accessOf(result.data, entity) : result.error
        if (['denied', 'restricted', 'write', 'undetermined'].includes(access))
          setReady(false)
        done(result.ok && access === 'full')
      })
    },
    get items() {
      return items
    },
    read,
    /** Something was changed: a read that is on its way is too old. */
    reload(): void {
      if (ready && waiting !== undefined)
        start()
      else
        read()
    },
    /**
     * Something was added, or refused, by another part: the permission is looked at again, without asking for
     * it, and a list that may still be read is read now.
     */
    changed(): void {
      changed = true
      // A pending read predates this change. Keep its callers for the reload,
      // including clicks that arrive while the permission check is in flight.
      if (ready) {
        generation += 1
        readAt = undefined
        waiting ??= []
      }
      checkedAt = ctx.time.now()
      ctx.agenda.run(['auth', '--entity', entity], READ_TIMEOUT_MS, (result) => {
        const before = ready
        // A helper that did not answer tells nothing about the permission.
        if (result.ok || result.error === 'denied')
          heard(result)
        // `heard` reads by itself when the permission is new.
        if (before && ready)
          this.reload()
      })
    },
    /** You asked for access. */
    request(): void {
      checkedAt = ctx.time.now()
      ctx.agenda.run(['auth', '--request', '--entity', entity], AUTH_TIMEOUT_MS, heard)
    },
    denied: () => setReady(false),
    /** Called each second. `quiet`: the list is not read now. */
    pulse(quiet = false): void {
      const now = ctx.time.now()
      if (!ready) {
        if (checkedAt === undefined || now - checkedAt >= REFRESH_SECONDS)
          check()
      }
      else if (!quiet && (readAt === undefined || now - readAt >= REFRESH_SECONDS)) {
        read()
      }
    },
  }
}
