/**
 * A reaction to the desktop that comes again and again gets smaller. Your hand on her is never counted.
 */

import type { TriggerName } from '../../shared'

export const FADE_WINDOW_MS = 3 * 60 * 60_000

/** What happens on the desktop. The reactions to a talk with her are not in the list: they stay as they are. */
export const FADING: ReadonlySet<TriggerName> = new Set<TriggerName>([
  'greet',
  'schedule',
  'meeting',
  'meal',
  'bedtime',
  'sit',
  'tea',
  'focus',
  'chargingLow',
  'charging',
  'netDown',
  'netUp',
  'download',
  'screenshot',
  'readPaper',
  'commandSucceeded',
  'commandFailed',
  'volume',
  'unmute',
  'music',
  'screenDim',
  'screenBright',
  'copied',
  'pasted',
  'saved',
  'undo',
])

/** `full` the whole reaction, `small` a nod or a glance, and `eyes` the eyes only. */
export type Strength = 'full' | 'small' | 'eyes'

export class Fading {
  private readonly seen = new Map<TriggerName, number[]>()

  /** How strong this one is. `count` it only when it is shown. */
  strength(name: TriggerName, now: number): Strength {
    const times = this.recent(name, now)
    return times.length === 0 ? 'full' : times.length < 3 ? 'small' : 'eyes'
  }

  count(name: TriggerName, now: number): void {
    this.seen.set(name, [...this.recent(name, now), now].slice(-3))
  }

  private recent(name: TriggerName, now: number): number[] {
    return (this.seen.get(name) ?? []).filter(at => now - at < FADE_WINDOW_MS)
  }
}
