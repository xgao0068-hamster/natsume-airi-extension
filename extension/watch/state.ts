/**
 * What the watchers keep between two runs: the days on which something was said, and the settings.
 *
 * Hammerspoon keeps the same days in its own settings store. They are read from there at each start, and the
 * newer day wins. That store is never written here: Hammerspoon hears each new day and writes it itself.
 */
import type { DeskKeep } from '../shared/desk'
import type { DeskConfigPatch } from './settings'

import { safeParse, strictObject } from 'valibot'

import { deskConfigSchema, deskKeepEntries } from '../shared/desk'

/** The keys of `ctx.state` of `natsume-desktop` that the watchers use. Each value is a date. */
export const STATE_KEYS = ['greetDay', 'bedDay', 'sitDouble', 'teaDay', 'meal.lunch', 'meal.dinner', 'firstDay', 'touchBed'] as const
export type StateKey = typeof STATE_KEYS[number]

/** The domain of the settings of Hammerspoon, as in `hammerspoon/core/bundle-id.txt`. */
export const LEGACY_DOMAIN = 'org.hammerspoon.Hammerspoon'
export const LEGACY_PREFIX = 'zhimo.natsume-desktop.'

export const DATE = /^\d{4}-\d{2}-\d{2}$/

export interface Stored {
  state: Partial<Record<StateKey, string>>
  config: DeskConfigPatch
  /** The stores that are not dates: the focus round, the place in the log of osu!, the time at the Mac. */
  keep?: DeskKeep
}

export function parseStored(text: string | undefined): Stored {
  const out: Stored = { state: {}, config: {} }
  try {
    const value = JSON.parse(text ?? '') as { state?: Record<string, unknown>, config?: unknown, keep?: unknown }
    for (const key of STATE_KEYS) {
      const day = value.state?.[key]
      if (typeof day === 'string' && DATE.test(day))
        out.state[key] = day
    }
    const config = safeParse(deskConfigSchema, value.config)
    if (config.success)
      out.config = config.output
    const keep = safeParse(strictObject(deskKeepEntries), value.keep)
    if (keep.success)
      out.keep = keep.output
  }
  catch {
    // Nothing was kept, or the file is broken: the defaults.
  }
  return out
}

/** Reads one value of the settings store of Hammerspoon. `undefined` when it has none. */
export type ReadLegacy = (domain: string, key: string) => Promise<string | undefined>

export async function mergeLegacy(stored: Stored, read: ReadLegacy): Promise<void> {
  await Promise.all(STATE_KEYS.map(async (key) => {
    const day = (await read(LEGACY_DOMAIN, LEGACY_PREFIX + key).catch(() => undefined))?.trim()
    if (day !== undefined && DATE.test(day) && day > (stored.state[key] ?? ''))
      stored.state[key] = day
  }))
}
