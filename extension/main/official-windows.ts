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
 * Picks the official chat window among the windows that show a chat page. The window that the hider took is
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
 * Keeps the official character window off the screen, and gives it back.
 *
 * When the next version of the extension follows at once, the window stays as it is and `handOver` leaves a
 * note for it, in the same process.
 *
 * The chat and the voice of the official app run in other places and go on. The window gets the opacity 0 as soon
 * as it is known, also before it is shown, so that it is not seen in the moment in which it comes up. It is shown
 * again only if this class hid it while it was on the screen: one that was started hidden, as with
 * `--start-hidden`, stays hidden.
 *
 * The official app can show the window again by itself, for example when it is opened a second time. So
 * `hide` is meant to be called again and again: it hides the same window each time that it is visible.
 *
 * Nothing more is done to stop the drawing of the hidden page. The oldest supported version of the official app
 * is 0.17.3, where `hide()` is enough. On 0.16.2 such a page may go on drawing. The page itself is not paused:
 * its chat and voice go on.
 */
export class OfficialWindowHider {
  private taken: OfficialWindow | undefined
  /** It was on the screen and was hidden here. */
  private hidden = false
  private opacity = 1

  constructor(
    private readonly listWindows: () => readonly OfficialWindow[],
    private readonly logger: Logger,
  ) {
    const left = (globalThis as Left)[LEFT_HIDDEN]
    delete (globalThis as Left)[LEFT_HIDDEN]
    if (!left)
      return
    this.taken = listWindows().find(window => window.id === left.id && !window.isDestroyed() && window.isMainPage())
    this.hidden = true
    this.opacity = left.opacity
  }

  /** Leaves the hidden window hidden, for the version that starts next to show it again one day. */
  handOver(): void {
    if (this.taken && this.hidden && !this.taken.isDestroyed()) {
      (globalThis as Left)[LEFT_HIDDEN] = { id: this.taken.id, opacity: this.opacity }
      this.taken = undefined
    }
    // One that was only made transparent has no note: the next version takes it as it finds it.
    this.restore()
  }

  get isHiding(): boolean {
    return this.taken !== undefined && this.hidden
  }

  /** Takes the character window, and hides it if it is on the screen. It returns `isHiding`. */
  hide(): boolean {
    if (this.taken?.isDestroyed())
      this.taken = undefined
    try {
      if (!this.taken) {
        const found = this.listWindows().find(window => !window.isDestroyed() && window.isMainPage())
        if (!found)
          return false
        this.opacity = found.getOpacity?.() ?? 1
        this.taken = found
        this.hidden = false
      }
      // The official app may have set the opacity too when it showed the window.
      this.taken.setOpacity?.(0)
      if (this.taken.isVisible()) {
        this.taken.hide()
        this.logger.info(logLine(this.hidden ? 'official-window-hidden-again' : 'official-window-hidden'))
        this.hidden = true
      }
    }
    catch {
      this.logger.warn(logLine('official-window-hide-failed'))
    }
    return this.isHiding
  }

  /** Brings the official chat window to the front. It returns `false` when there is none that can be picked. */
  openChat(): boolean {
    const target = pickChatWindow(this.listWindows(), this.taken)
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
    const target = this.taken
    this.taken = undefined
    if (!target)
      return
    try {
      if (target.isDestroyed())
        return
      target.setOpacity?.(this.opacity)
      if (!this.hidden)
        return
      if (target.showInactive)
        target.showInactive()
      else
        target.show()
      this.logger.info(logLine('official-window-restored'))
    }
    catch {
      this.logger.warn(logLine('official-window-restore-failed'))
    }
  }
}
