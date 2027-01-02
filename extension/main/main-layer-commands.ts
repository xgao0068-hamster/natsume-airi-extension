import type { ControlCommand, FacingRefusal, ShowBlocked, SilentReason, TriggerName } from '../shared'
import type { AccompanyAct } from '../shared/performances'
import type { DeskQuietReason } from '../shared/desk'
import type { StageWindowPort } from './stage-window'
import { ACTION_NAMES, FACE_NAMES, resolveFaceName, TRIGGER_NAMES } from '../shared'
import { ACCOMPANY_ACTS } from '../shared/performances'
import { frameIn } from '../shared/stage-frame'
import { isDeskCommand } from './desk'
import { homeBounds, resizeAroundFeet, sizeForScale } from './geometry'
import { logLine } from './ports'
import { PRIORITY } from './triggers'
import { raycastUse } from './usage'

import { MENU_QUIET } from './main-layer-types'
import { MainLayerOfficial } from './main-layer-official'

/** The commands, being quiet, and being shown or hidden. */
export abstract class MainLayerCommands extends MainLayerOfficial {
  /**
   * The voice switch of a `voice-gate`. With the settings here the sender only mirrors the switch, so only a
   * change on its side counts: what it repeats after a restart must not undo a choice made on the window.
   * Before the extension ever had the switch, the value of the sender is taken over.
   */
  private gateMuted(told: boolean): boolean {
    const before = this.senderMuted
    this.senderMuted = told
    if (!this.settings?.available || !this.speech?.mutedKnown || (before !== undefined && before !== told))
      return told
    return this.speech.muted
  }

  /**
   * Carries out a command of hers (`natsume.command`): for the menu, and for the voice commands of the
   * extension, such as `study:25` and `studyStop`. `false`: the extension cannot do it now.
   */
  runNatsumeCommand(command: string): boolean {
    return !this.disposed && this.ownMenu?.run(command, this.desk?.taken() ?? []) === true
  }

  /** Her size or whether she is shown changed by a command: the settings keep and tell it. */
  protected localChanged(type: string): void {
    if (type === 'size' || type === 'show' || type === 'hide')
      this.settings?.localChanged()
  }

  protected applyVisibility(window: StageWindowPort): void {
    if (!this.stageReady)
      return
    const visible = this.effectiveVisible()
    if (!visible) {
      this.activeMenu = undefined
      this.preview.stop('她藏起来了')
    }
    if (!visible && this.cancelDrag())
      this.sendHome()
    if (visible && !window.isVisible())
      window.showInactive()
    else if (!visible && window.isVisible())
      window.hide()
    if (this.lastSentVisible !== visible) {
      // She was hidden and comes out. The first time she is shown is no come-back.
      if (visible && this.lastSentVisible === false)
        this.director.trigger('appeared')
      else if (!visible)
        this.director.stop()
      this.lastSentVisible = visible
      this.postToStage({ v: 1, type: 'visibility.set', visible })
      // Hidden, she does not move to a song, and nothing is listened to for it.
      this.accompany.refresh()
    }
    this.enforceOfficial()
  }

  /**
   * Runs one command. It returns `false` when there is no window that can carry it out now. A command for a
   * window that still loads is kept: the page gets it, or its effect, when it is ready.
   */
  protected handleCommand(command: ControlCommand): boolean | SilentReason | FacingRefusal | ShowBlocked {
    const window = this.window
    if (this.disposed || !window || window.isDestroyed())
      return false
    // A command of Raycast tells that you used it (PRO-1639). It does nothing else.
    if (command.type === 'used') {
      const used = raycastUse(command.name)
      if (used)
        this.usage?.count(used)
      return true
    }
    // The settings need no stage. A line that is not taken is refused, so the sender writes by itself.
    if (command.type === 'settings-file')
      return this.settings?.setFile(command.path, command.read) ?? false
    if (command.type === 'setting-set')
      return this.settings?.change(command.values, command.remove) ?? false
    if (command.type === 'open-settings')
      return this.openSettings()
    if (command.type === 'listen-files')
      return this.listen?.setFiles(command.vocabulary, command.private) ?? false
    // A voice that is not taken over takes no command of it: the sender goes by `moved`.
    if ((command.type === 'voice-stop' || command.type === 'voice-hold' || command.type === 'voice-config' || command.type === 'voice-gate' || command.type === 'app-open-hold') && !this.speech)
      return false
    if (command.type === 'choices' || command.type === 'choices-close') {
      if (!this.choiceTaken || !this.choices)
        return false
      if (command.type === 'choices-close') {
        this.choices.closeSender(command.id)
        return true
      }
      if (this.choices.show({ kind: 'sender', id: command.id }, command))
        return true
      return this.wantVisible ? 'quiet' : 'hidden'
    }
    if (isDeskCommand(command)) {
      if (!this.desk)
        return false
      this.desk.command(command)
      return true
    }
    this.deps.logger.info(logLine('control-command', { type: command.type }))
    // The sender speaks a line only when its bubble is shown, so the answer says why it is not.
    if (command.type === 'say' || command.type === 'line' || (command.type === 'speak' && command.durationMs > 0)) {
      const silent: SilentReason | undefined = this.quiet ? 'quiet' : this.wantVisible ? undefined : 'hidden'
      if (silent)
        return silent
    }
    if (command.type === 'facing')
      return this.faceByHand(command.degrees)
    // It tells whether she left: there may be nowhere to go.
    if (command.type === 'roam')
      return this.roaming?.moveNow() ?? false
    if (command.type === 'walk') {
      const way = { ...(command.by === undefined ? {} : { by: command.by }), ...(command.x === undefined ? {} : { x: command.x }) }
      return this.roaming?.walk(way) ?? false
    }
    this.runCommand(window, command)
    this.localChanged(command.type)
    // The command is taken, and she comes out when the reason ends. The sender says so, and not that she is out.
    if (command.type === 'show' && !this.effectiveVisible())
      return { blocked: this.quietReasons.has('dnd') || this.deskQuiet.has('dnd') ? 'dnd' : 'meeting' }
    return this.stageReady
  }

  private resizedAt = Number.NEGATIVE_INFINITY

  /** Steps of the size that follow each other closely, as from the wheel or a slider, are one change. */
  private countResize(): void {
    const now = this.deps.clock.now()
    if (now - this.resizedAt >= 5000)
      this.usage?.count('resize')
    this.resizedAt = now
  }

  /** The `facing` command. It turns her only while she stands still, and may be seen to do what she likes. */
  private faceByHand(degrees: number): boolean | SilentReason | FacingRefusal {
    if (this.quiet)
      return 'quiet'
    if (!this.effectiveVisible())
      return 'hidden'
    if (!this.stageReady)
      return false
    const refused: FacingRefusal | undefined = this.drag.active || this.motion === 'held'
      ? 'held'
      : this.motion === 'air' || this.motion === 'sitting'
        ? this.motion
        : this.walking || this.roaming?.travelling ? 'moving' : undefined
    if (refused) {
      this.deps.logger.info(logLine('facing-refused', { reason: refused }))
      return refused
    }
    this.director.holdFacing(degrees)
    return true
  }

  protected runCommand(window: StageWindowPort, command: ControlCommand, quietReason?: string): void {
    // A `quiet on` without a reason, as Raycast sends it, is the switch of her menu. An `off` without one ends all.
    const reason = command.type === 'quiet'
      ? quietReason ?? command.reason ?? (command.on ? MENU_QUIET : undefined)
      : undefined
    // The switch is your hand on her, so she answers it. She says goodbye before she is quiet.
    const menuSwitch = command.type === 'quiet' && (reason === MENU_QUIET || reason === undefined)
      && command.on !== this.quietReasons.has(MENU_QUIET)
    if (menuSwitch && command.on)
      this.director.trigger('hushed')
    // A new line of the sender takes the card of a watcher away.
    if (command.type === 'say' || command.type === 'line' || command.type === 'react')
      this.choices?.closeDesk()
    switch (command.type) {
      case 'line':
        if (this.speech) {
          this.speech.line(command.text, command.japanese, command.id)
          return
        }
        this.postToStage({ v: 1, type: 'bubble.show', text: command.text })
        this.control?.publishVoice({ event: 'silent', id: command.id })
        return
      case 'voice-gate': {
        const muted = this.gateMuted(command.muted)
        this.answerMute(muted)
        this.speech?.command({ ...command, muted })
        if (muted || command.listening || command.meeting)
          this.reader?.cancel()
        // A recording began or ended.
        this.accompany.refresh()
        return
      }
      case 'voice-stop':
      case 'voice-hold':
      case 'voice-config':
      case 'app-open-hold':
        if (command.type === 'voice-stop' || command.type === 'voice-hold')
          this.reader?.cancel()
        this.speech?.command(command)
        return
      // These are handled before this switch, also without a window that is ready.
      case 'choices':
      case 'choices-close':
      case 'desk-reminded':
      case 'events-auth':
      case 'listen-files':
      case 'desk':
      case 'desk-config':
      case 'desk-menu':
      case 'desk-spent':
      case 'desk-event':
      case 'desk-keep':
      case 'desk-facts':
      case 'settings-file':
      case 'setting-set':
      case 'open-settings':
      case 'used':
        return
      case 'open-chat':
        void this.openChat()
        return
      case 'show': {
        // She comes back on the Dock edge, where she was hidden.
        const wasHidden = !this.effectiveVisible()
        this.wantVisible = true
        // Called during a meeting, she comes out of it too.
        this.deskQuiet.delete('meeting')
        this.desk?.shown()
        this.applyVisibility(window)
        if (wasHidden && this.effectiveVisible())
          this.supervisor?.send({ v: 1, type: 'body.home' })
        return
      }
      case 'hide':
        this.roaming?.cancel()
        this.wantVisible = false
        this.reader?.cancel()
        if (this.speech?.speaking) {
          this.speech.interrupt()
          this.postToStage({ v: 1, type: 'bubble.hide' })
        }
        this.applyVisibility(window)
        return
      case 'quiet': {
        this.changeQuiet(window, () => {
          if (command.on)
            this.quietReasons.add(reason!)
          else if (reason)
            this.quietReasons.delete(reason)
          else
            this.quietReasons.clear()
        }, menuSwitch)
        if (menuSwitch && !command.on)
          this.director.trigger('unhushed')
        return
      }
      case 'size':
        // Keep the last Dock center even if she is now sitting on a window.
        // The saved left edge must describe the frame at the new scale.
        if (this.savedDockX !== undefined) {
          const oldWidth = frameIn(sizeForScale(this.scale)).width
          const newWidth = frameIn(sizeForScale(command.scale)).width
          this.savedDockX += (oldWidth - newWidth) / 2
        }
        if (command.scale !== this.scale)
          this.countResize()
        this.scale = command.scale
        window.setBounds(resizeAroundFeet(window.getBounds(), this.scale))
        // A drag that runs reads the new size.
        this.dragFrame = undefined
        // The stage fits the body again in the new size and reports it. The body process hears of the new size then.
        this.queuePlacementSave()
        this.director.trigger('resized')
        return
      case 'home': {
        this.roaming?.cancel()
        const bounds = homeBounds(this.deps.display.getWorkArea(), this.scale)
        // A body that knows its world moves her there without a jump. Without it the window goes at once.
        if (!this.supervisor || this.lastWorldKey === undefined)
          window.setBounds(bounds)
        this.supervisor?.send({ v: 1, type: 'body.home', windowX: bounds.x, windowY: bounds.y })
        this.supervisor?.send({ v: 1, type: 'body.stop' })
        return
      }
      case 'speak':
        if (command.durationMs > 0) {
          if (this.stageReady)
            this.runReaction([{ kind: 'speech', durationMs: command.durationMs }], 'control')
        }
        else {
          this.stopControlSpeech()
        }
        return
      case 'say':
        // The text is only shown. It goes to the stage and nowhere else.
        if (!this.quiet) {
          this.director.attend()
          this.postToStage({ v: 1, type: 'bubble.show', text: command.text })
        }
        return
      case 'react':
        this.react(command.name)
        return
      case 'act':
        this.act(command.name)
    }
  }

  /** You muted her voice: a finger to her lips. The first report only says how things are. */
  protected answerMute(muted: boolean): void {
    const before = this.ownMuted
    this.ownMuted = muted
    if (before === false && muted && !this.quiet && this.effectiveVisible())
      this.director.trigger('hushed')
  }

  /** Changes the reasons to be quiet, and carries out what follows from them. */
  private changeQuiet(window: StageWindowPort, change: () => void, keepFace = false): void {
    const wasVisible = this.effectiveVisible()
    change()
    this.syncGameMouse()
    this.syncGame()
    if (this.quiet) {
      this.speech?.interrupt([...this.quietReasons, ...this.deskQuiet].every(reason => reason === 'meeting'))
      this.resetReaction()
      this.postToStage({ v: 1, type: 'bubble.hide' })
      // The menu switch keeps the face that she said goodbye with. It fades by itself.
      // The preview goes on in quiet: you asked for it, and it makes no sound.
      if (!keepFace && !this.preview.active)
        this.director.stop()
    }
    this.applyVisibility(window)
    // She goes nowhere while she is quiet: a walk ends now, not at the next look of the clock.
    if (this.quiet || !this.effectiveVisible())
      this.roaming?.cancel()
    this.accompany.refresh()
    // No motion changes when quiet turns while she sits or stands, so the stage is told again: her seat stops or
    // moves on, and what the stage adds of its own stops or comes back. In the air and held, the next frame says it.
    if (this.motion === 'sitting')
      this.postToStage({ v: 1, type: 'motion.set', state: 'sitting', board: this.board, ...this.calmFlag() })
    else if (this.motion === 'standing')
      this.postToStage({ v: 1, type: 'motion.set', state: 'standing', ...this.calmFlag() })
    // She comes back on the Dock edge, after a meeting or a do-not-disturb time.
    if (!wasVisible && this.effectiveVisible())
      this.supervisor?.send({ v: 1, type: 'body.home' })
  }

  /** A desktop watcher asks her to be quiet, or lets her be. */
  protected setDeskQuiet(reason: DeskQuietReason, on: boolean): void {
    const window = this.window
    if (this.disposed || this.deskQuiet.has(reason) === on)
      return
    const change = (): void => {
      if (on)
        this.deskQuiet.add(reason)
      else
        this.deskQuiet.delete(reason)
    }
    if (!window || window.isDestroyed()) {
      change()
      this.syncGameMouse()
    }
    else {
      this.changeQuiet(window, change)
    }
  }

  /** The face of a `react` command, as the adapter of the old body sends it. A name that is no face does nothing. */
  private react(name: string): void {
    const now = this.deps.clock.now()
    const echo = this.echoes.findIndex(item => item.name === name && now < item.until)
    if (echo >= 0) {
      this.echoes.splice(echo, 1)
      return
    }
    const face = resolveFaceName(name)
    if (face === undefined || this.quiet)
      return
    if (face === 'neutral')
      this.postToStage({ v: 1, type: 'expression.set', name: face })
    else
      this.director.play({ face }, PRIORITY.desktop)
  }

  /** A trigger, or one face or action by its own name, as the preview asks for them. */
  protected act(name: string): void {
    const trigger = TRIGGER_NAMES.find(item => item === name)
    if (trigger !== undefined) {
      this.director.trigger(trigger satisfies TriggerName)
      return
    }
    const face = FACE_NAMES.find(item => `face.${item}` === name)
    const action = ACTION_NAMES.find(item => `action.${item}` === name)
    if (face !== undefined || action !== undefined)
      this.director.play({ face, action }, PRIORITY.user)
    const accompany = ACCOMPANY_ACTS.find(item => item === name)
    if (accompany !== undefined) {
      this.accompany.demo(accompany satisfies AccompanyAct)
      this.syncGameMouse()
    }
  }
}
