import type { ChatFill } from './airi-chat'
import type { StageWindowPort } from './stage-window'
import { guardClock } from './guard'
import { AiriCheckRunner } from './airi-check'
import { errorName, logLine } from './ports'
import { CHAT_NOT_FOUND_TEXT, QUESTION_COPIED_TEXT, QUESTION_DRAFT_TEXT } from './reactions'

import { MainLayerBody } from './main-layer-body'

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

/** The official app: its chat window, its character window, and the self-check. */
export abstract class MainLayerOfficial extends MainLayerBody {
  /** The hidden official window that was looked at last by the self-check. */
  private checkedHidden: number | undefined
  private chatOpening: StageWindowPort | undefined
  private officialSince: number | undefined
  private officialMissLogged = false

  /** The self-check waits for the session guard, which waits for the official stores. Nothing waits for the check. */
  protected startCheck(): void {
    const probe = this.deps.officialProbe
    if (!probe)
      return
    this.checkRunner = new AiriCheckRunner(probe, this.airiCheck, guardClock(this.deps.clock, this.guard, 'airi-check-timer'))
    this.checkRunner.startFallback()
  }

  /** A guard that cannot start or install leaves everything else as it is. */
  protected startSessionGuard(): void {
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

  /** The official window is hidden while a new page loads. It comes back when that takes too long. */
  protected armBlindTimer(): void {
    if (this.blindTimer !== undefined)
      return
    this.blindTimer = this.deps.clock.setTimeout(this.guard('blind-limit', () => {
      this.blindTimer = undefined
      if (!this.disposed && !this.stageReady && this.effectiveVisible())
        this.hider.restore()
    }), BLIND_LIMIT_MS)
  }

  /** Opens the settings window. The self-check is read again, so that what you see is of now. */
  protected openSettings(): boolean {
    void this.checkRunner?.run()
    return this.settings?.open() ?? false
  }

  /** Shows the official chat window. When it is not there, the bubble says how to open it. */
  protected async openChat(): Promise<boolean> {
    this.usage?.count('chat')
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
  protected async askInChat(question: string): Promise<void> {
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

  /** Looks at the official window on a timer for as long as the layer runs. */
  protected watchOfficial(): void {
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
  protected enforceOfficial(): void {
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
}
