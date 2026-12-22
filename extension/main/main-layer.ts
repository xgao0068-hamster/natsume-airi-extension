import type { BodyInbound, BodyOutbound, ControlCommand, StageInbound } from '../shared'
import type { CreateSocket } from './channel-client'
import type { ControlSocket } from './control-socket'
import type { OfficialWindow } from './official-windows'
import type { Clock, Logger, Point, Rect, TimerHandle } from './ports'
import type { ReactionState, ReactionStep } from './reactions'
import type { DisplayPort, StageWindowPort } from './stage-window'
import type { SpawnChild } from './supervisor'

import { stageInboundChannel, stageOutboundChannel } from '../shared'
import { resolveBodyOwner } from './body-owner'
import { createChannelClient } from './channel-client'
import { openControlSocket } from './control-socket'
import { DragTracker } from './drag-tracker'
import { homeBounds, resizeAroundFeet } from './geometry'
import { createGuard, guardClock } from './guard'
import { MouseGate } from './mouse-gate'
import { OfficialWindowHider } from './official-windows'
import { errorName, logLine } from './ports'
import { CHAT_NOT_FOUND_TEXT, freshReactionState, planAnswer, planToolCall } from './reactions'
import { BodySupervisor } from './supervisor'

export interface MainLayerDeps {
  clock: Clock
  logger: Logger
  /** The file that says who is the body. */
  ownerFilePath: string
  readText: (path: string) => Promise<string>
  socketPath: string
  /**
   * Tells which parts exist. The window does not open without the stage page and its preload
   * script. The body process starts only when its script exists, so a missing script does not
   * make a restart loop.
   */
  checkAssets: () => Promise<{ stage: boolean, body: boolean }>
  createStageWindow: (bounds: Rect) => StageWindowPort
  display: DisplayPort
  listOfficialWindows: () => readonly OfficialWindow[]
  /** Starts the body process. Without it, or without the body script, no body process runs. */
  spawnBody?: SpawnChild
  /** The official channel. Without it, no client runs. */
  channel?: {
    readConfigText: () => Promise<string>
    createSocket: CreateSocket
    port?: number
    extensionVersion?: string
  }
  /** How long the stage may take to say it is ready. The default is 5000 ms. */
  stageReadyTimeoutMs?: number
}

export type StartResult
  = | { started: true }
    | { started: false, reason: 'not-owner' | 'stage-missing' | 'window-failed' }

/** The tick rates that the main layer asks of the body process. */
const IDLE_TICK_HZ = 5
const ACTIVE_TICK_HZ = 60
/** The messages for the stage that wait for it to be ready. */
const MAX_QUEUED_STAGE_MESSAGES = 16
/** The window is made again after a crash of its renderer at most this many times in a row. */
const MAX_RENDERER_RESTARTS = 3
/**
 * The official character window may not be there yet when the own window is ready, because
 * the host can load the extension before it shows its main window. The hide is tried again
 * this many times, one second apart.
 */
const OFFICIAL_HIDE_ATTEMPTS = 10
const OFFICIAL_HIDE_RETRY_MS = 1000

/**
 * The thin main layer of the extension: it opens the window, passes messages, watches the
 * body process, listens on the control socket, and keeps the client of the official channel.
 *
 * It does no physics, no window scan, and no synchronous file access. Every callback that
 * comes from outside runs in a guard that logs the ones over 5 ms.
 *
 * `start` never throws. A step that fails is logged and the others go on, except that a
 * failure of the window, or three failures of the body process, disables the whole
 * extension, and the official character window is shown again.
 */
export class MainLayer {
  private readonly guard
  private readonly hider: OfficialWindowHider
  private window: StageWindowPort | undefined
  private gate: MouseGate | undefined
  private readonly drag = new DragTracker()
  private supervisor: BodySupervisor | undefined
  private control: ControlSocket | undefined
  private channel: ReturnType<typeof createChannelClient> | undefined
  private stageReady = false
  private stageReadyTimer: TimerHandle | undefined
  private officialTimer: TimerHandle | undefined
  private queued: StageInbound[] = []
  private wantVisible = true
  private quiet = false
  private lastSentVisible: boolean | undefined
  private scale = 1
  private rendererRestarts = 0
  private reaction: ReactionState = freshReactionState()
  private speechTimer: TimerHandle | undefined
  private disposed = false
  private started = false

  constructor(private readonly deps: MainLayerDeps) {
    this.guard = createGuard({ clock: deps.clock, logger: deps.logger })
    this.hider = new OfficialWindowHider(deps.listOfficialWindows, deps.logger)
  }

  get isStarted(): boolean {
    return this.started && !this.disposed
  }

  async start(): Promise<StartResult> {
    const { logger } = this.deps
    try {
      const owner = await resolveBodyOwner(this.deps.ownerFilePath, this.deps.readText)
      logger.info(logLine('body-owner', { reason: owner.reason, openWindow: owner.openWindow }))
      if (!owner.openWindow)
        return { started: false, reason: 'not-owner' }
      const assets = await this.deps.checkAssets()
      if (!assets.stage) {
        logger.warn(logLine('stage-assets-missing'))
        return { started: false, reason: 'stage-missing' }
      }
      if (!assets.body)
        logger.info(logLine('body-script-missing'))
      if (this.disposed)
        return { started: false, reason: 'window-failed' }
      if (!this.openWindow())
        return { started: false, reason: 'window-failed' }
      this.started = true
      if (assets.body)
        this.startBody()
      this.startChannel()
      await this.startControl()
      return { started: true }
    }
    catch (error) {
      logger.warn(logLine('start-failed', { error: errorName(error) }))
      await this.dispose()
      return { started: false, reason: 'window-failed' }
    }
  }

  /** Stops everything and shows the official character window again. It is safe to call twice. */
  async dispose(): Promise<void> {
    if (this.disposed)
      return
    this.disposed = true
    // The official window comes back first, so the desktop never has no character.
    this.hider.restore()
    if (this.stageReadyTimer !== undefined)
      this.deps.clock.clearTimeout(this.stageReadyTimer)
    if (this.officialTimer !== undefined)
      this.deps.clock.clearTimeout(this.officialTimer)
    this.officialTimer = undefined
    this.clearSpeechTimer()
    this.gate?.stop()
    this.drag.cancel()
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
    const control = this.control
    this.control = undefined
    await control?.close().catch(() => {})
  }

  // ---------------------------------------------------------------------------
  // The window
  // ---------------------------------------------------------------------------

  private openWindow(): boolean {
    const { logger, clock, display } = this.deps
    try {
      const window = this.deps.createStageWindow(homeBounds(display.getWorkArea(), this.scale))
      this.window = window
      this.stageReady = false
      window.onStageMessage(this.guard('stage-message', (raw: unknown) => this.handleStageMessage(window, raw)))
      window.onRendererGone(this.guard('renderer-gone', () => this.handleRendererGone(window)))
      window.onClosed(this.guard('window-closed', () => this.handleWindowClosed(window)))

      this.gate?.stop()
      this.gate = new MouseGate({
        clock,
        guard: this.guard,
        getCursor: () => display.getCursor(),
        getBounds: () => window.getBounds(),
        setIgnoreMouse: ignore => window.setIgnoreMouse(ignore),
      })
      if (this.stageReadyTimer !== undefined)
        clock.clearTimeout(this.stageReadyTimer)
      this.stageReadyTimer = clock.setTimeout(() => {
        if (!this.stageReady && !this.disposed)
          logger.warn(logLine('stage-not-ready', { timeoutMs: this.deps.stageReadyTimeoutMs ?? 5000 }))
      }, this.deps.stageReadyTimeoutMs ?? 5000)
      return true
    }
    catch (error) {
      logger.warn(logLine('window-failed', { error: errorName(error) }))
      return false
    }
  }

  private handleRendererGone(window: StageWindowPort): void {
    if (this.disposed || window !== this.window)
      return
    this.rendererRestarts += 1
    this.drag.cancel()
    this.gate?.setDragging(false)
    this.gate?.stop()
    this.window = undefined
    try {
      window.close()
    }
    catch {
      // Gone already.
    }
    if (this.rendererRestarts > MAX_RENDERER_RESTARTS) {
      this.deps.logger.warn(logLine('renderer-gone', { restarts: this.rendererRestarts, action: 'disable' }))
      void this.dispose()
      return
    }
    this.deps.logger.warn(logLine('renderer-gone', { restarts: this.rendererRestarts, action: 'recreate' }))
    this.lastSentVisible = undefined
    if (!this.openWindow())
      void this.dispose()
  }

  private handleWindowClosed(window: StageWindowPort): void {
    if (this.disposed || window !== this.window)
      return
    // Somebody closed the window. The extension has no body now, so the official one comes back.
    this.deps.logger.warn(logLine('stage-window-closed'))
    void this.dispose()
  }

  // ---------------------------------------------------------------------------
  // Messages from the stage
  // ---------------------------------------------------------------------------

  private handleStageMessage(window: StageWindowPort, raw: unknown): void {
    if (this.disposed || window !== this.window)
      return
    const parsed = stageOutboundChannel.parse(raw)
    if (!parsed.ok) {
      this.deps.logger.warn(logLine('stage-message-rejected', { reason: parsed.reason, detail: parsed.detail }))
      return
    }
    const message = parsed.value
    switch (message.type) {
      case 'stage.ready':
        this.handleStageReady(window)
        return
      case 'hit.region':
        this.gate?.setRects(message.rects)
        return
      case 'drag':
        this.handleDrag(window, message.phase, { x: message.x, y: message.y })
        return
      case 'chat.open':
        this.openChat()
        return
      case 'stage.fault':
        // The text comes from the renderer. Only its size is logged.
        this.deps.logger.warn(logLine('stage-fault', { chars: message.message.length }))
    }
  }

  /** Shows the official chat window. When it is not there, the bubble says how to open it. */
  private openChat(): void {
    const opened = this.hider.openChat()
    this.deps.logger.info(logLine('chat-open', { opened }))
    if (!opened)
      this.postToStage({ v: 1, type: 'bubble.show', text: CHAT_NOT_FOUND_TEXT })
  }

  private handleStageReady(window: StageWindowPort): void {
    if (this.stageReady)
      return
    this.stageReady = true
    this.rendererRestarts = 0
    if (this.stageReadyTimer !== undefined)
      this.deps.clock.clearTimeout(this.stageReadyTimer)
    this.stageReadyTimer = undefined
    this.applyVisibility(window)
    for (const message of this.queued.splice(0))
      this.postToStage(message)
    this.gate?.start()
    // The own window is up. Only now the official one is hidden.
    if (this.effectiveVisible())
      this.hideOfficial()
  }

  /** Hides the official character window, and tries again for a while when it is not there yet. */
  private hideOfficial(attemptsLeft = OFFICIAL_HIDE_ATTEMPTS): void {
    if (this.disposed)
      return
    if (this.officialTimer !== undefined) {
      this.deps.clock.clearTimeout(this.officialTimer)
      this.officialTimer = undefined
    }
    // Only the last try logs that the window was not found.
    if (this.hider.hide({ silent: attemptsLeft > 1 }) || attemptsLeft <= 1)
      return
    this.officialTimer = this.deps.clock.setTimeout(() => {
      this.officialTimer = undefined
      if (this.effectiveVisible())
        this.hideOfficial(attemptsLeft - 1)
    }, OFFICIAL_HIDE_RETRY_MS)
  }

  private handleDrag(window: StageWindowPort, phase: 'start' | 'move' | 'end', pointer: Point): void {
    const now = this.deps.clock.now()
    if (phase === 'start') {
      const bounds = window.getBounds()
      this.drag.start(pointer, { x: bounds.x, y: bounds.y }, now)
      this.gate?.setDragging(true)
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: ACTIVE_TICK_HZ })
      this.callBody({ v: 1, type: 'body.grab', x: pointer.x, y: pointer.y })
      return
    }
    if (phase === 'move') {
      const origin = this.drag.move(pointer, now)
      if (origin)
        this.moveWindow(window, origin)
      return
    }
    const release = this.drag.end(pointer, now)
    this.gate?.setDragging(false)
    if (!release)
      return
    this.moveWindow(window, release.position)
    this.callBody({ v: 1, type: 'body.release', vx: release.velocity.x, vy: release.velocity.y })
  }

  private moveWindow(window: StageWindowPort, origin: Point): void {
    const bounds = window.getBounds()
    const x = Math.round(origin.x)
    const y = Math.round(origin.y)
    if (x !== bounds.x || y !== bounds.y)
      window.setBounds({ ...bounds, x, y })
  }

  // ---------------------------------------------------------------------------
  // Messages to the stage
  // ---------------------------------------------------------------------------

  private postToStage(message: StageInbound): void {
    const window = this.window
    if (!window || window.isDestroyed())
      return
    if (!this.stageReady) {
      this.queued.push(message)
      if (this.queued.length > MAX_QUEUED_STAGE_MESSAGES)
        this.queued.shift()
      return
    }
    const encoded = stageInboundChannel.encode(message)
    if (!encoded.ok) {
      this.deps.logger.warn(logLine('stage-message-refused', { reason: encoded.reason, detail: encoded.detail }))
      return
    }
    window.postToStage(encoded.value)
  }

  // ---------------------------------------------------------------------------
  // The reaction to the official app
  // ---------------------------------------------------------------------------

  private clearSpeechTimer(): void {
    if (this.speechTimer !== undefined)
      this.deps.clock.clearTimeout(this.speechTimer)
    this.speechTimer = undefined
  }

  /** Stops the mouth and forgets the turn. A bubble that is shown goes on until its time ends. */
  private resetReaction(): void {
    this.clearSpeechTimer()
    this.reaction = freshReactionState()
    if (this.stageReady && this.window && !this.window.isDestroyed())
      this.postToStage({ v: 1, type: 'speech.stop' })
  }

  private runReaction(steps: readonly ReactionStep[]): void {
    for (const step of steps) {
      switch (step.kind) {
        case 'expression':
          this.postToStage({ v: 1, type: 'expression.set', name: step.name })
          break
        case 'bubble':
          this.postToStage({ v: 1, type: 'bubble.show', text: step.text, ttlMs: step.ttlMs })
          break
        case 'speech':
          this.postToStage({ v: 1, type: 'speech.start', durationMs: step.durationMs })
          // The stage stops the mouth by itself at the end. This stop is for the case that it misses it.
          this.clearSpeechTimer()
          this.speechTimer = this.deps.clock.setTimeout(() => {
            this.speechTimer = undefined
            this.postToStage({ v: 1, type: 'speech.stop' })
          }, step.durationMs)
      }
    }
  }

  private handleAssistantMessage(text: string): void {
    if (this.disposed || this.quiet || !this.window)
      return
    // Only counts and names go to the log. The text does not.
    const steps = planAnswer(this.reaction, text, this.deps.clock.now())
    this.deps.logger.info(logLine('chat-message', {
      chars: text.length,
      repeated: steps.length === 0,
      face: steps.find(step => step.kind === 'expression')?.name ?? 'none',
    }))
    this.runReaction(steps)
  }

  private handleToolCall(): void {
    if (this.disposed || this.quiet || !this.window)
      return
    const steps = planToolCall(this.reaction, this.deps.clock.now())
    this.deps.logger.info(logLine('chat-tool-call', { shown: steps.length > 0 }))
    this.runReaction(steps)
  }

  private effectiveVisible(): boolean {
    return this.wantVisible && !this.quiet
  }

  private applyVisibility(window: StageWindowPort): void {
    if (!this.stageReady)
      return
    const visible = this.effectiveVisible()
    if (visible && !window.isVisible())
      window.showInactive()
    else if (!visible && window.isVisible())
      window.hide()
    if (this.lastSentVisible !== visible) {
      this.lastSentVisible = visible
      this.postToStage({ v: 1, type: 'visibility.set', visible })
    }
  }

  // ---------------------------------------------------------------------------
  // The control socket
  // ---------------------------------------------------------------------------

  private async startControl(): Promise<void> {
    const result = await openControlSocket({
      path: this.deps.socketPath,
      logger: this.deps.logger,
      guard: this.guard,
      onCommand: command => this.handleCommand(command),
    })
    if (result.ok) {
      if (this.disposed)
        await result.socket.close()
      else
        this.control = result.socket
    }
  }

  private handleCommand(command: ControlCommand): void {
    const window = this.window
    if (this.disposed || !window || window.isDestroyed())
      return
    this.deps.logger.info(logLine('control-command', { type: command.type }))
    switch (command.type) {
      case 'show':
        this.wantVisible = true
        this.applyVisibility(window)
        // The official window is hidden only when the own window is up.
        if (this.stageReady && this.effectiveVisible())
          this.hideOfficial()
        return
      case 'hide':
        this.wantVisible = false
        this.applyVisibility(window)
        return
      case 'quiet':
        this.quiet = command.on
        if (this.quiet) {
          this.resetReaction()
          this.postToStage({ v: 1, type: 'bubble.hide' })
        }
        this.applyVisibility(window)
        return
      case 'size':
        this.scale = command.scale
        window.setBounds(resizeAroundFeet(window.getBounds(), this.scale))
        return
      case 'home':
        window.setBounds(homeBounds(this.deps.display.getWorkArea(), this.scale))
        this.supervisor?.send({ v: 1, type: 'body.stop' })
        return
      case 'say':
        // The text is only shown. It goes to the stage and nowhere else.
        if (!this.quiet)
          this.postToStage({ v: 1, type: 'bubble.show', text: command.text })
        return
      case 'react':
        if (!this.quiet)
          this.postToStage({ v: 1, type: 'expression.set', name: command.name })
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
      onRestarted: () => this.handleBodyRestarted(),
      onDisabled: () => {
        this.deps.logger.warn(logLine('extension-disabled', { reason: 'body-failed' }))
        void this.dispose()
      },
    })
    this.supervisor.start()
  }

  /** Sends a call to the body and drops the answer if it is late. The main layer never waits for it. */
  private callBody(message: BodyInbound): void {
    void this.supervisor?.call(message, answer => answer.type === 'body.frame')
  }

  private handleFrame(frame: Extract<BodyOutbound, { type: 'body.frame' }>): void {
    const window = this.window
    if (!window || window.isDestroyed() || this.drag.active)
      return
    // The frame position is the top left corner of the window. The scale is the one of the last `size`.
    this.moveWindow(window, { x: frame.x, y: frame.y })
    if (frame.events.includes('landed'))
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
  }

  private handleBodyRestarted(): void {
    const window = this.window
    if (!window || window.isDestroyed())
      return
    // The body does not know where it was. The window goes home, and the body ticks slowly again.
    window.setBounds(homeBounds(this.deps.display.getWorkArea(), this.scale))
    this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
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
      onAssistantMessage: message => this.handleAssistantMessage(message.text),
      onToolCall: () => this.handleToolCall(),
      // A lost connection shows no error. The mouth stops, and the reaction starts clean after the reconnect.
      onDisconnected: () => this.resetReaction(),
    })
    this.channel.start()
  }
}
