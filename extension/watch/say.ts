/**
 * The one way out for a line that she says by herself: it asks the gate, waits while you are busy, keeps a
 * line for later while a game or a full-screen window is in front, and leaves a gap between two lines. The port of
 * `natsume-desktop/say.lua` and of the catch-up of `watch/game.lua`.
 *
 * Only the speaker keeps a line, and each line gets one `Outcome`, once. Its sender keeps no account of it.
 *
 * The log has the kind of a line and the reason, never its text: a line can hold the name of an event.
 */
import type { CardOffer, Choice } from '../shared/choices'
import type { Notice } from '../shared/desk'
import type { Flags, Gate, Queued } from './gate'
import type { Lines } from './lines'

import { APP_OK, FULLSCREEN_KEEP, mayBubble } from './fullscreen'
import { KEEP, pickBacklog, queue } from './gate'
import { WRIST } from './records'

export interface Scheduler {
  /** Seconds since 1970. */
  now: () => number
  /** It returns the function that stops the timer. */
  after: (seconds: number, callback: () => void) => () => void
}

/** How a line ended. That it is kept for later is not an end. */
export type Outcome = 'said' | 'notified' | 'expired' | 'replaced' | 'refused'

export interface SayOptions {
  /** It is said aloud, whatever `speak` is set to. It also does not wait for the gap. */
  voiced?: boolean
  /** The Japanese of a sentence that is put together and is in no table. */
  japanese?: string | (() => string | undefined)
  /** How long it waits while you are busy, in seconds. The default is 60. */
  wait?: number
  /** Called one time, when it ended. `why`: the reason it was refused, or was kept. */
  done?: (outcome: Outcome, why?: string) => void
  /** It is kept for later: `done` still comes. */
  kept?: (why: string) => void
  /** Makes the text again when it is said later. `undefined`: it is over. */
  retext?: () => string | undefined
  expire?: number
  /** What a click on her does for a moment after this line. */
  click?: () => void
  /** For how many seconds the click is waited for, when it is not the usual time. */
  claimSeconds?: number
  /** The name of the event of a line of the calendar, as the calendar has it when asked. It is never logged. */
  title?: string | (() => string | undefined)
  /** Two lines of one kind with two keys wait apart, and neither takes the place of the other. */
  key?: string
  /** The card under the bubble, made at the moment the line is said. */
  card?: () => (CardOffer & { pick: (id: Choice['id']) => void }) | undefined
  /** The answer to your own click: no gate and no gap. */
  force?: boolean
  /** The notification that takes the place of the line when her window cannot show it, or it was kept too long. */
  fallback?: () => Notice | undefined
  /** Only for this moment: it is not kept while a window is full screen. */
  momentary?: boolean
  /** Set by the speaker: a full-screen window held it once, so it stays one that is kept. */
  fullHeld?: boolean
}

export interface Spoken {
  kind: string
  /** What she does with it, by the name of a feedback of Hammerspoon. */
  pose?: string
  text: string
  japanese?: string
  voiced: boolean
  click?: () => void
  claimSeconds?: number
  card?: ReturnType<NonNullable<SayOptions['card']>>
  fallback?: Notice
  /** A click on the bubble goes through to what is under it. */
  through?: boolean
}

export interface SpeakerDeps {
  time: Scheduler
  gate: Gate
  lines: Lines
  flags: () => Flags
  speak: () => boolean
  emit: (line: Spoken) => void
  /** A system notification, in place of a line that you would not see. */
  notify: (notice: Notice) => void
  log: (event: string, fields: { kind?: string, why?: string }) => void
}

interface Held extends Queued {
  text: string
  options: SayOptions
  why: string
}

/** Two lines that she says by herself are at least this far apart, in seconds. */
export const GAP = 6
/** At most this many are caught up in one go, then she rests. Those held by the chat card do not count. */
export const BACKLOG_MAX = 2
export const BACKLOG_REST = 30
/** The work in the background is kept for every reason, and is never over: its items still wait for you. */
const ALWAYS_KEPT: Readonly<Record<string, number>> = Object.freeze({ botAsk: Infinity, botDone: Infinity })
/** The other kinds are kept for these reasons only. */
const HOLD_FOR: ReadonlySet<string> = new Set(['game', 'wechat', 'studying', 'apps', 'typing', 'fullscreen'])
/** A study round is too long for a reminder: it is a notification at once. */
const keptFor = (kind: string, why: string): boolean =>
  kind in ALWAYS_KEPT || (HOLD_FOR.has(why) && !(kind === 'todo' && why === 'studying'))
const KEEP_OUTSIDE: Readonly<Record<string, number>> = Object.freeze({ ...KEEP, ...ALWAYS_KEPT })
const KEEP_IN_FULLSCREEN: Readonly<Record<string, number>> = Object.freeze({ ...KEEP_OUTSIDE, ...FULLSCREEN_KEEP })

export class Speaker {
  /** The lines that wait for their moment, by slot, with what ends each when a newer one comes. */
  private readonly waiting = new Map<string, () => void>()
  private readonly backlog: Held[] = []
  private nextAt = 0
  /** The kept lines that are being caught up now. */
  private run: Held[] | undefined
  private restUntil = 0
  /** Nothing is caught up before this time, unless it is released. */
  private pausedUntil = 0

  constructor(private readonly deps: SpeakerDeps) {}

  get held(): number {
    return this.backlog.length
  }

  say(kind: string, pose: string | undefined, source: string | undefined, options: SayOptions = {}): void {
    const { time, gate, lines, log } = this.deps
    let text = lines.fix(source)
    if (text === undefined)
      return options.done?.('refused', 'off')
    if (options.retext) {
      text = options.retext()
      if (text === undefined)
        return options.done?.('expired')
    }
    const slot = options.key === undefined ? kind : `${kind}#${options.key}`
    const older = this.waiting.get(slot)
    const mine = (): void => {
      log('skip', { kind, why: 'replaced' })
      options.done?.('replaced')
    }
    this.waiting.set(slot, mine)
    older?.()
    const started = time.now()
    let waited = false
    /** Keeps the line for later, when its kind is kept for this reason. */
    const hold = (why: string): boolean => {
      if (why === 'fullscreen' && options.momentary)
        return false
      const full = why === 'fullscreen' || options.fullHeld === true
      const item = { kind, key: options.key, text: text!, options: full ? { ...options, fullHeld: true } : options, at: time.now(), expire: options.expire, why }
      const before = this.backlog.filter(other => other.kind === kind && other.key === options.key)
      if (!queue(this.backlog, item, full ? KEEP_IN_FULLSCREEN : KEEP_OUTSIDE))
        return false
      log('hold', { kind, why })
      for (const other of before)
        other.options.done?.('replaced')
      options.kept?.(why)
      return true
    }
    const attempt = (): void => {
      if (this.waiting.get(slot) !== mine)
        return
      const verdict = options.force ? { ok: true as const } : gate.check(kind, time.now(), this.deps.flags())
      let why: string | undefined
      let patient = false
      if (!verdict.ok) {
        why = verdict.why
        patient = verdict.wait === true
      }
      if (patient && time.now() - started < (options.wait ?? 60)) {
        if (!waited) {
          waited = true
          log('wait', { kind, why })
        }
        time.after(why === 'typing' ? 0.5 : 2, () => attempt())
        return
      }
      this.waiting.delete(slot)
      if (why !== undefined) {
        // You still type after a minute: it is kept like the other reasons.
        const keep = keptFor(kind, why) && (!patient || why === 'typing' || kind in ALWAYS_KEPT)
        if (keep && hold(why))
          return
        log('skip', { kind, why: patient ? 'too-long' : why })
        return options.done?.('refused', why)
      }
      const waitForTurn = !options.voiced && !options.force && time.now() < this.nextAt
      if (options.retext) {
        const fresh = options.retext()
        if (fresh === undefined) {
          log('skip', { kind, why: 'expired' })
          return options.done?.('expired')
        }
        text = fresh
      }
      if (waitForTurn) {
        this.waiting.set(slot, mine)
        log('turn', { kind })
        time.after(this.nextAt - time.now(), attempt)
        return
      }
      const flags = this.deps.flags()
      /** Over a full-screen window: no sound, no card, and the clicks go through. Your own command is as always. */
      const full = !options.force && flags.fullscreen === true
      if (full && flags.unseen) {
        // Never counted as said: a notification takes its place, or it waits until she can be seen.
        const notice = options.fallback?.()
        if (!notice) {
          if (!hold('fullscreen')) {
            log('skip', { kind, why: 'unseen' })
            options.done?.('refused', 'fullscreen')
          }
          return
        }
        this.drop(kind, options.key)
        this.deps.notify(notice)
        log('notify', { kind, why: 'unseen' })
        return options.done?.('notified')
      }
      this.spent(kind)
      this.drop(kind, options.key)
      const card = full ? undefined : options.card?.()
      const fallback = options.fallback?.()
      let japanese: string | undefined
      let voiceFailed = false
      try {
        japanese = full ? undefined : typeof options.japanese === 'function' ? options.japanese() : options.japanese
      }
      catch {
        // A delayed voice failure must not lose the bubble or expose the failed line.
        voiceFailed = true
      }
      const voiced = options.voiced === true && (typeof options.japanese !== 'function' || japanese !== undefined)
      this.deps.emit({
        kind,
        ...(pose === undefined ? {} : { pose }),
        text: text!,
        ...(japanese === undefined ? {} : { japanese }),
        voiced: !full && !voiceFailed && (voiced || this.deps.speak()),
        ...(full ? { through: true } : {}),
        ...(options.click === undefined ? {} : { click: options.click }),
        ...(options.claimSeconds === undefined ? {} : { claimSeconds: options.claimSeconds }),
        ...(card ? { card } : {}),
        ...(fallback ? { fallback } : {}),
      })
      log('say', { kind })
      options.done?.('said')
    }
    attempt()
  }

  /** A line was said, here or in Hammerspoon: it counts for the hour, and the next one keeps its distance. */
  spent(kind: string): void {
    this.deps.gate.spent(kind, this.deps.time.now())
    this.nextAt = this.deps.time.now() + GAP
  }

  /** A game came: what is left over is caught up at once when it ends. */
  wake(): void {
    this.restUntil = 0
  }

  /** Holds back what was kept, for the sorting after osu!. */
  pause(seconds: number): void {
    this.pausedUntil = this.deps.time.now() + seconds
  }

  release(): void {
    this.pausedUntil = 0
    this.flush()
  }

  /**
   * The port of `O.sort` of `watch/osu.lua` for the lines that are held here: "wrist" takes the place of
   * "stand up", and goes first when she does not sum up; a bedtime line goes into the summary; an event that
   * is over by now is missed, and only its name goes on.
   */
  sortAfterOsu(options: { wrist: boolean, summary: boolean }): { bed?: (outcome: Outcome) => void, missed?: Array<NonNullable<SayOptions['title']>> } {
    const now = this.deps.time.now()
    let bed: ((outcome: Outcome) => void) | undefined
    const missed: Array<NonNullable<SayOptions['title']>> = []
    for (let i = this.backlog.length - 1; i >= 0; i--) {
      const item = this.backlog[i]!
      if (item.kind === 'event' && (item.expire ?? 0) <= now) {
        missed.unshift(item.options.title ?? '日程')
        this.backlog.splice(i, 1)
        item.options.done?.('expired', item.why)
      }
      else if (item.kind === 'sit' && options.wrist) {
        this.backlog.splice(i, 1)
        item.options.done?.('replaced')
      }
      else if (item.kind === 'bedtime' && options.summary && item.expire! > now) {
        bed = item.options.done ?? (() => {})
        this.backlog.splice(i, 1)
      }
    }
    // At 0: before the others.
    if (options.wrist && !options.summary)
      this.backlog.push({ kind: 'wrist', text: WRIST, options: {}, at: 0, expire: now + 600, why: 'game' })
    return { ...(bed ? { bed } : {}), ...(missed.length > 0 ? { missed } : {}) }
  }

  /**
   * Ends the kept lines whose time is over, each with its notification when it has one. It is called each second.
   * An event that ended in a game or in the sorting after osu! stays for `sortAfterOsu`, which names it.
   */
  expire(): void {
    const { time, log } = this.deps
    const game = this.deps.flags().game === true
    const sorting = game || time.now() < this.pausedUntil
    const over = this.backlog.filter(item => item.expire! <= time.now() && !this.run?.includes(item) && !(sorting && item.options.title !== undefined))
    for (const item of over) {
      this.backlog.splice(this.backlog.indexOf(item), 1)
      // No notification in a game: its sender may say it after it.
      const notice = game ? undefined : item.options.fallback?.()
      if (notice) {
        this.deps.notify(notice)
        log('notify', { kind: item.kind, why: 'expired' })
      }
      else if (item.options.fullHeld) {
        log('skip', { kind: item.kind, why: 'expired' })
      }
      item.options.done?.(notice ? 'notified' : 'expired', item.options.fullHeld ? 'fullscreen' : item.why)
    }
  }

  private drop(kind: string, key: string | undefined): void {
    for (const item of this.backlog.filter(other => other.kind === kind && other.key === key)) {
      this.backlog.splice(this.backlog.indexOf(item), 1)
      item.options.done?.('replaced')
    }
  }

  private quiet(): string | undefined {
    if (this.deps.time.now() < this.pausedUntil)
      return 'paused'
    const flags = this.deps.flags()
    if (flags.game)
      return 'game'
    if (flags.wechat)
      return 'wechat'
    return flags.studying ? 'studying' : undefined
  }

  /** Whether a kept line may be tried now. What may not stays kept: the gate would drop or keep it again. */
  private ready(item: Held): boolean {
    const flags = this.deps.flags()
    // One that is kept for every reason is tried when the gate lets it: else a try would only keep it again.
    if (item.kind in ALWAYS_KEPT) {
      const verdict = this.deps.gate.check(item.kind, this.deps.time.now(), flags)
      return (verdict.ok || verdict.wait === true) && !(flags.fullscreen && flags.unseen)
    }
    // What the gate would refuse for one of these is dropped by a try, not kept.
    const stopped = flags.locked || flags.hidden || flags.meeting || flags.focus
    // As the gate: over a video without a key you are not away.
    if (flags.fullscreen)
      return mayBubble(item.kind, flags) && !flags.unseen && !stopped && !(flags.away && !flags.appMore)
    // A quiet application holds what is kept. Only what full screen held, and may be said there, goes on.
    if (flags.appQuiet && !(item.options.fullHeld && APP_OK.has(item.kind)))
      return false
    // It waited for the end of full screen: a lock or a meeting that came meanwhile does not lose it.
    return item.options.fullHeld !== true || !(stopped || flags.away)
  }

  /** Says what was kept, one after the other. It is safe to call often. */
  flush(): void {
    const { time, log } = this.deps
    if (this.quiet() !== undefined || this.run || time.now() < this.restUntil)
      return
    this.expire()
    const all = pickBacklog(this.backlog, time.now(), this.backlog.length)
    this.backlog.length = 0
    this.backlog.push(...all)
    let count = 0
    const list = all.filter(item => this.ready(item) && count++ < BACKLOG_MAX)
    if (list.length === 0)
      return
    log('backlog', { why: `n=${list.length}` })
    this.run = list
    const step = (index: number, delay: number): void => {
      time.after(delay, () => {
        if (this.run !== list)
          return
        const item = list[index]!
        // You went back into full screen, or it came otherwise: the rest stays kept.
        if (this.quiet() !== undefined || !this.ready(item)) {
          this.run = undefined
          return
        }
        let moved = false
        const next = (said: boolean): void => {
          if (moved)
            return
          moved = true
          if (this.run !== list)
            return
          if (index + 1 < list.length)
            return step(index + 1, said ? GAP : 0)
          this.run = undefined
          if (this.backlog.length > 0) {
            this.restUntil = time.now() + BACKLOG_REST
            time.after(BACKLOG_REST, () => this.flush())
          }
        }
        const at = this.backlog.indexOf(item)
        // It ended meanwhile: a newer line took its place, or the sorting after osu! took it.
        if (at < 0)
          return next(false)
        this.backlog.splice(at, 1)
        // Only the words: what she did at that moment is over. Each try ends in `done` or in `kept`.
        this.say(item.kind, undefined, item.text, {
          ...item.options,
          expire: item.options.expire ?? item.expire,
          done: (outcome, why) => {
            item.options.done?.(outcome, why)
            next(outcome === 'said' || outcome === 'notified')
          },
          kept: (why) => {
            item.options.kept?.(why)
            next(false)
          },
        })
      })
    }
    step(0, 2)
  }
}
