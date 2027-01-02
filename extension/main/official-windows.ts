import type { Logger } from './ports'

import { logLine } from './ports'

/** What the hider can see and do with one window of the official app. */
export interface OfficialWindow {
  readonly id: number
  isVisible: () => boolean
  /** True for the official main window, which is the character window. */
  isMainPage: () => boolean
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

/** On `globalThis`: the window that one version left hidden for the next. */
const LEFT_HIDDEN = Symbol.for('natsume.official-window-left-hidden')

type Left = typeof globalThis & { [LEFT_HIDDEN]?: { id: number, opacity: number } }

/**
 * Hides the official character window and shows it again.
 *
 * When the next version of the extension follows at once, the window stays as it is and `handOver` leaves a
 * note for it, in the same process. A window that was never shown, as with `--start-hidden`, has no note.
 *
 * The chat and the voice of the official app run in other places and go on. Only the
 * window that this class hid is shown again, and only if it still exists.
 *
 * The official app can show the window again by itself, for example when it is opened a second time. So
 * `hide` is meant to be called again and again: it hides the same window each time that it is visible. While
 * the window is hidden, its opacity is zero, so it is not seen in the moment before the next call.
 *
 * Nothing more is done to stop the drawing of the hidden page. The oldest supported version of the official app
 * is 0.17.3, where `hide()` is enough. On 0.16.2 such a page may go on drawing. The page itself is not paused:
 * its chat and voice go on.
 */
export class OfficialWindowHider {
  private hidden: OfficialWindow | undefined
  private opacity = 1

  constructor(
    private readonly listWindows: () => readonly OfficialWindow[],
    private readonly logger: Logger,
  ) {
    const left = (globalThis as Left)[LEFT_HIDDEN]
    delete (globalThis as Left)[LEFT_HIDDEN]
    if (!left)
      return
    this.hidden = listWindows().find(window => window.id === left.id && !window.isDestroyed() && window.isMainPage())
    this.opacity = left.opacity
  }

  /** Leaves the hidden window hidden, for the version that starts next to show it again one day. */
  handOver(): void {
    if (this.hidden && !this.hidden.isDestroyed())
      (globalThis as Left)[LEFT_HIDDEN] = { id: this.hidden.id, opacity: this.opacity }
    this.hidden = undefined
  }

  get isHiding(): boolean {
    return this.hidden !== undefined
  }

  /**
   * Hides the character window, if it is shown. A window that is not shown, as with `--start-hidden`, is not
   * taken, so that `restore` does not show it.
   */
  hide(): boolean {
    if (this.hidden) {
      if (!this.hidden.isDestroyed()) {
        this.hideAgain(this.hidden)
        return true
      }
      this.hidden = undefined
    }
    const target = this.listWindows().find(window => !window.isDestroyed() && window.isVisible() && window.isMainPage())
    if (!target)
      return false
    try {
      this.opacity = target.getOpacity?.() ?? 1
      target.setOpacity?.(0)
      target.hide()
      this.hidden = target
      this.logger.info(logLine('official-window-hidden'))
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
    }
    catch {
      this.logger.warn(logLine('official-window-hide-failed'))
    }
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
