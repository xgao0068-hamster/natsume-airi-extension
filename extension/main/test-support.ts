import type { Buffer } from 'node:buffer'
import type { SocketLike } from './channel-client'
import type { Clock, Logger, TimerHandle } from './ports'
import { connect } from 'node:net'

interface PendingTimer {
  handle: number
  at: number
  callback: () => void
}

/** A clock that moves only when a test says so. */
export class FakeClock implements Clock {
  private time = 0
  private nextHandle = 1
  private timers: PendingTimer[] = []

  now = (): number => this.time

  setTimeout = (callback: () => void, delayMs: number): TimerHandle => {
    const handle = this.nextHandle++
    this.timers.push({ handle, at: this.time + Math.max(0, delayMs), callback })
    return handle
  }

  clearTimeout = (handle: TimerHandle): void => {
    this.timers = this.timers.filter(timer => timer.handle !== handle)
  }

  /** The number of timers that wait. */
  get pending(): number {
    return this.timers.length
  }

  /** Moves the time forward, and runs the timers that fall due in order. */
  advance(ms: number): void {
    const target = this.time + ms
    for (;;) {
      const due = this.timers
        .filter(timer => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.handle - b.handle)[0]
      if (!due)
        break
      this.timers = this.timers.filter(timer => timer !== due)
      this.time = Math.max(this.time, due.at)
      due.callback()
    }
    this.time = target
  }

  /** Like `advance`, with a pause for promises in each step. For code that awaits between timers. */
  async advanceAsync(ms: number, step = 100): Promise<void> {
    await flush()
    for (let left = ms; left > 0; left -= step) {
      this.advance(Math.min(step, left))
      await flush()
    }
  }

  /** Moves the time without running a timer. It stands for a callback that blocks. */
  block(ms: number): void {
    this.time += ms
  }
}

export class MemoryLogger implements Logger {
  readonly lines: string[] = []
  info = (line: string): void => {
    this.lines.push(line)
  }

  warn = (line: string): void => {
    this.lines.push(line)
  }

  get text(): string {
    return this.lines.join('\n')
  }
}

/** A web socket that the test drives by hand. */
export class FakeSocket implements SocketLike {
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code?: number }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  constructor(readonly url: string) {}

  send(text: string): void {
    this.sent.push(text)
  }

  close(): void {
    this.closed = true
  }

  open(): void {
    this.onopen?.()
  }

  /** The server sends an event, wrapped like SuperJSON wraps it. */
  receive(event: { type: string, data: unknown }, wrapped = true): void {
    this.onmessage?.({ data: JSON.stringify(wrapped ? { json: event } : event) })
  }

  receiveText(text: unknown): void {
    this.onmessage?.({ data: text })
  }

  drop(): void {
    this.onclose?.({ code: 1006 })
  }

  /** The events that the client sent, decoded. */
  get uplink(): Array<{ type: string, data: Record<string, unknown>, metadata: Record<string, unknown> }> {
    return this.sent.map(text => (JSON.parse(text) as { json: never }).json)
  }
}

/** Connects to a socket, writes the text, and returns the lines that come back, until there are `expected` of them. */
export function talk(path: string, text: string | Buffer, expected: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let received = ''
    const timer = setTimeout(() => finish(), 2000)
    const finish = () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(received.split('\n').filter(line => line !== ''))
    }
    socket.on('connect', () => socket.write(text))
    socket.on('data', (chunk) => {
      received += chunk.toString('utf8')
      if (received.split('\n').filter(line => line !== '').length >= expected)
        finish()
    })
    socket.on('error', reject)
  })
}

export const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** A socket of `FakeOfficial`: what the client sends gets the reply of the server. */
export class OfficialSocket extends FakeSocket {
  constructor(url: string, private readonly server: FakeOfficial) {
    super(url)
  }

  override send(text: string): void {
    if (this.closed)
      throw new Error('socket closed')
    super.send(text)
    this.server.receive(this)
  }

  /** The server side: pushes an event to the client. */
  push(type: string, data: unknown, parentId?: string): void {
    const event = { id: 'server-event', ...(parentId === undefined ? {} : { parentId }) }
    this.receiveText(JSON.stringify({ json: { type, data, metadata: { event } } }))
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

export interface AcceptedQuestion {
  socket: OfficialSocket
  id: string
  text: string
}

/**
 * A fake of the official channel service. It answers like the official server does: the login, the announcement,
 * the refusal of a required delivery with no consumer, and the heartbeat. A test pushes the chat answers by hand.
 */
export class FakeOfficial {
  readonly sockets: OfficialSocket[] = []
  readonly accepted: AcceptedQuestion[] = []
  readonly refused: AcceptedQuestion[] = []
  /** Whether a chat consumer is registered. */
  consumers = true
  mode: 'open' | 'hang' | 'refuse' = 'open'
  onAccepted: ((question: AcceptedQuestion) => void) | undefined

  constructor(readonly clock: Clock, readonly token = 'TOKEN-MARKER-9f3a61') {}

  createSocket = (url: string): OfficialSocket => {
    const socket = new OfficialSocket(url, this)
    this.sockets.push(socket)
    if (this.mode === 'open')
      this.later(() => socket.open())
    else if (this.mode === 'refuse')
      this.later(() => socket.drop())
    return socket
  }

  private later(run: () => void): void {
    this.clock.setTimeout(run, 0)
  }

  receive(socket: OfficialSocket): void {
    const frame = socket.uplink.at(-1)!
    const id = (frame.metadata.event as { id: string }).id
    if (frame.type === 'module:authenticate') {
      this.later(() => {
        if (frame.data.token === this.token)
          socket.push('module:authenticated', { authenticated: true }, id)
        else
          socket.push('error', { message: 'invalid token' }, id)
      })
    }
    else if (frame.type === 'extension:module:announce') {
      this.later(() => socket.push('extension:module:announced', { name: frame.data.name, identity: frame.data.identity }, id))
    }
    else if (frame.type === 'transport:connection:heartbeat' && frame.data.kind === 'ping') {
      this.later(() => socket.push('transport:connection:heartbeat', { kind: 'pong' }, id))
    }
    else if (frame.type === 'input:text') {
      const question = { socket, id, text: String(frame.data.text) }
      if (this.consumers) {
        this.accepted.push(question)
        this.onAccepted?.(question)
        return
      }
      this.refused.push(question)
      // The official server drops the event without a word when the delivery is not required.
      const route = (frame as { route?: { delivery?: { required?: boolean } } }).route
      if (route?.delivery?.required)
        this.later(() => socket.push('error', { message: 'no consumer registered for requested event delivery' }, id))
    }
  }

  /** The chat answer of the stage. It comes at once. */
  answer(socket: OfficialSocket, options: AnswerOptions): void {
    const data: Record<string, unknown> = { message: { role: options.role ?? 'assistant', content: options.text } }
    // The stage spreads the fields of the input over the data, and keeps the input itself.
    if (options.echo !== undefined) {
      data.text = options.echo
      data['gen-ai:chat'] = { input: { type: 'input:text', data: { text: options.echo } } }
    }
    socket.push('output:gen-ai:chat:message', data, options.parentId)
    if (options.complete)
      socket.push('output:gen-ai:chat:complete', { ...data, toolCalls: [] }, options.parentId)
  }

  /** The events of a type that went up, from every socket. */
  uplinksOfType(type: string): FakeSocket['uplink'] {
    return this.sockets.flatMap(socket => socket.uplink).filter(event => event.type === type)
  }
}
