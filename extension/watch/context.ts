/** What a watcher gets, and what it is asked. Each watcher has its own context, so that one failure stops only it. */
import type { Flags } from './gate'
import type { CalendarEvent, Lines } from './lines'
import type { SayOptions, Scheduler } from './say'
import type { DeskConfig } from './settings'
import type { StateKey } from './state'

export type AskWhat = 'greet' | 'bed' | 'back'

/** What only Hammerspoon knows. */
export interface Facts {
  events?: CalendarEvent[]
  /** The words about today that a bedtime line may take. */
  tally?: string
  /** WeChat is in front late at night. */
  wechatChat?: boolean
}

export interface WatchContext {
  time: Scheduler
  config: () => Readonly<DeskConfig>
  lines: Lines
  state: { get: (key: StateKey) => string | undefined, set: (key: StateKey, value: string) => void }
  flags: () => Flags
  locked: () => boolean
  say: (kind: string, pose: string | undefined, text: string | undefined, options?: SayOptions) => void
  /** `undefined` when nobody answers in time, or Hammerspoon does not run. */
  ask: (what: AskWhat, timeoutSeconds: number, callback: (facts: Facts | undefined) => void) => void
  /** Whether this kind of small action was done in the last minute. It notes this one. */
  actRecent: (kind: string) => boolean
  /** Whether the network has a link, and whether a page on the Internet answers. */
  online: () => boolean
  probe: () => Promise<boolean>
}

export type DeskEventName = 'tea' | 'sit-reset' | 'head-tap'

export interface Watcher {
  /** Every 10 seconds, not during a game. `idle` is how long the keyboard and the pointer rest, in seconds. */
  tick?: (idle: number) => void
  /** Another application came to the front. */
  activated?: () => void
  event?: (name: DeskEventName) => void
  gameEnded?: () => void
  /** She just told you something and you have not left since. */
  nagged?: () => boolean
  stop?: () => void
}
