import type { ScreenSpot } from './screen-size'
import type { BodyInbound } from '../shared'
import type { Point, Rect } from './ports'

/**
 * The options of the stage window, as plain data. The adapter passes them to `BrowserWindow`.
 *
 * - Transparent and without a frame, with no shadow, so only the body is seen.
 * - `show: false`: the window is shown by `showInactive` after the stage says it is ready.
 *   This is why it does not flash white, and why it does not take the focus.
 * - A panel joins all Spaces, including native full-screen Spaces, and cannot become key.
 * - The renderer has no Node, runs in a sandbox, and has a session of its own.
 */
export const STAGE_WINDOW_OPTIONS = Object.freeze({
  type: 'panel',
  show: false,
  frame: false,
  transparent: true,
  backgroundColor: '#00000000',
  hasShadow: false,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  skipTaskbar: true,
  focusable: false,
  // Without a frame and with this, macOS puts the window where it is asked to be, also above the menu bar.
  enableLargerThanScreen: true,
  alwaysOnTop: true,
  acceptFirstMouse: true,
  webPreferences: Object.freeze({
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    spellcheck: false,
    /** A session of its own, so the stage shares no permission or storage with the official windows. */
    partition: 'natsume-stage',
  }),
})

/** What the main layer needs from the stage window. The adapter makes one from a `BrowserWindow`. */
export interface StageWindowPort {
  readonly id: number
  /**
   * The number that the window server gives to the window. The body process looks for it in the window
   * list: it is there when the window is on the desktop in front of the user.
   */
  nativeId?: () => number | undefined
  /** The process id of the page in the window, for measuring what it costs. */
  processId?: () => number | undefined
  /** What the page of the window draws, as PNG. `undefined` when there is nothing to see. */
  capture?: () => Promise<Uint8Array | undefined>
  isDestroyed: () => boolean
  isVisible: () => boolean
  getBounds: () => Rect
  setBounds: (bounds: Rect) => void
  /** Shows the window and does not take the focus. */
  showInactive: () => void
  hide: () => void
  /** `true` lets a click go through the window. The window still sees the pointer move. */
  setIgnoreMouse: (ignore: boolean) => void
  /** Sends the text of one checked message to the stage. */
  postToStage: (json: string) => void
  close: () => void
  /** A raw message from the stage of this window only. A message from any other sender is not passed. */
  onStageMessage: (callback: (raw: unknown) => void) => void
  /** The renderer crashed or was killed. */
  onRendererGone: (callback: () => void) => void
  onClosed: (callback: () => void) => void
  /** Routes mouse input through the native panel while the body process is available. */
  useInputPanel?: (send: (message: Extract<BodyInbound, { type: 'body.input-panel' }>) => void) => void
}

export interface DisplayPort {
  /** The pointer in screen points. */
  getCursor: () => Point
  /** The work area of the main display, in screen points. */
  getWorkArea: () => Rect
  /** The work areas of all displays, in screen points. */
  getWorkAreas: () => Rect[]
  /** Full display rectangles in screen points. */
  getDisplayBounds?: () => Rect[]
  /** How often each display draws, in the order of `getDisplayBounds`. */
  getDisplayRates?: () => number[]
  /** All displays with a key for each. Without it the size is one for all of them. */
  getScreens?: () => ScreenSpot[]
}
