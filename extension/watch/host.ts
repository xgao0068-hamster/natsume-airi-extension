/**
 * Runs the watchers. It keeps what they share: the gate, the way out for a line, the lock state of the
 * screen, the flags of the main layer and of Hammerspoon, and the kept days. A watcher that throws is
 * stopped alone, with one log line that has its name and the name of the error.
 */
import type { DeskItem, DeskFlags } from '../shared/desk'
import type { Japanese } from '../voice/ja'
import type { AskWhat, Facts, WatchContext, Watcher } from './context'
import type { Flags } from './gate'
import type { WatchInbound, WatchOutbound } from './messages'
import type { BatteryWatcher } from './observers/battery'
import type { MealWatcher } from './observers/meal'
import type { UnlockWatcher } from './observers/unlock'
import type { SayOptions, Scheduler } from './say'
import type { DeskConfig } from './settings'
import type { Stored } from './state'

import { deskItems } from '../shared/desk'
import { Gate } from './gate'
import { Lines } from './lines'
import { createBattery } from './observers/battery'
import { createMeal } from './observers/meal'
import { createNet } from './observers/net'
import { createSitting } from './observers/sitting'
import { createUnlock } from './observers/unlock'
import { Speaker } from './say'
import { fullConfig } from './settings'

/** The watchers are looked at this often, in seconds, as the 10 second timer of the old plugin. */
export const TICK_SECONDS = 10
/** A wake without an unlock event counts as an unlock after this long. */
export const WAKE_SECONDS = 5
const ACT_GAP_SECONDS = 60

export interface HostDeps {
  time: Scheduler
  stored: Stored
  save: () => void
  japanese: Japanese
  send: (message: WatchOutbound) => void
  online: () => boolean
  probe: () => Promise<boolean>
}

type Main = Omit<Extract<WatchInbound, { type: 'desk.main' }>, 'v' | 'type'>

const NO_MAIN: Main = { hidden: false, meeting: false, dnd: false, game: false, fullscreen: false, held: false }
const NO_HS: DeskFlags = { meeting: false, focus: false, game: false, wechat: false, wechatNight: true, studying: false, appQuiet: false, appMore: false, busy: false, chatOpen: false }

export class Host {
  private readonly watchers = new Map<DeskItem, Watcher>()
  private readonly lines = new Lines()
  private readonly gate = new Gate()
  private readonly speaker: Speaker
  private config: DeskConfig
  private main: Main = NO_MAIN
  private hs: DeskFlags = NO_HS
  private connected = false
  private idle: number | undefined
  private screenLocked = false
  private locked = false
  private lockAt: number | undefined
  private cancelWake: (() => void) | undefined
  private cancelTick: (() => void) | undefined
  private readonly asks = new Map<number, (facts: Facts | undefined) => void>()
  private askCount = 0
  private readonly acted = new Map<string, number>()
  private nag = { sit: false, meal: false }

  constructor(private readonly deps: HostDeps) {
    this.config = fullConfig(deps.stored.config)
    this.speaker = new Speaker({
      time: deps.time,
      gate: this.gate,
      lines: this.lines,
      flags: () => this.flags(),
      speak: () => this.config.speak,
      emit: line => deps.send({ v: 1, type: 'desk.say', ...line }),
      log: (event, fields) => deps.send({ v: 1, type: 'desk.log', event, ...fields }),
    })
    this.applyConfig()
  }

  get running(): DeskItem[] {
    return deskItems.filter(item => this.watchers.has(item))
  }

  start(items: readonly DeskItem[]): void {
    if (this.watchers.size > 0 || this.cancelTick)
      return
    const meal = (): MealWatcher | undefined => {
      const watcher = this.watchers.get('meal') as MealWatcher | undefined
      return watcher && {
        mealBack: away => this.guard('meal', () => watcher.mealBack(away)),
        mealAway: away => void this.guard('meal', () => watcher.mealAway(away)),
      }
    }
    const make: Record<DeskItem, (ctx: WatchContext) => Watcher> = {
      unlock: ctx => createUnlock(ctx, this.deps.japanese, meal),
      sitting: createSitting,
      meal: createMeal,
      battery: createBattery,
      net: createNet,
    }
    for (const item of deskItems) {
      if (!items.includes(item))
        continue
      try {
        this.watchers.set(item, make[item](this.context(item)))
      }
      catch (error) {
        this.fail(item, error)
      }
    }
    this.schedule()
    this.report()
  }

  stop(): void {
    this.cancelTick?.()
    this.cancelWake?.()
    for (const item of [...this.watchers.keys()]) {
      this.guard(item, () => this.watchers.get(item)?.stop?.())
      this.watchers.delete(item)
    }
  }

  handle(message: WatchInbound): void {
    switch (message.type) {
      case 'desk.start':
        this.start(message.items)
        return
      case 'desk.tick':
        // The first one tells whether the screen is locked at the start.
        if (this.idle === undefined)
          this.locked = message.locked
        this.idle = message.idle
        this.screenLocked = message.locked
        return
      case 'desk.system':
        this.system(message.event)
        return
      case 'desk.main': {
        const { v: _v, type: _type, ...main } = message
        this.changed(() => this.main = main)
        return
      }
      case 'desk.hs': {
        const { v: _v, type: _type, connected, ...hs } = message
        this.changed(() => {
          this.connected = connected
          this.hs = connected ? hs : NO_HS
        })
        if (!connected)
          this.answerAll()
        return
      }
      case 'desk.config':
        this.deps.stored.config = message.config
        this.config = fullConfig(message.config)
        this.applyConfig()
        this.deps.save()
        return
      case 'desk.spent':
        this.speaker.spent(message.kind)
        return
      case 'desk.event':
        this.each(watcher => watcher.event?.(message.name))
        this.publishNag()
        return
      case 'desk.facts': {
        const { v: _v, type: _type, id, ...facts } = message
        const answer = this.asks.get(id)
        this.asks.delete(id)
        answer?.(facts)
        return
      }
      case 'desk.sync':
        for (const [key, value] of Object.entries(this.deps.stored.state))
          this.deps.send({ v: 1, type: 'desk.mark', key: key as keyof Stored['state'], value })
        this.deps.send({ v: 1, type: 'desk.nag', ...this.nag })
        this.report()
    }
  }

  battery(percent: number, onPower: boolean): void {
    this.guard('battery', () => (this.watchers.get('battery') as BatteryWatcher | undefined)?.reading(percent, onPower))
  }

  activated(): void {
    this.each(watcher => watcher.activated?.())
    this.publishNag()
  }

  private flags(): Flags {
    const idle = this.idle ?? 0
    const { main, hs } = this
    return {
      meeting: hs.meeting || main.meeting,
      focus: hs.focus || main.dnd,
      game: hs.game || main.game,
      wechat: hs.wechat,
      wechatNight: hs.wechatNight,
      studying: hs.studying,
      appQuiet: hs.appQuiet,
      appMore: hs.appMore,
      hidden: main.hidden,
      locked: this.locked,
      away: !this.locked && idle >= 300,
      fullscreen: main.fullscreen,
      busy: hs.busy || hs.chatOpen || main.held,
      chatOpen: hs.chatOpen,
      typing: this.config.waitTyping && idle < 2,
    }
  }

  private applyConfig(): void {
    this.lines.overrides = this.config.lineOverrides
    this.gate.perHour = this.config.perHour
  }

  /** Changes the flags, and catches up what was held when a reason to be quiet is over. */
  private changed(change: () => void): void {
    const before = this.flags()
    change()
    const after = this.flags()
    if (after.game && !before.game)
      this.speaker.wake()
    if (before.game && !after.game) {
      this.each(watcher => watcher.gameEnded?.())
      this.speaker.flush()
    }
    if (before.chatOpen && !after.chatOpen)
      this.deps.time.after(2, () => this.speaker.flush())
    if ((before.wechat && !after.wechat) || (before.appQuiet && !after.appQuiet) || (before.studying && !after.studying))
      this.speaker.flush()
  }

  private system(event: Extract<WatchInbound, { type: 'desk.system' }>['event']): void {
    if (event === 'power')
      return
    this.cancelWake?.()
    this.cancelWake = undefined
    const now = this.deps.time.now()
    if (event === 'lock' || event === 'suspend') {
      if (!this.locked) {
        this.locked = true
        this.lockAt = now
      }
      return
    }
    if (event === 'unlock') {
      this.unlocked()
      return
    }
    // A Mac without a password wakes without an unlock event.
    this.cancelWake = this.deps.time.after(WAKE_SECONDS, () => {
      this.cancelWake = undefined
      if (!this.screenLocked && this.locked)
        this.unlocked()
    })
  }

  private unlocked(): void {
    const away = this.lockAt === undefined ? undefined : this.deps.time.now() - this.lockAt
    this.lockAt = undefined
    this.locked = false
    this.guard('unlock', () => (this.watchers.get('unlock') as UnlockWatcher | undefined)?.unlocked(away))
  }

  private schedule(): void {
    this.cancelTick = this.deps.time.after(TICK_SECONDS, () => {
      this.schedule()
      const idle = this.idle
      // During a game nothing is looked at.
      if (idle === undefined || this.flags().game)
        return
      this.each(watcher => watcher.tick?.(idle))
      if (this.speaker.held > 0 && idle >= 2)
        this.speaker.flush()
      this.publishNag()
    })
  }

  private publishNag(): void {
    const nagged = (item: DeskItem): boolean => this.guard(item, () => this.watchers.get(item)?.nagged?.() === true) ?? false
    const nag = { sit: nagged('sitting'), meal: nagged('meal') }
    if (nag.sit === this.nag.sit && nag.meal === this.nag.meal)
      return
    this.nag = nag
    this.deps.send({ v: 1, type: 'desk.nag', ...nag })
  }

  private context(item: DeskItem): WatchContext {
    const alive = (): boolean => this.watchers.has(item)
    const guarded = <T>(run: () => T): T | undefined => alive() ? this.guard(item, run) : undefined
    const { time } = this.deps
    return {
      time: { now: time.now, after: (seconds, callback) => time.after(seconds, () => void guarded(callback)) },
      config: () => this.config,
      lines: this.lines,
      state: {
        get: key => this.deps.stored.state[key],
        set: (key, value) => {
          this.deps.stored.state[key] = value
          this.deps.save()
          this.deps.send({ v: 1, type: 'desk.mark', key, value })
        },
      },
      flags: () => this.flags(),
      locked: () => this.locked,
      say: (kind, pose, text, options: SayOptions = {}) => {
        const { done, retext } = options
        this.speaker.say(kind, pose, text, {
          ...options,
          ...(done ? { done: (said, why) => void guarded(() => done(said, why)) } : {}),
          ...(retext ? { retext: () => guarded(retext) } : {}),
        })
      },
      ask: (what, timeout, callback) => this.ask(what, timeout, facts => void guarded(() => callback(facts))),
      actRecent: (kind) => {
        const last = this.acted.get(kind)
        if (last !== undefined && time.now() - last < ACT_GAP_SECONDS)
          return false
        this.acted.set(kind, time.now())
        return true
      },
      online: this.deps.online,
      probe: () => this.deps.probe(),
    }
  }

  private ask(what: AskWhat, timeoutSeconds: number, callback: (facts: Facts | undefined) => void): void {
    if (!this.connected)
      return callback(undefined)
    const id = ++this.askCount
    const stop = this.deps.time.after(timeoutSeconds, () => {
      if (this.asks.delete(id))
        callback(undefined)
    })
    this.asks.set(id, (facts) => {
      stop()
      callback(facts)
    })
    this.deps.send({ v: 1, type: 'desk.ask', id, what })
  }

  /** Hammerspoon went away: nobody answers what was asked. */
  private answerAll(): void {
    const waiting = [...this.asks.values()]
    this.asks.clear()
    for (const answer of waiting)
      answer(undefined)
  }

  private each(run: (watcher: Watcher) => void): void {
    for (const [item, watcher] of [...this.watchers])
      this.guard(item, () => run(watcher))
  }

  private guard<T>(item: DeskItem, run: () => T): T | undefined {
    try {
      return run()
    }
    catch (error) {
      this.fail(item, error)
      return undefined
    }
  }

  private fail(item: DeskItem, error: unknown): void {
    const watcher = this.watchers.get(item)
    this.watchers.delete(item)
    try {
      watcher?.stop?.()
    }
    catch {
      // It is stopped anyway.
    }
    const name = error instanceof Error ? error.name : typeof error
    this.deps.send({ v: 1, type: 'desk.log', event: 'watcher-failed', watcher: item, error: name.slice(0, 64) })
    this.report()
  }

  private report(): void {
    this.deps.send({ v: 1, type: 'desk.running', items: this.running })
  }
}
