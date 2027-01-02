import type { AiriChatState } from '../shared'
import type { SessionGuardState } from './airi-session-guard'
import type { CreateSocket } from './channel-client'
import type { PowerEvent, SpawnWatch } from './desk'
import type { OfficialWindow } from './official-windows'
import type { Notice } from '../shared/desk'
import type { MovedItem } from './moved'
import type { Clock, Logger, Rect } from './ports'
import type { ChatFill } from './airi-chat'
import type { ChatReadingPorts } from './chat-reading'
import type { SettingsDeps } from './settings'
import type { DisplayPort, StageWindowPort } from './stage-window'
import type { SpawnChild } from './supervisor'
import type { SpawnListen } from './listen'
import type { SpawnVoice } from './voice-child'
import type { openControlSocket } from './control-socket'
import type { OfficialProbe } from './airi-check'

export const MENU_QUIET = 'menu'

/** The tick rates that the main layer asks of the body process. */
export const IDLE_TICK_HZ = 5
/** The air pose is sent at most this often, in milliseconds. The sway of a held body and the pointer for the seat use it too. */
export const AIR_MOTION_INTERVAL_MS = 33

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
  readText: (path: string) => Promise<string>
  socketPath: string
  /**
   * Tells which parts exist. The window does not open without the stage page and its preload
   * script. The body process starts only when its script exists, so a missing script does not
   * make a restart loop.
   */
  checkAssets: () => Promise<{ stage: boolean, body: boolean }>
  /** The folder of the version that runs, for `status`. */
  installFolder?: string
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
  /** Which parts run. The default is all of them. A spec names fewer, to try one alone. */
  parts?: ReadonlySet<MovedItem>
  /** Her voice and what goes with it. Without it, none of that runs. */
  voice?: {
    /** Tells whether the voice script and the player are there. */
    checkAssets: () => Promise<boolean>
    spawn: SpawnVoice
    settings?: { read: () => Promise<string>, write: (text: string) => Promise<void> }
  }
  /** The desktop watchers. Without it, or without the voice, they do not run. */
  desk?: {
    /** Tells whether the watch script is there. */
    checkAssets: () => Promise<boolean>
    spawn: SpawnWatch
    watchPower?: (callback: (event: PowerEvent) => void) => () => void
    watchScreens?: (callback: (ids: number[]) => void) => () => void
  }
  /** The settings and their window. Without it there are none. */
  settings?: SettingsDeps
  /** Reading an answer of the chat aloud (PRO-1585). It needs her voice. Without it there is only the bubble. */
  chatReading?: ChatReadingPorts
  /** Listening (the item `listen`). It needs her voice and the settings. */
  listen?: {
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
  /** Where the count of use is kept (PRO-1639), a folder that is not synced. Without it nothing is counted. */
  usage?: { dir: string }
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
    | { started: false, reason: 'stage-missing' | 'window-failed' }
