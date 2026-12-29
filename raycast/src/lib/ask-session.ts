import type { AskErrorCode } from './errors'
import type { RunAskDeps, SessionPhase } from './session'

import { AskError } from './errors'
import { runAsk } from './session'

/**
 * The state of one question, for a screen to show.
 *
 * The question is sent by the constructor, once. A screen only reads the state and listens for
 * changes, so drawing the screen again, or twice, cannot send the question again. A new
 * question (also a manual "ask again") is a new session.
 */

export type AskViewState
  = | { status: 'running', question: string, phase: SessionPhase, text: string }
    | { status: 'done', question: string, text: string }
    | { status: 'unconfirmed', question: string, text: string }
    | { status: 'failed', question: string, code: AskErrorCode, afterSend: boolean, partial: string }

export class AskSession {
  readonly question: string
  private state: AskViewState
  private readonly listeners = new Set<() => void>()
  private readonly controller = new AbortController()

  constructor(question: string, deps: RunAskDeps) {
    this.question = question
    this.state = { status: 'running', question, phase: 'connecting', text: '' }
    void this.run(deps)
  }

  getState = (): AskViewState => this.state

  /** Listens for changes. It returns the function that stops the listening. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Stops waiting. A question that is out stays out; the app is not told to forget it. */
  cancel(): void {
    this.controller.abort()
  }

  private set(next: AskViewState): void {
    this.state = next
    for (const listener of [...this.listeners])
      listener()
  }

  private async run(deps: RunAskDeps): Promise<void> {
    let text = ''
    try {
      const result = await runAsk(this.question, deps, {
        onPhase: (phase) => {
          if (this.state.status === 'running')
            this.set({ status: 'running', question: this.question, phase, text })
        },
        onUpdate: (answer) => {
          text = answer
          if (this.state.status === 'running')
            this.set({ status: 'running', question: this.question, phase: 'receiving', text })
        },
      }, this.controller.signal)
      this.set({ status: result.confirmed ? 'done' : 'unconfirmed', question: this.question, text: result.text })
    }
    catch (error) {
      const known = error instanceof AskError ? error : new AskError('server-error')
      this.set({ status: 'failed', question: this.question, code: known.code, afterSend: known.afterSend, partial: text })
    }
  }
}
