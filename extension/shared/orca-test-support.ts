/** A made-up `orca` for the tests: items of made-up bots, with the statuses, pages, and errors of the real one. */
import type { ItemStatus, OrcaFailure, OrcaReply } from './orca'

export interface FakeItem {
  uid: string
  title: string
  status: ItemStatus
  updatedAt: number
  closedAt?: number | null
  question?: unknown
  wait?: { text: string }
  description?: string
  closeNote?: string
  number?: number
}

const value = (args: readonly string[], flag: string): string | undefined => {
  const at = args.indexOf(flag)
  return at < 0 ? undefined : args[at + 1]
}

export function fakeOrca() {
  /** By `bot@server`, or `bot`. */
  const bots = new Map<string, Map<string, FakeItem>>()
  const failing = new Map<string, OrcaFailure>()
  /** A raw result in place of the list. */
  const raw = new Map<string, unknown>()
  const calls: string[][] = []
  const events = new Map<string, unknown[]>()
  let clock = 1000

  const items = (bot: string): Map<string, FakeItem> => {
    let found = bots.get(bot)
    if (!found)
      bots.set(bot, found = new Map())
    return found
  }

  const run = async (args: string[]): Promise<OrcaReply> => {
    calls.push([...args])
    const server = value(args, '--environment')
    const name = value(args, '--bot')
    if (args[2] === 'show') {
      const uid = args[3]!
      return { ok: true, result: { events: events.get(uid) ?? [] } }
    }
    const key = server === undefined ? name! : `${name}@${server}`
    const why = failing.get(key)
    if (why)
      return { ok: false, why }
    if (raw.has(key))
      return { ok: true, result: raw.get(key) }
    if (!bots.has(key))
      return { ok: false, why: 'no-bot' }
    const statuses = value(args, '--status')?.split(',')
    const all = [...items(key).values()]
      .filter(item => !statuses || statuses.includes(item.status))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const from = Number(value(args, '--cursor') ?? 0)
    const limit = Number(value(args, '--limit') ?? 50)
    const next = from + limit
    return { ok: true, result: { items: all.slice(from, next).map(item => ({ ...item })), ...(next < all.length ? { nextCursor: String(next) } : {}) } }
  }

  return {
    run,
    calls,
    failing,
    raw,
    events,
    /** Makes a bot that has no item yet. */
    bot: (bot: string) => void items(bot),
    /** Makes or changes an item. Each change is newer than all before it. */
    put(bot: string, uid: string, status: ItemStatus, extra: Partial<FakeItem> = {}) {
      clock += 1000
      const before = items(bot).get(uid)
      const closed = status === 'done' || status === 'canceled'
      items(bot).set(uid, {
        title: `title of ${uid}`,
        ...before,
        ...extra,
        uid,
        status,
        updatedAt: extra.updatedAt ?? clock,
        closedAt: closed ? (before?.status === status ? before.closedAt : extra.closedAt ?? clock) : null,
      })
    },
    /** A change of words only, such as a comment. */
    touch(bot: string, uid: string) {
      clock += 1000
      items(bot).get(uid)!.updatedAt = clock
    },
  }
}
