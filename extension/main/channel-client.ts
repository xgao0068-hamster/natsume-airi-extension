import type { Clock, Logger, TimerHandle } from './ports'
import type { Guard } from './guard'

import { boolean, nullable, object, optional, safeParse, string, unknown } from 'valibot'

import { EXTENSION_ID, LIMITS } from '../shared'
import { recoveredSpeech } from '../shared/reply-marks'
import { errorName, logLine } from './ports'

/**
 * The client of the official AIRI channel on the loopback interface.
 *
 * The official SDK package cannot be imported from the install folder, so this file
 * speaks the small part of the protocol that it needs: authenticate, announce, answer a
 * ping, send the one rule about the reply language, send your question, and read the
 * assistant messages. The field names follow the SDK of the host version that the manifest names.
 *
 * Hard rules, checked by tests:
 * - Only five types go up: `module:authenticate`, `extension:module:announce`, the
 *   heartbeat (a ping every 15 seconds, and the answer to a ping), `context:update`, and `input:text`.
 *   There is no tool declaration.
 * - The extension never speaks into the chat for you. The one `input:text` is the question that you sent with
 *   Return in Raycast. Its `data` has the one field `text`, with what you typed, and nothing is added or changed.
 *   `ask-queue.ts` is the only caller, and it sends a question again only when the server said that it dropped it.
 * - `context:update` carries one fixed text, `REPLY_LANGUAGE_RULE`, and nothing of the chat, the screen, or you.
 *   It goes up only while the replies are asked to be Chinese.
 * - The token is read from the config file for each connection. It goes into the one
 *   authenticate message. It is not kept, not logged, and not passed to any other module.
 * - A frame over `LIMITS.channelFrameBytes` is dropped before it is parsed. While a question waits for its
 *   answer, frames up to `LIMITS.turnFrameChars` are read for it, and only for it.
 * - Of a chat message, only the first 2000 characters of its text are passed on.
 */

export const CHANNEL_HOST = '127.0.0.1'
export const DEFAULT_CHANNEL_PORT = 6121
export const CHANNEL_PATH = '/ws'

/** The only types that this client sends. */
export const ALLOWED_UPLINK = Object.freeze(['module:authenticate', 'extension:module:announce', 'transport:connection:heartbeat', 'context:update', 'input:text'] as const)
type UplinkType = typeof ALLOWED_UPLINK[number]

/** The one text of `context:update`. The official app adds it after your latest message in each request to the model. */
export const REPLY_LANGUAGE_RULE = '回复语言要求（和角色设定冲突时以这条为准）：回答一律用简体中文，口头禅和语气词也用中文，不写日语。角色设定里要求说日语的地方，只当作语气参考。动作和表情标记照原来的格式写。'
export const REPLY_LANGUAGE_CONTEXT_ID = 'natsume:reply-language'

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

export type ChannelState = 'idle' | 'connecting' | 'authenticating' | 'announcing' | 'ready' | 'waiting' | 'stopped'

/** The error text of the official server for a token that it does not take. */
const INVALID_TOKEN_MESSAGE = 'invalid token'

function isWrongToken(data: unknown): boolean {
  return typeof data === 'object' && data !== null && 'message' in data && data.message === INVALID_TOKEN_MESSAGE
}

export interface AssistantMessage {
  /** At most `LIMITS.textChars` characters. */
  text: string
  /** What tells this answer apart from another with the same text, when the app gives it. */
  id?: string
}

/** A frame that can belong to the turn of a question. */
export interface TurnFrame {
  type: 'error' | 'output:gen-ai:chat:message' | 'output:gen-ai:chat:complete'
  data: unknown
  /** The id of the event that this one answers, when the server says it. */
  parentId?: string
}

/** Whoever waits for the answer of a question (see `ask-queue.ts`). */
export interface TurnListener {
  /** A question is at the app, so long frames are read. */
  readonly waiting: boolean
  /** Returns `true` when the frame belonged to the question. */
  frame: (frame: TurnFrame) => boolean
  /** A frame that is too long also for a question was dropped. */
  oversized: () => void
  /** The connection is gone. */
  lost: () => void
}

export interface ChannelClientOptions {
  /** Reads the text of the config file of the official channel. It is read again for each connection. */
  readConfigText: () => Promise<string>
  createSocket: CreateSocket
  clock: Clock
  logger: Logger
  guard: Guard
  onAssistantMessage: (message: AssistantMessage) => void
  turn?: TurnListener
  /** A tool call happened in the official app. Only the fact is passed on: no name, no arguments. */
  onToolCall?: () => void
  /** A connection that was ready is gone, or an attempt failed. It is called for each failure. */
  onDisconnected?: (cause: string) => void
  /** The server took the login and the announcement. */
  onReady?: () => void
  /** The port of the official channel. The default is 6121. */
  port?: number
  /** The version that goes into the announcement. */
  extensionVersion?: string
  /** The waits between attempts, in milliseconds. The last one repeats. */
  backoffMs?: readonly number[]
  connectTimeoutMs?: number
  authTimeoutMs?: number
  announceTimeoutMs?: number
  /** The time between the pings that the client sends while it is ready. The default is 15 seconds. */
  heartbeatIntervalMs?: number
  /** The client reconnects when the server sends nothing for this time. The default is 45 seconds. */
  readTimeoutMs?: number
  /** Makes an id. Tests give a fixed one. */
  makeId?: () => string
  /** Whether the replies are asked to be Chinese from the start. The default is no. */
  chineseReplies?: boolean
}

export interface ChannelClient {
  start: () => void
  stop: () => void
  /**
   * Asks for Chinese replies, or takes the request back. The app keeps the rule until the sender leaves,
   * so taking it back connects again.
   */
  setChineseReplies: (on: boolean) => void
  /** Connects now, when it waits before its next try. */
  hurry: () => void
  /**
   * Sends one question of yours as it is, as the event `eventId`, and asks the server to say so when nobody takes
   * it. With Chinese replies asked, that rule goes first. It returns `false` when the question did not leave.
   */
  sendQuestion: (text: string, eventId: string) => boolean
  readonly state: ChannelState
  /** Why the last try to connect failed. Nothing once a connection is ready. */
  readonly lastFailure: string | undefined
}

const configSchema = object({
  authToken: string(),
  tlsConfig: optional(nullable(unknown())),
})

const envelopeSchema = object({ type: string(), data: optional(unknown()) })
const metadataSchema = object({ metadata: object({ event: object({ parentId: string() }) }) })
const authenticatedSchema = object({ authenticated: boolean() })
const announcedSchema = object({ name: optional(string()), identity: optional(object({ id: optional(string()) })) })
const registrySyncSchema = object({
  modules: optional(unknown()),
})

function defaultMakeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Cuts a text to a number of characters, and never in the middle of a surrogate pair. */
export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars)
    return text
  const code = text.charCodeAt(maxChars - 1)
  const cut = code >= 0xD800 && code <= 0xDBFF ? maxChars - 1 : maxChars
  return text.slice(0, cut)
}

function parentIdOf(value: unknown): string | undefined {
  const parsed = safeParse(metadataSchema, value)
  return parsed.success ? parsed.output.metadata.event.parentId : undefined
}

/** Reads one frame. The server wraps its events like SuperJSON does: `{ "json": { ... } }`. */
export function decodeFrame(text: string): { type: string, data: unknown, parentId?: string } | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return undefined
  }
  if (typeof value === 'object' && value !== null && 'json' in value && typeof value.json === 'object' && value.json !== null)
    value = value.json
  const result = safeParse(envelopeSchema, value)
  if (!result.success)
    return undefined
  const parentId = parentIdOf(value)
  return { type: result.output.type, data: result.output.data, ...(parentId === undefined ? {} : { parentId }) }
}

/**
 * Takes the text parts of an assistant message, and cuts the text. It returns nothing for a message without text.
 * When a wrong mark left the parts without text, the reply is read from `categorization.speech`.
 */
export function assistantText(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null || !('message' in data))
    return undefined
  const message = data.message
  if (typeof message !== 'object' || message === null || !('content' in message))
    return undefined
  // A message that is not from the assistant, such as an echo of the user text, is not shown.
  if ('role' in message && message.role !== 'assistant')
    return undefined
  const content = message.content
  let text = ''
  if (typeof content === 'string') {
    text = content
  }
  else if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'object' && part !== null && 'type' in part && part.type === 'text' && 'text' in part && typeof part.text === 'string')
        text += part.text
      // Other parts, such as images, are not read and not passed on.
      if (text.length > LIMITS.textChars)
        break
    }
  }
  text = recoveredSpeech(text, message) ?? text
  return text.length > 0 ? truncateText(text, LIMITS.textChars) : undefined
}

/** The id or the time of the message, when it has one. */
function answerId(data: unknown): { id?: string } {
  const message = (data as { message: { id?: unknown, createdAt?: unknown } }).message
  const id = message.id ?? message.createdAt
  return typeof id === 'number' || (typeof id === 'string' && id !== '') ? { id: String(id).slice(0, 128) } : {}
}

export function createChannelClient(options: ChannelClientOptions): ChannelClient {
  const { clock, logger, guard } = options
  const port = options.port ?? DEFAULT_CHANNEL_PORT
  const backoff = options.backoffMs ?? [500, 1500, 3000, 5000, 10_000, 30_000]
  const connectTimeoutMs = options.connectTimeoutMs ?? 3000
  const authTimeoutMs = options.authTimeoutMs ?? 5000
  const announceTimeoutMs = options.announceTimeoutMs ?? 5000
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
  const readTimeoutMs = options.readTimeoutMs ?? 45_000
  const makeId = options.makeId ?? defaultMakeId
  const instanceId = makeId()

  let state: ChannelState = 'idle'
  let attempt = 0
  let failures = 0
  let socket: SocketLike | undefined
  let phaseTimer: TimerHandle | undefined
  let retryTimer: TimerHandle | undefined
  let beatTimer: TimerHandle | undefined
  let lastReceivedAt = 0
  let chineseReplies = options.chineseReplies === true
  /** The rule went up on the connection that is open now. */
  let ruleSent = false
  let lastFailure: string | undefined

  function clearBeatTimer(): void {
    if (beatTimer !== undefined)
      clock.clearTimeout(beatTimer)
    beatTimer = undefined
  }

  /**
   * The server does not ping its clients. It answers the ping of a client, and it drops a peer
   * that is silent for too long. So the client pings, and it reconnects when nothing comes back.
   */
  function scheduleBeat(forAttempt: number, target: SocketLike): void {
    clearBeatTimer()
    beatTimer = clock.setTimeout(() => {
      beatTimer = undefined
      if (forAttempt !== attempt || state !== 'ready')
        return
      if (clock.now() - lastReceivedAt >= readTimeoutMs) {
        fail(forAttempt, 'heartbeat-timeout')
        return
      }
      sendUplink(target, 'transport:connection:heartbeat', { kind: 'ping', message: '\u{1FA75}', at: Date.now() })
      // The app can lose the rule without a word: its page reloads, or the chat is cleared. So it goes up again.
      if (chineseReplies)
        sendRule(target)
      scheduleBeat(forAttempt, target)
    }, heartbeatIntervalMs)
  }

  function clearPhaseTimer(): void {
    if (phaseTimer !== undefined)
      clock.clearTimeout(phaseTimer)
    phaseTimer = undefined
  }

  function closeSocket(): void {
    clearBeatTimer()
    ruleSent = false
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

  /** The one place where a message goes up. It refuses a type that is not on the list. */
  function sendUplink(target: SocketLike, type: UplinkType, data: Record<string, unknown>, event: { id?: string, required?: boolean } = {}): boolean {
    if (!(ALLOWED_UPLINK as readonly string[]).includes(type)) {
      logger.warn(logLine('channel-uplink-refused', { type }))
      return false
    }
    const payload = {
      type,
      data,
      metadata: {
        source: {
          kind: 'plugin',
          id: instanceId,
          extension: { id: EXTENSION_ID, ...(options.extensionVersion ? { version: options.extensionVersion } : {}) },
          plugin: { id: EXTENSION_ID },
        },
        event: { id: event.id ?? makeId() },
      },
      // The server says at once that it dropped an event of a required delivery that nobody takes.
      ...(event.required ? { route: { delivery: { required: true } } } : {}),
    }
    try {
      target.send(JSON.stringify({ json: payload }))
      return true
    }
    catch (error) {
      logger.warn(logLine('channel-send-failed', { type, error: errorName(error) }))
      return false
    }
  }

  /** `replace-self` keeps one copy of this sender in the app, however often it goes up. */
  function sendRule(target: SocketLike): boolean {
    const sent = sendUplink(target, 'context:update', {
      id: makeId(),
      contextId: REPLY_LANGUAGE_CONTEXT_ID,
      strategy: 'replace-self',
      text: REPLY_LANGUAGE_RULE,
    })
    ruleSent ||= sent
    return sent
  }

  /**
   * The app drops what a sender wrote when that sender leaves, and it has no other way to take a rule back. So
   * this leaves and comes back. It is not a failure: there is no wait, and nobody is told of a lost connection.
   */
  function rejoin(): void {
    clearPhaseTimer()
    closeSocket()
    void connect()
  }

  function fail(forAttempt: number, cause: string): void {
    if (forAttempt !== attempt || state === 'stopped')
      return
    clearPhaseTimer()
    closeSocket()
    const wait = backoff[Math.min(failures, backoff.length - 1)] ?? 30_000
    failures += 1
    state = 'waiting'
    lastFailure = cause
    logger.warn(logLine('channel-disconnected', { cause, retryInMs: wait }))
    options.onDisconnected?.(cause)
    retryTimer = clock.setTimeout(() => {
      retryTimer = undefined
      void connect()
    }, wait)
    // Last: whoever waits may ask to connect at once.
    options.turn?.lost()
  }

  function arm(forAttempt: number, timeoutMs: number, cause: string): void {
    clearPhaseTimer()
    phaseTimer = clock.setTimeout(() => fail(forAttempt, cause), timeoutMs)
  }

  function isSelf(data: unknown): boolean {
    const parsed = safeParse(announcedSchema, data)
    return parsed.success && parsed.output.name === EXTENSION_ID && parsed.output.identity?.id === instanceId
  }

  function registryHasSelf(data: unknown): boolean {
    const parsed = safeParse(registrySyncSchema, data)
    if (!parsed.success || !Array.isArray(parsed.output.modules))
      return false
    return parsed.output.modules.some(module => isSelf(module))
  }

  function handleFrame(forAttempt: number, target: SocketLike, raw: unknown): void {
    if (forAttempt !== attempt || state === 'stopped')
      return
    lastReceivedAt = clock.now()
    if (typeof raw !== 'string') {
      logger.warn(logLine('channel-frame-dropped', { reason: 'not-text' }))
      return
    }
    // A string of this many code units has at least this many bytes. It is not parsed.
    const long = raw.length > LIMITS.channelFrameBytes
    if (long && !(options.turn?.waiting === true && raw.length <= LIMITS.turnFrameChars)) {
      logger.warn(logLine('channel-frame-dropped', { reason: 'too-large', chars: raw.length }))
      if (options.turn?.waiting === true)
        options.turn.oversized()
      return
    }
    const frame = decodeFrame(raw)
    if (!frame)
      return
    const taken = state === 'ready'
      && (frame.type === 'error' || frame.type === 'output:gen-ai:chat:message' || frame.type === 'output:gen-ai:chat:complete')
      && options.turn?.frame({ type: frame.type, data: frame.data, parentId: frame.parentId }) === true
    // A long frame is read for a question only. Her reaction stays with the frames that it read before.
    if (long)
      return

    switch (frame.type) {
      case 'error':
        // A refusal of a question is not a fault of the connection.
        if (taken)
          return
        // The text of a server error is not logged: it is the server's text.
        logger.warn(logLine('channel-server-error', { state }))
        if (state === 'authenticating' || state === 'announcing')
          fail(forAttempt, state === 'authenticating' && isWrongToken(frame.data) ? 'auth-rejected' : 'server-error')
        return
      case 'module:authenticated': {
        const parsed = safeParse(authenticatedSchema, frame.data)
        if (state !== 'authenticating')
          return
        if (!parsed.success || !parsed.output.authenticated) {
          fail(forAttempt, 'auth-rejected')
          return
        }
        state = 'announcing'
        arm(forAttempt, announceTimeoutMs, 'announce-timeout')
        sendUplink(target, 'extension:module:announce', {
          name: EXTENSION_ID,
          identity: {
            id: instanceId,
            extension: { id: EXTENSION_ID, ...(options.extensionVersion ? { version: options.extensionVersion } : {}) },
          },
          possibleEvents: [],
          dependencies: [],
        })
        return
      }
      case 'extension:module:announced':
      case 'registry:modules:sync': {
        if (state !== 'announcing')
          return
        const mine = frame.type === 'extension:module:announced' ? isSelf(frame.data) : registryHasSelf(frame.data)
        if (!mine)
          return
        clearPhaseTimer()
        state = 'ready'
        failures = 0
        lastFailure = undefined
        lastReceivedAt = clock.now()
        scheduleBeat(forAttempt, target)
        logger.info(logLine('channel-ready'))
        if (chineseReplies)
          sendRule(target)
        options.onReady?.()
        return
      }
      case 'transport:connection:heartbeat': {
        const kind = typeof frame.data === 'object' && frame.data !== null && 'kind' in frame.data ? frame.data.kind : undefined
        if (kind === 'ping' && state !== 'connecting')
          sendUplink(target, 'transport:connection:heartbeat', { kind: 'pong', message: '\u{1F49B}', at: Date.now() })
        return
      }
      case 'output:gen-ai:chat:message': {
        if (state !== 'ready')
          return
        const text = assistantText(frame.data)
        if (text !== undefined)
          options.onAssistantMessage({ text, ...answerId(frame.data) })
        return
      }
      case 'output:gen-ai:chat:tool-call':
        // The name and the arguments of the call are not read.
        if (state === 'ready')
          options.onToolCall?.()
        return
      default:
        // `output:gen-ai:chat:complete` carries the same text as the message before it, so her reaction does not read it. Every other event is ignored on purpose.
    }
  }

  async function connect(): Promise<void> {
    if (state === 'stopped')
      return
    const forAttempt = ++attempt
    state = 'connecting'

    let token: string | undefined
    try {
      const parsed = safeParse(configSchema, JSON.parse(await options.readConfigText()))
      if (!parsed.success || parsed.output.authToken.trim() === '') {
        fail(forAttempt, 'config-invalid')
        return
      }
      if (parsed.output.tlsConfig) {
        fail(forAttempt, 'tls-not-supported')
        return
      }
      token = parsed.output.authToken
    }
    catch (error) {
      fail(forAttempt, `config-unreadable:${errorName(error)}`)
      return
    }
    if (forAttempt !== attempt || state !== 'connecting')
      return

    let target: SocketLike
    try {
      target = options.createSocket(`ws://${CHANNEL_HOST}:${port}${CHANNEL_PATH}`)
    }
    catch (error) {
      fail(forAttempt, `socket-failed:${errorName(error)}`)
      return
    }
    socket = target
    arm(forAttempt, connectTimeoutMs, 'connect-timeout')
    target.onopen = guard('channel-open', () => {
      if (forAttempt !== attempt || state !== 'connecting')
        return
      state = 'authenticating'
      arm(forAttempt, authTimeoutMs, 'auth-timeout')
      // The token leaves this closure with the one authenticate message.
      const secret = token
      token = undefined
      sendUplink(target, 'module:authenticate', { token: secret })
    })
    target.onmessage = guard('channel-message', (event: { data: unknown }) => handleFrame(forAttempt, target, event.data))
    target.onclose = guard('channel-close', () => fail(forAttempt, 'closed'))
    target.onerror = guard('channel-error', () => {
      // A close event follows an error. The close event does the work.
    })
  }

  return {
    start() {
      if (state !== 'idle' && state !== 'stopped')
        return
      state = 'idle'
      failures = 0
      void connect()
    },
    stop() {
      state = 'stopped'
      attempt += 1
      clearPhaseTimer()
      if (retryTimer !== undefined)
        clock.clearTimeout(retryTimer)
      retryTimer = undefined
      closeSocket()
    },
    setChineseReplies(on) {
      if (on === chineseReplies)
        return
      chineseReplies = on
      if (!on) {
        if (ruleSent)
          rejoin()
      }
      else if (state === 'ready' && socket) {
        sendRule(socket)
      }
    },
    hurry() {
      if (state !== 'waiting')
        return
      if (retryTimer !== undefined)
        clock.clearTimeout(retryTimer)
      retryTimer = undefined
      void connect()
    },
    sendQuestion(text, eventId) {
      if (state !== 'ready' || !socket)
        return false
      // The rule goes first on the same connection, so the app has it when it composes this question.
      if (chineseReplies && !sendRule(socket))
        return false
      return sendUplink(socket, 'input:text', { text }, { id: eventId, required: true })
    },
    get state() {
      return state
    },
    get lastFailure() {
      return lastFailure
    },
  }
}
