import type { Logger } from './ports'

import { logLine } from './ports'

/** What the hider can see and do with one window of the official app. */
export interface OfficialWindow {
  readonly id: number
  isVisible: () => boolean
  isAlwaysOnTop: () => boolean
  /** True for the window that has the title of the official character window. It is read here and never logged or sent. */
  hasCharacterTitle: () => boolean
  /** True for a window that shows the chat page of the official app. It is read here and never logged or sent. */
  isChatPage: () => boolean
  hide: () => void
  show: () => void
  isDestroyed: () => boolean
}

/**
 * Picks the official character window among the windows of the official app.
 *
 * The character window floats above the others. If more than one such window is visible,
 * the one with the character title is taken. If the choice is still not one window, none is
 * taken: hiding the wrong window, such as the settings, is worse than showing both
 * characters. The official `--start-hidden` switch is the other half of the way.
 */
export function pickCharacterWindow(windows: readonly OfficialWindow[]): OfficialWindow | undefined {
  const floating = windows.filter(window => !window.isDestroyed() && window.isVisible() && window.isAlwaysOnTop())
  if (floating.length === 1)
    return floating[0]
  const titled = floating.filter(window => window.hasCharacterTitle())
  return titled.length === 1 ? titled[0] : undefined
}

/**
 * Picks the official chat window: the one window that shows the chat page and is not the one that
 * the hider hid. Two chat windows, or none, give no answer, and the caller says so in the bubble.
 */
export function pickChatWindow(windows: readonly OfficialWindow[], exclude?: OfficialWindow): OfficialWindow | undefined {
  const chats = windows.filter(window => window !== exclude && !window.isDestroyed() && window.isChatPage())
  return chats.length === 1 ? chats[0] : undefined
}

/**
 * Hides the official character window and shows it again.
 *
 * The chat and the voice of the official app run in other places and go on. Only the
 * window that this class hid is shown again, and only if it still exists.
 */
export class OfficialWindowHider {
  private hidden: OfficialWindow | undefined

  constructor(
    private readonly listWindows: () => readonly OfficialWindow[],
    private readonly logger: Logger,
  ) {}

  get isHiding(): boolean {
    return this.hidden !== undefined
  }

  /** `silent` leaves out the log line when no window is found, for a try that is repeated. */
  hide(options: { silent?: boolean } = {}): boolean {
    if (this.hidden)
      return true
    const target = pickCharacterWindow(this.listWindows())
    if (!target) {
      if (!options.silent)
        this.logger.warn(logLine('official-window-not-found'))
      return false
    }
    try {
      target.hide()
      this.hidden = target
      this.logger.info(logLine('official-window-hidden'))
      return true
    }
    catch {
      this.logger.warn(logLine('official-window-hide-failed'))
      return false
    }
  }

  /** Shows the official chat window. It returns `false` when there is not exactly one. */
  openChat(): boolean {
    const target = pickChatWindow(this.listWindows(), this.hidden)
    if (!target)
      return false
    try {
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
      if (!target.isDestroyed())
        target.show()
      this.logger.info(logLine('official-window-restored'))
    }
    catch {
      this.logger.warn(logLine('official-window-restore-failed'))
    }
  }
}
