import type { Clock, TimerId } from './clock'
import type { AiriState } from './control'

import { answerText, echoedQuestion, hasAssistantMessage } from './answer'
import { AskError } from './errors'

/**
 * Asks Natsume through the official AIRI channel on the loopback interface.
 *
 * What the code relies on in the official app (v0.16.2 and v0.17.3):
 * - `module:authenticate` is answered by `module:authenticated`, and then a registry sync.
 * - `input:text` goes to one registered consumer of the group `chat-ingestion`. Without a
 *   consumer the server drops it and says nothing, unless the event asks for a delivery that
 *   is `required`. Then the server answers at once with an `error` event whose `parentId` is
 *   the id of our event. The question did not reach anybody in that case, so it is safe to send
 *   it again. This is how the command waits for a cold start: it sends, and if the answer is
 *   "no consumer", it waits one second and sends again, until `readyWaitMs` is over.
 * - The answer is `output:gen-ai:chat:message`, and `output:gen-ai:chat:complete` closes the turn.
 * - A turn that fails, and a chat that cannot answer, send nothing at all. So while no answer is here,
 *   the command may ask the extension for the state of the official chat (`airi`). A turn is `answering`
 *   from the start of its stream to its end, but not while the app still prepares it: it loads the chat,
 *   the memory, the stickers, the provider, and the model list first. So a chat that is not `answering`
 *   counts as failed only after `idleMs`, which is far longer than that. After an `answering` it takes
 *   `idleAfterAnswerMs`, unless a turn ran already before the question was sent: then the `answering` may
 *   be that other turn. `unknown` never counts.
 *
 * Hard rules, checked by tests:
 * - Only three types go up: `module:authenticate`, `input:text`, and the heartbeat.
 * - The `data` of `input:text` has the one field `text`: what the user typed.
 * - Once a question was sent and was not refused by the server, it is never sent again.
 * - The token goes into the one authenticate message. It is not logged and not in any error.
 * - The host is `127.0.0.1`. There is no other host.
 */

export const CHANNEL_HOST = '127.0.0.1'
export const DEFAULT_CHANNEL_PORT = 6121
export const CHANNEL_PATH = '/ws'
/** The id of this client in the `source` of every event. */
export const CLIENT_ID = 'natsume-raycast'

export const ASK_LIMITS = Object.freeze({
  connectTimeoutMs: 3000,
  authTimeoutMs: 5000,
  /** The waits before the second and the third try to connect. */
  connectRetryDelaysMs: [500, 1500] as readonly number[],
  /** How long a cold start may take: from the login to a consumer that takes the question. */
  readyWaitMs: 30_000,
  readyRetryMs: 1000,
  answerTimeoutMs: 90_000,
  /**
   * After a message, the command waits this long for `complete` or one more message. The stage sends
   * `complete` at the end of every turn, so this is only a net for a turn that has no `complete`.
   * It is long, because a turn with a tool call can have a pause between two messages.
   */
  tailMs: 10_000,
  /** How often the state is asked while no answer is here. */
  statePollMs: 3000,
  idleMs: 30_000,
  idleAfterAnswerMs: 6000,
  heartbeatMs: 15_000,
  maxFrameChars: 2_000_000,
  maxQuestionChars: 20_000,
})

/** The only types that this client sends. */
export const ALLOWED_UPLINK = Object.freeze(['module:authenticate', 'input:text', 'transport:connection:heartbeat'] as const)
export type UplinkType = typeof ALLOWED_UPLINK[number]

/** The error text of the official server when no consumer takes an event of a required delivery. */
export const NO_CONSUMER_MESSAGE = 'no consumer registered for requested event delivery'
export const INVALID_TOKEN_MESSAGE = 'invalid token'

/** The part of the standard WebSocket that the client uses. */
export interface SocketLike {
  send: (text: string) => void
  close: () => void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code?: number }) => void) | null
  onerror: ((event: unknown) => void) | null
}

export type CreateSocket = (url: string) => SocketLike

export type AskPhase = 'connecting' | 'authenticating' | 'waiting-ready' | 'waiting-answer' | 'receiving'

export type AskLog = (event: string, fields?: Record<string, string | number | boolean>) => void

export interface AskOptions {
  /** What the user typed. It is sent as it is. */
  text: string
  token: string
  port?: number
  createSocket: CreateSocket
  clock: Clock
  makeId?: () => string
  signal?: AbortSignal
  onPhase?: (phase: AskPhase) => void
  /** Called with the whole text so far, each time an answer message comes. */
  onUpdate?: (answer: string) => void
  /** A log line has an event name and numbers or flags. It never has the token or a text. */
  log?: AskLog
  /** The state of the official chat. Without it the command only waits for the answer. */
  airi?: {
    state: () => Promise<AiriState>
    /** The state right before the question was sent was `idle`, so a later `answering` is likely ours. */
    wasIdle: boolean
  }
  limits?: Partial<Omit<typeof ASK_LIMITS, 'maxQuestionChars'>> & { maxQuestionChars?: number }
}

export interface AskResult {
  /** Only a matching complete frame confirms the end of the turn. */
  confirmed: boolean
  text: string
  /** How many messages the answer had. */
  parts: number
}

export interface Frame {
  type: string
  data: unknown
  parentId?: string
}

/** Reads one frame. The server wraps its events like SuperJSON does: `{ "json": { ... } }`. */
export function decodeFrame(text: string): Frame | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return undefined
  }
  if (typeof value === 'object' && value !== null && 'json' in value && typeof value.json === 'object' && value.json !== null)
    value = value.json
  if (typeof value !== 'object' || value === null || !('type' in value) || typeof value.type !== 'string')
    return undefined
  const data = 'data' in value ? value.data : undefined
  let parentId: string | undefined
  if ('metadata' in value && typeof value.metadata === 'object' && value.metadata !== null && 'event' in value.metadata) {
    const event = value.metadata.event
    if (typeof event === 'object' && event !== null && 'parentId' in event && typeof event.parentId === 'string')
      parentId = event.parentId
  }
  return { type: value.type, data, parentId }
}

function defaultMakeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function errorMessageOf(data: unknown): string | undefined {
  if (typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string')
    return data.message
  return undefined
}

export function exceedsQuestionLimit(question: string, limits?: AskOptions['limits']): boolean {
  return question.length > (limits?.maxQuestionChars ?? ASK_LIMITS.maxQuestionChars)
}

export function askNatsume(options: AskOptions): Promise<AskResult> {
  const limits = { ...ASK_LIMITS, ...options.limits }
  const { clock } = options
  const makeId = options.makeId ?? defaultMakeId
  const port = options.port ?? DEFAULT_CHANNEL_PORT
  const log: AskLog = options.log ?? (() => {})
  const question = options.text

  return new Promise<AskResult>((resolve, reject) => {
    if (question.trim() === '') {
      reject(new AskError('empty'))
      return
    }
    if (exceedsQuestionLimit(question, limits)) {
      reject(new AskError('too-long'))
      return
    }
    if (options.token.trim() === '') {
      reject(new AskError('no-token'))
      return
    }
    if (options.signal?.aborted) {
      reject(new AskError('aborted'))
      return
    }

    let settled = false
    let socket: SocketLike | undefined
    /** The number of tries to connect so far. */
    let attempts = 0
    let loggedIn = false
    let authId = ''
    /** The id of the `input:text` that is on its way. */
    let sentId: string | undefined
    /**
     * True from the moment a question is sent until the server refuses it.
     * While it is true, the question may be at the app, and the command must not send it again.
     */
    let maybeDelivered = false
    let readyDeadline = 0
    const parts: string[] = []

    let connectTimer: TimerId | undefined
    let authTimer: TimerId | undefined
    let retryTimer: TimerId | undefined
    let resendTimer: TimerId | undefined
    let answerTimer: TimerId | undefined
    let tailTimer: TimerId | undefined
    let beatTimer: TimerId | undefined
    let stateTimer: TimerId | undefined
    /** A new watch or a stop makes the replies of the older watch void. */
    let watch = 0

    function clear(timer: TimerId | undefined): undefined {
      if (timer !== undefined)
        clock.clearTimeout(timer)
      return undefined
    }

    function clearAllTimers(): void {
      connectTimer = clear(connectTimer)
      authTimer = clear(authTimer)
      retryTimer = clear(retryTimer)
      resendTimer = clear(resendTimer)
      answerTimer = clear(answerTimer)
      tailTimer = clear(tailTimer)
      beatTimer = clear(beatTimer)
      stopWatch()
    }

    function stopWatch(): void {
      watch += 1
      stateTimer = clear(stateTimer)
    }

    function startWatch(): void {
      stopWatch()
      const airi = options.airi
      if (!airi)
        return
      const current = watch
      let answered = false
      let idleSince: number | undefined
      const next = (): void => {
        stateTimer = clock.setTimeout(() => {
          stateTimer = undefined
          void airi.state().catch(() => 'unknown' as const).then((state) => {
            if (settled || current !== watch)
              return
            if (state === 'answering' || state === 'unknown') {
              answered ||= state === 'answering'
              idleSince = undefined
            }
            else {
              idleSince ??= clock.now()
              const enough = answered && airi.wasIdle ? limits.idleAfterAnswerMs : limits.idleMs
              if (clock.now() - idleSince >= enough) {
                fail(new AskError('airi-failed', { afterSend: true }))
                return
              }
            }
            next()
          })
        }, limits.statePollMs)
      }
      next()
    }

    function closeSocket(): void {
      const current = socket
      socket = undefined
      if (!current)
        return
      current.onopen = null
      current.onmessage = null
      current.onclose = null
      current.onerror = null
      try {
        current.close()
      }
      catch {
        // Closed already.
      }
    }

    function cleanup(): void {
      settled = true
      clearAllTimers()
      closeSocket()
      options.signal?.removeEventListener('abort', onAbort)
    }

    function fail(error: AskError): void {
      if (settled)
        return
      log('ask-failed', { code: error.code, afterSend: error.afterSend })
      cleanup()
      reject(error)
    }

    function finish(confirmed: boolean): void {
      if (settled)
        return
      const text = parts.join('\n\n')
      log('ask-done', { parts: parts.length })
      cleanup()
      resolve({ text, parts: parts.length, confirmed })
    }

    function onAbort(): void {
      fail(new AskError('aborted', { afterSend: maybeDelivered }))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    function phase(next: AskPhase): void {
      options.onPhase?.(next)
    }

    /** The one place where a message goes up. It refuses a type that is not on the list. */
    function sendUplink(type: UplinkType, data: Record<string, unknown>, id: string, route?: Record<string, unknown>): boolean {
      if (!(ALLOWED_UPLINK as readonly string[]).includes(type) || !socket)
        return false
      const payload: Record<string, unknown> = {
        type,
        data,
        metadata: {
          source: { kind: 'plugin', id: instanceId, plugin: { id: CLIENT_ID } },
          event: { id },
        },
      }
      if (route)
        payload.route = route
      try {
        socket.send(JSON.stringify({ json: payload }))
        return true
      }
      catch {
        log('send-failed', { type })
        return false
      }
    }
    const instanceId = makeId()

    // -------------------------------------------------------------------------
    // Connect and log in. A failure here is safe to try again: no question has left.
    // -------------------------------------------------------------------------

    function attemptFailed(kind: 'connect' | 'auth'): void {
      if (settled)
        return
      connectTimer = clear(connectTimer)
      authTimer = clear(authTimer)
      heartbeatStop()
      closeSocket()
      loggedIn = false
      const delay = limits.connectRetryDelaysMs[attempts - 1]
      log('attempt-failed', { kind, attempt: attempts })
      if (delay === undefined) {
        fail(new AskError(kind === 'auth' ? 'auth-timeout' : 'not-running'))
        return
      }
      retryTimer = clock.setTimeout(() => {
        retryTimer = undefined
        connect()
      }, delay)
    }

    function connect(): void {
      if (settled)
        return
      attempts += 1
      phase('connecting')
      let target: SocketLike
      try {
        target = options.createSocket(`ws://${CHANNEL_HOST}:${port}${CHANNEL_PATH}`)
      }
      catch {
        attemptFailed('connect')
        return
      }
      socket = target
      connectTimer = clock.setTimeout(() => {
        connectTimer = undefined
        if (socket === target)
          attemptFailed('connect')
      }, limits.connectTimeoutMs)
      target.onopen = () => {
        if (settled || socket !== target)
          return
        connectTimer = clear(connectTimer)
        phase('authenticating')
        authTimer = clock.setTimeout(() => {
          authTimer = undefined
          if (socket === target && !loggedIn)
            attemptFailed('auth')
        }, limits.authTimeoutMs)
        authId = makeId()
        // The token leaves here, in the one authenticate message.
        sendUplink('module:authenticate', { token: options.token }, authId)
      }
      target.onmessage = (event) => {
        if (settled || socket !== target)
          return
        handleFrame(event.data)
      }
      target.onclose = () => {
        if (settled || socket !== target)
          return
        handleClose()
      }
      target.onerror = () => {
        // A close event follows an error. The close event does the work.
      }
    }

    function handleClose(): void {
      if (!loggedIn) {
        attemptFailed(authTimer !== undefined ? 'auth' : 'connect')
        return
      }
      if (maybeDelivered) {
        if (parts.length > 0) {
          finish(false)
          return
        }
        fail(new AskError('connection-lost', { afterSend: true }))
        return
      }
      // Logged in, and nothing has been sent (or the server refused it). Connect again.
      attemptFailed('connect')
    }

    // -------------------------------------------------------------------------
    // The question
    // -------------------------------------------------------------------------

    function heartbeatStart(): void {
      heartbeatStop()
      beatTimer = clock.setTimeout(() => {
        beatTimer = undefined
        if (settled || !socket)
          return
        sendUplink('transport:connection:heartbeat', { kind: 'ping', message: 'ping', at: clock.now() }, makeId())
        heartbeatStart()
      }, limits.heartbeatMs)
    }

    function heartbeatStop(): void {
      beatTimer = clear(beatTimer)
    }

    function sendQuestion(): void {
      if (settled || !socket || maybeDelivered)
        return
      sentId = makeId()
      // The flag is set before the send, because an answer may come back before `send` returns.
      maybeDelivered = true
      // `required` makes the server say so when no consumer takes the question.
      const sent = sendUplink('input:text', { text: question }, sentId, { delivery: { required: true } })
      if (!sent) {
        // The text did not leave. It is safe to try the whole connection again.
        maybeDelivered = false
        attemptFailed('connect')
        return
      }
      // A reply that came back inside `send` has done its work already.
      if (settled || !maybeDelivered)
        return
      log('sent', { chars: question.length })
      answerTimer = clear(answerTimer)
      answerTimer = clock.setTimeout(() => {
        answerTimer = undefined
        // A turn that began to answer but did not send `complete` ends with what it has.
        if (parts.length > 0)
          finish(false)
        else
          fail(new AskError('no-answer', { afterSend: true }))
      }, limits.answerTimeoutMs)
      startWatch()
      // The phase moves on when the first message comes. Until then the user sees that the question is out.
      phase('waiting-answer')
    }

    function handleLoggedIn(): void {
      if (loggedIn)
        return
      loggedIn = true
      authTimer = clear(authTimer)
      // The deadline of a cold start counts from the first login, also after a new connection.
      if (readyDeadline === 0)
        readyDeadline = clock.now() + limits.readyWaitMs
      heartbeatStart()
      sendQuestion()
    }

    function handleRefused(): void {
      // The server said that no consumer takes the question. It was dropped, so the next send is the first one.
      maybeDelivered = false
      answerTimer = clear(answerTimer)
      stopWatch()
      if (clock.now() + limits.readyRetryMs > readyDeadline) {
        fail(new AskError('not-ready'))
        return
      }
      phase('waiting-ready')
      resendTimer = clock.setTimeout(() => {
        resendTimer = undefined
        sendQuestion()
      }, limits.readyRetryMs)
    }

    /**
     * Whether an answer belongs to our question.
     *
     * The stage puts the input that it answered into every answer of a turn that came in from the
     * channel (`gen-ai:chat.input`), and the fields of the input are spread over the data. A turn
     * that the user typed in the chat of AIRI has no such input. So an answer is ours only when it
     * has our event as parent, or echoes our text when the parent is absent.
     */
    function isOurs(frame: Frame): boolean {
      if (frame.parentId !== undefined)
        return frame.parentId === sentId
      const echoed = echoedQuestion(frame.data)
      return echoed !== undefined && echoed.trim() === question.trim()
    }

    function handleFrame(raw: unknown): void {
      if (typeof raw !== 'string') {
        log('frame-dropped', { reason: 'not-text' })
        return
      }
      if (raw.length > limits.maxFrameChars) {
        log('frame-dropped', { reason: 'too-large', chars: raw.length })
        if (maybeDelivered)
          fail(new AskError('frame-too-large', { afterSend: true }))
        return
      }
      const frame = decodeFrame(raw)
      if (!frame)
        return

      switch (frame.type) {
        case 'module:authenticated': {
          const authenticated = typeof frame.data === 'object' && frame.data !== null && 'authenticated' in frame.data && frame.data.authenticated === true
          if (!authenticated) {
            fail(new AskError('bad-token'))
            return
          }
          handleLoggedIn()
          return
        }
        case 'error': {
          const message = errorMessageOf(frame.data)
          if (message === INVALID_TOKEN_MESSAGE && !loggedIn) {
            fail(new AskError('bad-token'))
            return
          }
          if (frame.parentId !== undefined && frame.parentId === sentId && maybeDelivered) {
            if (message === NO_CONSUMER_MESSAGE && parts.length === 0) {
              handleRefused()
              return
            }
            // The text of a server error is not logged: it is the server's text.
            fail(new AskError('server-error', { afterSend: true }))
            return
          }
          if (!loggedIn && frame.parentId === authId)
            fail(new AskError('server-error'))
          return
        }
        case 'transport:connection:heartbeat': {
          const kind = typeof frame.data === 'object' && frame.data !== null && 'kind' in frame.data ? frame.data.kind : undefined
          if (kind === 'ping')
            sendUplink('transport:connection:heartbeat', { kind: 'pong', message: 'pong', at: clock.now() }, makeId())
          return
        }
        case 'output:gen-ai:chat:message': {
          if (!maybeDelivered || !isOurs(frame))
            return
          const text = answerText(frame.data)
          if (text === undefined)
            return
          parts.push(text)
          stopWatch()
          phase('receiving')
          options.onUpdate?.(parts.join('\n\n'))
          // The turn may have more messages (for example after a tool call). `complete` ends it.
          // Without `complete`, a quiet time ends it.
          tailTimer = clear(tailTimer)
          tailTimer = clock.setTimeout(() => {
            tailTimer = undefined
            finish(false)
          }, limits.tailMs)
          return
        }
        case 'output:gen-ai:chat:complete': {
          if (!maybeDelivered || !isOurs(frame))
            return
          if (parts.length === 0) {
            const text = answerText(frame.data)
            if (text === undefined) {
              // The turn is over and it has nothing to show. No more message comes, so it is said at once.
              if (hasAssistantMessage(frame.data))
                fail(new AskError('empty-answer', { afterSend: true }))
              return
            }
            parts.push(text)
            options.onUpdate?.(text)
          }
          finish(true)
          return
        }
        default:
          // Every other event is ignored on purpose.
      }
    }

    connect()
  })
}
