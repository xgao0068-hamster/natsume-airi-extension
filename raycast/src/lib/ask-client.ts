/**
 * Hands one question to the Natsume extension, and shows what it says about it.
 *
 * The extension has the queue and the official channel (see `extension/shared/ask.ts` for the lines). This side
 * writes the question once on the control socket and reads the lines of that one connection. Closing the
 * connection takes the question back.
 *
 * Hard rules, checked by tests:
 * - One question is one line, written once. It is never written again by itself, also after a lost connection.
 * - The line has the text that you typed and nothing else about you.
 */
import type { AskFailure } from '../../../extension/shared/ask'
import type { Clock } from './clock'
import type { AskErrorCode } from './errors'

import { ASK_FAILURES, ASK_PROTOCOL } from '../../../extension/shared/ask'
import { MAX_LINE_BYTES, PROTOCOL_VERSION } from './control'
import { AskError } from './errors'

/** The extension answers a question at once. With no line for this long, it does not run as it should. */
export const FIRST_LINE_MS = 5000

export type AskPhase = 'connecting' | 'queued' | 'waiting-ready' | 'waiting-answer' | 'receiving'

export interface AskResult {
  /** Whether the official app said that the turn is over. */
  confirmed: boolean
  text: string
}

export interface AskSocketHandlers {
  connected: () => void
  line: (line: string) => void
  /** Called once. The reason is there when the socket could not be connected. */
  closed: (reason?: 'not-running' | 'denied') => void
}

export interface AskSocket {
  write: (text: string) => void
  close: () => void
}

/** Opens one connection to the control socket. The real one is in `control-net.ts`. */
export type AskConnect = (handlers: AskSocketHandlers) => AskSocket

export interface AskOptions {
  /** What the user typed. It is sent as it is. */
  text: string
  /** This command just opened the official app. */
  opened: boolean
  connect: AskConnect
  clock: Clock
  signal?: AbortSignal
  onPhase?: (phase: AskPhase) => void
  /** Called with the whole text so far, each time more of the answer comes. */
  onUpdate?: (answer: string) => void
}

export function askLine(text: string, opened: boolean): string {
  return `${JSON.stringify({ v: PROTOCOL_VERSION, type: 'ask', protocol: ASK_PROTOCOL, text, ...(opened ? { opened } : {}) })}\n`
}

/** Whether the line of this question is longer than the extension takes. The line end does not count there. */
export function exceedsQuestionLimit(question: string, maxBytes = MAX_LINE_BYTES): boolean {
  // The longer of the two forms of the line.
  return new TextEncoder().encode(askLine(question, true)).byteLength - 1 > maxBytes
}

/** The words of a refused line. An extension that is older than `ask` answers `invalid`. */
function refusal(reason: unknown, protocol: unknown): AskErrorCode {
  if (reason === 'invalid' || reason === 'bad-json')
    return 'update-extension'
  if (reason === 'version')
    return typeof protocol === 'number' && protocol > ASK_PROTOCOL ? 'update-raycast' : 'update-extension'
  if (reason === 'busy' || reason === 'too-many')
    return 'busy'
  if (reason === 'too-large')
    return 'too-long'
  return 'not-ready'
}

export function askNatsume(options: AskOptions): Promise<AskResult> {
  const { clock } = options

  return new Promise<AskResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new AskError('aborted'))
      return
    }

    let settled = false
    let socket: AskSocket | undefined
    let written = false
    /** True from the word that the question goes out until the word that it did not. */
    let sent = false
    let text = ''

    const firstLine = clock.setTimeout(() => fail(new AskError('no-reply')), FIRST_LINE_MS)

    function cleanup(): void {
      settled = true
      clock.clearTimeout(firstLine)
      options.signal?.removeEventListener('abort', onAbort)
      socket?.close()
    }

    function fail(error: AskError): void {
      if (settled)
        return
      cleanup()
      reject(error)
    }

    function finish(confirmed: boolean): void {
      if (settled)
        return
      cleanup()
      resolve({ text, confirmed })
    }

    function onAbort(): void {
      fail(new AskError('aborted', { afterSend: sent }))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    function handleLine(line: string): void {
      if (settled)
        return
      let value: Record<string, unknown>
      try {
        value = JSON.parse(line) as Record<string, unknown>
        if (typeof value !== 'object' || value === null)
          throw new Error('not an object')
      }
      catch {
        fail(new AskError('update-raycast', { afterSend: sent }))
        return
      }
      clock.clearTimeout(firstLine)
      if (value.ok === false) {
        fail(new AskError(refusal(value.reason, value.protocol), { afterSend: sent }))
        return
      }
      switch (value.ask) {
        case 'queued':
          options.onPhase?.(Number(value.ahead) > 0 ? 'queued' : 'connecting')
          return
        case 'waiting-ready':
          sent = false
          options.onPhase?.('waiting-ready')
          return
        case 'sent':
          sent = true
          options.onPhase?.('waiting-answer')
          return
        case 'update':
          text = String(value.text)
          options.onPhase?.('receiving')
          options.onUpdate?.(text)
          return
        case 'done': {
          const whole = String(value.text)
          if (whole !== text) {
            text = whole
            options.onUpdate?.(text)
          }
          finish(value.confirmed === true)
          return
        }
        case 'failed': {
          const code: AskFailure | undefined = ASK_FAILURES.find(known => known === value.code)
          fail(new AskError(code ?? 'update-raycast', { afterSend: value.afterSend === true }))
          return
        }
        default:
          // A line of a kind that this version does not know says nothing here.
      }
    }

    socket = options.connect({
      connected: () => {
        if (settled || written)
          return
        written = true
        socket?.write(askLine(options.text, options.opened))
      },
      line: handleLine,
      closed: (reason) => {
        if (settled)
          return
        if (!written) {
          fail(new AskError(reason === 'denied' ? 'denied' : 'not-running'))
          return
        }
        // The extension stopped, or AIRI was quit.
        if (!sent)
          fail(new AskError('restarted'))
        else if (text !== '')
          finish(false)
        else
          fail(new AskError('connection-lost', { afterSend: true }))
      },
    })
  })
}
