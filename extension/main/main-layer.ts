import type { AiriChatState, BodyInbound, BodyOutbound, ControlCommand, ControlEvent, FaceName, FacingRefusal, FallEntry, ShowBlocked, SilentReason, StageInbound, StageStats, TriggerName } from '../shared'
import type { SessionGuardState } from './airi-session-guard'
import type { CreateSocket } from './channel-client'
import type { ControlSocket } from './control-socket'
import type { PowerEvent, SpawnWatch } from './desk'
import type { BodyState } from './director'
import type { PetPart } from './life/petting'
import type { AccompanyAct } from '../shared/performances'
import type { OfficialWindow } from './official-windows'
import type { BeatPermission, DeskQuietReason, Notice, DeskItem } from '../shared/desk'
import type { MovedItem } from './moved'
import type { Clock, Logger, Point, Rect, TimerHandle } from './ports'
import type { SummonState } from './raycast-greet'
import type { ChatFill } from './airi-chat'
import type { ChatReadingPorts } from './chat-reading'
import type { AssistantMessage } from './channel-client'
import type { ReactionState, ReactionStep } from './reactions'
import type { SettingsActions, SettingsDeps } from './settings'
import type { DisplayPort, StageWindowPort } from './stage-window'
import type { SpawnChild } from './supervisor'
import type { SpawnListen } from './listen'
import type { SpawnVoice } from './voice-child'

import { ACTION_NAMES, FACE_NAMES, FALL_LOG_SIZE, LIMITS, resolveFaceName, stageInboundChannel, stageOutboundChannel, STATS_MEASURE_MS, TRIGGER_NAMES } from '../shared'
import { ACCOMPANY_ACTS, THROW_SPEED } from '../shared/performances'
import { frameIn } from '../shared/stage-frame'
import { Japanese } from '../voice/ja'
import { resolveBodyOwner } from './body-owner'
import { AskQueue } from './ask-queue'
import { createChannelClient } from './channel-client'
import { Choices } from './choice'
import { openControlSocket } from './control-socket'
import { Desk, isDeskCommand, POSE_TRIGGERS } from './desk'
import { Director } from './director'
import { DragTracker, withSway } from './drag-tracker'
import { containsPoint, dockBounds, homeBounds, resizeAroundFeet, sizeForScale, workAreaFor, workAreaForDock } from './geometry'
import { createGuard, guardClock } from './guard'
import { Accompany } from './life/accompany'
import { loadSpots, encodeSpots } from './life/spot-store'
import { Roaming } from './life/roaming'
import { Listen } from './listen'
import { MouseGate } from './mouse-gate'
import { readMoved } from './moved'
import type { OfficialProbe } from './airi-check'
import { AiriCheck, AiriCheckRunner } from './airi-check'
import { ChatReader } from './chat-reading'
import { OfficialWindowHider } from './official-windows'
import { encodePlacement, loadPlacement } from './placement-store'
import { errorName, logLine } from './ports'
import { OwnMenu } from './own-menu'
import { RaycastGreeting } from './raycast-greet'
import { canStartFace, CHAT_NOT_FOUND_TEXT, freshReactionState, planAnswer, planToolCall, QUESTION_COPIED_TEXT, QUESTION_DRAFT_TEXT } from './reactions'
import { motionChoice } from '../settings/apply'
import { beatStatus } from '../settings/beat-status'
import { Settings } from './settings'
import { Speech } from './speech'
import { PART_STOPPED_NOTICES } from './stop-notices'
import { BodySupervisor } from './supervisor'
import { PRIORITY } from './triggers'

const MENU_QUIET = 'menu'
/** What she does at a step of a turn of speech and at its end (`S.TURNS`, `S.ACTS` of `thin-shell.lua`). */
const TURN_ACTS: Readonly<Record<string, TriggerName>> = Object.freeze({ listen_start: 'listen', listen_end: 'think', task_started: 'think', confirm_needed: 'waiting' })
const REACT_ACTS: Readonly<Record<string, TriggerName>> = Object.freeze({ success: 'success', failure: 'failure', unclear: 'unclear' })
/** The face that Hammerspoon sends back for an event, when its adapter is older than the extension. */
const ECHO_FACES: Readonly<Record<ControlEvent, string>> = Object.freeze({ touch: 'shy', fell: 'surprised', shake: 'angry' })
/** For this long after an event, that face is not taken: the extension picked its own already. */
const ECHO_WINDOW_MS = 3000
const HEAD_LINES = ['……别闹。', '……干什么。', '……在呢。', '嗯？', '……别摸头。'] as const

export interface MainLayerDeps {
  /** What picks the faces and actions. Each part has a default. */
  performance?: {
    random?: () => number
    hour?: () => number
    /** The time of day in milliseconds. */
    wall?: () => number
    /** Small actions in the idle time. On unless it is `false`. */
    idle?: boolean
  }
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
  /** The background processes of the extension, for `measure:cpu`: `ps` does not show their names. */
  backgroundProcesses?: () => readonly { pid: number, name: string }[]
  display: DisplayPort
  listOfficialWindows: () => readonly OfficialWindow[]
  openOfficialChat?: (current: () => boolean, activateHost: () => void) => Promise<boolean>
  /** Puts a question into the chat box, without sending it. Only after your click. */
  fillOfficialChat?: (text: string) => Promise<ChatFill>
  /** Whether the official chat can answer now (see `airi-chat-state.ts`). Without it the state is unknown. */
  readOfficialChatState?: () => Promise<AiriChatState>
  /** What the self-check reads in the official app (see `airi-check.ts`). Without it the pages are not checked. */
  officialProbe?: OfficialProbe
  /**
   * Keeps the selected chat of the official main window from staying empty (see `airi-session-guard.ts`). It
   * calls `report` with the result of each install, and returns the function that removes the guard.
   */
  guardOfficialSession?: (report: (state: SessionGuardState | 'failed') => void) => () => void
  /**
   * Calls the callback when a window of the app is shown. It returns the function that stops the watch.
   * Without it the official window is only looked at on a timer.
   */
  watchOfficialWindows?: (callback: () => void) => () => void
  /** Calls the callback before the app quits. It returns the function that stops the watch. */
  onQuit?: (callback: () => void) => () => void
  /** Opens the control socket. The default is the real one. */
  openControl?: typeof openControlSocket
  /** Starts the body process. Without it, or without the body script, no body process runs. */
  spawnBody?: SpawnChild
  /** Her voice and what goes with it. Without it, all of that stays with Hammerspoon. */
  voice?: {
    movedPath: string
    /** Tells whether the voice script and the player are there. */
    checkAssets: () => Promise<boolean>
    spawn: SpawnVoice
    settings?: { read: () => Promise<string>, write: (text: string) => Promise<void> }
  }
  /** The desktop watchers. Without it, or without the voice, they stay with Hammerspoon. */
  desk?: {
    /** Tells whether the watch script is there. */
    checkAssets: () => Promise<boolean>
    spawn: SpawnWatch
    watchPower?: (callback: (event: PowerEvent) => void) => () => void
    watchScreens?: (callback: (ids: number[]) => void) => () => void
  }
  /** The settings and their window. Without it they stay with Hammerspoon. */
  settings?: SettingsDeps
  /** Reading an answer of the chat aloud (PRO-1585). It needs her voice. Without it there is only the bubble. */
  chatReading?: ChatReadingPorts
  /** Listening (the item `listen`). It needs her voice and the settings. */
  listen?: {
    movedPath: string
    /** Tells whether the listen script and its programs are there. */
    checkAssets: () => Promise<boolean>
    spawn: SpawnListen
    /** Where the places of the vocabulary files are kept. */
    files: { read: () => Promise<string>, write: (text: string) => Promise<void> }
    watchPower?: (callback: (event: PowerEvent) => void) => () => void
    reduceMotion?: () => boolean
  }
  /** What the menu of her head needs beside the settings (`menu-own`). Without it Hammerspoon builds it. */
  menu?: { home: string, open: (args: string[]) => void }
  /** The official channel. Without it, no client runs. */
  channel?: {
    readConfigText: () => Promise<string>
    createSocket: CreateSocket
    port?: number
    extensionVersion?: string
  }
  /** How long the stage may take to say it is ready. The default is 5000 ms. */
  stageReadyTimeoutMs?: number
  /** Where the size and the place on the Dock are kept between two runs. Without it nothing is kept. */
  placement?: {
    path: string
    writeText: (path: string, text: string) => Promise<void>
  }
  /** Where the switch of the greeting for Raycast is kept. Without it she does not greet you. */
  summon?: { read: () => Promise<string>, write: (text: string) => Promise<void> }
  /** Where the places that you put her at are kept. Without it she does not go anywhere by herself. */
  spots?: {
    path: string
    writeText: (path: string, text: string) => Promise<void>
  }
  /**
   * Calls the callback when the machine wakes, the screen is unlocked, or the screens change. She goes back
   * to the Dock edge then. It returns the function that stops the watch.
   */
  onSystemEvent?: (callback: (kind: 'wake' | 'unlock' | 'screens') => void) => () => void
  /** A notification of the system, for when she cannot say a line. `open`: an application that a click opens. */
  notify?: (notice: Notice) => void
  /** How long the system has been idle, and whether the screen is locked. It reads nothing else. */
  readIdle?: () => { seconds: number, locked: boolean }
  /**
   * The layer stopped itself, and all of it is closed. `tell`: you did not do it, so you have to be told.
   * It is not called for `dispose`.
   */
  onGaveUp?: (tell: boolean) => void
}

export type StartResult
  = | { started: true }
    | { started: false, reason: 'not-owner' | 'stage-missing' | 'window-failed' }

/** The tick rates that the main layer asks of the body process. */
const IDLE_TICK_HZ = 5
const ACTIVE_TICK_HZ = 60
/** The air pose is sent at most this often, in milliseconds. The sway of a held body and the pointer for the seat use it too. */
const AIR_MOTION_INTERVAL_MS = 33
/** The pointer goes to the body process at most this often while she is held, in milliseconds. About 60 times a second. */
const DRAG_REPORT_INTERVAL_MS = 16
/** The place is written this long after the last change, in milliseconds. */
const PLACEMENT_SAVE_DELAY_MS = 1000
/** What she says when the window under her closes, and when it throws her off. One time in three, the body process decides. */
const LINE_CLOSE = '……掉下来了。'
const LINE_SHAKE = '……喂。'
/** How much longer than the count of the stage a `stage-stats` question waits for the answer. */
const STATS_GRACE_MS = 5000
/** The messages for the stage that wait for it to be ready. */
const MAX_QUEUED_STAGE_MESSAGES = 16
/** The window is made again after a crash of its renderer at most this many times in a row. */
const MAX_RENDERER_RESTARTS = 3
/**
 * The official character window may not be there yet when the own window is ready, and the official app can
 * show it again at any time. So it is looked at this often for as long as the layer runs, besides the events.
 */
const OFFICIAL_WATCH_MS = 500
/**
 * For this long after the first try the window is picked by its look alone. A window that shows up later is
 * taken only with the character title, and the miss is logged once.
 */
const OFFICIAL_SEARCH_MS = 9000
/** After a failure of the stage, the official window comes back when no new page is ready in this time. */
const BLIND_LIMIT_MS = 5000
/** The window is moved this often while it glides to the grip point under a pointer that does not move. */
const GLIDE_TICK_MS = 16
/** A pointer with no move for this long is still, and the sway ends. */
const STILL_AFTER_MS = 100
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
export class MainLayer {
  private readonly guard
  private readonly hider: OfficialWindowHider
  /** What does not match the official app that runs. */
  private readonly airiCheck: AiriCheck
  private checkRunner: AiriCheckRunner | undefined
  /** The hidden official window that was looked at last by the self-check. */
  private checkedHidden: number | undefined
  private window: StageWindowPort | undefined
  private chatOpening: StageWindowPort | undefined
  private gate: MouseGate | undefined
  private readonly drag = new DragTracker()
  private supervisor: BodySupervisor | undefined
  private control: ControlSocket | undefined
  private channel: ReturnType<typeof createChannelClient> | undefined
  /** The questions of Raycast, asked one at a time over the channel. */
  private readonly asks: AskQueue
  private stageReady = false
  private stageReadyTimer: TimerHandle | undefined
  private officialTimer: TimerHandle | undefined
  private officialSince: number | undefined
  private officialMissLogged = false
  private stopOfficialWatch: (() => void) | undefined
  private stopSessionGuard: (() => void) | undefined
  private blindTimer: TimerHandle | undefined
  private stopQuitWatch: (() => void) | undefined
  private controlOpening: Promise<void> | undefined
  private disposing: Promise<void> | undefined
  /** The pointer of the drag that runs. */
  private dragPointer: Point | undefined
  private glideTimer: TimerHandle | undefined
  private stillTimer: TimerHandle | undefined
  /** The stage was last told a speed of the pointer that is not zero. */
  private swaying = false
  private placementDirty = false
  /** The type of the last message of the stage, for the log of a slow one. */
  private stageMessageType = 'rejected'
  /** The size of the window and the place that the drag asked for last. */
  private dragFrame: Rect | undefined
  /** A new page was made while she was off the ground. The body and the window meet on the Dock again when it is ready. */
  private returnHome = false
  private queued: StageInbound[] = []
  private wantVisible = true
  private menuRequest = 0
  private activeMenu?: number
  private headLine = 0
  /** Menu quiet and games keep her visible. A game also keeps her on the Dock. */
  private readonly quietReasons = new Set<string>()
  /** The reasons of the desktop watchers. A `quiet` command neither sets nor clears them. */
  private readonly deskQuiet = new Set<DeskQuietReason>()
  /** What the watch process said last about the beat, for the question `beats`. */
  private beats: { listening: boolean, permission: BeatPermission, failed: boolean, period?: number } = { listening: false, permission: 'unknown', failed: false }
  private game = false
  private mouseBlockedByGame = false
  private resumeMouseTimer: TimerHandle | undefined
  /** Whether Hammerspoon has her own voice muted, as it told last. */
  private ownMuted: boolean | undefined
  private lastSentVisible: boolean | undefined
  private scale = 1
  /** The drawn body in the window, as the stage measured it. */
  private figure: { x: number, y: number, width: number, height: number } | undefined
  private chin: number | undefined
  /** How far one cycle of her step goes at the size that the stage shows, in points. */
  private stride: number | undefined
  /** The stage shows a walk now. */
  private walking = false
  private lastWorldKey: string | undefined
  /** The seat line of the sit pose and the grip point of the carried pose in the window, as the stage measured them. */
  private poses: { sit?: { seatY: number, bottom: number }, grip?: { x: number, y: number } } = {}
  private motion: 'standing' | 'held' | 'sitting' | 'air' = 'standing'
  /** She sits on the board below the top edge of a window. */
  private board = false
  /** Her display shows a full-screen window. The body process tells. */
  private fullscreen = false
  private lastAirMotionAt = Number.NEGATIVE_INFINITY
  private lastDragReportAt = Number.NEGATIVE_INFINITY
  private lastHeldMotionAt = Number.NEGATIVE_INFINITY
  private savedDockX: number | undefined
  private savedDockY: number | undefined
  private writtenPlacement: string | undefined
  private placementTimer: TimerHandle | undefined
  private stopSystemWatch: (() => void) | undefined
  private stageFailures = 0
  private reaction: ReactionState = freshReactionState()
  private speechTimer: TimerHandle | undefined
  /** Who started the mouth that moves now: an answer of the official app, or a `speak` command. */
  private speechSource: 'answer' | 'control' | undefined
  private readonly director: Director
  /** What she does with a song and with osu!. */
  private readonly accompany: Accompany
  private readonly roaming: Roaming | undefined
  /** What she does when you call Raycast. */
  private readonly greeting: RaycastGreeting | undefined
  /** The later faces of a long answer. */
  private faceTimers: TimerHandle[] = []
  /** The echo of an event that is on the way from Hammerspoon. */
  private echoes: Array<{ name: string, until: number }> = []
  private disposed = false
  /** The settings, when they are moved here. */
  private settings: Settings | undefined
  /** The voice switch that the sender of the control socket told last. */
  private senderMuted: boolean | undefined
  private speech: Speech | undefined
  private reader: ChatReader | undefined
  /** The switch "read the answers aloud". It is not known while the settings are moved and not yet read. */
  private readAnswers: boolean | undefined
  /** Whether the replies of the chat are asked to be Chinese. The default of the switch is on. */
  private chineseReplies = true
  private desk: Desk | undefined
  private listen: Listen | undefined
  /** The `listen.*` settings as last read: the listen process starts after the settings. */
  private listenValues: Record<string, boolean | number | string> | undefined
  private choices: Choices | undefined
  /** The items of the menu of her head, when the extension builds it. */
  private readonly ownMenu: OwnMenu | undefined
  private menuMoved = false
  /** The file `moved` names `listen`, so the extension hears you. */
  private earsMoved = false
  /** The file `moved` asks for the card, and her voice is taken over. */
  private cardMoved = false
  /** The latest reasons why she left a window. They are only read with the `falls` command. */
  private falls: FallEntry[] = []
  private started = false

  constructor(private readonly deps: MainLayerDeps) {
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

  /** What she does with a song and with osu!. This gives it what it needs of the layer. */
  private createAccompany(): Accompany {
    const { clock, performance } = this.deps
    /** What forbids it both with a song and in osu!. */
    const away = (): boolean => this.disposed || !this.stageReady || !this.effectiveVisible()
      || this.speech?.recording === true || this.drag.active || this.motion === 'air' || this.motion === 'held'
      || this.deps.readIdle?.().locked === true
    return new Accompany({
      clock,
      guard: (name, callback) => this.guard(name, callback),
      random: performance?.random ?? Math.random,
      still: () => away() || this.quiet || this.roaming?.travelling === true,
      osuStill: () => away() || this.quietBesidesGame,
      sitting: () => this.motion === 'sitting',
      inward: () => this.inward(),
      groove: state => this.postToStage({ v: 1, type: 'groove.set', ...state }),
      beatModeChanged: () => this.settings?.updateBeatStatus(),
      listenBeats: on => this.desk?.listenBeats(on),
      keepBeat: beat => this.postToStage({ v: 1, type: 'groove.beat', ...(beat ? { beat } : {}) }),
      playing: on => this.postToStage({ v: 1, type: 'stage.mode', game: on }),
      facing: degrees => this.postToStage({ v: 1, type: 'facing.set', degrees }),
      perform: (performed, inGame) => void this.director.accompany(performed, inGame),
      glance: () => {
        const place = this.cursorFromHead()
        if (place)
          this.postToStage({ v: 1, type: 'gaze.set', ...place, durationMs: 2200 })
      },
      bubble: text => this.postToStage({ v: 1, type: 'bubble.show', text }),
      hideBubble: () => this.postToStage({ v: 1, type: 'bubble.hide' }),
      goHome: () => this.supervisor?.send({ v: 1, type: 'body.home' }),
    })
  }

  /** To which side the middle of her screen is: -1 is left. */
  private inward(): -1 | 1 {
    const figure = this.figureOnScreen()
    const window = this.window
    if (!figure || !window || window.isDestroyed())
      return -1
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), window.getBounds())
    return figure.x + figure.width / 2 > area.x + area.width / 2 ? -1 : 1
  }

  private createGreeting(store: NonNullable<MainLayerDeps['summon']>): RaycastGreeting {
    const { clock, logger, performance } = this.deps
    return new RaycastGreeting({
      clock,
      guard: (name, callback) => this.guard(name, callback),
      wall: performance?.wall ?? (() => Date.now()),
      random: performance?.random ?? Math.random,
      state: () => this.summonState(),
      attention: () => this.director.summoned(),
      perform: (performed) => {
        if (this.stageReady && this.effectiveVisible())
          void this.director.play(performed, PRIORITY.desktop, true)
      },
      say: greeting => this.speech?.greet(greeting.zh, greeting.ja),
      chatState: this.deps.readOfficialChatState,
      look: point => this.lookAt(point),
      store,
      notKept: () => logger.warn(logLine('summon-not-written')),
    })
  }

  private summonState(): SummonState {
    return {
      hidden: !this.stageReady || !this.effectiveVisible(),
      // osu! is a game, whether or not a watcher says so: no curtsy in it.
      game: this.inGame,
      quiet: this.quiet,
      silenced: this.speech?.silenced ?? false,
      voice: this.speech?.taken().includes('voice') === true,
      posture: this.drag.active ? 'held' : this.motion,
      turned: Math.abs(this.director.facing) > 45,
      travelling: this.roaming?.travelling ?? false,
      talking: this.speechSource !== undefined || this.speech?.speaking === true,
    }
  }

  /** Her trips. This gives them what they need of the layer. */
  private createRoaming(store: NonNullable<MainLayerDeps['spots']>): Roaming {
    const { clock, display, logger, performance } = this.deps
    return new Roaming({
      clock,
      guard: (name, callback) => this.guard(name, callback),
      random: performance?.random ?? Math.random,
      hour: performance?.hour ?? (() => new Date().getHours()),
      wall: performance?.wall ?? (() => Date.now()),
      idle: () => this.deps.readIdle?.(),
      pointer: () => display.getCursor(),
      screens: () => [...display.getWorkAreas()].sort((a, b) => a.x - b.x || a.y - b.y),
      figure: () => this.figureOnScreen(),
      posture: () => this.drag.active ? 'held' : this.motion,
      calm: () => this.disposed || !this.stageReady || this.quiet || !this.effectiveVisible(),
      fullscreen: () => this.fullscreen,
      engaged: () => this.director.engaged,
      meeting: () => this.speech?.inMeeting === true,
      attendedAt: () => this.director.lastAttended,
      energy: () => this.director.energy,
      noWalk: () => this.accompany.soundOn,
      send: message => this.supervisor?.send(message) ?? false,
      depart: () => this.director.depart(),
      perform: performed => void this.director.play(performed, PRIORITY.idle),
      look: point => this.lookAt(point),
      landed: () => this.gate?.passUntilLeft(),
      read: () => loadSpots(store.path, this.deps.readText),
      write: file => store.writeText(store.path, encodeSpots(file)),
      log: (event, fields) => logger.info(logLine(event, fields)),
    })
  }

  /** The drawn body in screen points. */
  private figureOnScreen(): Rect | undefined {
    const window = this.window
    if (!window || window.isDestroyed() || !this.figure)
      return undefined
    const bounds = window.getBounds()
    return { x: bounds.x + this.figure.x, y: bounds.y + this.figure.y, width: this.figure.width, height: this.figure.height }
  }

  /** She looks toward a place on the screen for a moment. */
  private lookAt(point: Point): void {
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

  async start(): Promise<StartResult> {
    const { logger } = this.deps
    try {
      const owner = await resolveBodyOwner(this.deps.ownerFilePath, this.deps.readText)
      logger.info(logLine('body-owner', { reason: owner.reason, openWindow: owner.openWindow }))
      if (!owner.openWindow)
        return { started: false, reason: 'not-owner' }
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

  /** What the file `moved` names is taken over here. A failure leaves it all with Hammerspoon. */
  private async startSpeech(): Promise<void> {
    const voice = this.deps.voice
    if (!voice)
      return
    try {
      const moved: ReadonlySet<MovedItem> = await readMoved(voice.movedPath, this.deps.readText)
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

  /** The answers of the chat are read aloud by her voice. */
  private startReader(speech: Speech): void {
    const ports = this.deps.chatReading
    if (!ports)
      return
    const clock = guardClock(this.deps.clock, this.guard, 'chat-reading-timer')
    this.reader = new ChatReader({
      ...ports,
      clock,
      logger: this.deps.logger,
      host: {
        allowed: () => this.mayRead(),
        bubbleMark: () => speech.bubbleMark,
        lineMark: () => speech.lineMark,
        say: (bubble, japanese, mark, waitMs, done) => speech.read(bubble, japanese, mark, waitMs, done),
        stop: () => speech.stopReading(),
        ...(this.deps.readOfficialChatState ? { chatState: this.deps.readOfficialChatState } : {}),
      },
    })
  }

  /** An answer may be read aloud now. Without settings that were moved here and read, the switch is off. */
  private mayRead(): boolean {
    return !this.disposed && this.readAnswers === true && !this.quiet && !this.inGame && this.effectiveVisible()
      && this.speech !== undefined && !this.speech.silenced && this.speech.taken().includes('voice')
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

  private get choiceTaken(): boolean {
    return this.cardMoved && this.speech?.taken().includes('voice') === true
  }

  private setChineseReplies(on: boolean): void {
    this.chineseReplies = on
    this.channel?.setChineseReplies(on)
  }

  /** The settings, when the file `moved` names them. They do not need her voice. */
  private async startSettings(): Promise<void> {
    const deps = this.deps.settings
    if (!deps)
      return
    try {
      const moved = await readMoved(deps.movedPath, this.deps.readText)
      if (!moved.has('settings') || !await deps.checkAssets() || this.disposed)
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

  /** Listening, when the file `moved` names it. A failure leaves it with Hammerspoon. */
  private async startListen(): Promise<void> {
    const deps = this.deps.listen
    if (!deps || !this.speech)
      return
    try {
      const moved = await readMoved(deps.movedPath, this.deps.readText)
      if (!moved.has('listen') || !moved.has('settings') || !await deps.checkAssets() || this.disposed)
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

  /** Whether the menu of her head is built here now, with these watchers. */
  private menuOwned(running: readonly DeskItem[]): boolean {
    return this.menuMoved && this.settings?.available === true && this.ownMenu?.ready === true && running.includes('menu')
  }

  /**
   * Carries out a command of hers (`natsume.command`): for the menu, and for the voice commands of the
   * extension, such as `study:25` and `studyStop`. `false`: the extension cannot do it now.
   */
  runNatsumeCommand(command: string): boolean {
    return !this.disposed && this.ownMenu?.run(command, this.desk?.taken() ?? []) === true
  }

  private createOwnMenu(deps: NonNullable<MainLayerDeps['menu']>): OwnMenu {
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

  /** The desktop watchers that the file `moved` names. A failure leaves them with Hammerspoon. */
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
  private handleAppOpened(name: string): void {
    // You picked an application: a greeting that is still to come is not said over its line.
    this.greeting?.hush()
    const window = this.window
    if (this.disposed || !window || window.isDestroyed() || this.quiet || !this.wantVisible || !this.speech?.taken().includes('app-open'))
      return
    this.choices?.close(true)
    if (this.speech.opened(name))
      this.act('success')
  }

  /** A stop from outside leaves the mouth of an answer alone. */
  private stopControlSpeech(): void {
    if (this.speechSource !== 'control')
      return
    this.clearSpeechTimer()
    this.postToStage({ v: 1, type: 'speech.stop' })
  }

  /** The self-check waits for the session guard, which waits for the official stores. Nothing waits for the check. */
  private startCheck(): void {
    const probe = this.deps.officialProbe
    if (!probe)
      return
    this.checkRunner = new AiriCheckRunner(probe, this.airiCheck, guardClock(this.deps.clock, this.guard, 'airi-check-timer'))
    this.checkRunner.startFallback()
  }

  /** A guard that cannot start or install leaves everything else as it is. */
  private startSessionGuard(): void {
    const { logger } = this.deps
    try {
      this.stopSessionGuard = this.deps.guardOfficialSession?.((state) => {
        const line = logLine('session-guard', { reason: state })
        if (state === 'installed' || state === 'already' || state === 'stopped')
          logger.info(line)
        else
          logger.warn(line)
        this.airiCheck.sessionGuard(state)
        if (state !== 'stopped')
          void this.checkRunner?.run()
      })
    }
    catch (error) {
      logger.warn(logLine('session-guard', { reason: errorName(error) }))
    }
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

  private clearTimer(handle: TimerHandle | undefined): void {
    if (handle !== undefined)
      this.deps.clock.clearTimeout(handle)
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

  /** The window on the Dock edge of its display, straight below the given place. */
  private dockBelow(bounds: Rect): Rect {
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), bounds)
    return dockBounds(area, this.scale, bounds.x + frameIn(bounds).x)
  }

  /** Tells the body process to stand on the Dock where the window is, so it does not go on holding or seating her. */
  private sendHome(): void {
    const window = this.window
    if (!window || window.isDestroyed())
      return
    const { x, y } = window.getBounds()
    this.supervisor?.send({ v: 1, type: 'body.home', windowX: x, windowY: y })
  }

  /** The official window is hidden while a new page loads. It comes back when that takes too long. */
  private armBlindTimer(): void {
    if (this.blindTimer !== undefined)
      return
    this.blindTimer = this.deps.clock.setTimeout(this.guard('blind-limit', () => {
      this.blindTimer = undefined
      if (!this.disposed && !this.stageReady && this.effectiveVisible())
        this.hider.restore()
    }), BLIND_LIMIT_MS)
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

  private canInteract(): boolean {
    return this.stageReady && this.effectiveVisible() && !this.drag.active && this.motion !== 'air' && this.motion !== 'held'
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

  /** Her size or whether she is shown changed by a command: the settings keep and tell it. */
  private localChanged(type: string): void {
    if (type === 'size' || type === 'show' || type === 'hide')
      this.settings?.localChanged()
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

  /** Tells the subscriber of an event. It returns `false` when there is none. */
  private publish(event: ControlEvent): boolean {
    if (!this.control?.publish(event))
      return false
    const now = this.deps.clock.now()
    this.echoes = [...this.echoes.filter(echo => now < echo.until), { name: ECHO_FACES[event], until: now + ECHO_WINDOW_MS }]
    return true
  }

  /** A place of the pointer over the window: a rub over her head is told apart from a move. */
  private handlePointer(local: Point): void {
    const figure = this.figure
    if (!figure || this.chin === undefined || this.drag.active || !this.stageReady)
      return
    const onHead = local.x >= figure.x && local.x <= figure.x + figure.width && local.y >= figure.y && local.y <= this.chin
    this.director.pointer(local, onHead)
  }

  /** Where the pointer is from her head, from -1 to 1 with `y` up. */
  private cursorFromHead(): Point | undefined {
    const from = this.pointerFromHead()
    const clamp = (value: number) => Math.max(-1, Math.min(1, value))
    return from && { x: clamp(from.x / 500), y: clamp(from.y / 400) }
  }

  /** Where the pointer is from her head, in points, with `y` up. */
  private pointerFromHead(): Point | undefined {
    const window = this.window
    if (!window || window.isDestroyed() || !this.figure || this.chin === undefined)
      return undefined
    const bounds = window.getBounds()
    const cursor = this.deps.display.getCursor()
    const headX = bounds.x + this.figure.x + this.figure.width / 2
    const headY = bounds.y + (this.figure.y + this.chin) / 2
    return { x: cursor.x - headX, y: headY - cursor.y }
  }

  /** The text comes from the renderer. Only a name from the list is logged, or else the size of the text. */
  private handleStageFault(window: StageWindowPort, text: string): void {
    const name = text.split(':', 1)[0] ?? ''
    this.deps.logger.warn(logLine('stage-fault', STAGE_FAULT_NAMES.includes(name) ? { name } : { chars: text.length }))
    // A page that is not ready yet, and reports more than a small fault, will not have a body.
    if (!this.stageReady && !MINOR_STAGE_FAULTS.includes(name))
      this.handleStageFailure(window, 'stage-fault')
  }

  /** Opens the settings window. The self-check is read again, so that what you see is of now. */
  private openSettings(): boolean {
    void this.checkRunner?.run()
    return this.settings?.open() ?? false
  }

  /** Shows the official chat window. When it is not there, the bubble says how to open it. */
  private async openChat(): Promise<boolean> {
    const open = this.deps.openOfficialChat
    if (open) {
      const window = this.window
      if (!window || this.chatOpening === window)
        return false
      this.chatOpening = window
      const current = () => !this.disposed && this.stageReady && this.window === window
      const activateHost = () => {
        if (current())
          this.supervisor?.send({ v: 1, type: 'body.activate-chat' })
      }
      const opened = await open(current, activateHost).catch(() => false)
      if (this.chatOpening === window)
        this.chatOpening = undefined
      if (!current())
        return false
      void this.checkRunner?.chatOpened(opened)
      this.reportChatOpen(opened)
      return opened
    }
    const opened = this.hider.openChat()
    this.reportChatOpen(opened)
    return opened
  }

  /**
   * Your click after "errors again and again": the chat opens with the question in its box. It is not sent. When
   * it cannot go in, it is copied for you to paste and she says so. The question is not logged.
   */
  private async askInChat(question: string): Promise<void> {
    const opened = await this.openChat()
    const fill = this.deps.fillOfficialChat
    const result: ChatFill = opened && fill ? await fill(question).catch((): ChatFill => 'missing') : 'missing'
    this.deps.logger.info(logLine('chat-question', { result }))
    if (result === 'filled' || this.disposed || !this.desk?.copy(question))
      return
    this.choices?.close(true)
    this.postToStage({ v: 1, type: 'bubble.show', text: result === 'draft' ? QUESTION_DRAFT_TEXT : QUESTION_COPIED_TEXT })
  }

  private reportChatOpen(opened: boolean): void {
    this.deps.logger.info(logLine('chat-open', { opened }))
    if (!opened) {
      this.choices?.close(true)
      this.postToStage({ v: 1, type: 'bubble.show', text: CHAT_NOT_FOUND_TEXT })
    }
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

  /** Looks at the official window on a timer for as long as the layer runs. */
  private watchOfficial(): void {
    if (this.officialTimer !== undefined || this.disposed)
      return
    this.officialTimer = this.deps.clock.setTimeout(this.guard('official-watch', () => {
      this.officialTimer = undefined
      this.enforceOfficial()
      this.watchOfficial()
    }), OFFICIAL_WATCH_MS)
  }

  /**
   * Hides the official character window when it is seen. It does so while the own window is up and should be
   * seen, and, once the official window was hidden, also while she is hidden by a command.
   */
  private enforceOfficial(): void {
    if (this.disposed || !this.stageReady)
      return
    if (!this.effectiveVisible() && !this.hider.isHiding)
      return
    const now = this.deps.clock.now()
    this.officialSince ??= now
    const late = now - this.officialSince >= OFFICIAL_SEARCH_MS
    if (this.hider.hide({ silent: true, titledOnly: late })) {
      this.checkHiddenWindow()
      return
    }
    if (!late)
      return
    // A main window that is not shown, as with `--start-hidden`, leaves nothing to hide and says nothing.
    if (this.deps.officialProbe?.mainWindow()?.visible)
      this.airiCheck.set('character-window', 'bad')
    if (this.officialMissLogged)
      return
    this.officialMissLogged = true
    this.deps.logger.warn(logLine('official-window-not-found'))
  }

  /** The window that was hidden has to be the one of the official main page. Each hidden window is looked at once. */
  private checkHiddenWindow(): void {
    const hidden = this.hider.hiddenId
    if (hidden === this.checkedHidden)
      return
    const main = this.deps.officialProbe?.mainWindow()?.id
    // Without a main page there is nothing to compare with. It is looked at again on the next tick.
    if (this.deps.officialProbe && main === undefined)
      return
    this.checkedHidden = hidden
    this.airiCheck.set('character-window', main === undefined || main === hidden ? 'ok' : 'bad')
  }

  private handleDrag(window: StageWindowPort, phase: 'start' | 'move' | 'end', pointer: Point, time?: number, sway?: { vx: number, vy: number }): void {
    const now = this.deps.clock.now()
    if (phase === 'start') {
      // Before the window moves: where she is taken from.
      this.roaming?.dragStarted()
      const bounds = window.getBounds()
      this.stopDrag()
      // She is held by the collar of the carried pose: the window glides until that point is under the pointer.
      this.drag.start(pointer, { x: bounds.x, y: bounds.y }, now, this.poses.grip, time)
      this.dragFrame = bounds
      this.dragPointer = pointer
      this.lastDragReportAt = Number.NEGATIVE_INFINITY
      this.gate?.setDragging(true)
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: ACTIVE_TICK_HZ })
      this.callBody({ v: 1, type: 'body.grab', x: pointer.x, y: pointer.y, windowX: bounds.x, windowY: bounds.y })
      this.setMotion('held')
      if (this.drag.gliding)
        this.glide(window)
      return
    }
    if (phase === 'move') {
      const origin = this.drag.move(pointer, now, time)
      if (origin) {
        this.dragPointer = pointer
        this.moveDragged(window, origin, pointer)
        this.reportDrag(window, pointer, now)
        this.waitForStill()
      }
      return
    }
    this.clearDragTimers()
    const release = this.drag.end(pointer, now, time)
    this.dragPointer = undefined
    this.gate?.setDragging(false)
    // Without a body process nobody throws her. She stays where the pointer left her.
    if (!this.supervisor)
      this.setMotion('standing')
    if (!release)
      return
    this.moveDragged(window, release.position, pointer)
    this.dragFrame = undefined
    const placed = window.getBounds()
    const velocity = withSway(release.velocity, sway, THROW_SPEED)
    this.roaming?.released(Math.hypot(velocity.x, velocity.y))
    this.callBody({
      v: 1,
      type: 'body.release',
      vx: velocity.x,
      vy: velocity.y,
      windowX: placed.x,
      windowY: placed.y,
      x: pointer.x,
      y: pointer.y,
    })
  }

  /**
   * While she is held, the body process gets the pointer and the window (to look for a seat), and the stage gets the
   * speed of the pointer (for the sway). Both at most about 60 times a second, and the stage at most every 33 ms.
   */
  private reportDrag(window: StageWindowPort, pointer: Point, now: number): void {
    if (!this.reportPlace(window, pointer, now))
      return
    if (now - this.lastHeldMotionAt >= AIR_MOTION_INTERVAL_MS) {
      this.lastHeldMotionAt = now
      const speed = this.drag.speed(now)
      this.swaying = speed.x !== 0 || speed.y !== 0
      this.setMotion('held', speed.x, speed.y)
    }
  }

  /** Sends the pointer and the window to the body process. It returns `false` when the last time is too near. */
  private reportPlace(window: StageWindowPort, pointer: Point, now: number): boolean {
    if (now - this.lastDragReportAt < DRAG_REPORT_INTERVAL_MS)
      return false
    this.lastDragReportAt = now
    const bounds = window.getBounds()
    this.supervisor?.send({ v: 1, type: 'body.drag', x: pointer.x, y: pointer.y, windowX: bounds.x, windowY: bounds.y })
    return true
  }

  /** A pointer that stays sends nothing, so the window goes on to the grip point on a timer. */
  private glide(window: StageWindowPort): void {
    this.glideTimer = this.deps.clock.setTimeout(this.guard('drag-glide', () => {
      this.glideTimer = undefined
      const pointer = this.dragPointer
      if (this.disposed || window !== this.window || !pointer)
        return
      const now = this.deps.clock.now()
      const origin = this.drag.follow(now)
      if (origin && this.moveDragged(window, origin, pointer))
        this.reportPlace(window, pointer, now)
      if (this.drag.gliding)
        this.glide(window)
    }), GLIDE_TICK_MS)
  }

  /** When the pointer stops, the stage is told a speed of zero, so the body comes back upright. */
  private waitForStill(): void {
    this.clearTimer(this.stillTimer)
    this.stillTimer = this.deps.clock.setTimeout(this.guard('drag-still', () => {
      this.stillTimer = undefined
      if (!this.drag.active || !this.swaying)
        return
      this.swaying = false
      this.setMotion('held', 0, 0)
    }), STILL_AFTER_MS)
  }

  private clearDragTimers(): void {
    this.clearTimer(this.glideTimer)
    this.clearTimer(this.stillTimer)
    this.glideTimer = undefined
    this.stillTimer = undefined
    this.swaying = false
  }

  private stopDrag(): void {
    this.clearDragTimers()
    this.drag.cancel()
    this.dragPointer = undefined
    this.dragFrame = undefined
  }

  /**
   * Moves the window during a drag. It returns whether a new place was asked for. The window is not read for
   * this: only the drag moves it, and the size of it does not change.
   */
  private moveDragged(window: StageWindowPort, origin: Point, pointer: Point): boolean {
    const frame = this.dragFrame ?? window.getBounds()
    const x = Math.round(origin.x)
    const y = Math.max(Math.round(origin.y), this.dragTop({ ...frame, x }, pointer))
    const moved = x !== frame.x || y !== frame.y
    this.dragFrame = { ...frame, x, y }
    if (moved)
      window.setBounds(this.dragFrame)
    return moved
  }

  /**
   * The highest place of a dragged window: the top of the display of the pointer. A panel window can go above
   * the screen, where her head and the line of the seat are not seen. A display with another one above it has
   * no such limit, so she can be carried up to that one.
   */
  private dragTop(frame: Rect, pointer: Point): number {
    const displays = this.deps.display.getDisplayBounds?.() ?? []
    const display = displays.find(bounds => containsPoint([bounds], pointer))
    if (!display)
      return Number.NEGATIVE_INFINITY
    // The room at the sides of the window has nothing of her in it.
    const inner = frameIn(frame)
    const above = displays.some(other => other.y + other.height <= display.y + 1
      && other.x < frame.x + inner.x + inner.width && frame.x + inner.x < other.x + other.width)
    return above ? Number.NEGATIVE_INFINITY : display.y
  }

  /** Moves the window. It returns whether the place changed. */
  private moveWindow(window: StageWindowPort, origin: Point): boolean {
    const bounds = window.getBounds()
    const x = Math.round(origin.x)
    const y = Math.round(origin.y)
    if (x === bounds.x && y === bounds.y)
      return false
    window.setBounds({ ...bounds, x, y })
    return true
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

  private postToStage(message: StageInbound): void {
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
  private get quiet(): boolean {
    return this.quietReasons.size > 0 || this.deskQuiet.size > 0
  }

  /** A quiet reason that is not a game. osu! goes on in a game, and in nothing else. */
  private get quietBesidesGame(): boolean {
    return [...this.quietReasons, ...this.deskQuiet].some(reason => reason !== 'game')
  }

  // ---------------------------------------------------------------------------
  // The reaction to the official app
  // ---------------------------------------------------------------------------

  private clearSpeechTimer(): void {
    if (this.speechTimer !== undefined)
      this.deps.clock.clearTimeout(this.speechTimer)
    this.speechTimer = undefined
    this.speechSource = undefined
    this.director.setSpeaking(false)
  }

  private clearFaceTimers(): void {
    for (const timer of this.faceTimers.splice(0))
      this.deps.clock.clearTimeout(timer)
  }

  /** The face of an answer. A later one of the same answer comes after `afterMs`. */
  private answerFace(name: FaceName, afterMs: number | undefined, deferredFirst = false): void {
    const show = () => {
      // A cancelled timer or a face declined by the director must not start a gap.
      const now = this.deps.clock.now()
      if (deferredFirst && !canStartFace(this.reaction, name, now))
        return
      const played = this.director.play({ face: name }, PRIORITY.desktop)
      if (played && deferredFirst) {
        this.reaction.lastFaceAt = now
        this.reaction.lastFace = name
      }
    }
    if (afterMs === undefined)
      show()
    else
      this.faceTimers.push(this.deps.clock.setTimeout(this.guard('answer-face', () => void show()), afterMs))
  }

  /**
   * Stops the mouth and forgets the turn. A bubble that is shown goes on until its time ends.
   * With `keepControlSpeech`, a mouth that a `speak` command started goes on.
   */
  private resetReaction(keepControlSpeech = false): void {
    this.reaction = freshReactionState()
    this.clearFaceTimers()
    this.reader?.cancel()
    if (keepControlSpeech && this.speechSource === 'control')
      return
    this.clearSpeechTimer()
    if (this.stageReady && this.window && !this.window.isDestroyed())
      this.postToStage({ v: 1, type: 'speech.stop' })
  }

  private runReaction(steps: readonly ReactionStep[], source: 'answer' | 'control' = 'answer'): void {
    for (const step of steps) {
      switch (step.kind) {
        case 'expression':
          this.answerFace(step.name, step.afterMs, step.deferredFirst)
          break
        case 'trigger':
          if (step.afterMs === undefined)
            this.director.trigger(step.name)
          else
            this.faceTimers.push(this.deps.clock.setTimeout(this.guard('answer-wait', () => void this.director.trigger(step.name)), step.afterMs))
          break
        case 'bubble':
          this.postToStage({ v: 1, type: 'bubble.show', text: step.text, ttlMs: step.ttlMs })
          break
        case 'speech':
          this.postToStage({ v: 1, type: 'speech.start', durationMs: step.durationMs })
          // The stage stops the mouth by itself at the end. This stop is for the case that it misses it.
          this.clearSpeechTimer()
          this.speechSource = source
          this.director.setSpeaking(true)
          this.speechTimer = this.deps.clock.setTimeout(() => {
            this.speechTimer = undefined
            this.speechSource = undefined
            this.director.setSpeaking(false)
            this.postToStage({ v: 1, type: 'speech.stop' })
          }, step.durationMs)
      }
    }
  }

  private handleAssistantMessage({ text, id }: AssistantMessage): void {
    if (this.disposed || this.quiet || !this.window)
      return
    // Only counts and names go to the log. The text does not.
    const steps = planAnswer(this.reaction, text, this.deps.clock.now())
    this.deps.logger.info(logLine('chat-message', {
      chars: text.length,
      repeated: steps.length === 0,
      face: steps.find(step => step.kind === 'expression')?.name ?? 'none',
    }))
    if (steps.length === 0)
      return
    this.director.attend()
    this.clearFaceTimers()
    // The same answer is read one time. It is shown as before, and the reading that may run is left alone.
    if (this.reader?.repeated(id)) {
      this.runReaction(this.speech?.speaking ? steps.filter(step => step.kind !== 'speech') : steps)
      return
    }
    // A new answer: the reading of the old one stops.
    this.reader?.cancel()
    const bubble = steps.find(step => step.kind === 'bubble')?.text
    if (!this.reader || bubble === undefined || !this.mayRead()) {
      this.runReaction(steps)
      return
    }
    // Her mouth goes with the real sound, and not with the guess from the characters.
    if (this.speechSource === 'answer') {
      this.clearSpeechTimer()
      this.postToStage({ v: 1, type: 'speech.stop' })
    }
    this.runReaction(steps.filter(step => step.kind !== 'speech'))
    this.reader.read(bubble, text, () => {
      if (!this.disposed && !this.quiet)
        this.runReaction(steps.filter(step => step.kind === 'speech'))
    })
  }

  private handleToolCall(): void {
    if (this.disposed || this.quiet || !this.window)
      return
    // A tool call is a part of a new turn.
    this.reader?.cancel()
    this.director.attend()
    const steps = planToolCall(this.reaction, this.deps.clock.now())
    this.deps.logger.info(logLine('chat-tool-call', { shown: steps.length > 0 }))
    this.runReaction(steps)
    if (steps.length > 0)
      this.director.trigger('think')
  }

  private effectiveVisible(): boolean {
    return this.wantVisible && !this.hiddenByQuiet
  }

  private applyVisibility(window: StageWindowPort): void {
    if (!this.stageReady)
      return
    const visible = this.effectiveVisible()
    if (!visible)
      this.activeMenu = undefined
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

  /**
   * Runs one command. It returns `false` when there is no window that can carry it out now. A command for a
   * window that still loads is kept: the page gets it, or its effect, when it is ready.
   */
  private handleCommand(command: ControlCommand): boolean | SilentReason | FacingRefusal | ShowBlocked {
    const window = this.window
    if (this.disposed || !window || window.isDestroyed())
      return false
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

  private runCommand(window: StageWindowPort, command: ControlCommand, quietReason?: string): void {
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
  private answerMute(muted: boolean): void {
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
      if (!keepFace)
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
  private setDeskQuiet(reason: DeskQuietReason, on: boolean): void {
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
  private act(name: string): void {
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

  /** The watch of Raycast serves two things: the applications that it opens, and its panel. */
  private startAppWatch(): void {
    if (this.speech?.wantsAppWatch || this.greeting?.enabled)
      this.supervisor?.send({ v: 1, type: 'body.app-watch', on: true })
  }

  private useInputPanel(window: StageWindowPort): void {
    window.useInputPanel?.(message => this.supervisor?.send(message))
  }

  /** Sends a call to the body and drops the answer if it is late. The main layer never waits for it. */
  private callBody(message: BodyInbound): void {
    void this.supervisor?.call(message, answer => answer.type === 'body.frame')
  }

  private handleFrame(frame: Extract<BodyOutbound, { type: 'body.frame' }>): void {
    // The reason is kept even when the frame does not move the window.
    if (frame.fell)
      this.falls = [...this.falls, { at: new Date().toISOString(), reason: frame.fell }].slice(-FALL_LOG_SIZE)
    this.fullscreen = frame.fullscreen === true
    const window = this.window
    if (!window || window.isDestroyed() || this.drag.active)
      return
    // The frame position is the top left corner of the window. The scale is the one of the last `size`.
    this.moveWindow(window, { x: frame.x, y: frame.y })
    // She keeps her balance on a window that moves. A quiet character adds nothing.
    if (frame.jolt && !this.calmFlag().calm)
      this.postToStage({ v: 1, type: 'motion.jolt', vx: frame.jolt.vx, vy: frame.jolt.vy })
    if (frame.events.includes('landed'))
      this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
    this.showMotion(frame)
    // The window is at its new place: the stage gets the frame of the step that goes with it.
    this.showWalk(frame.walk)
    this.roaming?.frame(frame)
    if (frame.events.includes('ledge-gone'))
      this.director.ledgeGone()
    this.reactToFall(frame)
    this.showLines(frame.events)
    // The left side of the frame is kept, so that the file means the same for a window with any room at its sides.
    if (frame.standingOn.kind === 'dock') {
      const size = sizeForScale(this.scale)
      const left = frame.x + frameIn(size).x
      const centerY = frame.y + size.height / 2
      if (left !== this.savedDockX || centerY !== this.savedDockY) {
        this.savedDockX = left
        this.savedDockY = centerY
        this.queuePlacementSave()
      }
    }
  }

  /** Tells the stage how she walks now, and once that she no longer does. */
  private showWalk(walk: Extract<BodyOutbound, { type: 'body.frame' }>['walk']): void {
    if (walk)
      this.postToStage({ v: 1, type: 'walk.set', dir: walk.dir, phase: walk.phase, speed: walk.speed, loop: walk.loop, pace: walk.pace })
    else if (this.walking)
      this.postToStage({ v: 1, type: 'walk.set', dir: 0 })
    this.walking = walk !== undefined
  }

  /** The line of the seat goes on to the stage. The body process sends it only while she is held. */
  private handleHint(hint: Extract<BodyOutbound, { type: 'body.hint' }>): void {
    if (!this.drag.active && hint.state !== 'off')
      return
    this.postToStage({
      v: 1,
      type: 'seat.hint',
      state: hint.state,
      ...(hint.x1 === undefined ? {} : { x1: hint.x1 }),
      ...(hint.x2 === undefined ? {} : { x2: hint.x2 }),
      ...(hint.y === undefined ? {} : { y: hint.y }),
    })
  }

  private handleBodyRestarted(): void {
    const window = this.window
    if (!window || window.isDestroyed())
      return
    this.cancelDrag()
    this.showWalk(undefined)
    this.roaming?.bodyRestarted()
    this.fullscreen = false
    // The body does not know where it was. The window goes home on its display, and the body ticks slowly again.
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), window.getBounds())
    window.setBounds(homeBounds(area, this.scale))
    this.supervisor?.send({ v: 1, type: 'body.configure', tickHz: IDLE_TICK_HZ })
    this.lastWorldKey = undefined
    this.sendWorld()
    this.syncGame(true)
  }

  /** Hiding or losing the input panel can end a hold without a matching mouse up. */
  private cancelDrag(): boolean {
    if (!this.drag.active)
      return false
    this.stopDrag()
    this.gate?.setDragging(false)
    this.setMotion('standing')
    return true
  }

  /** Tells the body process the place it lives in: the screens, the window, and the drawn body in it. */
  private sendWorld(): void {
    const window = this.window
    const figure = this.figure
    if (!window || window.isDestroyed() || !figure || !this.supervisor)
      return
    const bounds = window.getBounds()
    const workArea = this.deps.display.getWorkArea()
    const workAreas = this.deps.display.getWorkAreas().slice(0, LIMITS.displays)
    const displayBounds = this.deps.display.getDisplayBounds?.().slice(0, LIMITS.displays)
    const displayRates = this.deps.display.getDisplayRates?.().slice(0, LIMITS.displays)
      .map(rate => Number.isFinite(rate) ? Math.max(0, Math.min(1000, rate)) : 0)
    const ownWindowId = window.nativeId?.()
    const message: BodyInbound = {
      v: 1,
      type: 'body.world',
      workArea: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height },
      // With one display `workArea` says it all.
      ...(workAreas.length > 1 ? { workAreas: workAreas.map(area => ({ x: area.x, y: area.y, width: area.width, height: area.height })) } : {}),
      ...(displayBounds?.length ? { displayBounds } : {}),
      ...(displayRates?.length ? { displayRates } : {}),
      windowWidth: bounds.width,
      windowHeight: bounds.height,
      windowX: bounds.x,
      windowY: bounds.y,
      figure: { x: figure.x, y: figure.y, width: figure.width, height: figure.height },
      ...(this.stride === undefined ? {} : { stride: this.stride }),
      ...(this.poses.sit ? { sit: { seatY: this.poses.sit.seatY, bottom: this.poses.sit.bottom } } : {}),
      ...(ownWindowId === undefined ? {} : { ownWindowId }),
    }
    // The window place is only for the first world. A later one that differs in nothing else is not sent again.
    const key = JSON.stringify({ ...message, windowX: 0, windowY: 0 })
    if (key === this.lastWorldKey)
      return
    this.lastWorldKey = key
    this.supervisor.send(message)
  }

  private get inGame(): boolean {
    return this.quietReasons.has('game') || this.deskQuiet.has('game') || this.accompany.inOsu
  }

  /** Keep the delay here so replacing a stage cannot shorten it. */
  private syncGameMouse(): void {
    if (!this.inGame) {
      if (this.mouseBlockedByGame && this.resumeMouseTimer === undefined) {
        this.resumeMouseTimer = this.deps.clock.setTimeout(this.guard('resume-mouse', () => {
          this.resumeMouseTimer = undefined
          this.mouseBlockedByGame = false
          this.gate?.setGame(false)
        }), 1000)
      }
      return
    }
    this.clearTimer(this.resumeMouseTimer)
    this.resumeMouseTimer = undefined
    if (this.mouseBlockedByGame)
      return
    this.mouseBlockedByGame = true
    this.gate?.setGame(true)
    const held = this.cancelDrag()
    if (held)
      this.sendHome()
    if (held || this.activeMenu !== undefined) {
      this.activeMenu = undefined
      // No bounds resets the native press and cancels AppKit menu tracking.
      const windowId = this.window?.nativeId?.()
      if (windowId)
        this.supervisor?.send({ v: 1, type: 'body.input-panel', windowId, ignore: true })
    }
  }

  /** Tells the body process whether a game is in front. `force` sends it again, for a new process. */
  private syncGame(force = false): void {
    const game = this.quietReasons.has('game') || this.deskQuiet.has('game')
    // A new process starts without a game, so `force` only matters when a game is on.
    if (game === this.game && !(force && game))
      return
    this.game = game
    this.supervisor?.send({ v: 1, type: 'body.game', on: game })
  }

  /** Shows the pose for what the body does: held, sitting, in the air, landing, or standing. */
  private setMotion(
    state: 'standing' | 'held' | 'sitting' | 'air' | 'landing',
    vx?: number,
    vy?: number,
    board = false,
    impact?: Extract<BodyOutbound, { type: 'body.frame' }>['impact'],
    eta?: number,
    own = false,
  ): void {
    this.motion = state === 'landing' ? 'standing' : state
    // The stage ends a walk by itself when she does anything but stand.
    if (this.motion !== 'standing')
      this.walking = false
    this.board = state === 'sitting' && board
    this.director.motion(state satisfies BodyState, vx, vy, impact, own)
    this.postToStage({
      v: 1,
      type: 'motion.set',
      state,
      ...(vx === undefined ? {} : { vx }),
      ...(vy === undefined ? {} : { vy }),
      ...(state === 'sitting' ? { board } : {}),
      ...(impact === undefined ? {} : { impact }),
      ...(eta === undefined ? {} : { eta }),
      ...this.calmFlag(),
    })
    // Held and in the air, she does not move to a song.
    this.accompany.refresh()
  }

  /** Quiet, a game, do-not-disturb, and hidden: the stage adds nothing of its own to a throw or to a seat. */
  private calmFlag(): { calm?: true } {
    return this.quiet || !this.effectiveVisible() ? { calm: true } : {}
  }

  private showMotion(frame: Extract<BodyOutbound, { type: 'body.frame' }>): void {
    if (frame.standingOn.kind === 'air') {
      const now = this.deps.clock.now()
      // A hit is not held back: it comes in one frame only.
      if (frame.impact || this.motion !== 'air' || now - this.lastAirMotionAt >= AIR_MOTION_INTERVAL_MS) {
        this.lastAirMotionAt = now
        this.setMotion('air', frame.vx, frame.vy, false, frame.impact, frame.eta, frame.own)
      }
      return
    }
    if (frame.sitting) {
      // She sits on a window that she was put on by hand. The sit pose shows, and the board when she sits below the edge.
      if (this.motion !== 'sitting' || this.board !== frame.sitting.below)
        this.setMotion('sitting', undefined, undefined, frame.sitting.below, undefined, undefined, frame.own)
      return
    }
    if (frame.impact?.kind === 'land') {
      this.setMotion('landing', undefined, undefined, false, frame.impact, undefined, frame.own)
      return
    }
    // Sitting does not come from the air: a window that closes under her, a game, or a restart of the body ends it here.
    if (this.motion !== 'standing')
      this.setMotion(frame.events.includes('landed') ? 'landing' : 'standing', undefined, undefined, false, undefined, undefined, frame.own)
  }

  /** The window under her feet is gone, or it shook her off. She is startled or angry, with or without a line. */
  private reactToFall(frame: { events: readonly string[], standingOn: { kind: string } }): void {
    // A move to the Dock also leaves the window. That is no fall.
    if (frame.events.includes('left-window') && frame.standingOn.kind !== 'dock')
      this.director.trigger(frame.events.includes('pushed') ? 'shakenOff' : 'windowClosed')
  }

  /** The line of a window that closed or shook her off. The body process picks the one time in three. */
  private showLines(events: readonly string[]): void {
    if (this.quiet)
      return
    if (events.includes('say-close')) {
      if (!this.publish('fell'))
        this.postToStage({ v: 1, type: 'bubble.show', text: LINE_CLOSE })
      this.director.trigger('windowClosed')
    }
    if (events.includes('say-shake')) {
      if (!this.publish('shake'))
        this.postToStage({ v: 1, type: 'bubble.show', text: LINE_SHAKE })
      this.director.trigger('shakenOff')
    }
  }

  // ---------------------------------------------------------------------------
  // What is kept between two runs, and what makes her go back to the Dock
  // ---------------------------------------------------------------------------

  private startBounds(): Rect {
    const primary = this.deps.display.getWorkArea()
    if (this.savedDockX === undefined)
      return homeBounds(primary, this.scale)
    const area = workAreaForDock(this.deps.display.getWorkAreas(), primary, this.scale, this.savedDockX, this.savedDockY)
    return dockBounds(area, this.scale, this.savedDockX)
  }

  private async loadPlacement(): Promise<void> {
    const store = this.deps.placement
    if (!store)
      return
    const saved = await loadPlacement(store.path, this.deps.readText)
    if (!saved)
      return
    this.scale = saved.scale
    this.savedDockX = saved.dockX
    this.savedDockY = saved.dockY
    this.writtenPlacement = encodePlacement(saved)
  }

  private queuePlacementSave(): void {
    if (!this.deps.placement || this.disposed)
      return
    this.placementDirty = true
    if (this.placementTimer !== undefined)
      this.deps.clock.clearTimeout(this.placementTimer)
    this.placementTimer = this.deps.clock.setTimeout(() => {
      this.placementTimer = undefined
      this.flushPlacement()
    }, PLACEMENT_SAVE_DELAY_MS)
  }

  private flushPlacement(): void {
    const store = this.deps.placement
    if (!store)
      return
    if (this.placementTimer !== undefined) {
      this.deps.clock.clearTimeout(this.placementTimer)
      this.placementTimer = undefined
    }
    // Without a change of its own, the layer leaves the file alone. A layer that did not get the body never has one.
    if (!this.placementDirty)
      return
    this.placementDirty = false
    const text = encodePlacement({ scale: this.scale, dockX: this.savedDockX, dockY: this.savedDockY })
    if (text === this.writtenPlacement)
      return
    this.writtenPlacement = text
    store.writeText(store.path, text).catch((error: unknown) => {
      this.writtenPlacement = undefined
      this.placementDirty = true
      this.deps.logger.warn(logLine('placement-save-failed', { error: errorName(error) }))
    })
  }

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
