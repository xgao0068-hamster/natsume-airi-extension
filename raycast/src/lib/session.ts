import type { AskConnect, AskPhase, AskResult } from './ask-client'
import type { Clock } from './clock'

import { askNatsume, exceedsQuestionLimit } from './ask-client'
import { AskError } from './errors'

/**
 * One question from the screen to the answer: call her, hand the question over, and follow it.
 *
 * The queue is in the extension, so this command takes no turn and no lock. `runAsk` is called by the submit
 * action of the form and nowhere else, so a screen that draws again never sends a question again.
 */

export type SessionPhase = AskPhase | 'opening-airi'

export interface RunAskDeps {
  clock: Clock
  /** Opens one connection to the control socket. */
  connect: AskConnect
  /**
   * Opens the official app when it does not run, and starts her again when she stopped by herself. It gives back
   * whether it opened the app.
   */
  launch?: (signal?: AbortSignal, onOpening?: () => void) => Promise<boolean>
  limits?: { maxLineBytes?: number }
}

export interface RunAskHandlers {
  onPhase?: (phase: SessionPhase) => void
  onUpdate?: (answer: string) => void
}

export async function runAsk(
  question: string,
  deps: RunAskDeps,
  handlers: RunAskHandlers = {},
  signal?: AbortSignal,
): Promise<AskResult> {
  if (question.trim() === '')
    throw new AskError('empty')
  if (exceedsQuestionLimit(question, deps.limits?.maxLineBytes))
    throw new AskError('too-long')
  const opened = await deps.launch?.(signal, () => handlers.onPhase?.('opening-airi')) ?? false
  if (signal?.aborted)
    throw new AskError('aborted')
  handlers.onPhase?.('connecting')
  return await askNatsume({
    text: question,
    opened,
    connect: deps.connect,
    clock: deps.clock,
    signal,
    onPhase: phase => handlers.onPhase?.(phase),
    onUpdate: answer => handlers.onUpdate?.(answer),
  })
}
