/**
 * Whether she may speak now. The port of `natsume-desktop/gate.lua`.
 *
 * A meeting, do-not-disturb: not a word, and nothing is kept for later. A game: not a word, and some are kept.
 * A full screen window: a few urgent kinds get a bubble without sound, and the others are kept. The table is
 * in `fullscreen.ts`.
 * A locked screen or an empty chair: nothing. The launcher, a talk key, the chat card, or a lift: wait.
 * Over `perHour` lines in one hour: the rest of the hour is quiet. The kinds of `EXEMPT` are not counted.
 */

import { mayBubble } from './fullscreen'

/** What she knows about this moment. It is read each time she wants to speak. */
export interface Flags {
  meeting?: boolean
  focus?: boolean
  game?: boolean
  wechat?: boolean
  wechatNight?: boolean
  studying?: boolean
  appQuiet?: boolean
  appMore?: boolean
  hidden?: boolean
  locked?: boolean
  away?: boolean
  fullscreen?: boolean
  /** The switch "a bubble for what is urgent in full screen". */
  fullscreenBubble?: boolean
  /** A presentation application is in front. It counts only in full screen. */
  presenting?: boolean
  /** Her window is not in sight, as the body process tells. It counts only in full screen. */
  unseen?: boolean
  busy?: boolean
  chatOpen?: boolean
  typing?: boolean
}

/** The gestures that she also makes over a window in full screen, when she is seen there. */
const FULLSCREEN_ACTS: ReadonlySet<string> = new Set(['copy', 'paste', 'save'])

export const EXEMPT: ReadonlySet<string> = new Set(['event', 'battery10', 'meeting', 'claudeWait', 'studyDone', 'weather', 'act', 'todo'])
export const HOUR = 3600

/** The kinds that are kept while she may not speak, and for how many seconds. */
export const KEEP: Readonly<Record<string, number>> = Object.freeze({
  event: 0, battery10: 600, battery: 600, bedtime: 3600, sit: 1800, shell: 600, download: 600, shot: 300,
  claudeWait: 1800, claudeDone: 1800, wechatBacklog: 1800, wechatReport: 1800, studyDone: 1800,
  meal: 1800, late: 1800, lateStuck: 1800, care: 3600, todo: 1800, osz: 600,
})

/** These are said first after a game. */
const FIRST: ReadonlySet<string> = new Set(['event', 'battery10'])
/** What is still said while a quiet application is in front. */
const APP_OK: ReadonlySet<string> = new Set(['event', 'claudeWait', 'studyDone', 'meeting', 'stuck'])
/** These do not wait until you stop typing. */
const NO_WAIT: ReadonlySet<string> = new Set(['event', 'battery10', 'meeting', 'studyDone', 'act'])

export type Verdict
  = | { ok: true }
    /** `wait`: ask again in a moment. Without it, the line is not said. */
    | { ok: false, why: string, wait?: boolean }

export interface Queued {
  kind: string
  key?: string
  at: number
  expire?: number
}

/** Keeps a line for later. Only the newest one of a kind and key stays. It returns `false` for a kind that is not kept. */
export function queue<T extends Queued>(list: T[], item: T, table: Readonly<Record<string, number>> = KEEP): boolean {
  const keep = table[item.kind]
  if (keep === undefined)
    return false
  item.expire ??= item.at + keep
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.kind === item.kind && list[i]!.key === item.key)
      list.splice(i, 1)
  }
  list.push(item)
  return true
}

/** The lines to say later: those that are not over, the battery and the calendar first, then by age, at most `max`. */
export function pickBacklog<T extends Queued>(list: readonly T[], now: number, max: number): T[] {
  const out = list.filter(item => item.expire! > now)
  out.sort((a, b) => {
    const first = (item: T): number => FIRST.has(item.kind) ? 1 : 2
    return first(a) - first(b) || a.at - b.at
  })
  return out.slice(0, max)
}

export class Gate {
  private said: number[] = []

  constructor(public perHour = 3) {}

  count(now: number): number {
    this.said = this.said.filter(time => now - time < HOUR)
    return this.said.length
  }

  check(kind: string, now: number, s: Flags, action?: string): Verdict {
    const no = (why: string): Verdict => ({ ok: false, why })
    // When several hold, the strictest one counts: a meeting and do-not-disturb come before all that is kept.
    if (s.meeting && kind !== 'meeting')
      return no('meeting')
    if (s.focus)
      return no('doNotDisturb')
    if (s.game)
      return no('game')
    if (s.wechat && !(kind === 'bedtime' && s.wechatNight))
      return no('wechat')
    if (s.studying && kind !== 'studyDone')
      return no('studying')
    if (s.appQuiet && !APP_OK.has(kind))
      return no('apps')
    if (s.hidden)
      return no('hidden')
    if (s.locked)
      return no('locked')
    // You watch a video in full screen without a key for minutes: you are not away.
    if (s.away && !(s.fullscreen && s.appMore))
      return no('away')
    if (s.fullscreen && !(kind === 'act' && action !== undefined && FULLSCREEN_ACTS.has(action)) && !mayBubble(kind, s))
      return no('fullscreen')
    if (s.busy)
      return { ok: false, why: s.chatOpen ? 'chat' : 'busy', wait: true }
    if (s.typing && !NO_WAIT.has(kind))
      return { ok: false, why: 'typing', wait: true }
    let cap = this.perHour
    if (s.appMore && !s.fullscreen && cap >= 3)
      cap += 2
    if (!EXEMPT.has(kind) && this.count(now) >= cap)
      return no('cap')
    return { ok: true }
  }

  /** A line was said. A kind of `EXEMPT` is not counted. */
  spent(kind: string, now: number): void {
    if (!EXEMPT.has(kind))
      this.said.push(now)
  }
}
