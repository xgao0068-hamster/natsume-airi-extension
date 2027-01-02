/**
 * What the watchers keep between two runs: the days on which something was said, and the settings.
 *
 * Hammerspoon keeps the same days in its own settings store. They are read from there at each start, and the
 * newer day wins. That store is never written here: Hammerspoon hears each new day and writes it itself.
 */
import type { DeskKeep } from '../shared/desk'
import type { BotsKept } from './bots-state'
import type { LedgerData } from './ledger'
import type { DeskConfigPatch } from './settings'

import { safeParse, strictObject } from 'valibot'

import { deskConfigSchema, deskKeepEntries, doneEntrySchema } from '../shared/desk'
import { parseBots } from './bots-state'


/** The keys of `ctx.state` of `natsume-desktop` that the watchers use. Each value is a date. */
export const STATE_KEYS = ['greetDay', 'bedDay', 'sitDouble', 'teaDay', 'meal.lunch', 'meal.dinner', 'firstDay', 'touchBed', 'lateNight'] as const
export type StateKey = typeof STATE_KEYS[number]

/** The domain of the settings of Hammerspoon, as in `legacy-fixtures/core/bundle-id.txt`. */
export const LEGACY_DOMAIN = 'org.hammerspoon.Hammerspoon'
export const LEGACY_PREFIX = 'zhimo.natsume-desktop.'

export const DATE = /^\d{4}-\d{2}-\d{2}$/

export interface Stored {
  state: Partial<Record<StateKey, string>>
  config: DeskConfigPatch
  /** The stores that are not dates: the focus round, the place in the log of osu!, the time at the Mac. */
  keep?: DeskKeep
  /** The reminders and events that are done with. */
  ledger?: LedgerData
  morning?: Morning
  /** What was read of each bot: ids and times only. */
  bots?: BotsKept
}

/** What the second line of the morning keeps. No title is in it. */
export interface Morning {
  /** `overdueSaid`: the times at which each reminder was brought up, by its id. */
  overdueSaid?: Record<string, number[]>
  /** `daysSaid`: the day of the last line about the days together. */
  daysSaid?: number
}

/** Each reminder keeps this many times, as `unlock.lua`. */
export const OVERDUE_KEPT = 4
const MAX_OVERDUE_IDS = 200

function parseMorning(value: unknown): Morning {
  const { overdueSaid, daysSaid } = (value ?? {}) as { overdueSaid?: unknown, daysSaid?: unknown }
  const said: Record<string, number[]> = {}
  if (typeof overdueSaid === 'object' && overdueSaid !== null) {
    for (const [id, times] of Object.entries(overdueSaid).slice(0, MAX_OVERDUE_IDS)) {
      if (Array.isArray(times))
        said[id] = times.filter((time): time is number => typeof time === 'number' && Number.isFinite(time)).slice(-OVERDUE_KEPT)
    }
  }
  return {
    ...(Object.keys(said).length > 0 ? { overdueSaid: said } : {}),
    ...(typeof daysSaid === 'number' && Number.isInteger(daysSaid) ? { daysSaid } : {}),
  }
}

/** `defaults read` of the table `overdueSaid`: `"id" = ( 1764000000, "1764000001" );` for each reminder. */
export function parseLegacyOverdue(text: string): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (const found of text.matchAll(/"?([^"\s=;{}()]+)"?\s*=\s*\(([^()]*)\)/g)) {
    const times = [...found[2]!.matchAll(/\d+(?:\.\d+)?(?:e\+?\d+)?/g)].map(match => Number(match[0]))
    if (times.length > 0)
      out[found[1]!] = times.slice(-OVERDUE_KEPT)
  }
  return out
}

export function parseStored(text: string | undefined): Stored {
  const out: Stored = { state: {}, config: {} }
  try {
    const value = JSON.parse(text ?? '') as { state?: Record<string, unknown>, config?: unknown, keep?: unknown, ledger?: { since?: unknown, entries?: unknown } }
    const since = value.ledger?.since
    if (typeof since === 'number' && Number.isFinite(since) && since >= 0) {
      const entries = Array.isArray(value.ledger?.entries) ? value.ledger.entries : []
      out.ledger = {
        since,
        entries: entries.flatMap((entry) => {
          const parsed = safeParse(doneEntrySchema, entry)
          return parsed.success ? [parsed.output] : []
        }),
      }
    }
    for (const key of STATE_KEYS) {
      const day = value.state?.[key]
      if (typeof day === 'string' && DATE.test(day))
        out.state[key] = day
    }
    const config = safeParse(deskConfigSchema, value.config)
    if (config.success)
      out.config = config.output
    const morning = parseMorning((value as { morning?: unknown }).morning)
    if (Object.keys(morning).length > 0)
      out.morning = morning
    const keep = safeParse(strictObject(deskKeepEntries), value.keep)
    if (keep.success)
      out.keep = keep.output
    const bots = parseBots((value as { bots?: unknown }).bots)
    if (Object.keys(bots).length > 0)
      out.bots = bots
  }
  catch {
    // Nothing was kept, or the file is broken: the defaults.
  }
  return out
}

/** What Hammerspoon brought up in the morning is taken in, so that the limit of a week holds over the move. */
async function mergeMorning(stored: Stored, read: ReadLegacy): Promise<void> {
  const value = async (key: string): Promise<string> => (await read(LEGACY_DOMAIN, LEGACY_PREFIX + key).catch(() => undefined))?.trim() ?? ''
  const [overdue, days] = await Promise.all([value('overdueSaid'), value('daysSaid')])
  const theirs = parseLegacyOverdue(overdue)
  const mine = stored.morning?.overdueSaid ?? {}
  for (const [id, times] of Object.entries(theirs))
    mine[id] = [...new Set([...mine[id] ?? [], ...times])].sort((a, b) => a - b).slice(-OVERDUE_KEPT)
  const daysSaid = Math.max(stored.morning?.daysSaid ?? 0, /^\d{1,6}$/.test(days) ? Number(days) : 0)
  const morning: Morning = { ...(Object.keys(mine).length > 0 ? { overdueSaid: mine } : {}), ...(daysSaid > 0 ? { daysSaid } : {}) }
  if (Object.keys(morning).length > 0)
    stored.morning = morning
}

/** Reads one value of the settings store of Hammerspoon. `undefined` when it has none. */
export type ReadLegacy = (domain: string, key: string) => Promise<string | undefined>

export async function mergeLegacy(stored: Stored, read: ReadLegacy): Promise<void> {
  await Promise.all([mergeMorning(stored, read), ...STATE_KEYS.map(async (key) => {
    const day = (await read(LEGACY_DOMAIN, LEGACY_PREFIX + key).catch(() => undefined))?.trim()
    if (day !== undefined && DATE.test(day) && day > (stored.state[key] ?? ''))
      stored.state[key] = day
  })])
}
