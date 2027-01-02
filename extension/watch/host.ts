/**
 * Runs the watchers. It keeps what they share: the gate, the way out for a line, the lock state of the
 * screen, the flags of the main layer and of Hammerspoon, and the kept days. A watcher that throws is
 * stopped alone, with one log line that has its name and the name of the error.
 */
import type { DeskFlags, DeskItem, DeskKeep, DeskQuietReason, DeskState, OsuCursor } from '../shared/desk'
import type { Helper, HelperKind } from './helpers'
import type { Japanese } from '../voice/ja'
import type { RunHelper } from './agenda'
import type { OrcaReply } from '../shared/orca'
import type { AskWhat, CacheName, Fact, Facts, WatchContext, Watcher } from './context'
import type { FileReader } from './folders'
import type { Flags } from './gate'
import type { WatchInbound, WatchOutbound } from './messages'
import type { BatteryWatcher } from './observers/battery'
import type { MealWatcher } from './observers/meal'
import type { StudyWatcher } from './observers/study'
import type { TallyWatcher } from './observers/tally'
import type { UnlockWatcher } from './observers/unlock'
import type { SayOptions, Scheduler, Spoken } from './say'
import type { DeskConfig } from './settings'
import type { Stored } from './state'
import type { OsuRead } from './osu-log'
import type { NowPlaying } from './system'

import { deskItems } from '../shared/desk'
import { PRESENTERS } from './fullscreen'
import { Gate } from './gate'
import { Ledger } from './ledger'
import { Lines } from './lines'
import { createApps } from './observers/apps'
import { createBattery } from './observers/battery'
import { createBots } from './observers/bots'
import { createCalendar } from './observers/calendar'
import { createClaude } from './observers/claude'
import { createFiles } from './observers/files'
import { createClock } from './observers/clock'
import { createFocus } from './observers/focus'
import { createGame } from './observers/game'
import { createKeys } from './observers/keys'
import { createMeal } from './observers/meal'
import { createMeeting } from './observers/meeting'
import { createMenu } from './observers/menu'
import { createMorning } from './observers/morning'
import { createMusic } from './observers/music'
import { createNet } from './observers/net'
import { createNotice } from './observers/notice'
import { createOsu } from './observers/osu'
import { createOsuDay } from './observers/osu-day'
import { createOutput } from './observers/output'
import { createReminders } from './observers/reminders'
import { createScreen } from './observers/screen'
import { createShell } from './observers/shell'
import { createSitting } from './observers/sitting'
import { createStudy } from './observers/study'
import { createTally } from './observers/tally'
import { createTouch } from './observers/touch'
import { createTyping } from './observers/typing'
import { createUnlock } from './observers/unlock'
import { createVolume } from './observers/volume'
import { createWechat } from './observers/wechat'
import { createWindow } from './observers/window'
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
  forgetSong: () => void
  changedTrack?: () => void
  /** Listens for a beat that holds (`beats.ts`), or no more. */
  audition?: (listener: ((steady: boolean) => void) | undefined) => void
  nowPlaying: (netease: boolean) => Promise<NowPlaying | undefined>
  files: FileReader
  open: (args: string[]) => void
  ocr: (path: string) => Promise<number | undefined>
  cache: WatchContext['cache']
  readOsu: (cursor: OsuCursor | undefined) => OsuRead
  osuRunning: () => Promise<boolean>
  helper: (kind: HelperKind, line: (line: string) => void, gaveUp: () => void) => Helper
  probeOutput: () => Promise<string | undefined>
  random?: () => number
  /** The helper of reminders and calendar. */
  eventsHelper: RunHelper
  openLink: (link: string) => void
  /** Puts a text on the clipboard. `false`: it could not. */
  copy: (text: string) => Promise<boolean>
  /** Runs `orca`, which only reads. Without it, no bot can be read. */
  orca?: (args: string[]) => Promise<OrcaReply>
}

type Main = Omit<Extract<WatchInbound, { type: 'desk.main' }>, 'v' | 'type'>

const NO_MAIN: Main = { hidden: false, meeting: false, dnd: false, game: false, fullscreen: false, held: false }
/** The reason to be quiet that each of these watchers puts on her. */
const QUIET_OF: Partial<Record<DeskItem, DeskQuietReason>> = { meeting: 'meeting', focus: 'dnd', game: 'game' }
type Own = Required<DeskState>
/** These are taken only while the helper has access. */
const NEEDS_ACCESS: ReadonlySet<DeskItem> = new Set(['reminders', 'calendar'])
const NO_OWN: Own = { meeting: false, focus: false, game: false, appQuiet: false, appMore: false, studying: false, wechat: false, stuck: false }
const NO_HS: DeskFlags = { meeting: false, focus: false, game: false, wechat: false, wechatNight: true, studying: false, appQuiet: false, appMore: false, busy: false, chatOpen: false }

class SensorLost extends Error {
  override name = 'SensorLost'
}

export class Host {
  private readonly watchers = new Map<DeskItem, Watcher>()
  private readonly lines = new Lines()
  private readonly gate = new Gate()
  private readonly speaker: Speaker
  private config: DeskConfig
  private main: Main = NO_MAIN
  private mainSeen = false
  private hs: DeskFlags = NO_HS
  private connected = false
  /** What the watchers that run here saw. */
  private own: Own = { ...NO_OWN }
  private idle: number | undefined
  private screenLocked = false
  /** The bundle of the application in front, when a watcher looks at it. */
  private front = ''
  private locked = false
  private lockAt: number | undefined
  private cancelWake: (() => void) | undefined
  private cancelTick: (() => void) | undefined
  private readonly asks = new Map<number, (facts: Facts | undefined) => void>()
  private askCount = 0
  private calendarRevision = 0
  private calendarRevoked = false
  private readonly acted = new Map<string, number>()
  private nag = { sit: false, meal: false }
  /** What a click does after the newest line that asks for one. */
  private claim: { id: number, run: () => void } | undefined
  private claimCount = 0
  private readonly ledger: Ledger
  private readonly ready = new Set<DeskItem>()
  private readonly told = new Set<DeskItem>()
  private readonly saidAt = new Map<string, number>()
  /** The cards that are up or may still come up, by their tickets. */
  private readonly cards = new Map<number, (id: string) => void>()
  private cardCount = 0

  constructor(private readonly deps: HostDeps) {
    this.config = fullConfig(deps.stored.config)
    deps.stored.ledger ??= { since: deps.time.now(), entries: [] }
    this.ledger = new Ledger(deps.stored.ledger, (entries) => {
      deps.save()
      deps.send({ v: 1, type: 'desk.reminded', entries })
    })
    this.speaker = new Speaker({
      time: deps.time,
      gate: this.gate,
      lines: this.lines,
      flags: () => this.flags(),
      speak: () => this.config.speak,
      emit: line => this.emit(line),
      notify: notice => deps.send({ v: 1, type: 'desk.notify', ...notice }),
      log: (event, fields) => deps.send({ v: 1, type: 'desk.log', event, ...fields }),
    })
    this.applyConfig()
  }

  get running(): DeskItem[] {
    const runs = (item: DeskItem): boolean => this.watchers.has(item) && this.watchers.get(item)!.ready?.() !== false && (!NEEDS_ACCESS.has(item) || this.ready.has(item))
    // The second line of the morning needs the greeting and the reminders here: else Hammerspoon says it.
    return deskItems.filter(item => runs(item) && (item !== 'morning' || (runs('unlock') && runs('reminders'))))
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
      game: createGame,
      apps: createApps,
      meeting: createMeeting,
      volume: createVolume,
      screen: createScreen,
      focus: createFocus,
      music: ctx => createMusic(ctx, this.deps.changedTrack),
      osu: createOsu,
      shell: createShell,
      claude: createClaude,
      files: createFiles,
      osuday: createOsuDay,
      study: createStudy,
      tally: createTally,
      clock: createClock,
      menu: createMenu,
      keys: createKeys,
      wechat: createWechat,
      window: createWindow,
      output: createOutput,
      touch: createTouch,
      reminders: createReminders,
      calendar: createCalendar,
      typing: createTyping,
      notice: createNotice,
      morning: createMorning,
      bots: createBots,
    }
    for (const item of deskItems) {
      if (!items.includes(item))
        continue
      try {
        this.watchers.set(item, make[item](this.context(item)))
        this.watchers.get(item)!.started?.()
      }
      catch (error) {
        this.fail(item, error)
      }
    }
    this.schedule()
    this.report()
    this.publishState()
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
        this.each(watcher => watcher.pulse?.())
        return
      case 'desk.told':
        for (const item of message.items)
          this.told.add(item)
        return
      case 'desk.reminded':
        if (this.ledger.merge(message.entries)) {
          this.deps.save()
          this.each(watcher => watcher.ledgerChanged?.())
        }
        return
      case 'desk.auth':
        this.each(watcher => watcher.auth?.(message.entity))
        return
      case 'desk.calendar':
        this.calendarRevision++
        this.each(watcher => watcher.calendarChanged?.())
        return
      case 'desk.choose': {
        const pick = this.cards.get(message.ticket)
        this.cards.delete(message.ticket)
        pick?.(message.id)
        return
      }
      case 'desk.system':
        this.system(message.event)
        return
      case 'desk.main': {
        const { v: _v, type: _type, ...main } = message
        this.mainSeen = true
        this.changed(() => this.main = main)
        this.each(watcher => watcher.main?.())
        return
      }
      case 'desk.hs': {
        const { v: _v, type: _type, connected, ...hs } = message
        const micSelf = this.hs.micSelf === true
        const was = this.connected
        this.changed(() => {
          this.connected = connected
          // Without the sender, what our own main layer says about itself still holds.
          this.hs = connected ? hs : { ...NO_HS, busy: hs.busy, ...(hs.micSelf ? { micSelf: true } : {}) }
        })
        if ((this.hs.micSelf === true) !== micSelf)
          this.each(watcher => watcher.mic?.(this.hs.micSelf === true))
        if (!connected)
          this.answerAll()
        if (connected !== was) {
          this.calendarRevision++
          this.each(watcher => watcher.sender?.())
        }
        return
      }
      case 'desk.menu':
        this.each(watcher => watcher.menu?.(message.menu))
        return
      case 'desk.screens':
        this.each(watcher => watcher.screens?.(message.ids))
        return
      case 'desk.copy':
        void this.deps.copy(message.text).then((done) => {
          // That it failed, and never the text.
          if (!done)
            this.deps.send({ v: 1, type: 'desk.log', event: 'copy-failed' })
        })
        return
      case 'desk.config':
        this.deps.stored.config = message.config
        this.config = fullConfig(message.config)
        this.applyConfig()
        this.deps.save()
        this.each(watcher => watcher.configured?.())
        return
      case 'desk.spent':
        this.saidAt.set(message.kind, this.deps.time.now())
        this.speaker.spent(message.kind)
        return
      case 'desk.event':
        this.each(watcher => watcher.event?.(message.name, message.minutes === undefined ? {} : { minutes: message.minutes }))
        this.publishNag()
        return
      case 'desk.keep': {
        const { v: _v, type: _type, ...kept } = message
        this.adopt(kept)
        return
      }
      case 'desk.facts': {
        const { v: _v, type: _type, id, ...facts } = message
        const answer = this.asks.get(id)
        this.asks.delete(id)
        answer?.(facts)
        return
      }
      case 'desk.click': {
        const claim = this.claim
        if (claim?.id !== message.claim)
          return
        this.claim = undefined
        claim.run()
        return
      }
      case 'desk.sync':
        for (const [key, value] of Object.entries(this.deps.stored.state))
          this.deps.send({ v: 1, type: 'desk.mark', key: key as keyof Stored['state'], value })
        this.deps.send({ v: 1, type: 'desk.nag', ...this.nag })
        if (this.ledger.data.entries.length > 0)
          this.deps.send({ v: 1, type: 'desk.reminded', entries: this.ledger.all() })
        this.report()
        this.publishState()
        if (this.deps.stored.keep)
          this.deps.send({ v: 1, type: 'desk.keep', ...this.deps.stored.keep })
    }
  }

  sense(fact: Fact): void {
    if (fact.kind === 'front')
      this.front = fact.bundle ?? ''
    const before = this.running.length
    this.each(watcher => watcher.sense?.(fact))
    // A watcher that could not see before can now.
    if (this.running.length > before)
      this.report()
  }

  /** A sensor gave up: its watcher stops, so that Hammerspoon takes it back. */
  lost(item: DeskItem): void {
    if (this.watchers.has(item))
      this.fail(item, new SensorLost())
  }

  battery(percent: number, onPower: boolean): void {
    this.guard('battery', () => (this.watchers.get('battery') as BatteryWatcher | undefined)?.reading(percent, onPower))
  }

  activated(): void {
    this.each(watcher => watcher.activated?.())
    this.publishNag()
  }

  /** What Hammerspoon had of the watchers that are the extension's now. */
  private adopt({ study, use, cursor }: DeskKeep): void {
    if (study)
      this.guard('study', () => (this.watchers.get('study') as StudyWatcher | undefined)?.adopt(study))
    if (use)
      this.guard('tally', () => (this.watchers.get('tally') as TallyWatcher | undefined)?.adopt(use))
    if (!cursor || cursor.file === '')
      return
    // The place that is further on: a newer log has a greater name.
    const mine = this.deps.stored.keep?.cursor
    const newer = !mine || mine.file === '' || cursor.file.localeCompare(mine.file, 'en', { numeric: true }) > 0 || (cursor.file === mine.file && cursor.offset > mine.offset)
    if (newer) {
      this.deps.stored.keep = { ...this.deps.stored.keep, cursor }
      this.deps.save()
    }
  }

  private emit({ click, card, ...line }: Spoken): void {
    this.saidAt.set(line.kind, this.deps.time.now())
    if (click) {
      this.claimCount += 1
      this.claim = { id: this.claimCount, run: click }
    }
    let offer: { ticket: number, items: NonNullable<typeof card>['items'], ttlMs: number } | undefined
    if (card) {
      const ticket = ++this.cardCount
      this.cards.set(ticket, card.pick)
      // Only the newest few can still be picked.
      this.cards.delete(ticket - 8)
      offer = { ticket, items: card.items, ttlMs: card.ttlMs }
    }
    this.deps.send({ v: 1, type: 'desk.say', ...line, ...(click ? { claim: this.claimCount } : {}), ...(offer ? { card: offer } : {}) })
  }

  private flags(): Flags {
    const idle = this.idle ?? 0
    const { main, hs, own } = this
    // A state that runs here has one source. What Hammerspoon sends back of it is only its echo.
    const from = (item: DeskItem, key: Exclude<keyof Own, 'stuck'>): boolean => this.watchers.has(item) ? own[key] : hs[key]
    return {
      meeting: from('meeting', 'meeting') || main.meeting,
      focus: from('focus', 'focus') || main.dnd,
      game: from('game', 'game') || main.game,
      wechat: from('wechat', 'wechat'),
      // Without Hammerspoon its side is always true, and the setting alone decides.
      wechatNight: hs.wechatNight && this.config.wechatNight,
      studying: from('study', 'studying'),
      appQuiet: from('apps', 'appQuiet'),
      appMore: from('apps', 'appMore'),
      hidden: main.hidden,
      locked: this.locked,
      away: !this.locked && idle >= 300,
      fullscreen: main.fullscreen,
      fullscreenBubble: this.config.fullscreenBubble,
      presenting: PRESENTERS.has(this.front),
      unseen: main.unseen === true,
      busy: hs.busy || hs.chatOpen || main.held,
      chatOpen: hs.chatOpen,
      typing: this.config.waitTyping && idle < 2,
    }
  }

  /** One side counts the keys: the watcher here while it may, else Hammerspoon. */
  private stuck(): boolean {
    const typing = this.watchers.get('typing')
    return typing && typing.ready?.() !== false ? this.own.stuck : this.hs.stuck === true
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
      this.each(watcher => watcher.freed?.())
    }
    if (before.chatOpen && !after.chatOpen)
      this.deps.time.after(2, () => this.speaker.flush())
    if ((before.wechat && !after.wechat) || (before.appQuiet && !after.appQuiet) || (before.studying && !after.studying)
      || (before.fullscreen && !after.fullscreen)) {
      this.speaker.flush()
      this.each(watcher => watcher.freed?.())
    }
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
    this.each(watcher => watcher.woke?.())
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
      agenda: {
        run: (args, timeoutMs, done) => {
          void this.deps.eventsHelper(args, timeoutMs)
            .catch(() => ({ ok: false as const, error: 'launch' }))
            .then(result => void guarded(() => done(result)))
        },
        ledger: this.ledger,
        owned: () => this.told.has(item),
        ready: (on) => {
          if (on)
            this.ready.add(item)
          else
            this.ready.delete(item)
          // It is told anew when it comes back.
          if (!on)
            this.told.delete(item)
          // A calendar that never took over says nothing about the sender's access.
          if (item === 'calendar') {
            this.calendarRevoked = !on
            if (!on)
              this.calendarRevision++
          }
          if (alive())
            this.report()
        },
        notify: notice => this.deps.send({ v: 1, type: 'desk.notify', ...notice }),
        openLink: link => this.deps.openLink(link),
        log: (event, fields) => this.deps.send({ v: 1, type: 'desk.log', event, ...fields }),
      },
      idle: () => this.idle ?? 0,
      saidAt: kind => this.saidAt.get(kind),
      stuck: () => this.stuck(),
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
        const { done, retext, recheck, card, fallback, click } = options
        this.speaker.say(kind, pose, text, {
          ...options,
          ...(click ? { click: () => void guarded(click) } : {}),
          ...(done ? { done: (said, why) => void guarded(() => done(said, why)) } : {}),
          ...(retext ? { retext: () => guarded(retext) } : {}),
          ...(recheck ? { recheck: answer => void guarded(() => recheck(fresh => void guarded(() => answer(fresh)))) } : {}),
          ...(card
            ? {
                card: () => {
                  const offer = guarded(card)
                  return offer && { ...offer, pick: (id: string) => void guarded(() => offer.pick(id)) }
                },
              }
            : {}),
          ...(fallback ? { fallback: () => guarded(fallback) } : {}),
        })
      },
      ask: (what, timeout, callback, after) => this.ask(what, timeout, facts => void guarded(() => callback(facts)), after),
      cache: this.deps.cache,
      kept: {
        get: () => this.deps.stored.keep ?? {},
        set: (patch) => {
          this.deps.stored.keep = { ...this.deps.stored.keep, ...patch }
          this.deps.save()
          this.deps.send({ v: 1, type: 'desk.keep', ...patch })
        },
      },
      connected: () => this.connected,
      request: what => this.deps.send({ v: 1, type: 'desk.request', what }),
      question: text => this.deps.send({ v: 1, type: 'desk.question', text }),
      emit: name => this.each(watcher => watcher.event?.(name)),
      tally: (answered) => {
        const watcher = this.watchers.get('tally') as TallyWatcher | undefined
        return watcher ? this.guard('tally', () => watcher.bedWords()) : answered
      },
      catchUp: {
        pause: seconds => this.speaker.pause(seconds),
        release: () => this.speaker.release(),
        sortAfterOsu: options => this.speaker.sortAfterOsu(options),
      },
      readOsu: cursor => this.deps.readOsu(cursor),
      osuRunning: (callback) => {
        void this.deps.osuRunning().catch(() => false).then(running => void guarded(() => callback(running)))
      },
      actRecent: (kind) => {
        const last = this.acted.get(kind)
        if (last !== undefined && time.now() - last < ACT_GAP_SECONDS)
          return false
        this.acted.set(kind, time.now())
        return true
      },
      act: (kind, pose) => this.act(kind, pose),
      own: (state) => {
        const before = this.own
        if (!alive() || Object.entries(state).every(([key, value]) => before[key as keyof Own] === value))
          return
        this.changed(() => this.own = { ...before, ...state })
        this.publishState()
      },
      quiet: (reason, on) => {
        if (alive())
          this.deps.send({ v: 1, type: 'desk.quiet', reason, on })
      },
      userHidden: () => this.main.userHidden === true,
      unlockedQuiet: () => this.each(watcher => watcher.unlockedQuiet?.()),
      online: this.deps.online,
      probe: () => this.deps.probe(),
      forgetSong: this.deps.forgetSong,
      audition: listener => this.deps.audition?.(listener),
      nowPlaying: (netease, callback) => {
        void this.deps.nowPlaying(netease).catch(() => undefined).then(now => void guarded(() => callback(now)))
      },
      files: this.deps.files,
      open: this.deps.open,
      ocr: (path, callback) => {
        void this.deps.ocr(path).catch(() => undefined).then(count => void guarded(() => callback(count)))
      },
      reply: (kind, pose, text) => {
        if (alive())
          this.deps.send({ v: 1, type: 'desk.say', kind, pose, text, voiced: true })
      },
      log: (event, why) => this.deps.send({ v: 1, type: 'desk.log', event, why }),
      music: event => this.deps.send({ v: 1, type: 'desk.music', event }),
      osu: state => this.deps.send({ v: 1, type: 'desk.osu', ...state }),
      held: () => !this.mainSeen || this.main.held,
      helper: (kind, line) => this.deps.helper(kind, text => void guarded(() => line(text)), () => this.lost(item)),
      probeOutput: (answer) => {
        void this.deps.probeOutput().catch(() => undefined).then(text => void guarded(() => answer(text)))
      },
      readyChanged: () => {
        // While it is being made, the report after the start has it.
        if (alive())
          this.report()
      },
      pick: id => this.deps.send({ v: 1, type: 'desk.pick', id }),
      morning: {
        get: () => this.deps.stored.morning ?? {},
        set: (patch) => {
          this.deps.stored.morning = { ...this.deps.stored.morning, ...patch }
          this.deps.save()
        },
      },
      answer: (kind, text) => {
        const japanese = this.deps.japanese.say(text)
        this.deps.send({ v: 1, type: 'desk.say', kind, text, ...(japanese === undefined ? {} : { japanese }), voiced: true })
        this.deps.send({ v: 1, type: 'desk.log', event: 'say', kind })
      },
      nagged: () => ({ ...this.nag }),
      random: this.deps.random ?? Math.random,
      orca: (args, done) => {
        const run = this.deps.orca?.(args) ?? Promise.resolve<OrcaReply>({ ok: false, why: 'no-command' })
        void run.catch((): OrcaReply => ({ ok: false, why: 'bad-reply' })).then(reply => void guarded(() => done(reply)))
      },
      bots: {
        get: () => this.deps.stored.bots ?? {},
        set: (kept) => {
          this.deps.stored.bots = kept
          this.deps.save()
        },
      },
    }
  }

  /** The port of `D.act`: one gesture of a kind in a minute, and only when she may. */
  private act(kind: string, pose: string): boolean {
    const now = this.deps.time.now()
    const last = this.acted.get(kind)
    if (last !== undefined && now - last < ACT_GAP_SECONDS)
      return false
    const verdict = this.gate.check('act', now, this.flags(), kind)
    if (!verdict.ok) {
      this.deps.send({ v: 1, type: 'desk.log', event: 'act-skip', kind, why: verdict.why })
      return false
    }
    this.acted.set(kind, now)
    this.deps.send({ v: 1, type: 'desk.act', pose })
    this.deps.send({ v: 1, type: 'desk.log', event: 'act', kind })
    return true
  }

  /** The states that run here, for what Hammerspoon still does with them. */
  private publishState(): void {
    const has = (item: DeskItem): boolean => this.watchers.has(item)
    const { meeting, focus, game, appQuiet, appMore, wechat, studying, stuck } = this.own
    this.deps.send({
      v: 1,
      type: 'desk.state',
      ...(has('meeting') ? { meeting } : {}),
      ...(has('focus') ? { focus } : {}),
      ...(has('game') ? { game } : {}),
      ...(has('apps') ? { appQuiet, appMore } : {}),
      ...(has('study') ? { studying } : {}),
      ...(has('wechat') ? { wechat } : {}),
      ...(has('typing') ? { stuck } : {}),
    })
  }

  private ask(what: AskWhat, timeoutSeconds: number, callback: (facts: Facts | undefined) => void, after?: { quit: boolean, wrist: boolean }): void {
    if (!this.connected)
      return this.askHere(what, timeoutSeconds, callback)
    const id = ++this.askCount
    const stop = this.deps.time.after(timeoutSeconds, () => {
      if (this.asks.delete(id))
        callback(undefined)
    })
    const revision = this.calendarRevoked ? undefined : this.calendarRevision
    this.asks.set(id, (facts) => {
      stop()
      if ((what === 'greet' || what === 'bed') && facts?.events) {
        // A reply cannot undo a loss of access already seen here.
        const eventsCurrent = () => revision === this.calendarRevision
          && (what !== 'bed' || facts.freshBed === true)
        return callback({ ...facts, eventsCurrent })
      }
      callback(facts)
    })
    this.deps.send({ v: 1, type: 'desk.ask', id, what, ...(what === 'bed' ? { freshBed: true } : {}), ...after })
  }

  /**
   * What Hammerspoon answers, from the watchers that run here: the events of the calendar, and at bedtime
   * whether WeChat is in front. The numbers of the day come by `tally`. There is nothing for osu!.
   */
  private askHere(what: AskWhat, timeoutSeconds: number, callback: (facts: Facts | undefined) => void): void {
    if (what === 'osu')
      return callback(undefined)
    const calendar = this.watchers.get('calendar')
    const chat: Facts = what === 'bed' && this.watchers.get('wechat')?.chatting?.() ? { wechatChat: true } : {}
    if (!calendar?.events)
      return callback(chat.wechatChat ? chat : undefined)
    // A change can replace the read we joined before its callback runs.
    const revision = this.calendarRevision
    let answered = false
    const answer = (events?: Facts['events'], eventsCurrent?: () => boolean): void => {
      if (answered)
        return
      answered = true
      stop()
      if (what === 'bed' && eventsCurrent)
        return callback({ ...chat, events, eventsCurrent: () => revision === this.calendarRevision && eventsCurrent() })
      callback({ ...chat, events, eventsCurrent })
    }
    const stop = this.deps.time.after(timeoutSeconds, () => answer())
    calendar.events(answer, what)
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
    this.ready.delete(item)
    this.told.delete(item)
    try {
      watcher?.stop?.()
    }
    catch {
      // It is stopped anyway.
    }
    const name = error instanceof Error ? error.name : typeof error
    this.deps.send({ v: 1, type: 'desk.log', event: 'watcher-failed', watcher: item, error: name.slice(0, 64) })
    // She is not left hidden or quiet for a state that nobody watches any more.
    if (item === 'music')
      this.deps.send({ v: 1, type: 'desk.music', event: 'stop' })
    if (item === 'osu')
      this.deps.send({ v: 1, type: 'desk.osu', screen: 'none', move: false })
    const reason = QUIET_OF[item]
    if (reason !== undefined)
      this.deps.send({ v: 1, type: 'desk.quiet', reason, on: false })
    this.report()
    this.publishState()
  }

  private report(): void {
    this.deps.send({ v: 1, type: 'desk.running', items: this.running })
  }
}
