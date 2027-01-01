import type { Logger, Rect } from './ports'

import { logLine } from './ports'

/** What the hider can see and do with one window of the official app. */
export interface OfficialWindow {
  readonly id: number
  isVisible: () => boolean
  isAlwaysOnTop: () => boolean
  /** True for the window that has the title of the official character window. It is read here and never logged or sent. */
  hasCharacterTitle: () => boolean
  /** True for a window that shows a chat page of the official app. It is read here and never logged or sent. */
  isChatPage: () => boolean
  /** True for the window that has the keyboard focus. */
  isFocused?: () => boolean
  /** A count that grows with each focus. It is `undefined` for a window that was not seen with the focus. */
  focusedAt?: () => number | undefined
  /** Puts the window in front of the user with the focus. Without it `show` is used. */
  bringToFront?: () => void
  hide: () => void
  show: () => void
  /** Shows the window and does not take the focus. Without it `show` is used. */
  showInactive?: () => void
  /** With the opacity, a window that the official app shows again is not seen before it is hidden again. */
  getOpacity?: () => number
  setOpacity?: (opacity: number) => void
  getBounds?: () => Rect
  setBounds?: (bounds: Rect) => void
  /** The frames that the page of the window draws in a short time. It is `undefined` when they cannot be read. */
  countFrames?: () => Promise<number | undefined>
  isDestroyed: () => boolean
}

/**
 * The routes of the chat windows of the official app (v0.16.2 and v0.17.3): `#/chat` of the normal chat window and
 * `#/chat-floating` of the floating one. Its third chat mode, the full-screen one, is inside the character
 * window and has no window of its own.
 */
const CHAT_ROUTE = /#\/(chat(?:-floating)?)(?:[/?]|$)/

export function chatRoute(url: string): string | undefined {
  return CHAT_ROUTE.exec(url)?.[1]
}

export function isChatUrl(url: string): boolean {
  return chatRoute(url) !== undefined
}

/**
 * A page that knows that it is hidden draws no frame in the time of the count, or one. A page that draws at the
 * rate of a screen draws many more than this.
 */
const STILL_FRAMES = 5
/** The most times that the size is changed after one hide. */
const MAX_NUDGES = 3

/**
 * Picks the official character window among the windows of the official app.
 *
 * The character window floats above the others. If more than one such window is visible,
 * the one with the character title is taken. If the choice is still not one window, none is
 * taken: hiding the wrong window, such as the settings, is worse than showing both
 * characters. The official `--start-hidden` switch is the other half of the way.
 */
export function pickCharacterWindow(windows: readonly OfficialWindow[], options: { titledOnly?: boolean } = {}): OfficialWindow | undefined {
  const floating = windows.filter(window => !window.isDestroyed() && window.isVisible() && window.isAlwaysOnTop() && !window.isChatPage())
  if (floating.length === 1 && !options.titledOnly)
    return floating[0]
  const titled = floating.filter(window => window.hasCharacterTitle())
  return titled.length === 1 ? titled[0] : undefined
}

/**
 * Picks the official chat window among the windows that show a chat page. The window that the hider hid is
 * left out.
 *
 * With more than one, the one in use is taken: the one with the focus, else one that is on the screen, else
 * the one that had the focus last. When none of this tells them apart, there is no answer, and the caller
 * says so in the bubble.
 */
export function pickChatWindow(windows: readonly OfficialWindow[], exclude?: OfficialWindow): OfficialWindow | undefined {
  const chats = windows.filter(window => window !== exclude && !window.isDestroyed() && window.isChatPage())
  if (chats.length <= 1)
    return chats[0]
  const focused = chats.filter(window => window.isFocused?.())
  if (focused.length === 1)
    return focused[0]
  const visible = chats.filter(window => window.isVisible())
  const pool = visible.length > 0 ? visible : chats
  if (pool.length === 1)
    return pool[0]
  let last: OfficialWindow | undefined
  for (const window of pool) {
    const at = window.focusedAt?.()
    if (at !== undefined && (last === undefined || at > (last.focusedAt?.() ?? 0)))
      last = window
  }
  return last
}

/**
 * Hides the official character window and shows it again.
 *
 * The chat and the voice of the official app run in other places and go on. Only the
 * window that this class hid is shown again, and only if it still exists.
 *
 * The official app can show the window again by itself, for example when it is opened a second time. So
 * `hide` is meant to be called again and again: it hides the same window each time that it is visible. While
 * the window is hidden, its opacity is zero, so it is not seen in the moment before the next call.
 *
 * The page of a hidden window can go on drawing, which takes time of the graphics processor (AIRI 0.16.2 on
 * macOS). A change of the size stops that. So after each hide the width is made one larger and set back, and
 * after a moment the frames of the page are counted. The page itself is not paused: its chat and voice go on.
 */
export class OfficialWindowHider {
  private hidden: OfficialWindow | undefined
  /** The window that was hidden before the last `restore`. It is taken again before any other. */
  private known: OfficialWindow | undefined
  private opacity = 1
  /** Grows with each hide and each restore. A frame check that was started before stops. */
  private frameCheck = 0

  constructor(
    private readonly listWindows: () => readonly OfficialWindow[],
    private readonly logger: Logger,
  ) {}

  get isHiding(): boolean {
    return this.hidden !== undefined
  }

  /** The id of the window that is hidden now. */
  get hiddenId(): number | undefined {
    return this.hidden?.id
  }

  /**
   * `silent` leaves out the log line when no window is found, for a try that is repeated. With `titledOnly`,
   * a window that was not hidden before is taken only when it has the character title.
   */
  hide(options: { silent?: boolean, titledOnly?: boolean } = {}): boolean {
    if (this.hidden) {
      if (!this.hidden.isDestroyed()) {
        this.hideAgain(this.hidden)
        return true
      }
      this.hidden = undefined
    }
    const known = this.known && !this.known.isDestroyed() && this.known.isVisible() ? this.known : undefined
    const target = known ?? pickCharacterWindow(this.listWindows(), options)
    if (!target) {
      if (!options.silent)
        this.logger.warn(logLine('official-window-not-found'))
      return false
    }
    try {
      this.opacity = target.getOpacity?.() ?? 1
      target.setOpacity?.(0)
      target.hide()
      this.hidden = target
      this.known = target
      this.logger.info(logLine('official-window-hidden'))
      this.stopDrawing(target)
      return true
    }
    catch {
      this.putBackOpacity(target)
      this.logger.warn(logLine('official-window-hide-failed'))
      return false
    }
  }

  private hideAgain(window: OfficialWindow): void {
    try {
      if (!window.isVisible())
        return
      // The official app may have set the opacity too when it showed the window.
      window.setOpacity?.(0)
      window.hide()
      this.logger.info(logLine('official-window-hidden-again'))
      this.stopDrawing(window)
    }
    catch {
      this.logger.warn(logLine('official-window-hide-failed'))
    }
  }

  /** Called once after each hide, never for a window that was hidden already, so the checks do not pile up. */
  private stopDrawing(window: OfficialWindow): void {
    const check = ++this.frameCheck
    this.nudgeSize(window)
    void this.checkFrames(window, check).catch(() => {
      this.logger.warn(logLine('official-window-frame-check-failed'))
    })
  }

  /** Makes the window one wider and sets the old bounds again at once. */
  private nudgeSize(window: OfficialWindow): void {
    try {
      const bounds = window.getBounds?.()
      if (!bounds || !window.setBounds)
        return
      try {
        window.setBounds({ ...bounds, width: bounds.width + 1 })
      }
      finally {
        window.setBounds(bounds)
      }
    }
    catch {
      this.logger.warn(logLine('official-window-resize-failed'))
    }
  }

  /** Changes the size again while the page still draws, or while this cannot be read. */
  private async checkFrames(window: OfficialWindow, check: number): Promise<void> {
    if (!window.countFrames)
      return
    for (let nudges = 1; ; nudges += 1) {
      const frames = await window.countFrames()
      // A later hide has its own check. A window that is shown or gone is left alone.
      if (check !== this.frameCheck || window.isDestroyed() || window.isVisible())
        return
      if (frames !== undefined && frames <= STILL_FRAMES)
        return
      if (nudges >= MAX_NUDGES)
        break
      this.nudgeSize(window)
    }
    this.logger.warn(logLine('official-window-still-drawing'))
  }

  private putBackOpacity(window: OfficialWindow): void {
    try {
      window.setOpacity?.(this.opacity)
    }
    catch {
      // The window is gone already.
    }
  }

  /** Brings the official chat window to the front. It returns `false` when there is none that can be picked. */
  openChat(): boolean {
    const target = pickChatWindow(this.listWindows(), this.hidden)
    if (!target)
      return false
    try {
      if (target.bringToFront)
        target.bringToFront()
      else
        target.show()
      return true
    }
    catch {
      this.logger.warn(logLine('official-chat-show-failed'))
      return false
    }
  }

  restore(): void {
    const target = this.hidden
    this.hidden = undefined
    this.frameCheck += 1
    if (!target)
      return
    try {
      if (!target.isDestroyed()) {
        this.putBackOpacity(target)
        if (target.showInactive)
          target.showInactive()
        else
          target.show()
      }
      this.logger.info(logLine('official-window-restored'))
    }
    catch {
      this.logger.warn(logLine('official-window-restore-failed'))
    }
  }
}
