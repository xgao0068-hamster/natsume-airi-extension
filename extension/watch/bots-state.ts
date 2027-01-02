/**
 * What the watcher of the bots keeps for each one, and what one read changes. Only ids and times are kept: no
 * title and no other text.
 */
import type { BotItem } from '../shared/orca'

export interface Pending {
  uid: string
  /** `ask`: it needs your decision. `done`: it is done. */
  kind: 'ask' | 'done'
}

export interface BotSnapshot {
  /** The time of the newest change that was read, in the clock of the server. */
  mark: number
  /** The items that need your decision and are accounted for: told, waiting to be told, or there at the start. */
  needs: string[]
  /** Read, and not said yet. */
  pending: Pending[]
}

/** By `bot@server`. A bot without an entry was never read. */
export type BotsKept = Record<string, BotSnapshot>

export const MAX_NEEDS = 500
export const MAX_PENDING = 500

const newest = (items: readonly BotItem[], from: number): number => items.reduce((mark, item) => Math.max(mark, item.changedAt), from)

/** The first read of a bot: what is there now is not news. */
export function baseline(latest: readonly BotItem[], needs: readonly BotItem[]): BotSnapshot {
  return { mark: newest(latest, 0), needs: needs.map(item => item.uid).slice(0, MAX_NEEDS), pending: [] }
}

/**
 * Applies the items that changed since the last read. Only two changes are news: an item now needs your
 * decision, and an item was done. An item that is merely gone from a list is neither.
 */
export function applyChanges(snapshot: BotSnapshot, items: readonly BotItem[]): BotSnapshot {
  const needs = new Set(snapshot.needs)
  const pending = new Map(snapshot.pending.map(entry => [entry.uid, entry.kind]))
  for (const item of items) {
    // The change at the mark itself is looked at again: another one can have the same time.
    if (item.changedAt < snapshot.mark)
      continue
    if (item.status === 'needs_you') {
      if (!needs.has(item.uid)) {
        needs.add(item.uid)
        pending.set(item.uid, 'ask')
      }
      continue
    }
    needs.delete(item.uid)
    // A change of a done item, such as a comment, does not make it done again.
    if (item.status === 'done' && item.closedAt !== undefined && item.closedAt > snapshot.mark)
      pending.set(item.uid, 'done')
    else if (item.status !== 'done' || pending.get(item.uid) === 'ask')
      pending.delete(item.uid)
  }
  return {
    mark: newest(items, snapshot.mark),
    needs: [...needs].slice(-MAX_NEEDS),
    pending: [...pending].map(([uid, kind]) => ({ uid, kind })).slice(-MAX_PENDING),
  }
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= 200

/** The kept value of the file. What cannot be read is left out, so that bot is read anew. */
export function parseBots(value: unknown): BotsKept {
  const out: BotsKept = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return out
  for (const [key, entry] of Object.entries(value).slice(0, 16)) {
    const { mark, needs, pending } = (entry ?? {}) as { mark?: unknown, needs?: unknown, pending?: unknown }
    if (typeof mark !== 'number' || !Number.isFinite(mark) || !Array.isArray(needs) || !Array.isArray(pending))
      continue
    out[key] = {
      mark,
      needs: needs.filter(isId).slice(-MAX_NEEDS),
      pending: pending.flatMap((item): Pending[] => {
        const { uid, kind } = (item ?? {}) as { uid?: unknown, kind?: unknown }
        return isId(uid) && (kind === 'ask' || kind === 'done') ? [{ uid, kind }] : []
      }).slice(-MAX_PENDING),
    }
  }
  return out
}
