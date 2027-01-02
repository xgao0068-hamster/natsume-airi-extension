/**
 * The questions of Raycast: one is asked at a time, the others wait in the order in which they came.
 *
 * The control socket brings a question with `submit`, and `channel-client.ts` carries it to the official chat and
 * brings back the frames of its turn. This file decides when it goes, which frames are its answer, and when it
 * has failed.
 *
 * What the code relies on in the official app (v0.16.2 and v0.17.3):
 * - `input:text` goes to one registered consumer of the group `chat-ingestion`. Without a consumer the server
 *   drops it and says nothing, unless the event asks for a delivery that is `required`. Then the server answers
 *   at once with an `error` event whose `parentId` is the id of our event. The question did not reach anybody in
 *   that case, so it is safe to send it again. This is how a cold start is waited for.
 * - The answer is `output:gen-ai:chat:message`, and `output:gen-ai:chat:complete` closes the turn.
 * - A turn that fails, and a chat that cannot answer, send nothing at all. So while no answer is here, the state
 *   of the official chat is asked (`airi-chat-state.ts`). A turn is `answering` from the start of its stream to its
 *   end, but not while the app still prepares it: it loads the chat, the memory, the stickers, the provider, and
 *   the model list first. So a chat that is not `answering` counts as failed only after `idleMs`, which is far
 *   longer than that. After an `answering` it takes `idleAfterAnswerMs`, unless a turn ran already before the
 *   question was sent: then the `answering` may be that other turn. `unknown` never counts.
 *
 * Hard rules, checked by tests:
 * - A question that was sent and not refused by the server is never sent again.
 * - A question that was taken back (`cancel`) is not sent, and does not hold up the next one.
 * - The log has counts, flags, and codes. It never has a question or an answer.
 */
import type { AiriChatState, AskEvent, AskFailure } from '../shared'
import type { TurnFrame, TurnListener } from './channel-client'
import type { Clock, Logger, TimerHandle } from './ports'

import { answerText, echoedQuestion, hasAssistantMessage } from '../shared/answer'
import { errorName, logLine } from './ports'

/** The error text of the official server when no consumer takes an event of a required delivery. */
export const NO_CONSUMER_MESSAGE = 'no consumer registered for requested event delivery'

export const ASK_LIMITS = Object.freeze({
  /** How long a question waits for the channel, and then for a consumer that takes it: a cold start. */
  readyWaitMs: 30_000,
  readyRetryMs: 1000,
  /** While the channel is not ready, it is told this often to connect at once. */
  hurryMs: 3000,
  answerTimeoutMs: 90_000,
  /**
   * After a message, this long is waited for `complete` or one more message. The stage sends `complete` at the
   * end of every turn, so this is only a net for a turn that has no `complete`. It is long, because a turn with a
   * tool call can have a pause between two messages.
   */
  tailMs: 10_000,
  /** How often the state is asked while no answer is here. */
  statePollMs: 3000,
  idleMs: 30_000,
  idleAfterAnswerMs: 6000,
  /** A blocked state is asked again after this time: the app may just be filling the selection. */
  blockedRecheckMs: 2000,
  /** How many questions wait behind the one that is asked. One more is turned away. */
  maxWaiting: 8,
})

export type AskLimits = Record<keyof typeof ASK_LIMITS, number>

/** The states in which the official app drops a question. */
const BLOCKED_STATES = ['no-model', 'no-session'] as const

/** The part of the channel client that a question needs. */
export interface AskChannel {
  readonly state: string
  /** Why the last try to connect failed. */
  readonly lastFailure: string | undefined
  /** Connects now, when it waits before its next try. */
  hurry: () => void
  sendQuestion: (text: string, eventId: string) => boolean
}

export interface AskQueueOptions {
  clock: Clock
  logger: Logger
  channel: () => AskChannel | undefined
  readState: () => Promise<AiriChatState>
  /** Makes the id of the event of a question. Tests give a fixed one. */
  makeId?: () => string
  limits?: Partial<AskLimits>
}

export interface Question {
  text: string
  /** The sender just opened the official app. */
  opened?: boolean
}

interface Job {
  readonly question: Question
  readonly tell: (event: AskEvent) => void
  /** True from a send until the server refuses it. While it is true, the question may be at the app. */
  out: boolean
  sentId?: string
  readonly parts: string[]
  /** The state right before the question was sent was `idle`, so a later `answering` is likely ours. */
  wasIdle: boolean
  /** When the wait for the channel began. */
  since: number
  /** Set at the first send: the end of the wait for a consumer. */
  readyDeadline?: number
  hurriedAt: number
  /** The sender was told last that the app cannot take the question yet. */
  waitingTold: boolean
}

/** What a failed try of the channel means for a question. */
function channelFailure(cause: string | undefined): AskFailure {
  if (cause === 'tls-not-supported')
    return 'unsupported-config'
  if (cause === 'config-invalid' || cause?.startsWith('config-unreadable'))
    return 'no-token'
  if (cause === 'auth-rejected')
    return 'bad-token'
  if (cause === 'auth-timeout')
    return 'auth-timeout'
  return 'not-ready'
}

/** These do not get better by waiting, so they are said after one more try. */
const CONFIG_FAILURES: readonly AskFailure[] = ['unsupported-config', 'no-token', 'bad-token']

function errorMessageOf(data: unknown): string | undefined {
  if (typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string')
    return data.message
  return undefined
}

let sequence = 0
function defaultMakeId(): string {
  sequence += 1
  return `ask-${Date.now().toString(36)}-${sequence}`
}

export class AskQueue implements TurnListener {
  /** The first one is asked now. The others wait. */
  private readonly jobs: Job[] = []
  private readonly limits: AskLimits
  private readonly makeId: () => string
  private stepTimer: TimerHandle | undefined
  private answerTimer: TimerHandle | undefined
  private tailTimer: TimerHandle | undefined
  private stateTimer: TimerHandle | undefined
  /** A new watch or a stop makes the replies of the older watch void. */
  private watching = 0
  private closed = false

  constructor(private readonly options: AskQueueOptions) {
    this.limits = { ...ASK_LIMITS, ...options.limits }
    this.makeId = options.makeId ?? defaultMakeId
  }

  /** A question is at the app, so its answer may come. */
  get waiting(): boolean {
    return this.jobs[0]?.out === true
  }

  /**
   * Takes a question. `tell` gets its events, also before this returns. The function that comes back takes the
   * question back. It returns nothing when too many wait already.
   */
  submit(question: Question, tell: (event: AskEvent) => void): (() => void) | undefined {
    if (this.closed) {
      tell({ ask: 'failed', code: 'restarted', afterSend: false })
      return () => {}
    }
    if (this.jobs.length > this.limits.maxWaiting) {
      this.options.logger.warn(logLine('ask-turned-away', { waiting: this.jobs.length - 1 }))
      return undefined
    }
    const job: Job = { question, tell, out: false, parts: [], wasIdle: false, since: 0, hurriedAt: 0, waitingTold: false }
    const ahead = this.jobs.push(job) - 1
    this.options.logger.info(logLine('ask-taken', { ahead, chars: question.text.length }))
    tell({ ask: 'queued', ahead })
    if (ahead === 0)
      this.start(job)
    return () => this.cancel(job)
  }

  /** The layer stops. A question that was not sent never goes, and one that is out is not sent again. */
  dispose(): void {
    if (this.closed)
      return
    this.closed = true
    this.stopStep()
    for (const job of this.jobs.splice(0))
      job.tell({ ask: 'failed', code: 'restarted', afterSend: job.out })
  }

  frame(frame: TurnFrame): boolean {
    const job = this.jobs[0]
    if (!job || !job.out)
      return false
    if (frame.type === 'error') {
      if (frame.parentId === undefined || frame.parentId !== job.sentId)
        return false
      if (errorMessageOf(frame.data) === NO_CONSUMER_MESSAGE && job.parts.length === 0)
        this.refused(job)
      else
        this.fail(job, 'server-error')
      return true
    }
    if (!this.isOurs(job, frame))
      return false
    const text = answerText(frame.data)
    if (frame.type === 'output:gen-ai:chat:message') {
      if (text === undefined)
        return true
      job.parts.push(text)
      this.stopWatch()
      job.tell({ ask: 'update', text: job.parts.join('\n\n') })
      // The turn may have more messages (for example after a tool call). `complete` ends it.
      // Without `complete`, a quiet time ends it.
      this.clear(this.tailTimer)
      this.tailTimer = this.options.clock.setTimeout(() => this.done(job, false), this.limits.tailMs)
      return true
    }
    if (job.parts.length === 0) {
      if (text === undefined) {
        // The turn is over and it has nothing to show. No more message comes, so it is said at once.
        if (hasAssistantMessage(frame.data))
          this.fail(job, 'empty-answer')
        return true
      }
      job.parts.push(text)
    }
    this.done(job, true)
    return true
  }

  oversized(): void {
    const job = this.jobs[0]
    if (job?.out)
      this.fail(job, 'frame-too-large')
  }

  lost(): void {
    const job = this.jobs[0]
    // A question that did not go is still waiting for the channel, and goes when it is back.
    if (!job?.out)
      return
    if (job.parts.length > 0)
      this.done(job, false)
    else
      this.fail(job, 'connection-lost')
  }

  /**
   * Whether an answer belongs to our question.
   *
   * The stage puts the input that it answered into every answer of a turn that came in from the channel
   * (`gen-ai:chat.input`), and the fields of the input are spread over the data. A turn that you typed in the chat
   * of AIRI has no such input. So an answer is ours only when it has our event as parent, or echoes our text when
   * the parent is absent.
   */
  private isOurs(job: Job, frame: TurnFrame): boolean {
    if (frame.parentId !== undefined)
      return frame.parentId === job.sentId
    const echoed = echoedQuestion(frame.data)
    return echoed !== undefined && echoed.trim() === job.question.text.trim()
  }

  private start(job: Job): void {
    // An app that was just opened has no chat and no model for a moment, and that does not refuse the question.
    if (job.question.opened)
      this.reach(job)
    else
      this.check(job, false)
  }

  private async readState(): Promise<AiriChatState> {
    try {
      return await this.options.readState()
    }
    catch {
      return 'unknown'
    }
  }

  /** The state right before the question goes. It fails when the question would be dropped for sure. */
  private check(job: Job, again: boolean): void {
    void this.readState().then((state) => {
      // Taken back while the state was read.
      if (this.jobs[0] !== job)
        return
      const blocked = BLOCKED_STATES.find(word => word === state)
      if (!blocked) {
        job.wasIdle = state === 'idle'
        this.reach(job)
      }
      else if (again) {
        this.fail(job, blocked)
      }
      else {
        this.stepTimer = this.options.clock.setTimeout(() => this.check(job, true), this.limits.blockedRecheckMs)
      }
    }).catch(error => this.broken(job, error))
  }

  private reach(job: Job): void {
    job.since = this.options.clock.now()
    job.hurriedAt = job.since - this.limits.hurryMs
    this.trySend(job)
  }

  /** Sends the question when the channel is ready, and else looks again a little later. */
  private trySend(job: Job): void {
    const channel = this.options.channel()
    const now = this.options.clock.now()
    if (channel?.state === 'ready') {
      job.readyDeadline ??= now + this.limits.readyWaitMs
      // Both are set before the send, because an answer may come back before `sendQuestion` returns.
      job.out = true
      job.sentId = this.makeId()
      job.waitingTold = false
      job.tell({ ask: 'sent' })
      if (channel.sendQuestion(job.question.text, job.sentId)) {
        // A reply that came back inside the send has done its work already.
        if (this.jobs[0] !== job || !job.out)
          return
        this.options.logger.info(logLine('ask-sent', { chars: job.question.text.length }))
        this.answerTimer = this.options.clock.setTimeout(() => {
          // A turn that began to answer but did not send `complete` ends with what it has.
          if (job.parts.length > 0)
            this.done(job, false)
          else
            this.fail(job, 'no-answer')
        }, this.limits.answerTimeoutMs)
        this.watch(job)
        return
      }
      // The text did not leave. It is safe to try again.
      job.out = false
    }
    const failure = channelFailure(channel?.lastFailure)
    const hopeless = CONFIG_FAILURES.includes(failure) && now - job.since >= this.limits.hurryMs
    if (hopeless || now >= (job.readyDeadline ?? job.since + this.limits.readyWaitMs)) {
      this.fail(job, failure)
      return
    }
    this.tellWaiting(job)
    if (channel && now - job.hurriedAt >= this.limits.hurryMs) {
      job.hurriedAt = now
      channel.hurry()
    }
    this.stepTimer = this.options.clock.setTimeout(() => this.trySend(job), this.limits.readyRetryMs)
  }

  private tellWaiting(job: Job): void {
    if (job.waitingTold)
      return
    job.waitingTold = true
    job.tell({ ask: 'waiting-ready' })
  }

  /** The server said that no consumer takes the question. It was dropped, so the next send is the first one. */
  private refused(job: Job): void {
    job.out = false
    this.stopStep()
    if (this.options.clock.now() + this.limits.readyRetryMs > (job.readyDeadline ?? 0)) {
      this.fail(job, 'not-ready')
      return
    }
    this.tellWaiting(job)
    this.stepTimer = this.options.clock.setTimeout(() => this.trySend(job), this.limits.readyRetryMs)
  }

  private watch(job: Job): void {
    this.stopWatch()
    const current = this.watching
    let answered = false
    let idleSince: number | undefined
    const next = (): void => {
      this.stateTimer = this.options.clock.setTimeout(() => {
        this.stateTimer = undefined
        void this.readState().then((state) => {
          if (current !== this.watching || this.jobs[0] !== job)
            return
          if (state === 'answering' || state === 'unknown') {
            answered ||= state === 'answering'
            idleSince = undefined
          }
          else {
            idleSince ??= this.options.clock.now()
            const enough = answered && job.wasIdle ? this.limits.idleAfterAnswerMs : this.limits.idleMs
            if (this.options.clock.now() - idleSince >= enough) {
              this.fail(job, 'airi-failed')
              return
            }
          }
          next()
        }).catch(error => this.broken(job, error))
      }, this.limits.statePollMs)
    }
    next()
  }

  /** A fault of this code must not leave the queue stuck, and must not reach the host. */
  private broken(job: Job, error: unknown): void {
    this.options.logger.warn(logLine('ask-broken', { error: errorName(error) }))
    if (this.jobs[0] === job)
      this.fail(job, 'server-error')
  }

  private clear(timer: TimerHandle | undefined): void {
    if (timer !== undefined)
      this.options.clock.clearTimeout(timer)
  }

  private stopWatch(): void {
    this.watching += 1
    this.clear(this.stateTimer)
    this.stateTimer = undefined
  }

  /** Forgets every timer of the question that is asked. */
  private stopStep(): void {
    this.clear(this.stepTimer)
    this.clear(this.answerTimer)
    this.clear(this.tailTimer)
    this.stepTimer = undefined
    this.answerTimer = undefined
    this.tailTimer = undefined
    this.stopWatch()
  }

  private done(job: Job, confirmed: boolean): void {
    this.options.logger.info(logLine('ask-done', { parts: job.parts.length, confirmed }))
    this.finish(job, { ask: 'done', text: job.parts.join('\n\n'), confirmed })
  }

  private fail(job: Job, code: AskFailure): void {
    this.options.logger.info(logLine('ask-failed', { code, afterSend: job.out }))
    this.finish(job, { ask: 'failed', code, afterSend: job.out })
  }

  private finish(job: Job, event: AskEvent): void {
    if (this.jobs[0] !== job)
      return
    this.jobs.shift()
    this.stopStep()
    job.tell(event)
    this.next()
  }

  private cancel(job: Job): void {
    const at = this.jobs.indexOf(job)
    if (at < 0)
      return
    this.options.logger.info(logLine('ask-cancelled', { sent: job.out }))
    this.jobs.splice(at, 1)
    if (at === 0) {
      this.stopStep()
      this.next()
      return
    }
    this.tellAhead(at)
  }

  private tellAhead(from: number): void {
    for (let ahead = from; ahead < this.jobs.length; ahead += 1)
      this.jobs[ahead]!.tell({ ask: 'queued', ahead })
  }

  /** The one that was asked is gone: the others move up, and the first of them is asked. */
  private next(): void {
    this.tellAhead(0)
    const job = this.jobs[0]
    if (job)
      this.start(job)
  }
}
