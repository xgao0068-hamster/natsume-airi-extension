import type { AskOptions, AskPhase, AskResult } from './ask'
import type { Clock, TimerId } from './clock'
import type { AiriState } from './control'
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

export type SessionPhase = AskPhase | 'queued' | 'opening-airi'

export interface RunAskDeps {
  clock: Clock
  resolveToken: () => Promise<TokenSource>
  lock: Omit<LockOptions, 'signal' | 'onQueued' | 'clock'>
  /** The part of `AskOptions` that does not change between questions. */
  channel: Pick<AskOptions, 'createSocket' | 'port' | 'makeId' | 'log' | 'limits'>
  ask?: (options: AskOptions) => Promise<AskResult>
  /** The state of the official chat (see `queryAiriState`). Without it nothing is checked. */
  airiState?: () => Promise<AiriState>
  /** Opens the official app when it does not run. It gives back `undefined` when it opened nothing. */
  launch?: (signal?: AbortSignal, onOpening?: () => void) => Promise<number | undefined>
}

/** The states in which the official app drops a question. */
const BLOCKED_STATES = ['no-model', 'no-session'] as const
/** A blocked state is asked again after this time: the app may just be filling the selection. */
export const BLOCKED_RECHECK_MS = 2000

/** The state right before the question goes. It fails when the question would be dropped for sure. */
async function checkBeforeSend(clock: Clock, airiState: () => Promise<AiriState>, signal?: AbortSignal): Promise<AiriState> {
  if (signal?.aborted)
    throw new AskError('aborted')

  let onAbort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(new AskError('aborted'))
  })
  signal?.addEventListener('abort', onAbort, { once: true })
  let timer: TimerId
  try {
    // The state reader cannot be stopped. A race also observes a late rejection.
    const first = await Promise.race([airiState(), cancelled])
    if (!BLOCKED_STATES.some(state => state === first))
      return first
    const delay = new Promise<void>((resolve) => {
      timer = clock.setTimeout(resolve, BLOCKED_RECHECK_MS)
    })
    await Promise.race([delay, cancelled])
    if (signal?.aborted)
      throw new AskError('aborted')
    const second = await Promise.race([airiState(), cancelled])
    const blocked = BLOCKED_STATES.find(state => state === second)
    if (blocked)
      throw new AskError(blocked)
    return second
  }
  finally {
    if (timer !== undefined)
      clock.clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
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
    // Before the question goes, so that it is sent one time. The channel waits for the app to be ready.
    const opened = await deps.launch?.(signal, () => handlers.onPhase?.('opening-airi')) !== undefined
    // After the lock, so that a question that waited for its turn sees the state of now. An app that was just
    // opened has no chat and no model for a moment, and that does not refuse the question.
    const airiState = deps.airiState
    const before = airiState && !opened ? await checkBeforeSend(deps.clock, airiState, signal) : undefined
    if (signal?.aborted)
      throw new AskError('aborted')
    return await (deps.ask ?? askNatsume)({
      ...deps.channel,
      airi: airiState && { state: airiState, wasIdle: before === 'idle' },
      text: question,
      token,
      clock: deps.clock,
      signal,
      onPhase: phase => handlers.onPhase?.(phase),
      onUpdate: answer => handlers.onUpdate?.(answer),
    })
  }
  finally {
    try {
      await release()
    }
    catch {
      // Cleanup must not replace a reply or its delivery status.
    }
  }
}
