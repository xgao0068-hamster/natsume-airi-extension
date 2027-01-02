import type { BodyOutbound, ControlCommand, StageStats, TriggerName } from '../shared'
import type { PetPart } from './life/petting'
import type { Notice, DeskItem } from '../shared/desk'
import type { MovedItem } from './moved'
import type { Point, Rect, TimerHandle } from './ports'
import type { SettingsActions } from './settings'
import type { StageWindowPort } from './stage-window'
import { stageOutboundChannel, STATS_MEASURE_MS } from '../shared'
import { Japanese } from '../voice/ja'
import { AskQueue } from './ask-queue'
import { createChannelClient } from './channel-client'
import { Choices } from './choice'
import { openControlSocket } from './control-socket'
import { Desk, POSE_TRIGGERS } from './desk'
import { Director } from './director'
import { createGuard, guardClock } from './guard'
import type { Accompany } from './life/accompany'
import type { Roaming } from './life/roaming'
import { Listen } from './listen'
import { MouseGate } from './mouse-gate'
import { ALL_PARTS } from './moved'
import { AiriCheck } from './airi-check'
import { OfficialWindowHider } from './official-windows'
import { errorName, logLine } from './ports'
import { OwnMenu } from './own-menu'
import type { RaycastGreeting } from './raycast-greet'
import { motionChoice } from '../settings/apply'
import { beatStatus } from '../settings/beat-status'
import { Settings } from './settings'
import { Speech } from './speech'
import { PART_STOPPED_NOTICES } from './stop-notices'
import { BodySupervisor } from './supervisor'
import { PRIORITY } from './triggers'

import type { MainLayerDeps, StartResult } from './main-layer-types'
import { MENU_QUIET, IDLE_TICK_HZ } from './main-layer-types'
import { MainLayerCommands } from './main-layer-commands'

export type { MainLayerDeps, StartResult } from './main-layer-types'

/** What she does at a step of a turn of speech and at its end (`S.TURNS`, `S.ACTS` of `thin-shell.lua`). */
const TURN_ACTS: Readonly<Record<string, TriggerName>> = Object.freeze({ listen_start: 'listen', listen_end: 'think', task_started: 'think', confirm_needed: 'waiting' })
const REACT_ACTS: Readonly<Record<string, TriggerName>> = Object.freeze({ success: 'success', failure: 'failure', unclear: 'unclear' })
const HEAD_LINES = ['……别闹。', '……干什么。', '……在呢。', '嗯？', '……别摸头。'] as const
/** How much longer than the count of the stage a `stage-stats` question waits for the answer. */
const STATS_GRACE_MS = 5000
/** The window is made again after a crash of its renderer at most this many times in a row. */
const MAX_RENDERER_RESTARTS = 3
/** The faults after which the stage goes on. */
const MINOR_STAGE_FAULTS: readonly string[] = [
  'page-error',
  'page-rejection',
  'pose-preload-failed',
  'preload-failed',
  'warm-up-failed',
  'anchors-failed',
  'pose-failed',
  'turn-failed',
  // She is drawn without the light, or without what goes by her textures.
  'sheen-failed',
  'textures-unread',
]
/** The fault names that may be written to the log. A fault with another name is logged by its size only. */
const STAGE_FAULT_NAMES: readonly string[] = [...MINOR_STAGE_FAULTS, 'texture-decode-failed', 'gesture-failed', 'drawn-face-failed', 'hair-paint-failed', 'hair-paint-unread', 'hair-paint-unfit', 'refine-failed', 'air-failed', 'cubism-core-missing', 'stage-start-failed', 'webgl-context-lost']

/**
 * The thin main layer of the extension: it opens the window, passes messages, watches the
 * body process, listens on the control socket, and keeps the client of the official channel.
 *
 * It does no physics, no window scan, and no synchronous file access. Every callback that
 * comes from outside runs in a guard that logs the ones over 5 ms.
 *
 * `start` never throws. A step that fails is logged and the others go on. A page that crashes, reports that it
 * has no body, or is not ready in time gets a new window. Too many of these in a row, a window that cannot be
 * made, or three failures of the body process disable the whole extension, and the official character window
 * is shown again. `onGaveUp` hears of it. A voice, listen, or watch process that fails for good is told with a
 * notification, and the rest goes on.
 */
export class MainLayer extends MainLayerCommands {
  protected override readonly guard
  protected override readonly hider: OfficialWindowHider
  /** What does not match the official app that runs. */
  protected override readonly airiCheck: AiriCheck
  /** The questions of Raycast, asked one at a time over the channel. */
  private readonly asks: AskQueue
  private stageReadyTimer: TimerHandle | undefined
  private stopOfficialWatch: (() => void) | undefined
  private stopQuitWatch: (() => void) | undefined
  private controlOpening: Promise<void> | undefined
  private disposing: Promise<void> | undefined
  /** The type of the last message of the stage, for the log of a slow one. */
  private stageMessageType = 'rejected'
  /** A new page was made while she was off the ground. The body and the window meet on the Dock again when it is ready. */
  private returnHome = false
  private menuRequest = 0
  private headLine = 0
  private stopSystemWatch: (() => void) | undefined
  private stageFailures = 0
  protected override readonly director: Director
  /** What she does with a song and with osu!. */
  protected override readonly accompany: Accompany
  protected override readonly roaming: Roaming | undefined
  /** What she does when you call Raycast. */
  protected override readonly greeting: RaycastGreeting | undefined
  /** The `listen.*` settings as last read: the listen process starts after the settings. */
  private listenValues: Record<string, boolean | number | string> | undefined
  /** The items of the menu of her head, when the extension builds it. */
  protected override readonly ownMenu: OwnMenu | undefined
  private menuMoved = false
  /** The part `listen` runs, so the extension hears you. */
  private earsMoved = false

  constructor(deps: MainLayerDeps) {
    super(deps)
    this.guard = createGuard({ clock: deps.clock, logger: deps.logger })
    this.asks = new AskQueue({
      clock: guardClock(deps.clock, this.guard, 'ask-timer'),
      logger: deps.logger,
      channel: () => this.channel,
      readState: async () => deps.readOfficialChatState?.() ?? 'unknown',
    })
    this.ownMenu = deps.menu && this.createOwnMenu(deps.menu)
    this.hider = new OfficialWindowHider(deps.listOfficialWindows, deps.logger)
    this.airiCheck = new AiriCheck(deps.logger, () => this.settings?.redraw())
    this.director = new Director({
      clock: deps.clock,
      random: deps.performance?.random ?? Math.random,
      hour: deps.performance?.hour ?? (() => new Date().getHours()),
      guard: (name, callback) => this.guard(name, callback),
      calm: () => this.disposed || this.quiet || !this.effectiveVisible(),
      meeting: () => this.speech?.inMeeting === true,
      fullscreen: () => this.fullscreen,
      calmInGame: () => this.disposed || this.quietBesidesGame || !this.effectiveVisible(),
      company: () => this.accompany.company,
      listening: () => this.accompany.listening,
      cursor: () => this.cursorFromHead(),
      pointer: () => this.pointerFromHead(),
      idle: deps.readIdle,
      travelling: () => this.roaming?.travelling ?? false,
      wall: deps.performance?.wall,
      stage: {
        face: (name, options) => this.postToStage({ v: 1, type: 'expression.set', name, ...options }),
        action: (name, idle) => this.postToStage({ v: 1, type: 'action.play', name, ...(idle ? { idle } : {}) }),
        end: name => this.postToStage({ v: 1, type: 'action.end', name }),
        gaze: (x, y, durationMs, eyesOnly) => this.postToStage({ v: 1, type: 'gaze.set', x, y, durationMs, ...(eyesOnly ? { eyesOnly } : {}) }),
        facing: degrees => this.postToStage({ v: 1, type: 'facing.set', degrees }),
        mark: name => this.postToStage({ v: 1, type: 'symbol.show', name }),
        stop: () => this.postToStage({ v: 1, type: 'perform.stop' }),
      },
    })
    this.roaming = deps.spots && this.createRoaming(deps.spots)
    this.greeting = deps.summon && this.createGreeting(deps.summon)
    this.accompany = this.createAccompany()
  }

  async start(): Promise<StartResult> {
    const { logger } = this.deps
    try {
      await this.loadPlacement()
      const assets = await this.deps.checkAssets()
      if (!assets.stage) {
        logger.warn(logLine('stage-assets-missing'))
        return { started: false, reason: 'stage-missing' }
      }
      if (!assets.body)
        logger.info(logLine('body-script-missing'))
      if (this.disposed)
        return { started: false, reason: 'window-failed' }
      if (!this.openWindow()) {
        this.giveUp()
        return { started: false, reason: 'window-failed' }
      }
      this.started = true
      this.stopQuitWatch = this.deps.onQuit?.(() => {
        void this.dispose()
      })
      this.stopOfficialWatch = this.deps.watchOfficialWindows?.(this.guard('official-shown', () => this.enforceOfficial()))
      this.startCheck()
      this.startSessionGuard()
      await this.startSpeech()
      await this.startSettings()
      await this.startListen()
      await this.greeting?.load()
      if (assets.body)
        this.startBody()
      this.startChannel()
      this.watchSystem()
      this.controlOpening = this.startControl()
      await this.controlOpening
      return { started: true }
    }
    catch (error) {
      logger.warn(logLine('start-failed', { error: errorName(error) }))
      this.giveUp()
      await this.dispose()
      return { started: false, reason: 'window-failed' }
    }
  }

  private get parts(): ReadonlySet<MovedItem> {
    return this.deps.parts ?? ALL_PARTS
  }

  /** Her voice, and after it the card of choices and the desktop watchers. A failure leaves them all off. */
  protected async startSpeech(): Promise<void> {
    const voice = this.deps.voice
    if (!voice)
      return
    try {
      const moved = this.parts
      if (!moved.has('voice') || this.disposed)
        return
      if (!await voice.checkAssets()) {
        this.deps.logger.warn(logLine('voice-assets-missing'))
        return
      }
      this.speech = new Speech({
        clock: guardClock(this.deps.clock, this.guard, 'voice-timer'),
        logger: this.deps.logger,
        moved,
        spawn: events => voice.spawn({
          onMessage: this.guard('voice-message', events.onMessage),
          onExit: this.guard('voice-exit', events.onExit),
        }),
        settings: voice.settings,
        bubble: (text, ttlMs) => this.postToStage({ v: 1, type: 'bubble.show', text, ...(ttlMs === undefined ? {} : { ttlMs }) }),
        mouth: (durationMs) => {
          this.listen?.speaking(durationMs)
          if (this.stageReady && !this.quiet && this.effectiveVisible())
            this.runReaction([{ kind: 'speech', durationMs }], 'control')
        },
        stopMouth: () => {
          this.listen?.speaking(0)
          this.stopControlSpeech()
        },
        publish: event => this.control?.publishVoice(event),
        gaveUp: () => this.partStopped('voice'),
      })
      this.startReader(this.speech)
      this.menuMoved = moved.has('menu-own')
      this.earsMoved = moved.has('listen')
      await this.speech.start()
      if (this.disposed) {
        this.speech.stop()
      }
      else {
        if (moved.has('choice'))
          this.startChoices()
        await this.startDesk(moved)
      }
    }
    catch (error) {
      this.deps.logger.warn(logLine('voice-start-failed', { error: errorName(error) }))
    }
  }

  /** The card of choices is shown here, for the sender and for the watchers. */
  private startChoices(): void {
    this.cardMoved = true
    this.choices = new Choices({
      clock: guardClock(this.deps.clock, this.guard, 'choice-timer'),
      blocked: () => this.disposed || !this.stageReady || this.quiet || this.fullscreen || !this.effectiveVisible()
        || this.drag.active || this.motion === 'held' || this.motion === 'air' || this.deps.readIdle?.().locked === true,
      stage: message => this.postToStage(message),
      pickDesk: (ticket, id) => this.desk?.pick(ticket, id),
      answer: (id, pick) => void this.control?.publishDesk({ event: 'choice', id, ...(pick === undefined ? { gone: true } : { pick }) }),
    })
  }

  /** The sender shows the notification when it listens, else the application does. */
  private notify(notice: Notice): void {
    if (!this.control?.publishDesk({ event: 'notify', ...notice }))
      this.deps.notify?.(notice)
  }

  /** The application shows it itself, also when a sender is subscribed. */
  private partStopped(part: keyof typeof PART_STOPPED_NOTICES): void {
    if (!this.disposed)
      this.deps.notify?.(PART_STOPPED_NOTICES[part])
  }

  /** The layer stops itself. A `dispose` that runs already came from outside, and nothing is told of it. */
  private giveUp(tell = true): void {
    if (this.disposed)
      return
    void this.dispose().then(() => this.deps.onGaveUp?.(tell))
  }

  private setChineseReplies(on: boolean): void {
    this.chineseReplies = on
    this.channel?.setChineseReplies(on)
  }

  /** The settings and their window. They do not need her voice. */
  protected async startSettings(): Promise<void> {
    const deps = this.deps.settings
    if (!deps)
      return
    try {
      if (!this.parts.has('settings') || !await deps.checkAssets() || this.disposed)
        return
      // A switch that you turned off must not be passed by before the file is read.
      this.readAnswers = false
      this.chineseReplies = false
      this.settings = new Settings(deps, this.settingsActions(), this.deps.logger)
      // Only a confirmed absence permits defaults. A failed handoff or read
      // leaves the desk gated until settings supply a valid snapshot.
      if (await this.settings.start() === 'absent' && !this.disposed) {
        this.allowBeats(true)
        this.setChineseReplies(true)
      }
    }
    catch (error) {
      this.deps.logger.warn(logLine('settings-start-failed', { error: errorName(error) }))
    }
  }

  /** Listening. It needs her voice and the settings. A failure leaves it off. */
  protected async startListen(): Promise<void> {
    const deps = this.deps.listen
    if (!deps || !this.speech)
      return
    try {
      if (!this.parts.has('listen') || !this.parts.has('settings') || !await deps.checkAssets() || this.disposed)
        return
      this.listen = new Listen({
        clock: guardClock(this.deps.clock, this.guard, 'listen-timer'),
        logger: this.deps.logger,
        spawn: events => deps.spawn({
          onMessage: this.guard('listen-message', events.onMessage),
          onExit: this.guard('listen-exit', events.onExit),
        }),
        files: deps.files,
        discoverFiles: async () => this.settings?.listenFiles(),
        others: () => this.speech?.taken().includes('voice') === true && this.settings?.available === true,
        subscribed: () => this.control?.subscribed() ?? false,
        locked: () => this.deps.readIdle?.().locked === true,
        meeting: () => this.speech?.inMeeting === true,
        reduceMotion: () => deps.reduceMotion?.() === true,
        ...(deps.watchPower ? { watchPower: deps.watchPower } : {}),
        publish: event => this.control?.publishListen(event) ?? false,
        recording: (busy, mic) => {
          this.speech?.ownListening(busy)
          if (busy)
            this.reader?.cancel()
          this.desk?.ownRecording(busy, mic)
          this.accompany.refresh()
        },
        quiet: (holdMs) => {
          this.reader?.cancel()
          this.speech?.command(holdMs === undefined ? { v: 1, type: 'voice-stop' } : { v: 1, type: 'voice-hold', durationMs: holdMs })
        },
        alone: {
          turn: name => this.turnAlone(name),
          react: (kind, text, feedback) => this.reactAlone(kind, text, feedback),
          command: command => this.commandAlone(command),
        },
        pageChanged: () => this.settings?.redraw(),
        calendarChanged: () => this.desk?.calendarChanged(),
        gaveUp: () => this.partStopped('listen'),
      })
      await this.listen.start()
      if (this.disposed)
        this.listen.stop()
      else if (this.listenValues)
        await this.listen.settings(this.listenValues)
    }
    catch (error) {
      this.deps.logger.warn(logLine('listen-start-failed', { error: errorName(error) }))
    }
  }

  /** A step of a turn of speech, when there is no sender. */
  private turnAlone(name: string): void {
    const trigger = TURN_ACTS[name]
    if (trigger && !this.disposed && this.window && !this.quiet && this.effectiveVisible())
      this.director.trigger(trigger)
  }

  private reactAlone(kind: string, text: string | undefined, feedback: string | undefined): void {
    if (this.disposed || !this.window || this.quiet || !this.wantVisible || !this.speech)
      return
    const trigger = (feedback === undefined ? undefined : POSE_TRIGGERS[feedback]) ?? REACT_ACTS[kind]
    if (trigger)
      this.director.trigger(trigger)
    if (text)
      this.speech.own(text, new Japanese().say(text), true)
  }

  /** A command of hers by voice, when there is no sender. What cannot be done here, she says so. */
  private commandAlone(command: string): void {
    const window = this.window
    if (this.disposed || !window || window.isDestroyed())
      return
    if (command === 'hide' || command === 'show') {
      this.runCommand(window, { v: 1, type: command })
      this.localChanged(command)
    }
    else if (command === 'mute' || command === 'unmute') {
      this.answerMute(command === 'mute')
      this.speech?.setMuted(command === 'mute')
      if (command === 'mute')
        this.reader?.cancel()
      this.settings?.localChanged()
    }
    else if (command === 'settings') {
      this.openSettings()
    }
    else if (!this.runNatsumeCommand(command)) {
      this.reactAlone('failure', '这个我做不了。', undefined)
    }
  }

  private allowBeats(allowed: boolean): void {
    if (!allowed)
      this.beats = { listening: false, permission: 'unknown', failed: false }
    this.desk?.allowBeats(allowed)
    this.accompany.allowBeats(allowed)
  }

  private settingsActions(): SettingsActions {
    const run = (command: ControlCommand): void => {
      const window = this.window
      if (!this.disposed && window && !window.isDestroyed())
        this.runCommand(window, command)
    }
    return {
      desk: config => this.desk?.command({ v: 1, type: 'desk-config', config }),
      values: (all) => {
        const { activity, followBeat } = motionChoice(all)
        this.director.setActivity(activity)
        this.roaming?.setActivity(activity)
        this.allowBeats(followBeat)
        this.ownMenu?.settingsRead(all)
      },
      menuFile: text => this.ownMenu?.fileRead(text),
      voice: choice => this.speech?.choose(choice),
      readAnswers: (on) => {
        this.readAnswers = on
        if (!on)
          this.reader?.cancel()
      },
      chineseReplies: on => this.setChineseReplies(on),
      size: scale => run({ v: 1, type: 'size', scale }),
      hidden: hidden => run({ v: 1, type: hidden ? 'hide' : 'show' }),
      muted: (muted) => {
        this.answerMute(muted)
        this.speech?.setMuted(muted)
        if (muted)
          this.reader?.cancel()
      },
      // A default is not told: the sender would take it for a choice, and drop its own.
      local: () => ({ scale: this.scale, muted: this.speech?.mutedKnown ? this.speech.muted : this.ownMuted, hidden: !this.wantVisible }),
      publish: event => this.control?.publishSettings(event) ?? false,
      listening: () => this.control?.subscribed() ?? false,
      listen: (values) => {
        this.listenValues = values
        void this.listen?.settings(values)
      },
      airiProblems: () => this.airiCheck.problems(),
      beatStatus: () => beatStatus(this.accompany.beatMode, this.desk?.taken().some(item => item === 'music' || item === 'osu') ? this.beats : undefined),
      checkBeats: () => this.desk?.checkBeats(),
      listenRows: () => this.listen?.rows(),
      listenPage: message => this.listen?.onPage(message),
    }
  }

  /** Whether the menu of her head is built here now, with these watchers. */
  protected menuOwned(running: readonly DeskItem[]): boolean {
    return this.menuMoved && this.settings?.available === true && this.ownMenu?.ready === true && running.includes('menu')
  }

  protected createOwnMenu(deps: NonNullable<MainLayerDeps['menu']>): OwnMenu {
    const actions = (): SettingsActions => this.settingsActions()
    const told = (change: () => void): void => {
      change()
      this.settings?.localChanged()
    }
    return new OwnMenu({
      home: deps.home,
      world: () => {
        const seen = this.desk?.states()
        return {
          hidden: !this.wantVisible,
          quiet: this.quietReasons.has(MENU_QUIET),
          muted: actions().local().muted ?? false,
          studying: seen?.studying === true,
          meeting: seen?.meeting === true || this.quietReasons.has('meeting'),
          appQuiet: seen?.appQuiet === true,
        }
      },
      listens: () => this.earsMoved,
      scale: () => this.scale,
      size: scale => told(() => actions().size(scale)),
      mute: on => told(() => actions().muted(on)),
      hide: on => told(() => actions().hidden(on)),
      chat: () => this.openChat(),
      settings: () => void this.settings?.open(),
      choose: (key, value) => this.settings?.choose(key, value),
      tea: () => this.desk?.tea(),
      study: minutes => this.desk?.study(minutes),
      open: deps.open,
    })
  }

  /** The desktop watchers. A failure leaves them off. */
  private async startDesk(moved: ReadonlySet<MovedItem>): Promise<void> {
    const deps = this.deps.desk
    if (!deps)
      return
    try {
      if (!await deps.checkAssets() || this.disposed)
        return
      this.desk = new Desk({
        clock: guardClock(this.deps.clock, this.guard, 'desk-timer'),
        logger: this.deps.logger,
        moved,
        spawn: events => deps.spawn({
          onMessage: this.guard('desk-message', events.onMessage),
          onExit: this.guard('desk-exit', events.onExit),
        }),
        voiceTaken: () => this.speech?.taken().includes('voice') === true,
        readIdle: () => this.deps.readIdle?.() ?? { seconds: 0, locked: false },
        window: () => ({
          hidden: !this.wantVisible || this.quietReasons.has(MENU_QUIET),
          userHidden: !this.wantVisible,
          meeting: this.quietReasons.has('meeting'),
          dnd: this.quietReasons.has('dnd'),
          game: this.quietReasons.has('game'),
          fullscreen: this.fullscreen,
        }),
        quiet: (reason, on) => this.setDeskQuiet(reason, on),
        meeting: (on) => {
          this.speech?.ownMeeting(on)
          if (on)
            this.reader?.cancel()
        },
        music: (event) => {
          if (!this.disposed)
            this.accompany.song(event)
        },
        osu: (state) => {
          if (!this.disposed) {
            this.accompany.game(state)
            this.syncGameMouse()
            if (this.inGame)
              this.reader?.cancel()
          }
        },
        beat: (beat) => {
          if (this.disposed)
            return
          const changed = !!this.beats.period !== !!beat
          this.beats = { ...this.beats, period: beat?.period }
          if (changed)
            this.settings?.updateBeatStatus()
          this.accompany.beat(beat)
        },
        beatState: (state) => {
          const previous = this.beats
          this.beats = state ?? { ...previous, listening: false, failed: false, period: undefined }
          const { listening, permission, failed } = this.beats
          if (listening !== previous.listening || permission !== previous.permission || failed !== previous.failed)
            this.deps.logger.info(logLine('desk-beat-state', { listening, permission, failed }))
          this.settings?.updateBeatStatus()
        },
        act: (trigger) => {
          if (!this.disposed && this.window && !this.quiet && this.effectiveVisible())
            this.director.trigger(trigger)
        },
        publish: event => this.control?.publishDesk(event),
        composeMenu: (sender, running) => this.menuOwned(running) ? this.ownMenu!.compose(sender, running) : undefined,
        pickMenu: (id, running) => this.menuOwned(running) && this.ownMenu!.run(id, running),
        show: (line) => {
          const window = this.window
          if (this.disposed || !window || window.isDestroyed() || this.quiet || !this.wantVisible || !this.speech)
            return false
          if (line.trigger)
            this.director.trigger(line.trigger)
          if (line.face)
            this.director.play({ face: line.face }, PRIORITY.desktop)
          // The card of an older line goes with it.
          this.choices?.close(true)
          this.speech.own(line.text, line.japanese, line.voiced, line.aboutMeeting)
          return true
        },
        card: (ticket, offer) => {
          // A walk would carry the buttons away from the pointer.
          if (this.choices?.show({ kind: 'desk', ticket }, offer))
            this.roaming?.halt()
        },
        notify: notice => this.notify(notice),
        gaveUp: () => this.partStopped('desk'),
        question: text => void this.askInChat(text),
        watchPower: deps.watchPower && (callback => deps.watchPower!(this.guard('desk-power', callback))),
        watchScreens: deps.watchScreens && (callback => deps.watchScreens!(this.guard('desk-screens', callback))),
      })
      // No preflight or game nod before the first effective settings snapshot.
      const pending = moved.has('settings')
      this.accompany.allowBeats(!pending)
      this.desk.start(!pending)
    }
    catch (error) {
      this.deps.logger.warn(logLine('desk-start-failed', { error: errorName(error) }))
    }
  }

  /** Raycast opened an application: the line and the small joy that the launcher of Hammerspoon had. */
  protected handleAppOpened(name: string): void {
    // You picked an application: a greeting that is still to come is not said over its line.
    this.greeting?.hush()
    const window = this.window
    if (this.disposed || !window || window.isDestroyed() || this.quiet || !this.wantVisible || !this.speech?.taken().includes('app-open'))
      return
    this.choices?.close(true)
    if (this.speech.opened(name))
      this.act('success')
  }

  /** The same as the `show` command. It is for a layer that `show` started: a kept setting may hide her. */
  show(): void {
    this.handleCommand({ v: 1, type: 'show' })
  }

  /**
   * Stops everything and shows the official character window again. It is safe to call twice: each call
   * ends when the whole stop has ended, so a layer that starts after it finds the control socket free.
   */
  dispose(): Promise<void> {
    this.disposing ??= this.stop()
    return this.disposing
  }

  private async stop(): Promise<void> {
    this.disposed = true
    // Before the control socket closes, so that each sender is told whether its question went out.
    this.asks.dispose()
    this.statsAsk?.()
    // The official window comes back first, so the desktop never has no character.
    this.hider.restore()
    this.clearTimer(this.stageReadyTimer)
    this.clearTimer(this.officialTimer)
    this.clearTimer(this.blindTimer)
    this.officialTimer = undefined
    this.blindTimer = undefined
    this.clearSpeechTimer()
    this.clearFaceTimers()
    this.accompany.dispose()
    this.director.dispose()
    this.roaming?.dispose()
    this.greeting?.dispose()
    this.stopOfficialWatch?.()
    this.stopOfficialWatch = undefined
    this.stopSessionGuard?.()
    this.checkRunner?.stop()
    this.stopSessionGuard = undefined
    this.stopQuitWatch?.()
    this.stopQuitWatch = undefined
    this.stopSystemWatch?.()
    this.stopSystemWatch = undefined
    this.flushPlacement()
    this.clearTimer(this.resumeMouseTimer)
    this.gate?.stop()
    this.stopDrag()
    this.listen?.stop()
    this.desk?.stop()
    this.choices?.stop()
    this.settings?.stop()
    this.reader?.cancel()
    this.speech?.stop()
    this.supervisor?.stop()
    this.channel?.stop()
    const window = this.window
    this.window = undefined
    try {
      if (window && !window.isDestroyed())
        window.close()
    }
    catch {
      // The window is gone already.
    }
    // A socket that is still being opened is closed by `startControl`. Wait for that too.
    await this.controlOpening?.catch(() => {})
    const control = this.control
    this.control = undefined
    await control?.close().catch(() => {})
  }
  // ---------------------------------------------------------------------------
  // The window
  // ---------------------------------------------------------------------------


  private openWindow(bounds?: Rect): boolean {
    const { logger, clock, display } = this.deps
    try {
      const window = this.deps.createStageWindow(bounds ?? this.startBounds())
      this.window = window
      if (this.supervisor)
        this.useInputPanel(window)
      this.stageReady = false
      window.onStageMessage(this.guard(
        'stage-message',
        (raw: unknown) => this.handleStageMessage(window, raw),
        () => ({ type: this.stageMessageType }),
      ))
      window.onRendererGone(this.guard('renderer-gone', () => this.handleStageFailure(window, 'renderer-gone')))
      window.onClosed(this.guard('window-closed', () => this.handleWindowClosed(window)))

      this.gate?.stop()
      this.gate = new MouseGate({
        clock,
        guard: this.guard,
        getCursor: () => display.getCursor(),
        getBounds: () => window.getBounds(),
        setIgnoreMouse: ignore => window.setIgnoreMouse(ignore),
        onPointer: local => this.handlePointer(local),
      })
      this.gate.setGame(this.mouseBlockedByGame)
      if (this.stageReadyTimer !== undefined)
        clock.clearTimeout(this.stageReadyTimer)
      this.stageReadyTimer = clock.setTimeout(this.guard('stage-timeout', () => {
        if (this.stageReady || this.disposed || window !== this.window)
          return
        logger.warn(logLine('stage-not-ready', { timeoutMs: this.deps.stageReadyTimeoutMs ?? 5000 }))
        this.handleStageFailure(window, 'not-ready')
      }), this.deps.stageReadyTimeoutMs ?? 5000)
      return true
    }
    catch (error) {
      logger.warn(logLine('window-failed', { error: errorName(error) }))
      return false
    }
  }

  /**
   * The page of the window does not work: its renderer is gone, it says it has no body, or it is not ready in
   * time. The window is made again, at most `MAX_RENDERER_RESTARTS` times in a row. Then the extension stops.
   */
  private handleStageFailure(window: StageWindowPort, cause: 'renderer-gone' | 'not-ready' | 'stage-fault'): void {
    if (this.disposed || window !== this.window)
      return
    this.activeMenu = undefined
    this.stageFailures += 1
    // Held, sitting, or in the air: the new page knows nothing of it, so she goes down to the Dock.
    const aloft = this.drag.active || this.motion !== 'standing'
    let bounds: Rect | undefined
    try {
      bounds = window.getBounds()
    }
    catch {
      // The new window starts at its kept place.
    }
    this.stopDrag()
    this.roaming?.cancel()
    this.director.reset()
    this.figure = undefined
    this.stride = undefined
    this.walking = false
    this.chin = undefined
    this.lastWorldKey = undefined
    this.gate?.setDragging(false)
    this.gate?.stop()
    this.clearTimer(this.stageReadyTimer)
    this.stageReadyTimer = undefined
    this.window = undefined
    this.stageReady = false
    try {
      window.close()
    }
    catch {
      // Gone already.
    }
    const action = this.stageFailures > MAX_RENDERER_RESTARTS ? 'disable' : 'recreate'
    const event = cause === 'renderer-gone' ? 'renderer-gone' : 'stage-failed'
    this.deps.logger.warn(logLine(event, { ...(cause === 'renderer-gone' ? {} : { cause }), restarts: this.stageFailures, action }))
    if (action === 'disable') {
      this.giveUp()
      return
    }
    this.lastSentVisible = undefined
    // Off the ground, the new window opens on the Dock below the old one. Else it stays where it was.
    if (!this.openWindow(aloft && bounds ? this.dockBelow(bounds) : bounds)) {
      this.giveUp()
      return
    }
    if (aloft) {
      this.motion = 'standing'
      this.board = false
      this.returnHome = true
      this.sendHome()
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
    }
    this.armBlindTimer()
  }

  private handleWindowClosed(window: StageWindowPort): void {
    if (this.disposed || window !== this.window)
      return
    // Somebody closed the window. The extension has no body now, so the official one comes back.
    this.deps.logger.warn(logLine('stage-window-closed'))
    // It may have been you, so nothing is told. `show` still brings her back.
    this.giveUp(false)
  }
  // ---------------------------------------------------------------------------
  // Messages from the stage
  // ---------------------------------------------------------------------------


  private handleStageMessage(window: StageWindowPort, raw: unknown): void {
    this.stageMessageType = 'rejected'
    if (this.disposed || window !== this.window)
      return
    const parsed = stageOutboundChannel.parse(raw)
    if (!parsed.ok) {
      this.deps.logger.warn(logLine('stage-message-rejected', { reason: parsed.reason, detail: parsed.detail }))
      return
    }
    const message = parsed.value
    // Only the type goes to the log, and the phase of a drag.
    this.stageMessageType = message.type === 'drag' ? `drag.${message.phase}` : message.type
    // A click, including the delayed single tap, can be in flight when a game takes focus.
    if (this.mouseBlockedByGame && (message.type === 'drag' || message.type === 'menu.open' || message.type === 'body.tap'
      || message.type === 'chat.open' || message.type === 'choice.pick'))
      return
    switch (message.type) {
      case 'stage.ready':
        // A page that loaded again has lost what it was counting.
        this.statsAsk?.()
        this.handleStageReady(window)
        return
      case 'stats.report':
        this.statsAsk?.(message.stats)
        return
      case 'hit.region':
        this.gate?.setRects(message.rects)
        return
      case 'drag':
        this.handleDrag(window, message.phase, { x: message.x, y: message.y }, message.t, message.sway)
        return
      case 'stage.figure':
        this.figure = message.rect
        this.chin = message.chin
        this.stride = message.stride
        this.poses = { sit: message.sit, grip: message.grip }
        this.sendWorld()
        return
      case 'menu.open':
        this.roaming?.halt()
        this.openMenu(window, message)
        return
      case 'body.tap':
        this.roaming?.halt()
        // A line that waits for a click takes it: then it is not petting.
        if (this.canInteract() && !this.quiet && !this.desk?.click())
          this.reactToTap(message.part)
        return
      case 'chat.open':
        void this.openChat()
        return
      case 'choice.pick':
        this.roaming?.halt()
        this.choices?.picked(message.ticket, message.id)
        return
      case 'stage.fault':
        this.handleStageFault(window, message.message)
    }
  }

  private openMenu(window: StageWindowPort, point: Point): void {
    const windowId = window.nativeId?.()
    if (!windowId || this.activeMenu !== undefined || !this.canInteract())
      return
    const request = ++this.menuRequest
    if (this.supervisor?.send({
      v: 1, type: 'body.menu-open', windowId, request,
      x: point.x, y: point.y, scale: this.scale, quiet: this.quietReasons.has(MENU_QUIET),
      ...(this.roaming ? { stay: this.roaming.staying } : {}),
      ...(this.greeting ? { greet: this.greeting.enabled } : {}),
      ...(this.settings?.available ? { settings: true } : {}),
    }))
      this.activeMenu = request
  }

  private handleMenuResult(message: Extract<BodyOutbound, { type: 'body.menu-result' }>): void {
    if (message.request !== this.activeMenu)
      return
    this.activeMenu = undefined
    const window = this.window
    const action = message.action
    if (!window || window.isDestroyed() || window.nativeId?.() !== message.windowId || !action || !this.canInteract())
      return
    this.deps.logger.info(logLine('menu-action', { type: action.type }))
    if (action.type === 'chat')
      void this.openChat()
    else if (action.type === 'stay')
      this.roaming?.toggleStay()
    else if (action.type === 'forget')
      this.roaming?.forget()
    else if (action.type === 'greet')
      this.toggleGreeting()
    else if (action.type === 'settings')
      this.openSettings()
    else if (action.type === 'quiet')
      this.runCommand(window, { v: 1, type: 'quiet', on: !this.quietReasons.has(MENU_QUIET) }, MENU_QUIET)
    else {
      this.runCommand(window, { v: 1, ...action })
      this.localChanged(action.type)
    }
  }

  private toggleGreeting(): void {
    if (!this.greeting)
      return
    this.greeting.toggle()
    if (this.greeting.enabled)
      this.startAppWatch()
    else if (!this.speech?.wantsAppWatch)
      this.supervisor?.send({ v: 1, type: 'body.app-watch', on: false })
  }

  private reactToTap(part: PetPart): void {
    this.director.pet(part)
    if (part !== 'head' && part !== 'face')
      return
    this.desk?.headTap()
    // The watch process picks the line then, and nobody else does.
    if (this.desk?.taken().includes('touch'))
      return
    // A subscriber picks the line, shows it, and speaks it.
    if (this.publish('touch'))
      return
    this.choices?.close(true)
    this.postToStage({ v: 1, type: 'bubble.show', text: HEAD_LINES[this.headLine]! })
    this.headLine = (this.headLine + 1) % HEAD_LINES.length
  }

  /** A place of the pointer over the window: a rub over her head is told apart from a move. */
  private handlePointer(local: Point): void {
    const figure = this.figure
    if (!figure || this.chin === undefined || this.drag.active || !this.stageReady)
      return
    const onHead = local.x >= figure.x && local.x <= figure.x + figure.width && local.y >= figure.y && local.y <= this.chin
    this.director.pointer(local, onHead)
  }

  /** The text comes from the renderer. Only a name from the list is logged, or else the size of the text. */
  private handleStageFault(window: StageWindowPort, text: string): void {
    const name = text.split(':', 1)[0] ?? ''
    this.deps.logger.warn(logLine('stage-fault', STAGE_FAULT_NAMES.includes(name) ? { name } : { chars: text.length }))
    // A page that is not ready yet, and reports more than a small fault, will not have a body.
    if (!this.stageReady && !MINOR_STAGE_FAULTS.includes(name))
      this.handleStageFailure(window, 'stage-fault')
  }

  private handleStageReady(window: StageWindowPort): void {
    if (this.stageReady)
      return
    this.stageReady = true
    this.stageFailures = 0
    this.clearTimer(this.stageReadyTimer)
    this.stageReadyTimer = undefined
    this.clearTimer(this.blindTimer)
    this.blindTimer = undefined
    // The own window is up. `applyVisibility` shows it, and only then hides the official one.
    this.applyVisibility(window)
    for (const message of this.queued.splice(0))
      this.postToStage(message)
    this.accompany.reset()
    // The page sent its figure before it said it is ready, so the body has its world. The first `body.home`
    // may have come before that world.
    if (this.returnHome) {
      this.returnHome = false
      this.setMotion('standing')
      this.sendHome()
    }
    this.gate?.start()
    this.watchOfficial()
    if (this.deps.performance?.idle !== false)
      this.director.start()
  }
  // ---------------------------------------------------------------------------
  // Messages to the stage
  // ---------------------------------------------------------------------------


  /** Ends the `stage-stats` question that waits for the stage, with the account or without one. */
  private statsAsk: ((stats?: StageStats) => void) | undefined

  /**
   * Has the stage count for `STATS_MEASURE_MS`. `undefined` when she has no page that is ready, when one is
   * counted already, or when no answer comes. The question is never kept for a page that comes later.
   */
  private readStageStats(): Promise<StageStats | undefined> {
    if (this.disposed || !this.stageReady || !this.window || this.window.isDestroyed() || this.statsAsk)
      return Promise.resolve(undefined)
    return new Promise((resolve) => {
      const done = (stats?: StageStats): void => {
        if (this.statsAsk !== done)
          return
        this.statsAsk = undefined
        this.clearTimer(timer)
        resolve(stats)
      }
      const timer = this.deps.clock.setTimeout(this.guard('stats-timeout', () => done()), STATS_MEASURE_MS + STATS_GRACE_MS)
      this.statsAsk = done
      this.postToStage({ v: 1, type: 'stats.measure', ms: STATS_MEASURE_MS })
    })
  }
  // ---------------------------------------------------------------------------
  // The control socket
  // ---------------------------------------------------------------------------


  private async startControl(): Promise<void> {
    const open = this.deps.openControl ?? openControlSocket
    const result = await open({
      path: this.deps.socketPath,
      logger: this.deps.logger,
      guard: this.guard,
      onCommand: command => this.handleCommand(command),
      onAsk: (question, tell) => this.asks.submit(question, tell),
      readAiriState: async () => this.deps.readOfficialChatState?.() ?? 'unknown',
      readFalls: () => [...this.falls],
      readStageProcess: () => this.window && !this.window.isDestroyed() ? this.window.processId?.() : undefined,
      readStageStats: () => this.readStageStats(),
      readSnapshot: async () => this.stageReady && this.window && !this.window.isDestroyed() ? this.window.capture?.() : undefined,
      readProcesses: () => this.deps.backgroundProcesses?.() ?? [],
      readMoved: () => {
        const desk = this.desk?.taken() ?? []
        return [
          ...this.speech?.taken() ?? [],
          ...(this.choiceTaken ? ['choice'] : []),
          ...desk,
          ...this.settings?.taken() ?? [],
          ...this.listen?.taken() ?? [],
          ...(this.menuOwned(desk) ? ['menu-own'] : []),
        ]
      },
      onMoved: (items) => {
        this.desk?.told(items)
        this.listen?.told(items)
      },
      readPlaces: () => this.roaming?.status() ?? { places: [], stay: false },
      readBeats: () => ({
        listening: this.beats.listening,
        permission: this.beats.permission,
        failed: this.beats.failed,
        ...(this.beats.listening && this.beats.period ? { period: this.beats.period } : {}),
      }),
      onSubscriberGone: () => {
        this.speech?.forgetSender()
        this.desk?.forgetSender()
        this.senderMuted = undefined
        this.settings?.senderGone()
        // Nobody records you any more.
        this.accompany.refresh()
      },
      onSubscribed: () => {
        this.desk?.subscribed()
        this.settings?.tellLocal()
        this.listen?.subscribed()
      },
    })
    if (result.ok) {
      if (this.disposed)
        await result.socket.close()
      else
        this.control = result.socket
    }
  }
  // ---------------------------------------------------------------------------
  // The body process
  // ---------------------------------------------------------------------------


  private startBody(): void {
    const spawn = this.deps.spawnBody
    if (!spawn)
      return
    // Every entry of the supervisor runs in the guard: the messages and the exit of the child
    // (through the wrapped events), and its timers (through the wrapped clock). So the callbacks
    // `onFrame`, `onRestarted`, and `onDisabled` below are inside the guard already.
    this.supervisor = new BodySupervisor({
      spawn: events => spawn({
        onMessage: this.guard('body-message', events.onMessage),
        onExit: this.guard('body-exit', events.onExit),
      }),
      clock: guardClock(this.deps.clock, this.guard, 'body-timer'),
      logger: this.deps.logger,
      onFrame: frame => this.handleFrame(frame),
      onHint: hint => this.handleHint(hint),
      onPointer: ({ windowId, type: _type, v, ...pointer }) => {
        if (this.mouseBlockedByGame || !this.stageReady || !this.effectiveVisible() || this.window?.nativeId?.() !== windowId)
          return
        // A press on her ends a walk at once, before it is known what kind of click it is.
        if (pointer.phase === 'down')
          this.roaming?.halt()
        this.postToStage({ v, type: 'pointer.native', ...pointer })
      },
      onMenuResult: message => this.handleMenuResult(message),
      onTrip: message => this.roaming?.report(message),
      onInTheWay: () => this.roaming?.inTheWay(),
      onAppWatch: (running, observing) => {
        this.speech?.setAppWatch(running)
        // Which of the two ways of seeing the panel is in use on this machine.
        if (running && observing !== undefined)
          this.deps.logger.info(logLine('raycast-watch', { observing }))
      },
      onPanel: panel => this.greeting?.appeared(panel),
      onAppOpened: name => this.handleAppOpened(name),
      onRestarted: () => {
        this.speech?.setAppWatch(false)
        this.startAppWatch()
        this.activeMenu = undefined
        this.handleBodyRestarted()
      },
      onDisabled: () => {
        this.deps.logger.warn(logLine('extension-disabled', { reason: 'body-failed' }))
        this.giveUp()
      },
    })
    this.supervisor.start()
    if (this.window)
      this.useInputPanel(this.window)
    this.sendWorld()
    this.startAppWatch()
    void this.roaming?.start()
  }
  // ---------------------------------------------------------------------------
  // What is kept between two runs, and what makes her go back to the Dock
  // ---------------------------------------------------------------------------


  /** After a wake, an unlock, or a change of screens, she goes back to the Dock edge. */
  private watchSystem(): void {
    this.stopSystemWatch = this.deps.onSystemEvent?.(this.guard('system-event', (kind: string) => {
      // The place of a card on the old screens is of no use.
      if (kind === 'screens')
        this.choices?.close()
      const window = this.window
      if (this.disposed || !window || window.isDestroyed())
        return
      this.deps.logger.info(logLine('system-event', { kind }))
      this.roaming?.cancel()
      this.lastWorldKey = undefined
      this.sendWorld()
      this.supervisor?.send({ v: 1, type: 'body.home' })
      // She is home first, and starts awake there.
      if (kind === 'unlock')
        this.director.unlocked()
    }))
  }
  // ---------------------------------------------------------------------------
  // The official channel
  // ---------------------------------------------------------------------------


  private startChannel(): void {
    const channel = this.deps.channel
    if (!channel)
      return
    this.channel = createChannelClient({
      readConfigText: channel.readConfigText,
      createSocket: channel.createSocket,
      clock: guardClock(this.deps.clock, this.guard, 'channel-timer'),
      logger: this.deps.logger,
      guard: this.guard,
      port: channel.port,
      extensionVersion: channel.extensionVersion,
      chineseReplies: this.chineseReplies,
      onAssistantMessage: message => this.handleAssistantMessage(message),
      turn: this.asks,
      onToolCall: () => this.handleToolCall(),
      // A lost connection shows no error. The mouth stops, and the reaction starts clean after the reconnect.
      onDisconnected: (cause) => {
        this.airiCheck.channelFailed(cause)
        this.resetReaction(true)
      },
      onReady: () => this.airiCheck.channelReady(),
    })
    this.channel.start()
  }
}
