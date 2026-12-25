/**
 * Soniox (`soniox_ws.py`): one whole recording, or a stream while the recorder writes. The key goes into
 * the Authorization header of the handshake only. The terms are the wake words for a name call, and nothing
 * else: no name of an application is sent.
 */
import type { Scheduler } from '../../watch/say'
import type { Heard } from './types'

export const CONTEXT_KEY = '用户按住按键，对 Mac 桌面助手说一句中文口令，常夹着英文应用名，比如「打开 PyCharm」「切到 ChatGPT」「用 Safari 搜一下天气」。'
export const CONTEXT_CALL = '用户叫了桌面助手「夏目」，接着说一句启动器里的命令（变大、静音、锁屏、播放、下一首、保持唤醒……）或者「执行」「第二个」「取消」这类操作。'

const CHUNK = 32000
const TICK = 0.05
/** After the end of the sound, how long the last result may take. */
const LAST_RESULT_SECONDS = 10
const SPECIAL = new Set(['<end>', '<fin>'])

export interface SonioxSocket {
  sendText: (text: string) => void
  sendBinary: (data: Buffer) => void
  close: () => void
}

export interface SocketEvents {
  message: (text: string) => void
  /** Nothing means that the server closed it in the normal way. */
  closed: (error?: Error) => void
}

export type OpenSocket = (url: string, headers: Record<string, string>, events: SocketEvents) => Promise<SonioxSocket>

/** The server did not take the handshake. */
export class SocketRefused extends Error {
  readonly status: number

  constructor(status: number) {
    super(`${status}`)
    this.name = 'SocketRefused'
    this.status = status
  }
}

export interface SonioxDeps {
  open: OpenSocket
  time: Scheduler
}

/** `call` is the way of the name call: it finds the end of a sentence, and it gets the wake words. */
export function sonioxConfig(model: string, { call, wakeWords }: { call: boolean, wakeWords: readonly string[] }): Record<string, unknown> {
  return {
    model,
    language_hints: ['zh', 'en'],
    enable_language_identification: true,
    enable_endpoint_detection: call ? true : undefined,
    context: { text: call ? CONTEXT_CALL : CONTEXT_KEY, terms: call ? [...wakeWords] : [] },
    audio_format: 'pcm_s16le',
    sample_rate: 16000,
    num_channels: 1,
  }
}

interface Token {
  text: string
  final: boolean
}

interface Reply {
  tokens: Token[]
  finished: boolean
  refused?: string
}

function replyOf(message: string): Reply | undefined {
  let value: unknown
  try {
    value = JSON.parse(message)
  }
  catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null)
    return undefined
  const { tokens, finished, error_code: code, error_message: text } = value as Record<string, unknown>
  return {
    tokens: (Array.isArray(tokens) ? tokens as Record<string, unknown>[] : [])
      .map(token => ({ text: typeof token?.text === 'string' ? token.text : '', final: token?.is_final === true })),
    finished: finished === true,
    refused: code ? `${String(code)} ${String(text ?? '')}` : undefined,
  }
}

function failureOf(error: unknown): Heard {
  return error instanceof SocketRefused
    ? { error: 'soniox', detail: `${error.status} handshake` }
    : { error: 'net', detail: error instanceof Error ? error.message : String(error) }
}

export interface Request {
  url: string
  key: string
  config: Record<string, unknown>
}

export interface Cancellable {
  result: Promise<Heard>
  /** Closes the connection; the result is then `local_only`. */
  cancel: () => void
}

/** Sends one recording and waits for its text. */
export function sonioxWhole({ open, time }: SonioxDeps, { url, key, config, pcm, seconds }: Request & { pcm: Buffer, seconds: number }): Cancellable {
  let settle!: (result: Heard) => void
  const result = new Promise<Heard>((resolve) => {
    settle = resolve
  })
  const started = time.now()
  let socket: SonioxSocket | undefined
  let over = false
  let text = ''
  let stop = (): void => {}
  const finish = (heard: Heard): void => {
    if (over)
      return
    over = true
    stop()
    socket?.close()
    settle({ ...heard, ms: Math.floor((time.now() - started) * 1000) })
  }
  const done = (): void => finish({ text: text.trim() })
  stop = time.after(seconds, () => finish({ error: 'timeout' }))
  open(url, { Authorization: `Bearer ${key}` }, {
    message: (message) => {
      const reply = replyOf(message)
      if (!reply || over)
        return
      if (reply.refused)
        return finish({ error: 'soniox', detail: reply.refused })
      for (const token of reply.tokens) {
        if (token.final && token.text !== '' && !SPECIAL.has(token.text))
          text += token.text
      }
      if (reply.finished)
        done()
    },
    closed: error => error ? finish(failureOf(error)) : done(),
  }).then((opened) => {
    if (over)
      return opened.close()
    socket = opened
    opened.sendText(JSON.stringify(config))
    for (let at = 0; at < pcm.length; at += CHUNK)
      opened.sendBinary(pcm.subarray(at, at + CHUNK))
    opened.sendText('')
  }).catch(error => finish(failureOf(error)))
  return { result, cancel: () => finish({ error: 'local_only' }) }
}

/** One line of a live recognition, the same for Soniox and the local one. */
export type LiveLine =
  | { type: 'ready', ms: number }
  | { type: 'partial', final: string, pending: string }
  | { type: 'endpoint', final: string, seconds?: number }
  | { type: 'text', text: string, parts?: string }
  | { type: 'error', error: string, detail?: string }

export interface LiveSession {
  /** The recording is complete: the rest is sent, and the text follows. */
  end: () => void
  /** Drops it. No line comes after this. */
  cancel: () => void
}

/** Follows a recording while it is written. */
export function sonioxLive({ open, time }: SonioxDeps, { url, key, config, tail }: Request & { tail: () => Buffer }, emit: (line: LiveLine) => void): LiveSession {
  const started = time.now()
  let socket: SonioxSocket | undefined
  let over = false
  let ended = false
  let sentAll = false
  let final = ''
  let shown: string | undefined
  let stopTick = (): void => {}
  let stopLast = (): void => {}

  function close(): void {
    over = true
    stopTick()
    stopLast()
    socket?.close()
  }

  function fail(error: string, detail?: string): void {
    if (over)
      return
    close()
    emit({ type: 'error', error, detail })
  }

  function pump(): void {
    const data = tail()
    for (let at = 0; at < data.length; at += CHUNK)
      socket?.sendBinary(data.subarray(at, at + CHUNK))
  }

  function tick(): void {
    if (over || !socket || sentAll)
      return
    pump()
    if (ended) {
      sentAll = true
      socket.sendText('')
      return
    }
    stopTick = time.after(TICK, tick)
  }

  function message(data: string): void {
    const reply = replyOf(data)
    if (!reply || over)
      return
    if (reply.refused)
      return fail('soniox', reply.refused)
    let pending = ''
    let endpoint = false
    for (const token of reply.tokens) {
      if (token.text === '<end>')
        endpoint = true
      if (token.text === '' || SPECIAL.has(token.text))
        continue
      if (token.final)
        final += token.text
      else
        pending += token.text
    }
    const now = JSON.stringify([final, pending])
    if (now !== shown && !reply.finished) {
      shown = now
      emit({ type: 'partial', final: final.trimStart(), pending: final.trim() === '' ? pending.trimStart() : pending })
    }
    if (endpoint && !reply.finished)
      emit({ type: 'endpoint', final: final.trimStart() })
    if (reply.finished) {
      close()
      emit({ type: 'text', text: final.trim() })
    }
  }

  open(url, { Authorization: `Bearer ${key}` }, {
    message,
    closed: error => fail('net', error?.message ?? 'closed'),
  }).then((opened) => {
    if (over)
      return opened.close()
    socket = opened
    opened.sendText(JSON.stringify(config))
    emit({ type: 'ready', ms: Math.floor((time.now() - started) * 1000) })
    tick()
  }).catch((error) => {
    const { error: kind, detail } = failureOf(error)
    fail(kind!, detail)
  })

  return {
    end() {
      if (ended || over)
        return
      ended = true
      stopLast = time.after(LAST_RESULT_SECONDS, () => fail('timeout'))
      // Before the connection is up, the first tick sends everything.
      stopTick()
      tick()
    },
    cancel: close,
  }
}
