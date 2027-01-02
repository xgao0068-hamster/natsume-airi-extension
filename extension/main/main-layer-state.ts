import type { ControlEvent, FallEntry, StageInbound } from '../shared'
import type { ActionPreview } from './action-preview'
import type { ControlSocket } from './control-socket'
import type { BeatPermission, DeskQuietReason } from '../shared/desk'
import type { Point, Rect, TimerHandle } from './ports'
import type { Outline } from '../shared/stage-frame'
import { feetIn, outlineInWindow } from '../shared/stage-frame'
import { maxScaleFor, workAreaOfFeet } from './screen-fit'
import type { StageWindowPort } from './stage-window'
import { stageInboundChannel } from '../shared'
import type { createChannelClient } from './channel-client'
import type { Choices } from './choice'
import type { Desk } from './desk'
import type { Director } from './director'
import { DragTracker } from './drag-tracker'
import { sizeForScale, windowAt, workAreaFor } from './geometry'
import type { Accompany } from './life/accompany'
import type { Roaming } from './life/roaming'
import type { Listen } from './listen'
import type { MouseGate } from './mouse-gate'
import type { AiriCheck, AiriCheckRunner } from './airi-check'
import type { ChatReader } from './chat-reading'
import type { OfficialWindowHider } from './official-windows'
import { logLine } from './ports'
import type { OwnMenu } from './own-menu'
import type { RaycastGreeting } from './raycast-greet'
import type { Usage } from './usage'
import type { Settings } from './settings'
import type { Speech } from './speech'
import type { BodySupervisor } from './supervisor'
import type { Guard } from './guard'

import type { MainLayerDeps } from './main-layer-types'
import { MENU_QUIET } from './main-layer-types'

/** The face that Hammerspoon sends back for an event, when its adapter is older than the extension. */
const ECHO_FACES: Readonly<Record<ControlEvent, string>> = Object.freeze({ touch: 'shy', fell: 'surprised', shake: 'angry' })
/** For this long after an event, that face is not taken: the extension picked its own already. */
const ECHO_WINDOW_MS = 3000
/** The messages for the stage that wait for it to be ready. */
const MAX_QUEUED_STAGE_MESSAGES = 16

/** The state that the layers of `MainLayer` share, what follows from it at once, and the way to the stage. */
export abstract class MainLayerState {
  // Made in the constructor of `MainLayer`.
  protected abstract readonly guard: Guard
  protected abstract readonly hider: OfficialWindowHider
  protected abstract readonly airiCheck: AiriCheck
  protected abstract readonly director: Director
  protected abstract readonly preview: ActionPreview
  protected abstract readonly accompany: Accompany
  protected abstract readonly roaming: Roaming | undefined
  protected abstract readonly greeting: RaycastGreeting | undefined
  protected abstract readonly ownMenu: OwnMenu | undefined
  protected checkRunner: AiriCheckRunner | undefined
  /** How often each feature is used (PRO-1639). */
  protected usage: Usage | undefined
  protected window: StageWindowPort | undefined
  protected gate: MouseGate | undefined
  protected readonly drag = new DragTracker()
  protected supervisor: BodySupervisor | undefined
  protected control: ControlSocket | undefined
  protected channel: ReturnType<typeof createChannelClient> | undefined
  protected stageReady = false
  protected officialTimer: TimerHandle | undefined
  protected stopSessionGuard: (() => void) | undefined
  protected blindTimer: TimerHandle | undefined
  protected queued: StageInbound[] = []
  protected wantVisible = true
  protected activeMenu?: number
  /** Menu quiet and games keep her visible. A game also keeps her on the Dock. */
  protected readonly quietReasons = new Set<string>()
  /** The reasons of the desktop watchers. A `quiet` command neither sets nor clears them. */
  protected readonly deskQuiet = new Set<DeskQuietReason>()
  /** What the watch process said last about the beat, for the question `beats`. */
  protected beats: { listening: boolean, permission: BeatPermission, failed: boolean, period?: number } = { listening: false, permission: 'unknown', failed: false }
  protected mouseBlockedByGame = false
  protected resumeMouseTimer: TimerHandle | undefined
  /** Whether Hammerspoon has her own voice muted, as it told last. */
  protected ownMuted: boolean | undefined
  protected lastSentVisible: boolean | undefined
  /** The size that she is shown at: the wanted one, no larger than her display has room for. */
  protected scale = 1
  /** The size that was chosen. It is the one that is kept, so a taller display gives it back. */
  protected wantedScale = 1
  /** Where she is on the screen: her feet, or the middle of her seat line while `seated`. A new size keeps it. */
  protected anchor: Point & { seated?: boolean } = { x: 0, y: 0 }
  /** Her drawn body at the size 1 from her feet, as the stage measured it. */
  protected outline: Outline | undefined
  /** The stage shows a walk now. */
  protected walking = false
  protected lastWorldKey: string | undefined
  protected motion: 'standing' | 'held' | 'sitting' | 'air' = 'standing'
  /** She sits on the board below the top edge of a window. */
  protected board = false
  /** Her display shows a full-screen window. The body process tells. */
  protected fullscreen = false
  /** Her window is out of sight. The body process tells. */
  protected unseen = false
  /** Her feet when she last stood on the Dock. */
  protected savedFeet: { x: number, y?: number } | undefined
  /** Who started the mouth that moves now: an answer of the official app, or a `speak` command. */
  protected speechSource: 'answer' | 'control' | undefined
  /** The echo of an event that is on the way from Hammerspoon. */
  protected echoes: Array<{ name: string, until: number }> = []
  protected disposed = false
  /** The settings, when they are moved here. */
  protected settings: Settings | undefined
  /** The voice switch that the sender of the control socket told last. */
  protected senderMuted: boolean | undefined
  protected speech: Speech | undefined
  protected reader: ChatReader | undefined
  /** The switch "read the answers aloud". It is not known while the settings are moved and not yet read. */
  protected readAnswers: boolean | undefined
  /** Whether the replies of the chat are asked to be Chinese. The default of the switch is on. */
  protected chineseReplies = true
  protected desk: Desk | undefined
  protected listen: Listen | undefined
  protected choices: Choices | undefined
  /** The part `choice` runs, and with it the card. */
  protected cardMoved = false
  /** The latest reasons why she left a window. They are only read with the `falls` command. */
  protected falls: FallEntry[] = []
  protected started = false

  constructor(protected readonly deps: MainLayerDeps) {}

  /** Her body in a window of the size of now. */
  protected shape(): Outline | undefined {
    return this.outline && outlineInWindow(this.outline, sizeForScale(this.scale))
  }

  /** Her feet at the size of now. On a seat they are as far below the seat line as that size has them. */
  protected feet(): Point {
    const { x, y, seated } = this.anchor
    const sit = seated ? this.shape()?.sit : undefined
    return { x, y: sit ? y + feetIn(sizeForScale(this.scale)).y - sit.seatY : y }
  }

  /**
   * Puts the window where it is for her place and her size of now. It returns whether the window had to change.
   * A caller that knows where the window is gives that as `now`, so the window is not read.
   */
  protected placeStage(window: StageWindowPort, anchor = this.anchor, now = window.getBounds()): boolean {
    this.anchor = anchor
    const next = windowAt(this.feet(), this.scale)
    if (next.x === now.x && next.y === now.y && next.width === now.width && next.height === now.height)
      return false
    window.setBounds(next)
    return true
  }

  /** The largest size on the display that has her feet at this place. */
  protected maxScaleAt(feet: Point): number {
    const area = workAreaOfFeet(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), feet, this.scale)
    return maxScaleFor(area.height)
  }

  /** To which side the middle of her screen is: -1 is left. */
  protected inward(): -1 | 1 {
    const figure = this.figureOnScreen()
    const window = this.window
    if (!figure || !window || window.isDestroyed())
      return -1
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), window.getBounds())
    return figure.x + figure.width / 2 > area.x + area.width / 2 ? -1 : 1
  }

  /** The drawn body in screen points. */
  protected figureOnScreen(): Rect | undefined {
    const window = this.window
    const rect = this.shape()?.rect
    if (!window || window.isDestroyed() || !rect)
      return undefined
    const bounds = window.getBounds()
    return { x: bounds.x + rect.x, y: bounds.y + rect.y, width: rect.width, height: rect.height }
  }

  /** She looks toward a place on the screen for a moment. */
  protected lookAt(point: Point): void {
    const figure = this.figureOnScreen()
    if (!figure)
      return
    const clamp = (value: number) => Math.max(-1, Math.min(1, value))
    const x = clamp((point.x - figure.x - figure.width / 2) / 500)
    const y = clamp((figure.y + figure.height / 4 - point.y) / 400)
    this.postToStage({ v: 1, type: 'gaze.set', x, y, durationMs: 900 })
  }

  get isStarted(): boolean {
    return this.started && !this.disposed
  }

  protected get choiceTaken(): boolean {
    return this.cardMoved && this.speech?.taken().includes('voice') === true
  }

  protected clearTimer(handle: TimerHandle | undefined): void {
    if (handle !== undefined)
      this.deps.clock.clearTimeout(handle)
  }

  protected canInteract(): boolean {
    return this.stageReady && this.effectiveVisible() && !this.drag.active && this.motion !== 'air' && this.motion !== 'held'
  }

  /** Tells the subscriber of an event. It returns `false` when there is none. */
  protected publish(event: ControlEvent): boolean {
    if (!this.control?.publish(event))
      return false
    const now = this.deps.clock.now()
    this.echoes = [...this.echoes.filter(echo => now < echo.until), { name: ECHO_FACES[event], until: now + ECHO_WINDOW_MS }]
    return true
  }

  /** Where the pointer is from her head, from -1 to 1 with `y` up. */
  protected cursorFromHead(): Point | undefined {
    const from = this.pointerFromHead()
    const clamp = (value: number) => Math.max(-1, Math.min(1, value))
    return from && { x: clamp(from.x / 500), y: clamp(from.y / 400) }
  }

  /** Where the pointer is from her head, in points, with `y` up. */
  protected pointerFromHead(): Point | undefined {
    const window = this.window
    const body = this.shape()
    if (!window || window.isDestroyed() || body?.chin === undefined)
      return undefined
    const bounds = window.getBounds()
    const cursor = this.deps.display.getCursor()
    const headX = bounds.x + body.rect.x + body.rect.width / 2
    const headY = bounds.y + (body.rect.y + body.chin) / 2
    return { x: cursor.x - headX, y: headY - cursor.y }
  }

  protected postToStage(message: StageInbound): void {
    if (message.type === 'bubble.show' || message.type === 'bubble.hide')
      this.speech?.bubbleChanged()
    // Her own voice is not the song: the beat is not listened for while she speaks.
    if (message.type === 'speech.start')
      this.desk?.holdBeats(Math.min(600_000, message.durationMs + 300))
    else if (message.type === 'speech.stop')
      this.desk?.holdBeats(0)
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

  /** A meeting or do-not-disturb hides her. A game and the switch of her menu do not. */
  private get hiddenByQuiet(): boolean {
    for (const reason of [...this.quietReasons, ...this.deskQuiet]) {
      if (reason !== 'game' && reason !== MENU_QUIET)
        return true
    }
    return false
  }

  /** Any quiet reason, a game too: she says nothing and shows no face. */
  protected get quiet(): boolean {
    return this.quietReasons.size > 0 || this.deskQuiet.size > 0
  }

  /** A quiet reason that is not a game. osu! goes on in a game, and in nothing else. */
  protected get quietBesidesGame(): boolean {
    return [...this.quietReasons, ...this.deskQuiet].some(reason => reason !== 'game')
  }

  protected effectiveVisible(): boolean {
    return this.wantVisible && !this.hiddenByQuiet
  }

  protected get inGame(): boolean {
    return this.quietReasons.has('game') || this.deskQuiet.has('game') || this.accompany.inOsu
  }

  /** Quiet, a game, do-not-disturb, and hidden: the stage adds nothing of its own to a throw or to a seat. */
  protected calmFlag(): { calm?: true } {
    return this.quiet || !this.effectiveVisible() ? { calm: true } : {}
  }
}
