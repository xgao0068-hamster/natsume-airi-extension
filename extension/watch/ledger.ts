/**
 * The reminders and events that are done with, so that each is said once: across a restart of AIRI, and across
 * a change of the side that says them. `natsume/ledger.lua` of Hammerspoon keeps the same list the same way.
 */
import type { DoneEntry } from '../shared/desk'

import { Buffer } from 'node:buffer'

import { MAX_DONE_ENTRIES } from '../shared/desk'

/** What fell due this long ago and is in no list is still said by a new owner. In seconds. */
export const SWEEP_SECONDS = 30 * 60
/** An entry is kept for this long. A reminder of today or an event of two days cannot be older. */
export const KEEP_SECONDS = 3 * 86400

export interface LedgerData {
  /** When the list began. Nothing that fell due before is looked for. */
  since: number
  entries: DoneEntry[]
}

/** 32-bit FNV-1a of `<kind>:<id>@<time>`, as 8 hex digits. */
export function fingerprint(kind: 'r' | 'e', id: string, time: number): string {
  let hash = 0x811C9DC5
  for (const byte of Buffer.from(`${kind}:${id}@${Math.trunc(time)}`, 'utf8'))
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

export class Ledger {
  constructor(readonly data: LedgerData, private readonly changed: (entries: DoneEntry[]) => void) {}

  get since(): number {
    return this.data.since
  }

  get(h: string): DoneEntry | undefined {
    return this.data.entries.find(entry => entry.h === h)
  }

  /**
   * It fell due and is not said yet: it is held, or you are away. Whoever says it next takes it up, however old
   * it is by then, also after a restart.
   */
  wait(h: string, now: number): void {
    if (!this.get(h))
      this.put({ h, t: now, again: now })
  }

  /** Said or put away, and nothing waits. */
  isDone(h: string): boolean {
    const entry = this.get(h)
    return entry !== undefined && entry.again === undefined
  }

  done(h: string, now: number): void {
    const before = this.get(h)
    this.put({ h, t: now, ...(before?.snoozed ? { snoozed: true } : {}) })
  }

  /** You picked "later": it is said once more at `again`. */
  later(h: string, now: number, again: number): void {
    this.put({ h, t: now, again, snoozed: true })
  }

  /** Takes what the other side is done with. It does not tell it back. */
  merge(entries: readonly DoneEntry[]): boolean {
    let changed = false
    for (const entry of entries) {
      const mine = this.get(entry.h)
      // The other side did not know yet that it was said here.
      if (mine && mine.again === undefined && entry.again !== undefined && !entry.snoozed)
        continue
      const newer = !mine || entry.t > mine.t || (entry.t === mine.t && mine.again !== undefined && entry.again === undefined)
      if (!newer)
        continue
      this.set({ ...entry, ...(mine?.snoozed ? { snoozed: true } : {}) })
      changed = true
    }
    return changed
  }

  /** All entries, the newest last, as many as one message takes. */
  all(): DoneEntry[] {
    return this.data.entries.slice(-MAX_DONE_ENTRIES)
  }

  private put(entry: DoneEntry): void {
    this.set(entry)
    this.changed([entry])
  }

  private set(entry: DoneEntry): void {
    const kept = this.data.entries.filter(item => item.h !== entry.h && entry.t - item.t < KEEP_SECONDS)
    kept.push(entry)
    kept.sort((a, b) => a.t - b.t)
    this.data.entries = kept.slice(-MAX_DONE_ENTRIES)
  }
}
