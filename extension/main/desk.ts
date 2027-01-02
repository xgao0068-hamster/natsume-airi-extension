/**
 * The desktop watchers, as the main layer sees them: it starts the watch process, feeds it what only the
 * main process can read (idle time, the lock, the flags of her window), shows the lines that the process
 * picks, and passes what goes to and from Hammerspoon.
 *
 * No judgement is made here. The text of a line is never logged.
 */
import type { CardOffer } from '../shared/choices'
import type { BeatEstimate, DeskItem, DeskQuietReason, MusicEvent, Notice } from '../shared/desk'
import type { DeskMenu, DrawnMenu } from '../shared/desk-menu'
import type { ControlCommand, DeskEvent, FaceName, TriggerName } from '../shared'
import type { WatchInbound, WatchOutbound } from '../watch/messages'
import type { OsuState } from './life/accompany'
import type { MovedItem } from './moved'
import type { Clock, Logger, TimerHandle } from './ports'
import type { SpawnProcess } from './process-child'

import { deskItems, deskQuietReasons } from '../shared/desk'
import { watchOutboundChannel } from '../watch/messages'
import { logLine } from './ports'
import { ProcessSupervisor } from './process-child'

export type SpawnWatch = SpawnProcess<WatchInbound>
export type WatchEvent = Exclude<WatchOutbound, { type: 'desk.heartbeat' }>

export type DeskCommand = Extract<ControlCommand, { type: 'desk' | 'desk-config' | 'desk-menu' | 'desk-spent' | 'desk-event' | 'desk-keep' | 'desk-facts' | 'desk-reminded' | 'events-auth' }>
const DESK_COMMANDS: ReadonlySet<string> = new Set(['desk', 'desk-config', 'desk-menu', 'desk-spent', 'desk-event', 'desk-keep', 'desk-facts', 'desk-reminded', 'events-auth'])
export const isDeskCommand = (command: ControlCommand): command is DeskCommand => DESK_COMMANDS.has(command.type)

/** What the main layer knows of her window and of the reasons to be quiet. */
export interface WindowState {
  hidden: boolean
  /** A command hid her: not the switch of her menu. */
  userHidden: boolean
  meeting: boolean
  dnd: boolean
  game: boolean
  fullscreen: boolean
  /** Her window is out of sight. Only `true` is said. */
  unseen?: boolean
}

/** What she does with a line, by the name of the feedback of Hammerspoon (`S.FEEDBACKS` of `thin-shell.lua`). */
export const POSE_TRIGGERS: Readonly<Record<string, TriggerName>> = Object.freeze({
  wave: 'greet',
  watch: 'bedtime',
  stretch: 'sit',
  tray: 'meal',
  pourTea: 'tea',
  akimbo: 'commandFailed',
  plugRed: 'chargingLow',
  plugGreen: 'charging',
  netDown: 'netDown',
  netUp: 'netUp',
  bow: 'meeting',
  saved: 'saved',
  pasted: 'pasted',
  undoLeft: 'undo',
  volUpLow: 'volume',
  volUpMid: 'volume',
  volUpHigh: 'volume',
  volDownLow: 'volume',
  volDownMid: 'volume',
  volDownHigh: 'volume',
  unmute: 'unmute',
  // The start of a focus round, as the thin shell has it.
  hourglass: 'focus',
  // A finger to her lips. Hammerspoon has no such gesture of its own.
  mute: 'hushed',
  agenda: 'schedule',
  screenDim: 'screenDim',
  screenBright: 'screenBright',
  giggle: 'commandSucceeded',
  download: 'download',
  screenshot: 'screenshot',
  readPaper: 'readPaper',
  copied: 'copied',
  // The answer to a click that read a screenshot.
  success: 'success',
  failure: 'failure',
})

/** She also laughs with her face at these, as `S.FACE` of `say.lua` has it. */
const LAUGHED: ReadonlySet<string> = new Set(['shell', 'claudeDone'])

/** A click on her after a line that asks for one does its thing for this long. */
export const CLAIM_MS = 8000
/** A single click is told apart from a double one, so it arrives this much later. */
export const TAP_DELAY_MS = 500

export type PowerEvent = 'lock' | 'unlock' | 'suspend' | 'resume' | 'power'

/** The idle time and the lock go to the watch process this often. */
export const TICK_MS = 1000
/** Without a sender that asks what was taken over, she starts to speak after this long. */
export const ARM_MS = 10_000

export interface DeskOptions {
  clock: Clock
  logger: Logger
  moved: ReadonlySet<MovedItem>
  spawn: SpawnWatch
  /** Her voice is taken over. Without it the watchers stay with Hammerspoon. */
  voiceTaken: () => boolean
  readIdle: () => { seconds: number, locked: boolean }
  window: () => WindowState
  publish: (event: DeskEvent) => void
  /** What the watch process wrote to the log, for the count of use: a fixed event and words. */
  used?: (event: string, kind: string | undefined, why: string | undefined) => void
  /** A line of hers was shown, or could not be. */
  spoke?: (kind: string, shown: boolean) => void
  /** The menu that the extension builds, or `undefined` while the one of the sender is drawn. */
  composeMenu?: (sender: DeskMenu | undefined, running: readonly DeskItem[]) => DrawnMenu | undefined
  /** A pick of the menu. `true`: it was carried out here, and the sender is not told. */
  pickMenu?: (id: string, running: readonly DeskItem[]) => boolean
  /** Shows a line, and says it when it is `voiced`. `false`: she is hidden or quiet now. */
  show: (line: { text: string, japanese?: string, voiced: boolean, trigger?: TriggerName, face?: FaceName, aboutMeeting?: boolean, through?: boolean }) => boolean
  /** A watcher asks her to be quiet, or lets her be. */
  quiet: (reason: DeskQuietReason, on: boolean) => void
  /** Whether the watchers see a meeting, for her voice. */
  meeting: (on: boolean) => void
  /** The card under the bubble of a line that was just shown. */
  card?: (ticket: number, offer: CardOffer) => void
  /** A notification in place of a line. */
  notify?: (notice: Notice) => void
  /** Its process failed for good. */
  gaveUp?: () => void
  /** A gesture without a line. */
  act: (trigger: TriggerName) => void
  /** You clicked after a line that offers to ask: this goes into the chat box, and is not sent. */
  question?: (text: string) => void
  /** What the song does, and what happens in osu!. */
  music: (event: MusicEvent) => void
  osu: (state: OsuState) => void
  /** The beat that is heard, or none that is clear. */
  beat: (beat: BeatEstimate | undefined) => void
  /** Whether the sound is listened to. `undefined`: the watch process is gone. */
  beatState: (state: Omit<Extract<WatchEvent, { type: 'desk.beat-state' }>, 'v' | 'type'> | undefined) => void
  watchPower?: (callback: (event: PowerEvent) => void) => () => void
  /** The ids of the displays, at once and after each plug. */
  watchScreens?: (callback: (ids: number[]) => void) => () => void
}

/** Which watchers run for these parts. The meal and the return share one path, so they go together. */
export function wantedItems(moved: ReadonlySet<MovedItem>): DeskItem[] {
  // Reminders and events need the card with their buttons.
  const out = deskItems.filter(item => moved.has(item) && (moved.has('choice') || (item !== 'reminders' && item !== 'calendar')))
  // The second line of the morning follows the greeting.
  const paired = moved.has('unlock') && moved.has('meal') ? out : out.filter(item => item !== 'unlock' && item !== 'meal' && item !== 'morning')
  // What the keys tell goes into the lines of `notice`.
  return moved.has('notice') ? paired : paired.filter(item => item !== 'typing')
}

export class Desk {
  private supervisor: ProcessSupervisor<WatchInbound, WatchOutbound, WatchEvent> | undefined
  private readonly items: DeskItem[]
  private running: readonly DeskItem[] = []
  private beatsWanted = false
  private beatsAllowed = true
  private beatEpoch = 0
  private armed = false
  private armTimer: TimerHandle | undefined
  private tickTimer: TimerHandle | undefined
  private lastMain = ''
  /** The line that waits for a click. */
  private claim: { id: number, until: number } | undefined
  private stopPower: (() => void) | undefined
  private stopScreens: (() => void) | undefined
  private screens: number[] | undefined
  private menu: Extract<DeskCommand, { type: 'desk-menu' }> | undefined
  /** The menu that the watch process has, as text. */
  private drawn = 'null'
  /** What the watchers saw, as last told. */
  private seen = { studying: false, meeting: false, appQuiet: false }
  /** The items that the watch process heard are no longer said by the sender. */
  private readonly toldItems = new Set<DeskItem>()
  private tellTimer: TimerHandle | undefined
  /** The last of what the sender told, for a new process. */
  private flags: Extract<DeskCommand, { type: 'desk' }> | undefined
  private config: Extract<DeskCommand, { type: 'desk-config' }> | undefined
  /** The microphone is held by the listening of this extension. */
  private selfBusy = false
  private selfMic = false

  constructor(private readonly options: DeskOptions) {
    this.items = wantedItems(options.moved)
  }

  start(beatsAllowed = true): void {
    this.beatsAllowed = beatsAllowed
    if (this.items.length === 0 || !this.options.moved.has('voice'))
      return
    this.supervisor = new ProcessSupervisor('desk', watchOutboundChannel, 'desk.heartbeat', {
      spawn: this.options.spawn,
      clock: this.options.clock,
      logger: this.options.logger,
      onMessage: (message: WatchEvent) => this.handle(message),
      onSpawn: () => this.configureChild(),
      onLost: () => {
        // A new process counts its lines anew.
        this.claim = undefined
        this.running = []
        this.seen = { studying: false, meeting: false, appQuiet: false }
        this.toldItems.clear()
        this.release()
      },
      onGaveUp: this.options.gaveUp,
    })
    this.supervisor.start()
    this.stopPower = this.options.watchPower?.(event => this.send({ v: 1, type: 'desk.system', event }))
    this.stopScreens = this.options.watchScreens?.((ids) => {
      this.screens = ids
      this.sendScreens()
    })
    this.tick()
  }

  stop(): void {
    this.stopPower?.()
    this.stopPower = undefined
    this.stopScreens?.()
    this.stopScreens = undefined
    this.clear(this.tickTimer)
    this.clear(this.armTimer)
    this.clear(this.tellTimer)
    this.supervisor?.stop()
    this.running = []
    this.release()
  }

  /** Nobody watches any more: she is not left hidden or quiet for it. */
  private release(): void {
    this.options.beat(undefined)
    this.options.beatState(undefined)
    // The song and osu! end first: lifting a reason to be quiet with a song still on would move her for a moment.
    this.options.music('stop')
    this.options.osu({ screen: 'none', move: false })
    for (const reason of deskQuietReasons)
      this.options.quiet(reason, false)
    this.options.meeting(false)
  }

  /** What the watchers saw, for the menu. */
  states(): Readonly<{ studying: boolean, meeting: boolean, appQuiet: boolean }> {
    return this.seen
  }

  /** The tea of the menu of the extension. */
  tea(): void {
    this.send({ v: 1, type: 'desk.event', name: 'tea-menu' })
  }

  /** A focus round starts, or stops without `minutes`. */
  study(minutes: number | undefined): void {
    this.send({ v: 1, type: 'desk.event', ...(minutes === undefined ? { name: 'study-stop' } : { name: 'study-begin', minutes }) })
  }

  /** A command showed her. */
  shown(): void {
    this.send({ v: 1, type: 'desk.event', name: 'shown' })
  }

  /** What the watch process really does now. */
  taken(): DeskItem[] {
    if (!this.supervisor?.available || !this.options.voiceTaken())
      return []
    return [...this.running]
  }

  /** The sender has heard this list: from now on only one side speaks for each item. */
  told(items: readonly string[]): void {
    if (!this.running.some(item => items.includes(item)))
      return
    this.arm()
    this.tell(this.running.filter(item => items.includes(item)))
  }

  /** A choice of a card of a watcher was picked. */
  pick(ticket: number, id: string): void {
    this.send({ v: 1, type: 'desk.choose', ticket, id })
  }

  private tell(items: readonly DeskItem[]): void {
    const fresh = items.filter(item => !this.toldItems.has(item))
    if (fresh.length === 0)
      return
    for (const item of fresh)
      this.toldItems.add(item)
    this.send({ v: 1, type: 'desk.told', items: fresh })
  }

  command(command: DeskCommand): void {
    switch (command.type) {
      case 'desk':
        this.flags = command
        this.sendFlags()
        return
      case 'desk-config':
        this.config = command
        this.send({ v: 1, type: 'desk.config', config: command.config })
        return
      case 'desk-menu':
        this.menu = command
        this.sendMenu()
        return
      case 'desk-spent':
        this.send({ v: 1, type: 'desk.spent', kind: command.kind })
        return
      case 'desk-event':
        this.send({ v: 1, type: 'desk.event', name: command.name, ...(command.minutes === undefined ? {} : { minutes: command.minutes }) })
        return
      case 'desk-keep': {
        const { v: _v, type: _type, ...kept } = command
        this.send({ v: 1, type: 'desk.keep', ...kept })
        return
      }
      case 'desk-facts': {
        const { v: _v, type: _type, ...facts } = command
        this.send({ v: 1, type: 'desk.facts', ...facts })
        return
      }
      case 'desk-reminded':
        this.send({ v: 1, type: 'desk.reminded', entries: command.entries })
        return
      case 'events-auth':
        this.send({ v: 1, type: 'desk.auth', entity: command.entity })
    }
  }

  allowBeats(allowed: boolean): void {
    if (allowed === this.beatsAllowed)
      return
    this.beatsAllowed = allowed
    if (!allowed) {
      this.beatEpoch++
      this.options.beatState(undefined)
    }
    this.send({ v: 1, type: 'desk.beats-allowed', allowed, epoch: this.beatEpoch })
    if (allowed && this.beatsWanted)
      this.send({ v: 1, type: 'desk.beats', on: true })
  }

  checkBeats(): void {
    if (this.beatsAllowed)
      this.send({ v: 1, type: 'desk.beats-check' })
  }

  /** Asks the watch process for the beat, or no more. */
  listenBeats(on: boolean): void {
    if (on === this.beatsWanted)
      return
    this.beatsWanted = on
    if (this.beatsAllowed)
      this.send({ v: 1, type: 'desk.beats', on })
  }

  /** She speaks, or stopped: her own voice is not the song. */
  holdBeats(ms: number): void {
    if (this.beatsWanted)
      this.send({ v: 1, type: 'desk.beats-hold', ms })
  }

  /**
   * A question that did not go into the chat box, for you to paste. The watch process writes it, as the main
   * layer touches nothing that you copy. `false`: it does not run.
   */
  copy(text: string): boolean {
    if (!this.supervisor)
      return false
    this.send({ v: 1, type: 'desk.copy', text })
    return true
  }

  /** A single click on her. `true`: a line waited for it, so it is not petting. */
  click(): boolean {
    const claim = this.claim
    this.claim = undefined
    if (!claim || this.options.clock.now() > claim.until)
      return false
    this.send({ v: 1, type: 'desk.click', claim: claim.id })
    return true
  }

  /** Somebody else added to the calendar, or was refused. */
  calendarChanged(): void {
    this.send({ v: 1, type: 'desk.calendar' })
  }

  headTap(): void {
    this.send({ v: 1, type: 'desk.event', name: 'head-tap' })
  }

  /** A new subscriber hears what it must keep. */
  subscribed(): void {
    this.send({ v: 1, type: 'desk.sync' })
  }

  /** Hammerspoon went away: what it saw is over. */
  forgetSender(): void {
    this.flags = undefined
    this.sendFlags()
    if (this.menu) {
      this.menu = undefined
      this.sendMenu()
    }
  }

  /** What we record ourselves: her lines wait while you are recorded, and our own microphone is no meeting. */
  ownRecording(busy: boolean, mic: boolean): void {
    if (busy === this.selfBusy && mic === this.selfMic)
      return
    this.selfBusy = busy
    this.selfMic = mic
    this.sendFlags()
  }

  /** `changed`: only when it is not the one that the watch process has. */
  private sendMenu(changed = false): void {
    let sender: DeskMenu | undefined
    if (this.menu) {
      const { v: _v, type: _type, ...menu } = this.menu
      sender = menu
    }
    const menu = this.options.composeMenu?.(sender, this.running) ?? sender
    const text = JSON.stringify(menu ?? null)
    if (changed && text === this.drawn)
      return
    this.drawn = text
    this.send({ v: 1, type: 'desk.menu', ...(menu ? { menu } : {}) })
  }

  private sendScreens(): void {
    if (this.screens)
      this.send({ v: 1, type: 'desk.screens', ids: this.screens })
  }

  private sendFlags(): void {
    const own = this.selfMic ? { micSelf: true } : {}
    if (!this.flags) {
      this.send({ v: 1, type: 'desk.hs', connected: false, meeting: false, focus: false, game: false, wechat: false, wechatNight: true, studying: false, appQuiet: false, appMore: false, busy: this.selfBusy, chatOpen: false, ...own })
      return
    }
    const { v: _v, type: _type, ...flags } = this.flags
    this.send({ v: 1, type: 'desk.hs', connected: true, ...flags, ...own })
  }

  private configureChild(): void {
    this.lastMain = ''
    this.send({
      v: 1, type: 'desk.start', items: this.items,
      ...(!this.beatsAllowed ? { beatsAllowed: false } : {}),
      ...(this.beatEpoch ? { epoch: this.beatEpoch } : {}),
    })
    if (this.beatsAllowed && this.beatsWanted)
      this.send({ v: 1, type: 'desk.beats', on: true })
    if (this.config)
      this.send({ v: 1, type: 'desk.config', config: this.config.config })
    if (this.flags || this.selfBusy || this.selfMic)
      this.sendFlags()
    this.drawn = 'null'
    this.sendMenu(true)
    this.sendScreens()
  }

  private send(message: WatchInbound): void {
    this.supervisor?.send(message)
  }

  private tick(): void {
    this.tickTimer = this.options.clock.setTimeout(() => this.tick(), TICK_MS)
    const main = { ...this.options.window(), held: !this.armed }
    const key = JSON.stringify(main)
    if (key !== this.lastMain) {
      this.lastMain = key
      this.send({ v: 1, type: 'desk.main', ...main })
    }
    const { seconds, locked } = this.options.readIdle()
    this.send({ v: 1, type: 'desk.tick', idle: Math.max(0, seconds), locked })
    // What the menu shows changes with her states and the settings.
    this.sendMenu(true)
  }

  private arm(): void {
    this.armed = true
    this.clear(this.armTimer)
    this.armTimer = undefined
  }

  private handle(message: WatchEvent): void {
    switch (message.type) {
      case 'desk.running':
        this.running = message.items
        for (const item of [...this.toldItems]) {
          if (!message.items.includes(item))
            this.toldItems.delete(item)
        }
        // Without a sender that asks, the watchers hear after a while that nobody else speaks.
        if (this.tellTimer === undefined && message.items.some(item => !this.toldItems.has(item))) {
          this.tellTimer = this.options.clock.setTimeout(() => {
            this.tellTimer = undefined
            this.tell(this.running)
          }, ARM_MS)
        }
        if (!this.armed && this.armTimer === undefined && message.items.length > 0)
          this.armTimer = this.options.clock.setTimeout(() => this.arm(), ARM_MS)
        return
      case 'desk.say': {
        // `watch` sends her to bed. With a round that is due it is a look at the time, as the thin shell has it.
        const trigger = message.pose === undefined ? undefined : message.kind === 'studyDone' && message.pose === 'watch' ? 'focusDone' : POSE_TRIGGERS[message.pose]
        const shown = this.options.show({
          text: message.text,
          ...(message.japanese === undefined ? {} : { japanese: message.japanese }),
          voiced: message.voiced,
          ...(trigger === undefined ? {} : { trigger }),
          ...(message.pose === 'giggle' && LAUGHED.has(message.kind) ? { face: 'smile' as const } : {}),
          ...(message.kind === 'meeting' ? { aboutMeeting: true } : {}),
          ...(message.through ? { through: true } : {}),
        })
        this.options.spoke?.(message.kind, shown)
        // Her answer to your hand is not one of the lines of the hour, which Hammerspoon counts.
        if (!shown || message.kind === 'touch') {
          if (!shown && message.fallback)
            this.options.notify?.(message.fallback)
          return
        }
        if (message.claim !== undefined)
          this.claim = { id: message.claim, until: this.options.clock.now() + (message.claimSeconds === undefined ? CLAIM_MS : message.claimSeconds * 1000) + TAP_DELAY_MS }
        if (message.card)
          this.options.card?.(message.card.ticket, { items: message.card.items, ttlMs: message.card.ttlMs })
        // An answer to your click is no line of her own: it does not count for the hour.
        if (message.kind === 'ocr')
          return
        // These go into the record of the chat, so Hammerspoon needs the words.
        // The line that was held for later has no pose, so the pose does not tell which of the two lines of study it is.
        const words = message.kind === 'meal' || message.kind === 'outBack' || message.chatRecord === true
        this.options.publish({ event: 'said', kind: message.kind, ...(words ? { text: message.text } : {}) })
        return
      }
      case 'desk.mark':
        this.options.publish({ event: 'mark', key: message.key, value: message.value })
        return
      case 'desk.ask': {
        const { v: _v, type: _type, ...ask } = message
        this.options.publish({ event: 'ask', ...ask })
        return
      }
      case 'desk.keep':
        if (message.cursor)
          this.options.publish({ event: 'cursor', ...message.cursor })
        if (message.study)
          this.options.publish({ event: 'study', ...message.study })
        if (message.use)
          this.options.publish({ event: 'use', ...message.use })
        return
      case 'desk.request':
        this.options.publish({ event: 'request', what: message.what })
        return
      case 'desk.question':
        this.options.question?.(message.text)
        return
      case 'desk.nag':
        this.options.publish({ event: 'nag', sit: message.sit, meal: message.meal })
        return
      case 'desk.notify': {
        const { v: _v, type: _type, ...notice } = message
        this.options.notify?.(notice)
        return
      }
      case 'desk.reminded':
        for (const entry of message.entries)
          this.options.publish({ event: 'reminded', ...entry })
        return
      case 'desk.pick':
        if (this.options.pickMenu?.(message.id, this.running))
          this.sendMenu(true)
        else
          this.options.publish({ event: 'pick', id: message.id })
        return
      case 'desk.quiet':
        this.options.quiet(message.reason, message.on)
        return
      case 'desk.act': {
        const trigger = POSE_TRIGGERS[message.pose]
        if (trigger !== undefined)
          this.options.act(trigger)
        return
      }
      case 'desk.music':
        this.options.music(message.event)
        return
      case 'desk.beat':
        if (this.beatsAllowed && (message.epoch ?? 0) === this.beatEpoch)
          this.options.beat(message.beat)
        return
      case 'desk.beat-state': {
        const { v: _v, type: _type, epoch, ...state } = message
        if (!this.beatsAllowed || (epoch ?? 0) !== this.beatEpoch)
          return
        this.options.beatState(state)
        return
      }
      case 'desk.osu': {
        const { v: _v, type: _type, ...state } = message
        this.options.osu(state)
        return
      }
      case 'desk.state': {
        const { v: _v, type: _type, ...state } = message
        this.seen = { studying: state.studying === true, meeting: state.meeting === true, appQuiet: state.appQuiet === true }
        this.options.meeting(state.meeting === true)
        this.options.publish({ event: 'state', ...state })
        return
      }
      case 'desk.log':
        this.options.used?.(message.event, message.kind, message.why)
        this.options.logger.info(logLine(`desk-${message.event}`, {
          ...(message.kind === undefined ? {} : { kind: message.kind }),
          ...(message.why === undefined ? {} : { why: message.why }),
          ...(message.watcher === undefined ? {} : { watcher: message.watcher }),
          ...(message.error === undefined ? {} : { error: message.error }),
        }), `desk-${message.event}`)
    }
  }

  private clear(timer: TimerHandle | undefined): void {
    if (timer !== undefined)
      this.options.clock.clearTimeout(timer)
  }
}
