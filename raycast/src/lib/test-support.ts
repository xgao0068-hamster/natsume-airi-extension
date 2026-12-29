import type { Clock } from './clock'
import type { SocketLike } from './ask'
import type { LockFs, Owner } from './lock'

import { NO_CONSUMER_MESSAGE, INVALID_TOKEN_MESSAGE } from './ask'

/** A clock that moves only when the test says so. */
export class ManualClock implements Clock {
  private time = 0
  private sequence = 0
  private readonly timers = new Map<number, { at: number, run: () => void }>()

  now = (): number => this.time

  setTimeout = (run: () => void, ms: number): number => {
    this.sequence += 1
    this.timers.set(this.sequence, { at: this.time + Math.max(0, ms), run })
    return this.sequence
  }

  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number)
  }

  /** Runs the timers up to the new time, also the ones that the timers set on the way. */
  advance(ms: number): void {
    const target = this.time + ms
    for (;;) {
      let next: [number, { at: number, run: () => void }] | undefined
      for (const entry of this.timers) {
        if (entry[1].at > target)
          continue
        if (!next || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[0] < next[0]))
          next = entry
      }
      if (!next)
        break
      this.timers.delete(next[0])
      this.time = Math.max(this.time, next[1].at)
      next[1].run()
    }
    this.time = target
  }

  /** Like `advance`, with a pause for promises in each step. For code that awaits between timers. */
  async advanceAsync(ms: number, step = 10): Promise<void> {
    let left = ms
    await flushPromises()
    while (left > 0) {
      const part = Math.min(step, left)
      this.advance(part)
      left -= part
      await flushPromises()
    }
  }

  get pendingTimers(): number {
    return this.timers.size
  }
}

export async function flushPromises(rounds = 50): Promise<void> {
  for (let i = 0; i < rounds; i += 1)
    await Promise.resolve()
}

export interface Uplink {
  type: string
  data: Record<string, unknown>
  metadata: { source: Record<string, unknown>, event: { id: string } }
  route?: Record<string, unknown>
}

function wire(type: string, data: unknown, parentId?: string): string {
  const event: Record<string, unknown> = { id: `srv-${Math.random().toString(36).slice(2, 8)}` }
  if (parentId !== undefined)
    event.parentId = parentId
  return JSON.stringify({ json: { type, data, metadata: { event, source: { kind: 'plugin', id: 'server', plugin: { id: 'proj-airi:server-runtime' } } } } })
}

export class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code?: number }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  readonly sent: string[] = []
  closed = false

  constructor(readonly url: string, readonly createdAt: number, private readonly owner: FakeChannel) {}

  send(text: string): void {
    if (this.closed)
      throw new Error('socket closed')
    this.sent.push(text)
    this.owner.receive(this, text)
  }

  close(): void {
    this.closed = true
  }

  /** The server side: pushes an event to the client. */
  push(type: string, data: unknown, parentId?: string): void {
    this.onmessage?.({ data: wire(type, data, parentId) })
  }

  pushRaw(data: unknown): void {
    this.onmessage?.({ data })
  }

  open(): void {
    this.onopen?.()
  }

  dropConnection(): void {
    this.onclose?.({ code: 1006 })
  }
}

export interface AnswerOptions {
  text: string
  /** The `parentId` of the answer. */
  parentId?: string
  /** The text of the user message that the stage echoes. */
  echo?: string
  complete?: boolean
  role?: string
}

/**
 * A fake of the official channel service. It takes the frames that the client sends, keeps the whole
 * of each, and answers like the official server does: login, the refusal of a required delivery
 * with no consumer, and the heartbeat. A test pushes the chat answers by hand.
 */
export class FakeChannel {
  readonly sockets: FakeSocket[] = []
  readonly uplinks: Array<{ socket: FakeSocket, frame: Uplink }> = []
  readonly accepted: Array<{ socket: FakeSocket, id: string, text: string }> = []
  readonly refused: Array<{ socket: FakeSocket, id: string, text: string }> = []
  /** Whether a chat consumer is registered. */
  consumers = true
  mode: 'open' | 'hang' | 'refuse' = 'open'
  authMode: 'ok' | 'silent' | 'pre-authenticated' = 'ok'
  /** The delay of every reply of the server. */
  latencyMs = 0
  onAccepted: ((socket: FakeSocket, question: { id: string, text: string }) => void) | undefined

  constructor(readonly clock: ManualClock, readonly token = 'secret-token-0123') {}

  createSocket = (url: string): FakeSocket => {
    const socket = new FakeSocket(url, this.clock.now(), this)
    this.sockets.push(socket)
    if (this.mode === 'open') {
      this.clock.setTimeout(() => {
        socket.open()
        // A server without a token logs a peer in as soon as it connects.
        if (this.authMode === 'pre-authenticated')
          socket.push('module:authenticated', { authenticated: true })
      }, 0)
    }
    else if (this.mode === 'refuse') {
      this.clock.setTimeout(() => socket.dropConnection(), 0)
    }
    return socket
  }

  private later(run: () => void): void {
    this.clock.setTimeout(run, this.latencyMs)
  }

  /** Called when the client sends a frame. */
  receive(socket: FakeSocket, text: string): void {
    const parsed = JSON.parse(text) as { json: Uplink }
    const frame = parsed.json
    this.uplinks.push({ socket, frame })
    const id = frame.metadata.event.id
    switch (frame.type) {
      case 'module:authenticate':
        if (this.authMode === 'silent')
          return
        this.later(() => {
          if (frame.data.token === this.token) {
            socket.push('module:authenticated', { authenticated: true }, id)
            socket.push('registry:modules:sync', { modules: [] }, id)
          }
          else {
            socket.push('error', { message: INVALID_TOKEN_MESSAGE }, id)
          }
        })
        return
      case 'input:text': {
        const questionText = String(frame.data.text)
        const required = Boolean((frame.route as { delivery?: { required?: boolean } } | undefined)?.delivery?.required)
        if (!this.consumers) {
          this.refused.push({ socket, id, text: questionText })
          // The official server drops the event without a word when the delivery is not required.
          if (required)
            this.later(() => socket.push('error', { message: NO_CONSUMER_MESSAGE }, id))
          return
        }
        this.accepted.push({ socket, id, text: questionText })
        this.onAccepted?.(socket, { id, text: questionText })
        return
      }
      case 'transport:connection:heartbeat':
        if (frame.data.kind === 'ping')
          this.later(() => socket.push('transport:connection:heartbeat', { kind: 'pong', message: 'pong', at: 0 }, id))
        return
      default:
    }
  }

  /** The chat answer of the stage. */
  answer(socket: FakeSocket, options: AnswerOptions): void {
    const base: Record<string, unknown> = {
      message: { role: options.role ?? 'assistant', content: options.text },
    }
    // The stage spreads the fields of the input over the data, and keeps the input itself.
    if (options.echo !== undefined) {
      base.text = options.echo
      base['gen-ai:chat'] = { input: { type: 'input:text', data: { text: options.echo } } }
    }
    this.later(() => {
      socket.push('output:gen-ai:chat:message', base, options.parentId)
      if (options.complete)
        socket.push('output:gen-ai:chat:complete', { ...base, toolCalls: [], usage: {} }, options.parentId)
    })
  }

  /** The text of every frame that went up, from every socket. */
  allUplinkText(): string {
    return JSON.stringify(this.uplinks.map(entry => entry.frame))
  }

  uplinksOfType(type: string): Uplink[] {
    return this.uplinks.filter(entry => entry.frame.type === type).map(entry => entry.frame)
  }
}

/** An id maker that gives the same ids in every run. */
export function counterIds(prefix = 'id'): () => string {
  let count = 0
  return () => {
    count += 1
    return `${prefix}-${count}`
  }
}

/** A lock file system in memory. */
export class MemoryLockFs implements LockFs {
  readonly files = new Map<string, Owner>()

  async createExclusive(path: string, owner: Owner): Promise<boolean> {
    if (this.files.has(path))
      return false
    this.files.set(path, owner)
    return true
  }

  async read(path: string): Promise<Owner | undefined> {
    return this.files.get(path)
  }

  async remove(path: string, owner: Owner): Promise<void> {
    if (this.files.get(path)?.nonce === owner.nonce)
      this.files.delete(path)
  }
}
