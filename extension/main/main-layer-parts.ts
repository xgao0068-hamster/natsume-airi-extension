import type { ControlCommand, TriggerName } from '../shared'
import type { Notice, DeskItem } from '../shared/desk'
import type { DailyScene } from './life/scenes'
import type { MovedItem } from './moved'
import type { PreviewItem } from './preview-catalog'
import type { SettingsActions } from './settings'
import { Japanese } from '../voice/ja'
import { ActionPreview } from './action-preview'
import { Choices } from './choice'
import { Desk, POSE_TRIGGERS } from './desk'
import { guardClock } from './guard'
import { Listen } from './listen'
import { ALL_PARTS } from './moved'
import { errorName, logLine } from './ports'
import { isLineKind, listenUse, watchUse } from './usage'
import { OwnMenu } from './own-menu'
import { motionChoice } from '../settings/apply'
import { beatStatus } from '../settings/beat-status'
import { Settings } from './settings'
import { Speech } from './speech'
import { PART_STOPPED_NOTICES } from './stop-notices'
import { PRIORITY } from './triggers'

import type { MainLayerDeps } from './main-layer-types'
import { MENU_QUIET } from './main-layer-types'
import { MainLayerCommands } from './main-layer-commands'

/** What she does at a step of a turn of speech and at its end (`S.TURNS`, `S.ACTS` of `thin-shell.lua`). */
const TURN_ACTS: Readonly<Record<string, TriggerName>> = Object.freeze({ listen_start: 'listen', listen_end: 'think', task_started: 'think', confirm_needed: 'waiting' })
const REACT_ACTS: Readonly<Record<string, TriggerName>> = Object.freeze({ success: 'success', failure: 'failure', unclear: 'unclear' })

/** Starting and wiring her voice, listening, the settings, the desktop watchers, and the menu of her head. */
export abstract class MainLayerParts extends MainLayerCommands {
  /** The `listen.*` settings as last read: the listen process starts after the settings. */
  private listenValues: Record<string, boolean | number | string> | undefined
  private menuMoved = false
  /** The part `listen` runs, so the extension hears you. */
  private earsMoved = false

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
        bubble: (text, ttlMs, through) => this.postToStage({ v: 1, type: 'bubble.show', text, ...(ttlMs === undefined ? {} : { ttlMs }), ...(through ? { through } : {}) }),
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
        // Listening waits for her voice, and starts the moment it is there.
        available: () => this.listen?.update(),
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

  /** The preview of the settings: the way from it to her. */
  protected createPreview(): ActionPreview {
    const still = (): void => {
      this.postToStage({ v: 1, type: 'groove.set', move: 'none', level: 0, relax: 0 })
      this.postToStage({ v: 1, type: 'groove.beat' })
    }
    return new ActionPreview({
      clock: this.deps.clock,
      guard: (name, callback) => this.guard(name, callback),
      refuse: item => this.previewRefusal(item),
      begin: () => {
        this.roaming?.cancel()
        this.director.beginPreview()
        // What she does with a song gives way, and then its move is taken off the stage.
        this.accompany.refresh()
        still()
      },
      play: (item, speed) => {
        if (item.kind === 'face')
          this.director.previewPlay({ face: item.face, holdMs: Math.round(item.ms / speed) })
        else if (item.kind === 'action')
          this.director.previewPlay({ action: item.action, as: { rate: speed, preview: true } })
        else if (item.kind === 'scene')
          this.director.previewScene(item.scene, speed)
        else
          this.postToStage({ v: 1, type: 'groove.set', move: item.move, level: 1, relax: 0 })
      },
      beat: beat => this.postToStage({ v: 1, type: 'groove.beat', beat: { ...beat, size: 1, accent: 0.15 } }),
      cut: (item) => {
        this.director.cutPreview()
        if (item.kind === 'groove')
          still()
      },
      release: () => {
        this.director.endPreview()
        this.accompany.refresh()
      },
      changed: () => this.settings?.redraw(),
    })
  }

  /** Why she cannot play this now, in the words of the window. Quiet and a full screen are no reason. */
  private previewRefusal(item: PreviewItem): string | undefined {
    if (this.disposed || !this.stageReady || !this.window || this.window.isDestroyed())
      return '她还没准备好'
    if (!this.wantVisible)
      return '她藏起来了'
    if (!this.effectiveVisible())
      return '她藏起来了（勿扰或开会中）'
    if (this.drag.active || this.motion === 'held')
      return '她正被拎着'
    if (this.motion === 'air')
      return '她还在空中'
    const sitting = this.motion === 'sitting'
    if (item.kind === 'scene' && sitting && !(item.scene as Partial<DailyScene>).sitting)
      return '她坐着呢，这一段要站着才演得了'
    if (item.kind === 'groove' && item.move === 'seat' && !sitting)
      return '这个动法要她坐着'
    if (item.kind === 'groove' && (item.move === 'tap' || item.move === 'step') && sitting)
      return '这个动法要她站着'
    return undefined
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
        locked: () => this.deps.readIdle?.().locked === true,
        meeting: () => this.speech?.inMeeting === true,
        reduceMotion: () => deps.reduceMotion?.() === true,
        ...(deps.watchPower ? { watchPower: deps.watchPower } : {}),
        publish: event => this.control?.publishListen(event) ?? false,
        used: (event, fields) => {
          const used = listenUse(event, fields)
          if (used)
            this.usage?.count(used)
        },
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
      listen: (values) => {
        this.listenValues = values
        void this.listen?.settings(values)
      },
      preview: {
        play: (id, choice) => {
          this.usage?.count('preview')
          this.preview.play(id, choice)
        },
        stop: () => this.preview.stop(),
        loop: on => this.preview.setLoop(on),
        status: () => this.preview.status(),
      },
      opened: () => this.usage?.count('settings'),
      ...(this.usage
        ? {
            usage: {
              view: () => this.usage!.view(),
              setOn: on => this.usage!.setOn(on),
              clear: () => this.usage!.clear(),
            },
          }
        : {}),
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
          ...(this.unseen ? { unseen: true } : {}),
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
        used: (event, kind, why) => {
          const used = watchUse(event, kind, why)
          if (used)
            this.usage?.count(used)
        },
        spoke: (kind, shown) => {
          if (isLineKind(kind))
            this.usage?.count(`line.${kind}.${shown ? 'said' : 'skipped'}`)
        },
        composeMenu: (sender, running) => this.menuOwned(running) ? this.ownMenu!.compose(sender, running) : undefined,
        pickMenu: (id, running) => this.menuOwned(running) && this.ownMenu!.run(id, running),
        show: (line) => {
          const window = this.window
          if (this.disposed || !window || window.isDestroyed() || this.quiet || !this.wantVisible || !this.speech)
            return false
          // A line of hers, such as a reminder, goes before the preview.
          this.preview.stop('她有话要说')
          if (line.trigger)
            this.director.trigger(line.trigger)
          if (line.face)
            this.director.play({ face: line.face }, PRIORITY.desktop)
          // The card of an older line goes with it.
          this.choices?.close(true)
          this.speech.own(line.text, line.japanese, line.voiced, line.aboutMeeting, line.through)
          return true
        },
        card: (ticket, offer) => {
          // A walk would carry the buttons away from the pointer.
          if (this.choices?.show({ kind: 'desk', ticket }, offer)) {
            this.roaming?.halt()
            this.preview.stop('她有话要问')
          }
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
    if (this.speech.opened(name)) {
      this.usage?.count('line.appOpen.said')
      this.act('success')
    }
  }
}
