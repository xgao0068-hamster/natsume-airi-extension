/**
 * Runs the watchers. It keeps what they share: the gate, the way out for a line, the lock state of the
 * screen, the flags of the main layer, and the kept days. A watcher that throws is
 * stopped alone, with one log line that has its name and the name of the error.
 */
import type { AgendaEntity, DeskItem, DeskQuietReason, DeskState, OsuCursor } from '../shared/desk'
import type { Helper, HelperKind } from './helpers'
import type { Japanese } from '../voice/ja'
import type { AgendaLink, AgendaSnapshot } from './agenda'
import type { OrcaReply } from '../shared/orca'
import type { AskWhat, CacheName, Fact, Facts, WatchContext, Watcher } from './context'
import type { FileReader } from './folders'
import type { Flags } from './gate'
import type { WatchInbound, WatchOutbound } from './messages'
import type { BatteryWatcher } from './observers/battery'
import type { MealWatcher } from './observers/meal'
import type { TallyWatcher } from './observers/tally'
import type { UnlockWatcher } from './observers/unlock'
import type { SayOptions, Scheduler, Spoken } from './say'
import type { DeskConfig } from './settings'
import type { Stored } from './state'
import type { OsuRead } from './osu-log'
import type { NowPlaying } from './system'

import { deskItems } from '../shared/desk'
import { READ_TIMEOUT_MS } from './agenda'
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
  changedTrack?: () => void
  /** Listens for a beat that holds (`beats.ts`), or no more. */
  audition?: (listener: ((steady: boolean) => void) | undefined) => void
  nowPlaying: (listener: ((now: NowPlaying | undefined) => void) | undefined) => void
  files: FileReader
  open: (args: string[]) => void
  ocr: (path: string) => Promise<number | undefined>
  cache: WatchContext['cache']
  readOsu: (cursor: OsuCursor | undefined) => OsuRead
  osuRunning: () => Promise<boolean>
  helper: (kind: HelperKind, line: (line: string) => void, gaveUp: () => void) => Helper
  probeOutput: () => Promise<string | undefined>
  random?: () => number
  /** The helper of reminders and calendar, which stays open and says what is new. */
  connectHelper: (heard: (snapshot: AgendaSnapshot | undefined) => void) => AgendaLink
  openLink: (link: string) => void
  /** Puts a text on the clipboard. `false`: it could not. */
  copy: (text: string) => Promise<boolean>
  /** Runs `orca`, which only reads. Without it, no bot can be read. */
  orca?: (args: string[]) => Promise<OrcaReply>
}

type Main = Omit<Extract<WatchInbound, { type: 'desk.main' }>, 'v' | 'type'>

const NO_MAIN: Main = { hidden: false, meeting: false, dnd: false, game: false, fullscreen: false }
/** The reason to be quiet that each of these watchers puts on her. */
const QUIET_OF: Partial<Record<DeskItem, DeskQuietReason>> = { meeting: 'meeting', focus: 'dnd', game: 'game' }
type Own = Required<DeskState>
/** These are taken only while the helper has access to this data. */
const NEEDS_ACCESS: ReadonlyMap<DeskItem, AgendaEntity> = new Map([['reminders', 'reminders'], ['calendar', 'events']])
const NO_OWN: Own = { meeting: false, focus: false, game: false, appQuiet: false, appMore: false, studying: false, wechat: false, stuck: false }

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
  /** You are recorded now, and our own listening holds the microphone. */
  private recording = { busy: false, mic: false }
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
  private helper: AgendaLink | undefined
  private snapshot: AgendaSnapshot | undefined
  /** The permission of each kind of data, as the last helper said it. */
  private access: Partial<AgendaSnapshot['access']> = {}
  private readonly acted = new Map<string, number>()
  /** What a click does after the newest line that asks for one. */
  private claim: { id: number, run: () => void } | undefined
  private claimCount = 0
  private readonly ledger: Ledger
  private readonly ready = new Set<DeskItem>()
  private readonly saidAt = new Map<string, number>()
  /** The cards that are up or may still come up, by their tickets. */
  private readonly cards = new Map<number, (id: string) => void>()
  private cardCount = 0

  constructor(private readonly deps: HostDeps) {
    this.config = fullConfig(deps.stored.config)
    deps.stored.ledger ??= { since: deps.time.now(), entries: [] }
    this.ledger = new Ledger(deps.stored.ledger, () => deps.save())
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
    // The second line of the morning needs the greeting and the reminders.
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
    if (items.some(item => NEEDS_ACCESS.has(item)))
      this.helper = this.deps.connectHelper(snapshot => this.listed(snapshot))
    this.schedule()
    this.report()
    this.publishState()
  }

  stop(): void {
    this.cancelTick?.()
    this.cancelWake?.()
    this.helper?.close()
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
        this.speaker.expire()
        this.each(watcher => watcher.pulse?.())
        return
      case 'desk.auth':
        this.each(watcher => watcher.auth?.(message.entity))
        return
      case 'desk.calendar':
        // A voice command added to the calendar, or asked for access in a helper of its own.
        void this.helper?.run(['refresh'], READ_TIMEOUT_MS)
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
        this.changed(() => this.main = main)
        this.each(watcher => watcher.main?.())
        return
      }
      case 'desk.recording': {
        const { busy, mic } = message
        const held = this.recording.mic
        this.changed(() => this.recording = { busy, mic })
        if (mic !== held)
          this.each(watcher => watcher.mic?.(mic))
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
        return
      case 'desk.click': {
        const claim = this.claim
        if (claim?.id !== message.claim)
          return
        this.claim = undefined
        claim.run()
        return
      }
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
  }

  /** What she just told you to do. A tap on her head then gets another line. */
  nagged(): { sit: boolean, meal: boolean } {
    const told = (item: DeskItem): boolean => this.guard(item, () => this.watchers.get(item)?.nagged?.() === true) ?? false
    return { sit: told('sitting'), meal: told('meal') }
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
    const { main, own } = this
    // A state counts only while its watcher runs.
    const running = (item: DeskItem, key: Exclude<keyof Own, 'stuck'>): boolean => this.watchers.has(item) && own[key]
    return {
      meeting: running('meeting', 'meeting') || main.meeting,
      focus: running('focus', 'focus') || main.dnd,
      game: running('game', 'game') || main.game,
      wechat: running('wechat', 'wechat'),
      wechatNight: this.config.wechatNight,
      studying: running('study', 'studying'),
      appQuiet: running('apps', 'appQuiet'),
      appMore: running('apps', 'appMore'),
      hidden: main.hidden,
      locked: this.locked,
      away: !this.locked && idle >= 300,
      fullscreen: main.fullscreen,
      fullscreenBubble: this.config.fullscreenBubble,
      presenting: PRESENTERS.has(this.front),
      unseen: main.unseen === true,
      busy: this.recording.busy,
      typing: this.config.waitTyping && idle < 2,
    }
  }

  /** The typing looks stuck, as the watcher that may count the keys sees it. */
  private stuck(): boolean {
    const typing = this.watchers.get('typing')
    return typing !== undefined && typing.ready?.() !== false && this.own.stuck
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
    this.each(watcher => watcher.flagged?.())
    if (after.game && !before.game)
      this.speaker.wake()
    if (before.game && !after.game) {
      this.each(watcher => watcher.gameEnded?.())
      this.speaker.flush()
      this.each(watcher => watcher.freed?.())
    }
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
        this.each(watcher => watcher.flagged?.())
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
    })
  }

  private context(item: DeskItem): WatchContext {
    const alive = (): boolean => this.watchers.has(item)
    const guarded = <T>(run: () => T): T | undefined => alive() ? this.guard(item, run) : undefined
    const { time } = this.deps
    return {
      agenda: {
        run: (args, timeoutMs, done) => {
          void (this.helper?.run(args, timeoutMs) ?? Promise.resolve({ ok: false as const, error: 'launch' }))
            .catch(() => ({ ok: false as const, error: 'launch' }))
            .then(result => void guarded(() => done(result)))
        },
        snapshot: () => this.snapshot,
        ledger: this.ledger,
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
        },
      },
      flags: () => this.flags(),
      locked: () => this.locked,
      say: (kind, pose, text, options: SayOptions = {}) => {
        const { done, kept, retext, title, card, fallback, click } = options
        this.speaker.say(kind, pose, text, {
          ...options,
          ...(click ? { click: () => void guarded(click) } : {}),
          ...(done ? { done: (outcome, why) => void guarded(() => done(outcome, why)) } : {}),
          ...(kept ? { kept: why => void guarded(() => kept(why)) } : {}),
          ...(retext ? { retext: () => guarded(retext) } : {}),
          ...(typeof title === 'function' ? { title: () => guarded(title) } : {}),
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
      ask: (what, callback) => this.ask(what, facts => void guarded(() => callback(facts))),
      cache: this.deps.cache,
      kept: {
        get: () => this.deps.stored.keep ?? {},
        set: (patch) => {
          this.deps.stored.keep = { ...this.deps.stored.keep, ...patch }
          this.deps.save()
        },
      },
      question: text => this.deps.send({ v: 1, type: 'desk.question', text }),
      emit: name => this.each(watcher => watcher.event?.(name)),
      tally: () => {
        const watcher = this.watchers.get('tally') as TallyWatcher | undefined
        return watcher ? this.guard('tally', () => watcher.bedWords()) : undefined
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
      audition: listener => this.deps.audition?.(listener),
      nowPlaying: listener => this.deps.nowPlaying(listener && (now => void guarded(() => listener(now)))),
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
      nagged: () => this.nagged(),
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

  /** The states that run here, for the main layer. */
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

  /**
   * What a line may take from the watchers that run here: the events of the calendar, and at bedtime whether
   * WeChat is in front.
   */
  private ask(what: AskWhat, callback: (facts: Facts | undefined) => void): void {
    const calendar = this.watchers.get('calendar')
    const chat: Facts = what === 'bed' && this.watchers.get('wechat')?.chatting?.() ? { wechatChat: true } : {}
    if (!calendar?.events)
      return callback(chat.wechatChat ? chat : undefined)
    callback({ ...chat, ...calendar.events(what) })
  }

  private listed(snapshot: AgendaSnapshot | undefined): void {
    this.snapshot = snapshot
    if (snapshot) {
      const before = this.running.join()
      for (const [item, entity] of NEEDS_ACCESS) {
        const access = snapshot.access[entity]
        if (access !== this.access[entity] && this.watchers.has(item))
          this.deps.send({ v: 1, type: 'desk.log', event: 'events-access', kind: entity, why: access })
        this.access[entity] = access
        if (access === 'full')
          this.ready.add(item)
        else
          this.ready.delete(item)
      }
      if (this.running.join() !== before)
        this.report()
    }
    else {
      this.deps.send({ v: 1, type: 'desk.log', event: 'events-read', why: 'lost' })
    }
    this.each(watcher => watcher.listed?.())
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
