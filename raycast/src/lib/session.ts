import type { AskOptions, AskPhase, AskResult } from './ask'
import type { Clock } from './clock'
import type { LockOptions } from './lock'
import type { TokenSource } from './token'

import { askNatsume } from './ask'
import { AskError } from './errors'
import { acquireLock } from './lock'

/**
 * One question from the screen to the answer: find the token, wait for the turn, ask, give the turn back.
 *
 * `runAsk` is called by the submit action of the form and nowhere else, so a screen that draws
 * again never sends a question again.
 */

export type SessionPhase = AskPhase | 'queued'

export interface RunAskDeps {
  clock: Clock
  resolveToken: () => Promise<TokenSource>
  lock: Omit<LockOptions, 'signal' | 'onQueued' | 'clock'>
  /** The part of `AskOptions` that does not change between questions. */
  channel: Pick<AskOptions, 'createSocket' | 'port' | 'makeId' | 'log' | 'limits'>
  ask?: (options: AskOptions) => Promise<AskResult>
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
  const { token } = await deps.resolveToken()
  const release = await acquireLock({
    ...deps.lock,
    clock: deps.clock,
    signal,
    onQueued: () => handlers.onPhase?.('queued'),
  })
  try {
    return await (deps.ask ?? askNatsume)({
      ...deps.channel,
      text: question,
      token,
      clock: deps.clock,
      signal,
      onPhase: phase => handlers.onPhase?.(phase),
      onUpdate: answer => handlers.onUpdate?.(answer),
    })
  }
  finally {
    await release()
  }
}
